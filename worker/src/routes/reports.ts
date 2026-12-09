import { can, PAYMENT_METHOD_LABELS } from "../../../shared/domain";
import { formatINR } from "../../../shared/money";
import { addDays, all, audit, DATE_RE, first, getSetting, istDate, istToday, MONTH_RE, monthRange } from "../lib/db";
import { toCsv, toXlsx, type Cell } from "../lib/files";
import { badRequest, fileResponse, forbidden, json, qp, type Ctx, type Router } from "../lib/http";
import { PdfDoc } from "../lib/pdf";
import { BALANCE_SQL } from "./billing";
import { storageStatus } from "./system";

/** Collections exclude 'advance' lines (re-use of money already collected). */
const COLLECTION_LINES = (from: string, to: string) => ({
  sql: `SELECT l.method, SUM(l.amount_paise) AS total, COUNT(DISTINCT p.id) AS receipts FROM payment_lines l JOIN payments p ON p.id = l.payment_id
        WHERE l.method <> 'advance' AND ${istDate("p.received_at")} BETWEEN ? AND ? GROUP BY l.method`,
  binds: [from, to],
});

async function collections(c: Ctx, from: string, to: string) {
  const q = COLLECTION_LINES(from, to);
  const rows = await all<{ method: string; total: number; receipts: number }>(c.env.DB, q.sql, ...q.binds);
  const refunds = await first<{ t: number }>(c.env.DB, `SELECT COALESCE(SUM(amount_paise),0) t FROM refunds WHERE ${istDate("refunded_at")} BETWEEN ? AND ?`, from, to);
  const gross = rows.reduce((a, r) => a + r.total, 0);
  return { byMethod: rows, grossPaise: gross, refundsPaise: refunds?.t ?? 0, netPaise: gross - (refunds?.t ?? 0) };
}

export interface ReportTable { title: string; subtitle: string; headers: string[]; rows: Cell[][]; moneyCols: number[]; summary?: [string, string][] }

async function buildReport(c: Ctx, type: string): Promise<ReportTable> {
  const today = istToday();
  const date = qp(c.url, "date") || today;
  const month = qp(c.url, "month") || today.slice(0, 7);
  const from = qp(c.url, "from") || `${today.slice(0, 7)}-01`;
  const to = qp(c.url, "to") || today;
  if (!DATE_RE.test(date) || !MONTH_RE.test(month) || !DATE_RE.test(from) || !DATE_RE.test(to) || from > to) throw badRequest("Invalid date filter");
  if (addDays(from, 400) < to) throw badRequest("Date range is limited to about a year");
  const m = monthRange(month);
  const R = (p: number) => p / 100; // rupees as number for spreadsheets

  switch (type) {
    case "daily-collections": {
      const col = await collections(c, date, date);
      const receipts = await all<any>(c.env.DB, `SELECT p.receipt_no, p.received_at, pt.name, pt.patient_no, i.invoice_no, p.amount_paise,
        (SELECT group_concat(method || ':' || amount_paise) FROM payment_lines WHERE payment_id = p.id) AS lines, u.full_name AS staff
        FROM payments p JOIN patients pt ON pt.id = p.patient_id LEFT JOIN invoices i ON i.id = p.invoice_id LEFT JOIN users u ON u.id = p.received_by
        WHERE ${istDate("p.received_at")} = ? ORDER BY p.received_at`, date);
      const regs = await first<{ n: number }>(c.env.DB, `SELECT COUNT(*) n FROM patients WHERE ${istDate("registered_at")} = ?`, date);
      const appts = await all<{ status: string; n: number }>(c.env.DB, "SELECT status, COUNT(*) n FROM appointments WHERE date = ? GROUP BY status", date);
      const outstanding = await first<{ t: number }>(c.env.DB, `SELECT COALESCE(SUM(${BALANCE_SQL()}),0) t FROM invoices i WHERE i.status='final' AND ${BALANCE_SQL()} > 0`);
      return {
        title: "Daily Collections", subtitle: date,
        headers: ["Receipt", "Time (IST)", "Patient", "Patient ID", "Invoice", "Methods", "Amount (Rs)"],
        rows: receipts.map((r) => [r.receipt_no, new Date(Date.parse(r.received_at) + 330 * 60000).toISOString().slice(11, 16), r.name, r.patient_no, r.invoice_no ?? "Advance",
          String(r.lines || "").split(",").map((s: string) => { const [k, v] = s.split(":"); return `${PAYMENT_METHOD_LABELS[k as keyof typeof PAYMENT_METHOD_LABELS] ?? k} ${formatINR(Number(v), { symbol: false })}`; }).join(" + "), R(r.amount_paise)]),
        moneyCols: [6],
        summary: [
          ["New registrations", String(regs?.n ?? 0)],
          ["Appointments", appts.map((a) => `${a.status.replace("_", " ")}: ${a.n}`).join(", ") || "0"],
          ...col.byMethod.map((b) => [PAYMENT_METHOD_LABELS[b.method as keyof typeof PAYMENT_METHOD_LABELS] ?? b.method, formatINR(b.total)] as [string, string]),
          ["Gross collections", formatINR(col.grossPaise)], ["Refunds", formatINR(col.refundsPaise)], ["Net collections", formatINR(col.netPaise)],
          ["Total outstanding (all patients)", formatINR(outstanding?.t ?? 0)],
        ],
      };
    }
    case "monthly-collections": {
      const col = await collections(c, m.from, m.to);
      const days = await all<any>(c.env.DB, `SELECT ${istDate("p.received_at")} AS d,
        SUM(CASE WHEN l.method='cash' THEN l.amount_paise ELSE 0 END) cash, SUM(CASE WHEN l.method='upi' THEN l.amount_paise ELSE 0 END) upi,
        SUM(CASE WHEN l.method IN ('debit_card','credit_card') THEN l.amount_paise ELSE 0 END) card, SUM(CASE WHEN l.method='bank_transfer' THEN l.amount_paise ELSE 0 END) bank,
        SUM(CASE WHEN l.method='other' THEN l.amount_paise ELSE 0 END) other, SUM(l.amount_paise) total
        FROM payment_lines l JOIN payments p ON p.id = l.payment_id WHERE l.method <> 'advance' AND ${istDate("p.received_at")} BETWEEN ? AND ? GROUP BY d ORDER BY d`, m.from, m.to);
      const exp = await first<{ t: number }>(c.env.DB, "SELECT COALESCE(SUM(amount_paise),0) t FROM expenses WHERE status='active' AND expense_date BETWEEN ? AND ?", m.from, m.to);
      const pending = await first<{ t: number }>(c.env.DB, `SELECT COALESCE(SUM(${BALANCE_SQL()}),0) t FROM invoices i WHERE i.status='final' AND i.invoice_date BETWEEN ? AND ? AND ${BALANCE_SQL()} > 0`, m.from, m.to);
      const billed = await first<{ t: number; n: number }>(c.env.DB, "SELECT COALESCE(SUM(total_paise),0) t, COUNT(*) n FROM invoices WHERE status='final' AND invoice_date BETWEEN ? AND ?", m.from, m.to);
      const get = (k: string) => col.byMethod.filter((b) => (k === "card" ? ["debit_card", "credit_card"].includes(b.method) : b.method === k)).reduce((a, b) => a + b.total, 0);
      return {
        title: "Monthly Collections", subtitle: month,
        headers: ["Date", "Cash", "UPI", "Card", "Bank transfer", "Other", "Total (Rs)"],
        rows: days.map((d) => [d.d, R(d.cash), R(d.upi), R(d.card), R(d.bank), R(d.other), R(d.total)]),
        moneyCols: [1, 2, 3, 4, 5, 6],
        summary: [
          ["Invoices raised", `${billed?.n ?? 0} (${formatINR(billed?.t ?? 0)})`],
          ["Cash", formatINR(get("cash"))], ["UPI", formatINR(get("upi"))], ["Card", formatINR(get("card"))], ["Bank transfer", formatINR(get("bank_transfer"))], ["Other", formatINR(get("other"))],
          ["Total collections", formatINR(col.grossPaise)], ["Refunds", formatINR(col.refundsPaise)], ["Net collections", formatINR(col.netPaise)],
          ["Expenses", formatINR(exp?.t ?? 0)], ["Net after expenses", formatINR(col.netPaise - (exp?.t ?? 0))],
          ["Pending on this month's invoices", formatINR(pending?.t ?? 0)],
        ],
      };
    }
    case "doctor-wise": {
      const rows = await all<any>(c.env.DB, `SELECT COALESCE(d.name, 'Unassigned') AS doctor,
          COUNT(DISTINCT i.id) AS invoices, COALESCE(SUM(i.total_paise),0) AS billed,
          COALESCE((SELECT SUM(p.amount_paise) FROM payments p JOIN invoices i2 ON i2.id = p.invoice_id WHERE COALESCE(i2.doctor_id,'') = COALESCE(d.id,'') AND ${istDate("p.received_at")} BETWEEN ?1 AND ?2),0) AS collected,
          (SELECT COUNT(*) FROM consultations x WHERE x.doctor_id = d.id AND x.consult_date BETWEEN ?1 AND ?2) AS consultations,
          (SELECT COUNT(*) FROM treatment_sessions s WHERE s.doctor_id = d.id AND s.session_date BETWEEN ?1 AND ?2) AS sessions
        FROM doctors d LEFT JOIN invoices i ON i.doctor_id = d.id AND i.status = 'final' AND i.invoice_date BETWEEN ?1 AND ?2
        GROUP BY d.id ORDER BY billed DESC`, from, to);
      return { title: "Doctor-wise Report", subtitle: `${from} to ${to}`, headers: ["Doctor", "Consultations", "Treatment sessions", "Invoices", "Billed (Rs)", "Collected (Rs)"],
        rows: rows.map((r) => [r.doctor, r.consultations, r.sessions, r.invoices, R(r.billed), R(r.collected)]), moneyCols: [4, 5] };
    }
    case "treatment-wise": {
      const rows = await all<any>(c.env.DB, `SELECT ii.category, ii.description, SUM(ii.qty) AS qty, SUM(ii.line_total_paise) AS gross, SUM(ii.discount_share_paise) AS discount, SUM(ii.tax_paise) AS tax
        FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id WHERE i.status = 'final' AND i.invoice_date BETWEEN ? AND ? GROUP BY ii.category, ii.description ORDER BY gross DESC`, from, to);
      return { title: "Treatment-wise Revenue", subtitle: `${from} to ${to}`, headers: ["Category", "Treatment", "Qty", "Gross (Rs)", "Discount (Rs)", "Tax (Rs)", "Net revenue (Rs)"],
        rows: rows.map((r) => [r.category, r.description, r.qty, R(r.gross), R(r.discount), R(r.tax), R(r.gross - r.discount + r.tax)]), moneyCols: [3, 4, 5, 6],
        summary: [["Total net revenue", formatINR(rows.reduce((a, r) => a + r.gross - r.discount + r.tax, 0))]] };
    }
    case "outstanding": {
      const rows = await all<any>(c.env.DB, `SELECT i.invoice_no, i.invoice_date, p.name, p.patient_no, p.mobile, i.total_paise, ${BALANCE_SQL()} AS bal, CAST(julianday(?) - julianday(i.invoice_date) AS INTEGER) AS age
        FROM invoices i JOIN patients p ON p.id = i.patient_id WHERE i.status='final' AND ${BALANCE_SQL()} > 0 ORDER BY i.invoice_date`, today);
      return { title: "Outstanding Payments", subtitle: `As of ${today}`, headers: ["Invoice", "Date", "Patient", "Patient ID", "Mobile", "Invoice total (Rs)", "Balance (Rs)", "Days"],
        rows: rows.map((r) => [r.invoice_no, r.invoice_date, r.name, r.patient_no, r.mobile, R(r.total_paise), R(r.bal), r.age]), moneyCols: [5, 6],
        summary: [["Total outstanding", formatINR(rows.reduce((a, r) => a + r.bal, 0))]] };
    }
    case "financial": {
      const months: string[] = [];
      for (let d = `${from.slice(0, 7)}-01`; d <= to; ) { months.push(d.slice(0, 7)); const [y, mm] = d.split("-").map(Number); d = mm === 12 ? `${y + 1}-01-01` : `${y}-${String(mm + 1).padStart(2, "0")}-01`; }
      const rows: Cell[][] = [];
      let tb = 0, tc = 0, tr = 0, te = 0;
      for (const mo of months) {
        const r = monthRange(mo);
        const f = r.from < from ? from : r.from, t = r.to > to ? to : r.to;
        const col = await collections(c, f, t);
        const billed = await first<{ t: number }>(c.env.DB, "SELECT COALESCE(SUM(total_paise),0) t FROM invoices WHERE status='final' AND invoice_date BETWEEN ? AND ?", f, t);
        const cn = await first<{ t: number }>(c.env.DB, `SELECT COALESCE(SUM(amount_paise),0) t FROM credit_notes WHERE ${istDate("created_at")} BETWEEN ? AND ?`, f, t);
        const exp = await first<{ t: number }>(c.env.DB, "SELECT COALESCE(SUM(amount_paise),0) t FROM expenses WHERE status='active' AND expense_date BETWEEN ? AND ?", f, t);
        const b = (billed?.t ?? 0) - (cn?.t ?? 0);
        tb += b; tc += col.grossPaise; tr += col.refundsPaise; te += exp?.t ?? 0;
        rows.push([mo, R(b), R(col.grossPaise), R(col.refundsPaise), R(col.netPaise), R(exp?.t ?? 0), R(col.netPaise - (exp?.t ?? 0))]);
      }
      return { title: "Financial Report", subtitle: `${from} to ${to}`, headers: ["Month", "Billed net of credit notes (Rs)", "Collections (Rs)", "Refunds (Rs)", "Net collections (Rs)", "Expenses (Rs)", "Surplus (Rs)"],
        rows, moneyCols: [1, 2, 3, 4, 5, 6],
        summary: [["Billed (net)", formatINR(tb)], ["Collections", formatINR(tc)], ["Refunds", formatINR(tr)], ["Expenses", formatINR(te)], ["Surplus", formatINR(tc - tr - te)]] };
    }
    case "expenses": {
      const rows = await all<any>(c.env.DB, "SELECT expense_no, expense_date, category, description, vendor, method, amount_paise FROM expenses WHERE status='active' AND expense_date BETWEEN ? AND ? ORDER BY expense_date", from, to);
      return { title: "Expenses", subtitle: `${from} to ${to}`, headers: ["No.", "Date", "Category", "Description", "Vendor", "Method", "Amount (Rs)"],
        rows: rows.map((r) => [r.expense_no, r.expense_date, r.category, r.description, r.vendor, PAYMENT_METHOD_LABELS[r.method as keyof typeof PAYMENT_METHOD_LABELS], R(r.amount_paise)]), moneyCols: [6],
        summary: [["Total", formatINR(rows.reduce((a, r) => a + r.amount_paise, 0))]] };
    }
    case "registrations": {
      const rows = await all<any>(c.env.DB, `SELECT patient_no, name, gender, mobile, city, ${istDate("registered_at")} AS d FROM patients WHERE ${istDate("registered_at")} BETWEEN ? AND ? ORDER BY registered_at`, from, to);
      return { title: "Patient Registrations", subtitle: `${from} to ${to}`, headers: ["Patient ID", "Name", "Gender", "Mobile", "City", "Registered"], rows: rows.map((r) => [r.patient_no, r.name, r.gender, r.mobile, r.city, r.d]), moneyCols: [] };
    }
    case "appointments": {
      const rows = await all<any>(c.env.DB, "SELECT a.appt_no, a.date, a.start_time, COALESCE(p.name, a.request_name) AS name, d.name AS doctor, a.kind, a.status FROM appointments a LEFT JOIN patients p ON p.id = a.patient_id LEFT JOIN doctors d ON d.id = a.doctor_id WHERE a.date BETWEEN ? AND ? ORDER BY a.date, a.start_time", from, to);
      return { title: "Appointments", subtitle: `${from} to ${to}`, headers: ["No.", "Date", "Time", "Patient", "Doctor", "Type", "Status"], rows: rows.map((r) => [r.appt_no, r.date, r.start_time, r.name, r.doctor ?? "", r.kind, r.status]), moneyCols: [] };
    }
  }
  throw badRequest("Unknown report");
}

export function reportPdf(rep: ReportTable, clinic: { name?: string; address?: string; phone?: string }): Uint8Array {
  const doc = new PdfDoc("A4", { title: clinic.name || "Dental Clinic", lines: [clinic.address || "", clinic.phone ? `Phone: ${clinic.phone}` : ""].filter(Boolean) });
  doc.footer = `${rep.title} - generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`;
  doc.title(rep.title);
  doc.paragraph(rep.subtitle, 9);
  if (rep.summary?.length) { doc.heading("Summary"); doc.kv(rep.summary, 3); }
  if (rep.rows.length) {
    doc.heading("Details");
    const widths = rep.headers.map((h, i) => (rep.moneyCols.includes(i) ? 1.1 : h.length > 12 ? 1.6 : 1.2));
    doc.table(rep.headers, rep.rows.map((r) => r.map((v, i) => (rep.moneyCols.includes(i) && typeof v === "number" ? formatINR(Math.round(v * 100), { symbol: false }) : String(v ?? "")))), widths, { size: 7.5, align: rep.headers.map((_, i) => (rep.moneyCols.includes(i) ? "r" : "l")) });
  } else doc.paragraph("No records in this period.");
  return doc.build();
}

export function registerReports(r: Router) {
  r.get("/api/dashboard", "dashboard.view", async (c) => {
    const today = istToday();
    const monthStart = `${today.slice(0, 7)}-01`;
    const fin = can(c.user.role, "billing.view") || can(c.user.role, "reports.view");
    const counts = await first<any>(c.env.DB, `SELECT
      (SELECT COUNT(*) FROM patients) AS total_patients,
      (SELECT COUNT(*) FROM patients WHERE ${istDate("registered_at")} = ?1) AS new_today,
      (SELECT COUNT(*) FROM appointments WHERE date = ?1 AND status NOT IN ('cancelled')) AS appts_today,
      (SELECT COUNT(*) FROM appointments WHERE date = ?1 AND status = 'completed') AS appts_completed,
      (SELECT COUNT(*) FROM appointments WHERE date = ?1 AND status IN ('checked_in','in_consultation')) AS in_clinic,
      (SELECT COUNT(*) FROM consultations WHERE consult_date = ?1 AND status = 'completed') AS consults_completed,
      (SELECT COUNT(*) FROM appointments WHERE status = 'pending' AND source = 'website' AND date >= ?1) AS web_requests`, today);
    let money: Record<string, number> | null = null, chart: { d: string; total: number }[] = [], invoices: unknown[] = [];
    if (fin) {
      const todayCol = await collections(c, today, today);
      const monthCol = await collections(c, monthStart, today);
      const out = await first<{ t: number; n: number }>(c.env.DB, `SELECT COALESCE(SUM(${BALANCE_SQL()}),0) t, COUNT(*) n FROM invoices i WHERE i.status='final' AND ${BALANCE_SQL()} > 0`);
      const pendingToday = await first<{ t: number }>(c.env.DB, `SELECT COALESCE(SUM(${BALANCE_SQL()}),0) t FROM invoices i WHERE i.status='final' AND i.invoice_date = ? AND ${BALANCE_SQL()} > 0`, today);
      money = { todayRevenue: todayCol.netPaise, monthRevenue: monthCol.netPaise, outstanding: out?.t ?? 0, outstandingInvoices: out?.n ?? 0, pendingToday: pendingToday?.t ?? 0 };
      const rows = await all<{ d: string; total: number }>(c.env.DB, `SELECT ${istDate("p.received_at")} AS d, SUM(l.amount_paise) AS total FROM payment_lines l JOIN payments p ON p.id = l.payment_id
        WHERE l.method <> 'advance' AND ${istDate("p.received_at")} BETWEEN ? AND ? GROUP BY d`, addDays(today, -13), today);
      chart = Array.from({ length: 14 }, (_, i) => { const d = addDays(today, i - 13); return { d, total: rows.find((r) => r.d === d)?.total ?? 0 }; });
      invoices = await all(c.env.DB, `SELECT i.id, i.invoice_no, i.total_paise, ${BALANCE_SQL()} AS balance_paise, i.created_at, p.name AS patient_name FROM invoices i JOIN patients p ON p.id = i.patient_id WHERE i.status = 'final' ORDER BY i.created_at DESC LIMIT 6`);
    }
    const schedule = await all(c.env.DB, "SELECT a.id, a.appt_no, a.start_time, a.status, a.kind, a.source, COALESCE(p.name, a.request_name) AS patient_name, a.patient_id, d.name AS doctor_name, d.color FROM appointments a LEFT JOIN patients p ON p.id = a.patient_id LEFT JOIN doctors d ON d.id = a.doctor_id WHERE a.date = ? AND a.status <> 'cancelled' ORDER BY a.start_time LIMIT 30", today);
    const recentPatients = await all(c.env.DB, "SELECT id, patient_no, name, mobile, registered_at FROM patients ORDER BY registered_at DESC LIMIT 6");
    const followUps = can(c.user.role, "clinical.view") || can(c.user.role, "appointments.view")
      ? await all(c.env.DB, `SELECT x.id, x.follow_up_date, x.patient_id, p.name AS patient_name, p.mobile, d.name AS doctor_name,
          EXISTS(SELECT 1 FROM appointments a WHERE a.patient_id = x.patient_id AND a.date >= ?1 AND a.status NOT IN ('cancelled','no_show')) AS booked
          FROM consultations x JOIN patients p ON p.id = x.patient_id LEFT JOIN doctors d ON d.id = x.doctor_id WHERE x.follow_up_date BETWEEN ?1 AND ?2 ORDER BY x.follow_up_date LIMIT 10`, today, addDays(today, 14))
      : [];
    const doctors = await all(c.env.DB, `SELECT d.id, d.name, d.specialization, d.color, d.available_today, d.availability,
      (SELECT COUNT(*) FROM appointments a WHERE a.doctor_id = d.id AND a.date = ? AND a.status NOT IN ('cancelled','no_show')) AS booked
      FROM doctors d WHERE d.active = 1 ORDER BY d.name`, today);
    const activity = can(c.user.role, "audit.view")
      ? await all(c.env.DB, "SELECT id, at, username, action, entity, entity_id FROM audit_logs WHERE action NOT IN ('attachment_viewed') ORDER BY id DESC LIMIT 10")
      : await all(c.env.DB, "SELECT id, at, username, action, entity, entity_id FROM audit_logs WHERE user_id = ? ORDER BY id DESC LIMIT 10", c.user.id);
    const storage = c.user.role === "admin" ? await storageStatus(c.env) : null;
    const lastBackup = c.user.role === "admin" ? await first(c.env.DB, "SELECT period, status, completed_at, verified FROM backups WHERE status <> 'deleted' ORDER BY started_at DESC LIMIT 1") : null;
    return json({ today, counts, money, chart, schedule, recentPatients, invoices, followUps, doctors, activity, storage, lastBackup });
  });

  r.get("/api/reports/:type", "reports.daily", async (c) => {
    if (c.params.type !== "daily-collections" && !can(c.user.role, "reports.view")) throw forbidden();
    const rep = await buildReport(c, c.params.type);
    const format = qp(c.url, "format") || "json";
    if (format === "json") return json(rep);
    await audit(c, "data_export", "report", c.params.type, undefined, { format, subtitle: rep.subtitle });
    const name = `${c.params.type}_${rep.subtitle.replace(/[^\w-]+/g, "_")}`;
    if (format === "csv") return fileResponse(toCsv(rep.headers, rep.rows), "text/csv; charset=utf-8", `${name}.csv`);
    if (format === "xlsx") return fileResponse(toXlsx(rep.title, rep.headers, rep.rows), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", `${name}.xlsx`);
    if (format === "pdf") return fileResponse(reportPdf(rep, await getSetting(c.env, "clinic")), "application/pdf", `${name}.pdf`);
    throw badRequest("Unknown format");
  });
}
