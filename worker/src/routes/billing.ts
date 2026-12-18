import { z } from "zod";
import { can, EXPENSE_CATEGORIES, PAYMENT_METHODS } from "../../../shared/domain";
import { computeInvoice } from "../../../shared/money";
import { rateLimit } from "../lib/auth";
import { newId, verifyPassword } from "../lib/crypto";
import { all, auditStmt, bumpCounter, counterExpr, DATE_RE, first, getSetting, guard, istDate, istToday, likeEscape, nowIso, runBatch, withIdempotency } from "../lib/db";
import { badRequest, conflict, forbidden, HttpError, json, notFound, qint, qp, readJson, type Ctx, type Router } from "../lib/http";

/** SQL: amount still owed on invoice alias `i`. */
export const BALANCE_SQL = (a = "i") => `(${a}.total_paise
  - COALESCE((SELECT SUM(amount_paise) FROM credit_notes WHERE invoice_id = ${a}.id), 0)
  - COALESCE((SELECT SUM(amount_paise) FROM payments WHERE invoice_id = ${a}.id), 0)
  + COALESCE((SELECT SUM(amount_paise) FROM refunds WHERE invoice_id = ${a}.id), 0))`;
export const PAID_SQL = (a = "i") => `(COALESCE((SELECT SUM(amount_paise) FROM payments WHERE invoice_id = ${a}.id), 0) - COALESCE((SELECT SUM(amount_paise) FROM refunds WHERE invoice_id = ${a}.id), 0))`;
const ADVANCE_SQL = `(COALESCE((SELECT SUM(amount_paise) FROM payments WHERE patient_id = ?1 AND invoice_id IS NULL), 0)
  - COALESCE((SELECT SUM(l.amount_paise) FROM payment_lines l JOIN payments p ON p.id = l.payment_id WHERE p.patient_id = ?1 AND l.method = 'advance'), 0)
  - COALESCE((SELECT SUM(amount_paise) FROM refunds WHERE patient_id = ?1 AND invoice_id IS NULL), 0))`;

const paise = (max = 1_000_000_000) => z.number().int().min(0).max(max);
const lineSchema = z.object({ method: z.enum([...PAYMENT_METHODS, "advance"]), amountPaise: paise().refine((v) => v > 0, "Amount must be more than zero") });
const methodEnum = z.enum(PAYMENT_METHODS);

/** Builds the statements that record one (possibly split) payment. Caller adds them to a batch. */
function paymentStatements(c: Ctx, p: { paymentId: string; patientId: string; invoiceId: string | null; lines: { method: string; amountPaise: number }[]; notes: string; invoiceInSameBatch: boolean }) {
  const db = c.env.DB;
  const total = p.lines.reduce((a, l) => a + l.amountPaise, 0);
  const advance = p.lines.filter((l) => l.method === "advance").reduce((a, l) => a + l.amountPaise, 0);
  const stmts: D1PreparedStatement[] = [];
  if (p.invoiceId) stmts.push(guard(db, `(SELECT ${BALANCE_SQL("i")} FROM invoices i WHERE i.id = ? AND i.status = 'final') >= ?`, [p.invoiceId, total]));
  if (advance > 0) stmts.push(guard(db, `${ADVANCE_SQL} >= ?2`, [p.patientId, advance]));
  stmts.push(bumpCounter(db, "receipt"));
  stmts.push(db.prepare(`INSERT INTO payments(id, receipt_no, patient_id, invoice_id, amount_paise, received_at, received_by, notes) VALUES (?, ${counterExpr("receipt")}, ?,?,?,?,?,?)`)
    .bind(p.paymentId, p.patientId, p.invoiceId, total, nowIso(), c.user.id, p.notes));
  for (const l of p.lines) stmts.push(db.prepare("INSERT INTO payment_lines(id, payment_id, method, amount_paise) VALUES (?,?,?,?)").bind(newId("pl"), p.paymentId, l.method, l.amountPaise));
  stmts.push(auditStmt(c, "payment_received", "payment", p.paymentId, undefined, { invoiceId: p.invoiceId, patientId: p.patientId, lines: p.lines, total }));
  return stmts;
}

function validateLines(lines: { method: string; amountPaise: number }[], allowAdvance: boolean) {
  if (!lines.length) throw badRequest("Add at least one payment method");
  if (lines.length > 6) throw badRequest("Too many payment lines");
  if (!allowAdvance && lines.some((l) => l.method === "advance")) throw badRequest("Advance balance cannot pay into an advance");
  const methods = lines.map((l) => l.method);
  if (new Set(methods).size !== methods.length) throw badRequest("Each payment method can appear only once; combine the amounts");
}

/** Verifies a supervisor's credentials for discount override (manager approval at the desk). */
async function verifyOverride(c: Ctx, o: { username: string; password: string } | undefined): Promise<string> {
  if (can(c.user.role, "billing.discount_override")) return c.user.id;
  if (!o) throw new HttpError(403, "This discount needs administrator approval", { needsApproval: true });
  if (!(await rateLimit(c.env, `override:${c.user.id}`, 5, 900))) throw new HttpError(429, "Too many approval attempts");
  const u = await first<{ id: string; password_hash: string; role: string; active: number }>(c.env.DB, "SELECT id, password_hash, role, active FROM users WHERE username = ?", o.username);
  if (!u || !u.active || u.role !== "admin" || !(await verifyPassword(o.password, u.password_hash, c.env.PASSWORD_PEPPER))) {
    await auditStmt(c, "discount_override_failed", "invoice", null, undefined, { approver: o.username }).run();
    throw new HttpError(403, "Administrator approval failed", { needsApproval: true });
  }
  return u.id;
}

export function registerBilling(r: Router) {
  // ─────────── Invoices ───────────
  r.post("/api/invoices", "billing.write", (c) => withIdempotency(c, "invoice", async () => {
    const b = await readJson(c.req, z.object({
      patientId: z.string().max(60),
      doctorId: z.string().max(60).nullable(),
      visitId: z.string().max(60).nullable().optional(),
      items: z.array(z.object({ catalogueId: z.string().max(60).nullable(), description: z.string().trim().min(2).max(200), category: z.string().trim().max(60).default(""), tooth: z.string().trim().max(40).default(""), qty: z.number().int().min(1).max(1000), unitPricePaise: paise(100_000_000), taxBp: z.number().int().min(0).max(5000).default(0) })).min(1, "Add at least one item").max(50),
      discountPaise: paise(),
      discountReason: z.string().trim().max(200).default(""),
      override: z.object({ username: z.string().max(64), password: z.string().max(200) }).optional(),
      notes: z.string().trim().max(1000).default(""),
      payment: z.object({ lines: z.array(lineSchema).max(6), notes: z.string().trim().max(300).default("") }).optional(),
    }));
    const patient = await first<{ id: string }>(c.env.DB, "SELECT id FROM patients WHERE id = ?", b.patientId);
    if (!patient) throw badRequest("Patient not found");
    if (b.doctorId && !(await first(c.env.DB, "SELECT 1 FROM doctors WHERE id = ?", b.doctorId))) throw badRequest("Doctor not found");
    const billing = await getSetting<{ receptionistMaxDiscountPct: number; taxEnabled: boolean; taxInclusive?: boolean; sacCode?: string }>(c.env, "billing");
    const clinic = await getSetting<{ gstin?: string }>(c.env, "clinic");
    const taxInclusive = billing.taxInclusive !== false;

    // Tax rates always come from the catalogue for catalogue items (clients cannot lower them).
    const catIds = b.items.map((i) => i.catalogueId).filter(Boolean) as string[];
    const cat = new Map<string, { tax_bp: number; category: string; price_paise: number }>();
    if (catIds.length) {
      const rows = await all<{ id: string; tax_bp: number; category: string; price_paise: number }>(c.env.DB, `SELECT id, tax_bp, category, price_paise FROM treatment_catalogue WHERE id IN (${catIds.map(() => "?").join(",")})`, ...catIds);
      rows.forEach((r) => cat.set(r.id, r));
      for (const id of catIds) if (!cat.has(id)) throw badRequest("A treatment in the bill no longer exists");
    }
    const items = b.items.map((i) => ({ ...i, taxBp: i.catalogueId ? cat.get(i.catalogueId)!.tax_bp : i.taxBp, category: i.catalogueId ? cat.get(i.catalogueId)!.category : i.category || "Other" }));
    let totals;
    try { totals = computeInvoice(items.map((i) => ({ qty: i.qty, unitPricePaise: i.unitPricePaise, taxBp: i.taxBp })), b.discountPaise, !!billing.taxEnabled, taxInclusive); }
    catch (e) { throw badRequest((e as Error).message); }

    let discountApprover: string | null = null;
    if (b.discountPaise > 0) {
      if (b.discountReason.length < 3) throw new HttpError(422, "Give a reason for the discount", { fieldErrors: { discountReason: "Required" } });
      const pct = (b.discountPaise * 100) / totals.subtotalPaise;
      discountApprover = pct > (billing.receptionistMaxDiscountPct ?? 10) ? await verifyOverride(c, b.override) : c.user.id;
    }
    const priceChanges = items.filter((i) => i.catalogueId && cat.get(i.catalogueId)!.price_paise !== i.unitPricePaise).map((i) => ({ item: i.description, catalogue: cat.get(i.catalogueId!)!.price_paise, charged: i.unitPricePaise }));

    const id = newId("inv");
    const db = c.env.DB;
    const stmts: D1PreparedStatement[] = [
      bumpCounter(db, "invoice"),
      db.prepare(`INSERT INTO invoices(id, invoice_no, patient_id, doctor_id, visit_id, invoice_date, subtotal_paise, discount_paise, discount_reason, discount_approved_by, tax_paise, total_paise, notes, created_by, created_at, tax_inclusive, seller_gstin, sac_code)
        VALUES (?, ${counterExpr("invoice")}, ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING invoice_no`)
        .bind(id, b.patientId, b.doctorId, b.visitId ?? null, istToday(), totals.subtotalPaise, totals.discountPaise, b.discountReason, discountApprover, totals.taxPaise, totals.totalPaise, b.notes, c.user.id, nowIso(),
          billing.taxEnabled && taxInclusive ? 1 : 0, billing.taxEnabled ? (clinic.gstin ?? "").trim().toUpperCase() : "", billing.taxEnabled ? (billing.sacCode ?? "999312") : ""),
      ...items.map((it, idx) => db.prepare("INSERT INTO invoice_items(id, invoice_id, catalogue_id, category, description, tooth, qty, unit_price_paise, line_total_paise, tax_bp, tax_paise, discount_share_paise, sort) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .bind(newId("ii"), id, it.catalogueId, it.category, it.description, it.tooth, it.qty, it.unitPricePaise, totals.lines[idx].lineTotalPaise, it.taxBp, totals.lines[idx].taxPaise, totals.lines[idx].discountSharePaise, idx)),
      auditStmt(c, "invoice_created", "invoice", id, undefined, { patientId: b.patientId, totals: { ...totals, lines: undefined }, discountApprover, priceChanges }),
    ];
    let paymentId: string | null = null;
    if (b.payment && b.payment.lines.length) {
      validateLines(b.payment.lines, true);
      const paid = b.payment.lines.reduce((a, l) => a + l.amountPaise, 0);
      if (paid > totals.totalPaise) throw badRequest("Amount received is more than the invoice total. Record the extra as an advance separately.");
      paymentId = newId("pay");
      stmts.push(...paymentStatements(c, { paymentId, patientId: b.patientId, invoiceId: id, lines: b.payment.lines, notes: b.payment.notes, invoiceInSameBatch: true }));
    }
    const res = await runBatch(db, stmts, "The patient's advance balance is not enough for this payment.");
    return json({ id, invoiceNo: (res[1].results?.[0] as any)?.invoice_no, paymentId, totals }, 201);
  }));

  r.get("/api/invoices", "billing.view", async (c) => {
    const where: string[] = [], binds: unknown[] = [];
    const q = qp(c.url, "q"), from = qp(c.url, "from"), to = qp(c.url, "to"), status = qp(c.url, "status"), patient = qp(c.url, "patientId");
    if (q) { where.push("(p.name_norm LIKE ? ESCAPE '\\' OR p.patient_no LIKE ? ESCAPE '\\' OR i.invoice_no LIKE ? ESCAPE '\\' OR p.mobile LIKE ? ESCAPE '\\')"); const l = `%${likeEscape(q.toLowerCase())}%`, u = `%${likeEscape(q.toUpperCase())}%`; binds.push(l, u, u, `%${likeEscape(q)}%`); }
    if (DATE_RE.test(from)) { where.push("i.invoice_date >= ?"); binds.push(from); }
    if (DATE_RE.test(to)) { where.push("i.invoice_date <= ?"); binds.push(to); }
    if (patient) { where.push("i.patient_id = ?"); binds.push(patient); }
    if (status === "void") where.push("i.status = 'void'");
    else if (status === "unpaid") where.push(`i.status = 'final' AND ${BALANCE_SQL()} > 0`);
    else if (status === "paid") where.push(`i.status = 'final' AND ${BALANCE_SQL()} <= 0`);
    const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const limit = qint(c.url, "limit", 30, 1, 200), offset = qint(c.url, "offset", 0, 0, 1_000_000);
    const rows = await all(c.env.DB, `SELECT i.*, ${BALANCE_SQL()} AS balance_paise, ${PAID_SQL()} AS paid_paise, p.name AS patient_name, p.patient_no, d.name AS doctor_name
      FROM invoices i JOIN patients p ON p.id = i.patient_id LEFT JOIN doctors d ON d.id = i.doctor_id ${w} ORDER BY i.created_at DESC LIMIT ? OFFSET ?`, ...binds, limit, offset);
    const total = await first<{ n: number }>(c.env.DB, `SELECT COUNT(*) n FROM invoices i JOIN patients p ON p.id = i.patient_id ${w}`, ...binds);
    return json({ invoices: rows, total: total?.n ?? 0 });
  });

  r.get("/api/invoices/:id", "billing.view", async (c) => {
    const inv = await first<any>(c.env.DB, `SELECT i.*, ${BALANCE_SQL()} AS balance_paise, ${PAID_SQL()} AS paid_paise, d.name AS doctor_name, d.qualification AS doctor_qualification, u.full_name AS created_by_name, ua.full_name AS discount_approved_by_name
      FROM invoices i LEFT JOIN doctors d ON d.id = i.doctor_id LEFT JOIN users u ON u.id = i.created_by LEFT JOIN users ua ON ua.id = i.discount_approved_by WHERE i.id = ?`, c.params.id);
    if (!inv) throw notFound("Invoice");
    const [items, payments, lines, refunds, creditNotes, patient] = await Promise.all([
      all(c.env.DB, "SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY sort", c.params.id),
      all<any>(c.env.DB, "SELECT p.*, u.full_name AS received_by_name FROM payments p LEFT JOIN users u ON u.id = p.received_by WHERE invoice_id = ? ORDER BY received_at", c.params.id),
      all<any>(c.env.DB, "SELECT l.* FROM payment_lines l JOIN payments p ON p.id = l.payment_id WHERE p.invoice_id = ?", c.params.id),
      all(c.env.DB, "SELECT r.*, u.full_name AS refunded_by_name FROM refunds r LEFT JOIN users u ON u.id = r.refunded_by WHERE invoice_id = ? ORDER BY refunded_at", c.params.id),
      all(c.env.DB, "SELECT cn.*, u.full_name AS created_by_name FROM credit_notes cn LEFT JOIN users u ON u.id = cn.created_by WHERE invoice_id = ? ORDER BY created_at", c.params.id),
      first(c.env.DB, "SELECT id, patient_no, name, mobile, email, address, city, gender, dob, age_years FROM patients WHERE id = ?", inv.patient_id),
    ]);
    return json({ invoice: inv, items, payments: payments.map((p) => ({ ...p, lines: lines.filter((l) => l.payment_id === p.id) })), refunds, creditNotes, patient });
  });

  r.post("/api/invoices/:id/void", "billing.void", async (c) => {
    const b = await readJson(c.req, z.object({ reason: z.string().trim().min(3).max(300) }));
    const inv = await first<any>(c.env.DB, `SELECT i.*, ${PAID_SQL()} AS paid FROM invoices i WHERE id = ?`, c.params.id);
    if (!inv) throw notFound("Invoice");
    if (inv.status === "void") throw conflict("Already void");
    if (inv.paid > 0) throw conflict("Refund the payments on this invoice before voiding it");
    await runBatch(c.env.DB, [
      guard(c.env.DB, `(SELECT ${PAID_SQL("i")} FROM invoices i WHERE id = ?) = 0`, [c.params.id]),
      c.env.DB.prepare("UPDATE invoices SET status = 'void', void_reason = ? WHERE id = ? AND status = 'final'").bind(b.reason, c.params.id),
      auditStmt(c, "invoice_voided", "invoice", c.params.id, { status: "final" }, b),
    ]);
    return json({ ok: true });
  });

  // ─────────── Payments ───────────
  r.post("/api/payments", "billing.write", (c) => withIdempotency(c, "payment", async () => {
    const b = await readJson(c.req, z.object({ patientId: z.string().max(60), invoiceId: z.string().max(60).nullable(), lines: z.array(lineSchema).min(1).max(6), notes: z.string().trim().max(300).default("") }));
    validateLines(b.lines, !!b.invoiceId);
    if (b.invoiceId) {
      const inv = await first<any>(c.env.DB, `SELECT i.patient_id, i.status, ${BALANCE_SQL()} AS balance FROM invoices i WHERE id = ?`, b.invoiceId);
      if (!inv || inv.patient_id !== b.patientId) throw badRequest("Invoice does not belong to this patient");
      if (inv.status !== "final") throw conflict("This invoice is void");
      const total = b.lines.reduce((a, l) => a + l.amountPaise, 0);
      if (total > inv.balance) throw conflict(`Amount exceeds the outstanding balance`, { balancePaise: inv.balance });
    } else if (!(await first(c.env.DB, "SELECT 1 FROM patients WHERE id = ?", b.patientId))) throw badRequest("Patient not found");
    const paymentId = newId("pay");
    await runBatch(c.env.DB, paymentStatements(c, { paymentId, patientId: b.patientId, invoiceId: b.invoiceId, lines: b.lines, notes: b.notes, invoiceInSameBatch: false }),
      "The balance changed (another payment was recorded) or the advance balance is not enough. Refresh and try again.");
    const row = await first<{ receipt_no: string }>(c.env.DB, "SELECT receipt_no FROM payments WHERE id = ?", paymentId);
    return json({ id: paymentId, receiptNo: row?.receipt_no }, 201);
  }));

  r.get("/api/payments", "billing.view", async (c) => {
    const where: string[] = [], binds: unknown[] = [];
    const from = qp(c.url, "from"), to = qp(c.url, "to"), method = qp(c.url, "method"), q = qp(c.url, "q");
    if (DATE_RE.test(from)) { where.push(`${istDate("p.received_at")} >= ?`); binds.push(from); }
    if (DATE_RE.test(to)) { where.push(`${istDate("p.received_at")} <= ?`); binds.push(to); }
    if (method) { where.push("EXISTS (SELECT 1 FROM payment_lines l WHERE l.payment_id = p.id AND l.method = ?)"); binds.push(method); }
    if (q) { where.push("(pt.name_norm LIKE ? ESCAPE '\\' OR pt.patient_no LIKE ? ESCAPE '\\' OR p.receipt_no LIKE ? ESCAPE '\\')"); const u = `%${likeEscape(q.toUpperCase())}%`; binds.push(`%${likeEscape(q.toLowerCase())}%`, u, u); }
    const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const limit = qint(c.url, "limit", 30, 1, 200), offset = qint(c.url, "offset", 0, 0, 1_000_000);
    const rows = await all<any>(c.env.DB, `SELECT p.*, pt.name AS patient_name, pt.patient_no, i.invoice_no, u.full_name AS received_by_name,
      (SELECT group_concat(method || ':' || amount_paise) FROM payment_lines WHERE payment_id = p.id) AS lines
      FROM payments p JOIN patients pt ON pt.id = p.patient_id LEFT JOIN invoices i ON i.id = p.invoice_id LEFT JOIN users u ON u.id = p.received_by ${w} ORDER BY p.received_at DESC LIMIT ? OFFSET ?`, ...binds, limit, offset);
    return json({ payments: rows.map((p) => ({ ...p, lines: String(p.lines || "").split(",").filter(Boolean).map((s: string) => { const [method, amt] = s.split(":"); return { method, amountPaise: Number(amt) }; }) })) });
  });

  /** Totals for the Bills & Payments page: bills raised and money collected (by method) in a date range. */
  r.get("/api/billing-summary", "billing.view", async (c) => {
    const from = qp(c.url, "from"), to = qp(c.url, "to");
    if (!DATE_RE.test(from) || !DATE_RE.test(to)) throw badRequest("from and to dates are required");
    const [bills, methods, refunds] = await Promise.all([
      first<{ n: number; total: number }>(c.env.DB, "SELECT COUNT(*) n, COALESCE(SUM(total_paise), 0) total FROM invoices WHERE status = 'final' AND invoice_date BETWEEN ? AND ?", from, to),
      all<{ method: string; amount: number }>(c.env.DB, `SELECT l.method, SUM(l.amount_paise) amount FROM payment_lines l JOIN payments p ON p.id = l.payment_id WHERE l.method <> 'advance' AND ${istDate("p.received_at")} BETWEEN ? AND ? GROUP BY l.method ORDER BY amount DESC`, from, to),
      first<{ total: number }>(c.env.DB, `SELECT COALESCE(SUM(amount_paise), 0) total FROM refunds WHERE ${istDate("refunded_at")} BETWEEN ? AND ?`, from, to),
    ]);
    const received = methods.reduce((a, m) => a + m.amount, 0);
    return json({ bills: bills?.n ?? 0, billedPaise: bills?.total ?? 0, receivedPaise: received, refundedPaise: refunds?.total ?? 0, collectedPaise: received - (refunds?.total ?? 0), byMethod: methods });
  });

  /** Receipt view: payment, lines, invoice and the balance as it stood right after this payment. */
  r.get("/api/payments/:id", "billing.view", async (c) => {
    const p = await first<any>(c.env.DB, "SELECT p.*, u.full_name AS received_by_name, u.role AS received_by_role FROM payments p LEFT JOIN users u ON u.id = p.received_by WHERE p.id = ?", c.params.id);
    if (!p) throw notFound("Payment");
    const lines = await all(c.env.DB, "SELECT method, amount_paise FROM payment_lines WHERE payment_id = ? ORDER BY amount_paise DESC", c.params.id);
    const patient = await first(c.env.DB, "SELECT id, patient_no, name, mobile FROM patients WHERE id = ?", p.patient_id);
    let invoice: any = null, items: unknown[] = [], balanceAfter = 0;
    if (p.invoice_id) {
      invoice = await first<any>(c.env.DB, "SELECT i.*, d.name AS doctor_name FROM invoices i LEFT JOIN doctors d ON d.id = i.doctor_id WHERE i.id = ?", p.invoice_id);
      items = await all(c.env.DB, "SELECT description, tooth, qty, unit_price_paise, line_total_paise FROM invoice_items WHERE invoice_id = ? ORDER BY sort", p.invoice_id);
      const at = await first<{ bal: number; prior: number }>(c.env.DB, `SELECT
        i.total_paise - COALESCE((SELECT SUM(amount_paise) FROM credit_notes WHERE invoice_id = i.id AND created_at <= ?2),0)
          - COALESCE((SELECT SUM(amount_paise) FROM payments WHERE invoice_id = i.id AND (received_at < ?2 OR (received_at = ?2 AND receipt_no <= ?3))),0)
          + COALESCE((SELECT SUM(amount_paise) FROM refunds WHERE invoice_id = i.id AND refunded_at <= ?2),0) AS bal,
        COALESCE((SELECT SUM(amount_paise) FROM payments WHERE invoice_id = i.id AND (received_at < ?2 OR (received_at = ?2 AND receipt_no < ?3))),0) AS prior
        FROM invoices i WHERE i.id = ?1`, p.invoice_id, p.received_at, p.receipt_no);
      balanceAfter = at?.bal ?? 0;
      invoice.previously_paid_paise = at?.prior ?? 0;
    }
    return json({ payment: { ...p, lines }, patient, invoice, items, balanceAfterPaise: balanceAfter });
  });

  // ─────────── Refunds & credit notes ───────────
  r.post("/api/refunds", "billing.refund", (c) => withIdempotency(c, "refund", async () => {
    const b = await readJson(c.req, z.object({ patientId: z.string().max(60), invoiceId: z.string().max(60).nullable(), amountPaise: paise().refine((v) => v > 0, "Amount must be more than zero"), method: methodEnum, reason: z.string().trim().min(3).max(300) }));
    const db = c.env.DB;
    let check: D1PreparedStatement;
    if (b.invoiceId) {
      const inv = await first<any>(db, `SELECT i.patient_id, ${PAID_SQL()} AS paid FROM invoices i WHERE id = ?`, b.invoiceId);
      if (!inv || inv.patient_id !== b.patientId) throw badRequest("Invoice does not belong to this patient");
      if (b.amountPaise > inv.paid) throw conflict("Refund exceeds the amount paid on this invoice", { paidPaise: inv.paid });
      check = guard(db, `(SELECT ${PAID_SQL("i")} FROM invoices i WHERE id = ?) >= ?`, [b.invoiceId, b.amountPaise]);
    } else {
      check = guard(db, `${ADVANCE_SQL} >= ?2`, [b.patientId, b.amountPaise]);
    }
    const id = newId("rfd");
    await runBatch(db, [
      check,
      bumpCounter(db, "refund"),
      db.prepare(`INSERT INTO refunds(id, refund_no, patient_id, invoice_id, amount_paise, method, reason, refunded_at, refunded_by, approved_by) VALUES (?, ${counterExpr("refund")}, ?,?,?,?,?,?,?,?)`)
        .bind(id, b.patientId, b.invoiceId, b.amountPaise, b.method, b.reason, nowIso(), c.user.id, c.user.id),
      auditStmt(c, "refund_issued", "refund", id, undefined, b),
    ], "The refund is more than the amount available to refund.");
    return json({ id }, 201);
  }));

  r.get("/api/refunds", "billing.view", async (c) => {
    const rows = await all(c.env.DB, `SELECT r.*, p.name AS patient_name, p.patient_no, i.invoice_no, u.full_name AS refunded_by_name FROM refunds r JOIN patients p ON p.id = r.patient_id LEFT JOIN invoices i ON i.id = r.invoice_id LEFT JOIN users u ON u.id = r.refunded_by ORDER BY r.refunded_at DESC LIMIT ? OFFSET ?`, qint(c.url, "limit", 50, 1, 200), qint(c.url, "offset", 0, 0, 1e6));
    return json({ refunds: rows });
  });

  r.post("/api/credit-notes", "billing.credit_note", (c) => withIdempotency(c, "credit_note", async () => {
    const b = await readJson(c.req, z.object({ invoiceId: z.string().max(60), amountPaise: paise().refine((v) => v > 0, "Amount must be more than zero"), reason: z.string().trim().min(3).max(300) }));
    const inv = await first<any>(c.env.DB, "SELECT i.*, COALESCE((SELECT SUM(amount_paise) FROM credit_notes WHERE invoice_id = i.id),0) AS credited FROM invoices i WHERE id = ?", b.invoiceId);
    if (!inv) throw notFound("Invoice");
    if (inv.status !== "final") throw conflict("Invoice is void");
    if (b.amountPaise > inv.total_paise - inv.credited) throw conflict("Credit exceeds the invoice value remaining");
    const id = newId("cn");
    await runBatch(c.env.DB, [
      guard(c.env.DB, "(SELECT total_paise - COALESCE((SELECT SUM(amount_paise) FROM credit_notes WHERE invoice_id = ?1),0) FROM invoices WHERE id = ?1) >= ?2", [b.invoiceId, b.amountPaise]),
      bumpCounter(c.env.DB, "credit_note"),
      c.env.DB.prepare(`INSERT INTO credit_notes(id, cn_no, invoice_id, patient_id, amount_paise, reason, created_by, approved_by, created_at) VALUES (?, ${counterExpr("credit_note")}, ?,?,?,?,?,?,?)`)
        .bind(id, b.invoiceId, inv.patient_id, b.amountPaise, b.reason, c.user.id, c.user.id, nowIso()),
      auditStmt(c, "invoice_adjusted_credit_note", "invoice", b.invoiceId, undefined, { creditNote: id, ...b }),
    ]);
    return json({ id }, 201);
  }));

  r.get("/api/credit-notes", "billing.view", async (c) => {
    return json({ creditNotes: await all(c.env.DB, "SELECT cn.*, p.name AS patient_name, p.patient_no, i.invoice_no FROM credit_notes cn JOIN patients p ON p.id = cn.patient_id JOIN invoices i ON i.id = cn.invoice_id ORDER BY cn.created_at DESC LIMIT 200") });
  });

  // ─────────── Outstanding dues ───────────
  r.get("/api/outstanding", "billing.view", async (c) => {
    const rows = await all<any>(c.env.DB, `SELECT i.id, i.invoice_no, i.invoice_date, i.total_paise, ${BALANCE_SQL()} AS balance_paise, p.id AS patient_id, p.name AS patient_name, p.patient_no, p.mobile, d.name AS doctor_name,
      CAST(julianday(?) - julianday(i.invoice_date) AS INTEGER) AS age_days
      FROM invoices i JOIN patients p ON p.id = i.patient_id LEFT JOIN doctors d ON d.id = i.doctor_id WHERE i.status = 'final' AND ${BALANCE_SQL()} > 0 ORDER BY i.invoice_date`, istToday());
    const buckets = { "0-30": 0, "31-60": 0, "61-90": 0, "90+": 0 };
    for (const r of rows) buckets[r.age_days <= 30 ? "0-30" : r.age_days <= 60 ? "31-60" : r.age_days <= 90 ? "61-90" : "90+"] += r.balance_paise;
    return json({ invoices: rows, totalPaise: rows.reduce((a, r) => a + r.balance_paise, 0), buckets });
  });

  // Patient billing summary (used on the billing screen after selecting a patient).
  r.get("/api/patients/:id/billing", "billing.view", async (c) => {
    const adv = await first<{ v: number }>(c.env.DB, `SELECT ${ADVANCE_SQL} AS v`, c.params.id);
    const open = await all(c.env.DB, `SELECT i.id, i.invoice_no, i.invoice_date, i.total_paise, ${BALANCE_SQL()} AS balance_paise FROM invoices i WHERE i.patient_id = ? AND i.status = 'final' AND ${BALANCE_SQL()} > 0 ORDER BY i.invoice_date`, c.params.id);
    const plans = await all(c.env.DB, `SELECT i.id, i.description, i.tooth, i.est_price_paise, i.catalogue_id, i.status, p.plan_no, p.doctor_id FROM treatment_plan_items i JOIN treatment_plans p ON p.id = i.plan_id WHERE p.patient_id = ? AND p.status NOT IN ('cancelled') AND i.status <> 'cancelled' ORDER BY p.created_at DESC LIMIT 30`, c.params.id);
    return json({ advanceBalancePaise: adv?.v ?? 0, openInvoices: open, planItems: plans });
  });

  // ─────────── Expenses ───────────
  r.get("/api/expenses", "expenses.view", async (c) => {
    const from = qp(c.url, "from"), to = qp(c.url, "to");
    const where = ["1=1"], binds: unknown[] = [];
    if (DATE_RE.test(from)) { where.push("expense_date >= ?"); binds.push(from); }
    if (DATE_RE.test(to)) { where.push("expense_date <= ?"); binds.push(to); }
    const rows = await all(c.env.DB, `SELECT e.*, u.full_name AS recorded_by_name FROM expenses e LEFT JOIN users u ON u.id = e.recorded_by WHERE ${where.join(" AND ")} ORDER BY expense_date DESC, created_at DESC LIMIT 300`, ...binds);
    return json({ expenses: rows });
  });
  r.post("/api/expenses", "expenses.write", (c) => withIdempotency(c, "expense", async () => {
    const b = await readJson(c.req, z.object({ expenseDate: z.string().regex(DATE_RE), category: z.enum(EXPENSE_CATEGORIES), description: z.string().trim().min(2).max(300), vendor: z.string().trim().max(150), amountPaise: paise().refine((v) => v > 0, "Amount must be more than zero"), method: methodEnum }));
    if (b.expenseDate > istToday()) throw badRequest("Expense date cannot be in the future");
    const id = newId("exp");
    await runBatch(c.env.DB, [
      bumpCounter(c.env.DB, "expense"),
      c.env.DB.prepare(`INSERT INTO expenses(id, expense_no, expense_date, category, description, vendor, amount_paise, method, recorded_by, created_at) VALUES (?, ${counterExpr("expense")}, ?,?,?,?,?,?,?,?)`)
        .bind(id, b.expenseDate, b.category, b.description, b.vendor, b.amountPaise, b.method, c.user.id, nowIso()),
      auditStmt(c, "expense_recorded", "expense", id, undefined, b),
    ]);
    return json({ id }, 201);
  }));
  r.post("/api/expenses/:id/void", "expenses.write", async (c) => {
    const b = await readJson(c.req, z.object({ reason: z.string().trim().min(3).max(300) }));
    const res = await c.env.DB.prepare("UPDATE expenses SET status = 'void', void_reason = ? WHERE id = ? AND status = 'active'").bind(b.reason, c.params.id).run();
    if (!res.meta.changes) throw notFound("Active expense");
    await auditStmt(c, "expense_voided", "expense", c.params.id, undefined, b).run();
    return json({ ok: true });
  });
  void forbidden;
}
