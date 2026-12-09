import { CASE_SECTION_LABELS, PAYMENT_METHOD_LABELS, TOOTH_CONDITION_META, toothName, type CaseSheetData, type ChartTeeth } from "../../../shared/domain";
import { amountInWords, formatINR } from "../../../shared/money";
import { all, audit, first, getSetting } from "../lib/db";
import { fileResponse, notFound, qp, type Ctx, type Router } from "../lib/http";
import { PdfDoc, type PaperSize } from "../lib/pdf";
import { BALANCE_SQL } from "./billing";
import { assertClinicalAccess } from "./clinical";

type Clinic = { name?: string; address?: string; phone?: string; email?: string; gstin?: string };
const header = (cl: Clinic) => ({ title: cl.name || "Dental Clinic", lines: [cl.address || "", [cl.phone && `Phone: ${cl.phone}`, cl.email].filter(Boolean).join("   "), cl.gstin ? `GSTIN: ${cl.gstin}` : ""].filter(Boolean) });
const fmtDate = (d?: string | null) => (d ? new Date(`${d.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "-");
const age = (p: any) => (p.age ?? p.age_years ?? (p.dob ? Math.floor((Date.now() - Date.parse(p.dob)) / 31557600000) : "-"));

export function addCaseSheet(doc: PdfDoc, cs: any, patient: any, chart: any, addenda: any[]) {
  const d: CaseSheetData = typeof cs.data === "string" ? JSON.parse(cs.data) : cs.data;
  doc.title(`Dental Case Sheet ${cs.status === "draft" ? "(DRAFT - not finalized)" : ""}`.trim(), 14);
  doc.heading("A. Patient Information");
  doc.kv([["Case sheet no.", cs.case_no], ["Date", fmtDate(cs.sheet_date)], ["Patient ID", patient.patient_no], ["Patient name", patient.name], ["Age / Gender", `${age(patient)} / ${patient.gender}`], ["Mobile", patient.mobile], ["Consulting doctor", cs.doctor_name || "-"], ["Status", cs.status === "final" ? `Finalized ${cs.finalized_at?.slice(0, 10) ?? ""}` : "Draft"]], 4);
  doc.heading(CASE_SECTION_LABELS.complaint);
  doc.kv([["Main complaint", d.complaint.main], ["Location", d.complaint.location], ["Duration", d.complaint.duration], ["Symptoms", d.complaint.symptoms]], 2);
  if (d.complaint.patientReport) doc.field("Patient-reported details", d.complaint.patientReport);
  doc.heading(CASE_SECTION_LABELS.medical);
  doc.kv([["Existing conditions", d.medical.conditions], ["Allergies", d.medical.allergies], ["Current medication", d.medical.medications], ["Previous surgery", d.medical.surgeries]], 2);
  if (d.medical.relevant) doc.field("Relevant medical history", d.medical.relevant);
  doc.heading(CASE_SECTION_LABELS.dental);
  doc.kv([["Previous procedures", d.dental.procedures], ["Previous extractions", d.dental.extractions], ["Previous root canals", d.dental.rootCanals], ["Dental appliances", d.dental.appliances]], 2);
  doc.heading(CASE_SECTION_LABELS.exam);
  doc.kv([["Extraoral findings", d.exam.extraoral], ["Intraoral findings", d.exam.intraoral], ["Gum condition", d.exam.gums], ["Tooth condition", d.exam.teeth]], 2);
  if (d.exam.observations) doc.field("Additional observations", d.exam.observations);
  doc.heading(CASE_SECTION_LABELS.chart);
  const teeth: ChartTeeth = chart ? (typeof chart.teeth === "string" ? JSON.parse(chart.teeth) : chart.teeth) : {};
  const findings = Object.entries(teeth).filter(([, t]) => t.condition !== "healthy" || t.diagnosis || t.planned || t.completed || t.notes).sort(([a], [b]) => Number(a) - Number(b));
  if (!chart) doc.paragraph("No dental chart recorded for this case sheet.");
  else {
    doc.paragraph(`Dentition: ${chart.dentition}. Chart ${chart.status === "approved" ? `approved ${String(chart.approved_at).slice(0, 10)}` : "NOT YET APPROVED"}. FDI notation; teeth not listed were recorded as healthy.`, 8.5);
    if (findings.length) doc.table(["Tooth", "Condition", "Surfaces", "Diagnosis", "Planned", "Completed", "Notes"],
      findings.map(([k, t]) => [`${k} ${toothName(Number(k))}`, TOOTH_CONDITION_META[t.condition].label, t.surfaces.join(""), t.diagnosis, t.planned, t.completed, t.notes]), [2.2, 1.3, 0.8, 1.6, 1.4, 1.4, 1.6], { size: 7.5 });
  }
  doc.heading(CASE_SECTION_LABELS.diagnosis); doc.paragraph(d.diagnosis);
  doc.heading(CASE_SECTION_LABELS.treatmentPlan); doc.paragraph(d.treatmentPlan);
  doc.heading(CASE_SECTION_LABELS.doctorNotes); doc.paragraph(d.doctorNotes);
  doc.heading(CASE_SECTION_LABELS.followUp); doc.kv([["Follow-up date", d.followUp.date ? fmtDate(d.followUp.date) : "-"], ["Instructions", d.followUp.instructions]], 2);
  if (addenda.length) {
    doc.heading("Addenda & Corrections");
    for (const a of addenda) doc.field(`${a.kind === "correction" ? "Correction" : "Addendum"} - ${String(a.created_at).slice(0, 16).replace("T", " ")} UTC - ${a.created_by_name ?? ""}${a.section ? ` - ${a.section}` : ""}`, `${a.text}${a.reason ? `\nReason: ${a.reason}` : ""}`);
  }
  if (cs.status === "final") doc.signature(cs.signature_line || cs.doctor_name || "", `Finalized electronically on ${String(cs.finalized_at).slice(0, 10)}`);
}

export function registerDocuments(r: Router) {
  const pdf = async (c: Ctx, docType: string, id: string, build: (clinic: Clinic) => Promise<{ doc: PdfDoc; name: string }>) => {
    const clinic = await getSetting<Clinic>(c.env, "clinic");
    const { doc, name } = await build(clinic);
    await audit(c, "document_generated", docType, id);
    return fileResponse(doc.build(), "application/pdf", `${name}.pdf`, qp(c.url, "inline") === "1");
  };

  r.get("/api/documents/case-sheet/:id.pdf", "clinical.view", (c) => pdf(c, "case_sheet", c.params.id, async (cl) => {
    const cs = await first<any>(c.env.DB, "SELECT cs.*, d.name AS doctor_name, d.signature_line FROM case_sheets cs LEFT JOIN doctors d ON d.id = cs.doctor_id WHERE cs.id = ?", c.params.id);
    if (!cs) throw notFound("Case sheet");
    await assertClinicalAccess(c, cs.patient_id);
    const patient = await first<any>(c.env.DB, "SELECT * FROM patients WHERE id = ?", cs.patient_id);
    const chart = cs.chart_id ? await first(c.env.DB, "SELECT * FROM dental_charts WHERE id = ?", cs.chart_id) : await first(c.env.DB, "SELECT * FROM dental_charts WHERE case_sheet_id = ? ORDER BY created_at DESC LIMIT 1", cs.id);
    const addenda = await all(c.env.DB, "SELECT a.*, u.full_name AS created_by_name FROM case_sheet_addenda a LEFT JOIN users u ON u.id = a.created_by WHERE case_sheet_id = ? ORDER BY created_at", cs.id);
    const doc = new PdfDoc("A4", header(cl));
    doc.footer = `${cs.case_no} - ${patient.name} (${patient.patient_no}) - Confidential`;
    addCaseSheet(doc, cs, patient, chart, addenda);
    return { doc, name: cs.case_no };
  }));

  r.get("/api/documents/prescription/:id.pdf", "clinical.view", (c) => pdf(c, "prescription", c.params.id, async (cl) => {
    const rx = await first<any>(c.env.DB, "SELECT x.*, d.name AS doctor_name, d.qualification, d.registration_no, d.signature_line FROM prescriptions x JOIN doctors d ON d.id = x.doctor_id WHERE x.id = ?", c.params.id);
    if (!rx) throw notFound("Prescription");
    await assertClinicalAccess(c, rx.patient_id);
    const p = await first<any>(c.env.DB, "SELECT * FROM patients WHERE id = ?", rx.patient_id);
    const paper = (qp(c.url, "paper") === "A4" ? "A4" : "A5") as PaperSize;
    const doc = new PdfDoc(paper, header(cl));
    doc.footer = `${rx.rx_no}${rx.status === "draft" ? " - DRAFT, NOT VALID" : rx.status === "void" ? " - VOID" : ""}`;
    doc.kv([["Doctor", `${rx.doctor_name}, ${rx.qualification}`], ["Reg. no.", rx.registration_no || "-"], ["Patient", `${p.name} (${p.patient_no})`], ["Age / Gender", `${age(p)} / ${p.gender}`], ["Date", fmtDate(rx.rx_date)], ["Rx no.", rx.rx_no]], 2);
    doc.title(rx.status === "draft" ? "Rx (DRAFT)" : rx.status === "void" ? "Rx (VOID)" : "Rx", 18);
    const items = JSON.parse(rx.items) as { medicine: string; dosage: string; frequency: string; duration: string; instructions: string }[];
    doc.table(["#", "Medicine", "Dosage", "Frequency", "Duration", "Instructions"], items.map((it, i) => [String(i + 1), it.medicine, it.dosage, it.frequency, it.duration, it.instructions]), [0.4, 2.4, 1.1, 1.3, 1, 2], { size: paper === "A5" ? 7.5 : 8.5 });
    if (rx.advice) doc.field("Advice", rx.advice);
    if (rx.status === "approved") doc.signature(rx.signature_line || rx.doctor_name, `Approved electronically ${String(rx.approved_at).slice(0, 10)}`);
    else doc.paragraph(rx.status === "void" ? `VOID: ${rx.void_reason}` : "Draft - must be approved by the prescribing doctor before use.", 9, true);
    return { doc, name: rx.rx_no };
  }));

  r.get("/api/documents/referral/:id.pdf", "clinical.view", (c) => pdf(c, "referral", c.params.id, async (cl) => {
    const x = await first<any>(c.env.DB, "SELECT x.*, d.name AS doctor_name, d.qualification, d.registration_no, d.signature_line FROM referrals x JOIN doctors d ON d.id = x.referring_doctor_id WHERE x.id = ?", c.params.id);
    if (!x) throw notFound("Referral");
    await assertClinicalAccess(c, x.patient_id);
    const p = await first<any>(c.env.DB, "SELECT * FROM patients WHERE id = ?", x.patient_id);
    const atts = await all<any>(c.env.DB, "SELECT title, kind FROM attachments WHERE entity_type = 'referral' AND entity_id = ?", x.id);
    const doc = new PdfDoc("A4", header(cl));
    doc.footer = `${x.ref_no} - Confidential medical communication`;
    doc.kv([["Referral no.", x.ref_no], ["Date", fmtDate(x.ref_date)]], 2);
    doc.paragraph(`To,\n${x.specialist_name}${x.specialty ? `\n${x.specialty}` : ""}${x.facility ? `\n${x.facility}` : ""}${x.specialist_contact ? `\n${x.specialist_contact}` : ""}`);
    doc.title(x.status === "draft" ? "Referral Letter (DRAFT)" : "Referral Letter", 14);
    doc.paragraph(`Dear Doctor,\n\nI am referring ${p.name} (Patient ID ${p.patient_no}, ${age(p)} years, ${p.gender}, mobile ${p.mobile}) for your expert opinion and management.`);
    doc.field("Reason for referral", x.reason);
    doc.field("Clinical findings", x.findings);
    doc.field("Additional instructions", x.instructions);
    if (atts.length) doc.field("Enclosures", atts.map((a) => `- ${a.title} (${a.kind})`).join("\n"));
    doc.paragraph("Thank you for seeing this patient. Kindly share your findings and recommendations.");
    if (x.status === "signed") doc.signature(x.signature_line || x.doctor_name, `${x.qualification}${x.registration_no ? ` - Reg. ${x.registration_no}` : ""} - signed ${String(x.signed_at).slice(0, 10)}`);
    return { doc, name: x.ref_no };
  }));

  r.get("/api/documents/invoice/:id.pdf", "billing.view", (c) => pdf(c, "invoice", c.params.id, async (cl) => {
    const inv = await first<any>(c.env.DB, `SELECT i.*, ${BALANCE_SQL()} AS balance, d.name AS doctor_name FROM invoices i LEFT JOIN doctors d ON d.id = i.doctor_id WHERE i.id = ?`, c.params.id);
    if (!inv) throw notFound("Invoice");
    const p = await first<any>(c.env.DB, "SELECT * FROM patients WHERE id = ?", inv.patient_id);
    const items = await all<any>(c.env.DB, "SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY sort", inv.id);
    const pays = await all<any>(c.env.DB, "SELECT p.receipt_no, p.received_at, l.method, l.amount_paise FROM payments p JOIN payment_lines l ON l.payment_id = p.id WHERE p.invoice_id = ? ORDER BY p.received_at", inv.id);
    const cns = await all<any>(c.env.DB, "SELECT cn_no, amount_paise, reason FROM credit_notes WHERE invoice_id = ?", inv.id);
    const refunds = await all<any>(c.env.DB, "SELECT refund_no, amount_paise FROM refunds WHERE invoice_id = ?", inv.id);
    const doc = new PdfDoc("A4", header(cl));
    doc.footer = `${inv.invoice_no}${inv.status === "void" ? " - VOID" : ""}`;
    doc.title(inv.status === "void" ? "TAX INVOICE (VOID)" : cl.gstin ? "Tax Invoice" : "Invoice", 15);
    doc.kv([["Invoice no.", inv.invoice_no], ["Date", fmtDate(inv.invoice_date)], ["Patient", p.name], ["Patient ID", p.patient_no], ["Mobile", p.mobile], ["Doctor", inv.doctor_name || "-"]], 3);
    doc.table(["#", "Treatment", "Tooth", "Qty", "Rate", "Amount"], items.map((it, i) => [String(i + 1), it.description, it.tooth, String(it.qty), formatINR(it.unit_price_paise), formatINR(it.line_total_paise)]), [0.4, 3.2, 0.8, 0.5, 1.2, 1.2], { align: ["l", "l", "l", "r", "r", "r"] });
    const paid = pays.reduce((a, x) => a + x.amount_paise, 0) - refunds.reduce((a, x) => a + x.amount_paise, 0);
    doc.totals([
      ["Subtotal", formatINR(inv.subtotal_paise)],
      ...(inv.discount_paise ? [[`Discount${inv.discount_reason ? ` (${inv.discount_reason})` : ""}`, `- ${formatINR(inv.discount_paise)}`] as [string, string]] : []),
      ...(inv.tax_paise ? [["Tax", formatINR(inv.tax_paise)] as [string, string]] : []),
      ["Total", formatINR(inv.total_paise), true],
      ...cns.map((x) => [`Credit note ${x.cn_no}`, `- ${formatINR(x.amount_paise)}`] as [string, string]),
      ["Paid", formatINR(paid)],
      ["Balance due", formatINR(inv.balance), true],
    ]);
    doc.paragraph(`Amount in words: ${amountInWords(inv.total_paise)}`, 8.5);
    if (pays.length) doc.table(["Receipt", "Date", "Method", "Amount"], pays.map((x) => [x.receipt_no, String(x.received_at).slice(0, 10), PAYMENT_METHOD_LABELS[x.method as keyof typeof PAYMENT_METHOD_LABELS], formatINR(x.amount_paise)]), [1.2, 1.2, 1.5, 1.2], { align: ["l", "l", "l", "r"] });
    doc.signature("Authorised signatory", cl.name || "");
    return { doc, name: inv.invoice_no };
  }));

  r.get("/api/documents/estimate/:id.pdf", "clinical.view", (c) => pdf(c, "estimate", c.params.id, async (cl) => {
    const plan = await first<any>(c.env.DB, "SELECT x.*, d.name AS doctor_name, d.signature_line FROM treatment_plans x JOIN doctors d ON d.id = x.doctor_id WHERE x.id = ?", c.params.id);
    if (!plan) throw notFound("Treatment plan");
    await assertClinicalAccess(c, plan.patient_id);
    const p = await first<any>(c.env.DB, "SELECT * FROM patients WHERE id = ?", plan.patient_id);
    const items = await all<any>(c.env.DB, "SELECT * FROM treatment_plan_items WHERE plan_id = ? AND status <> 'cancelled' ORDER BY sort", plan.id);
    const doc = new PdfDoc("A4", header(cl));
    doc.footer = `${plan.plan_no} - Estimate valid for 30 days`;
    doc.title("Treatment Estimate", 15);
    doc.kv([["Plan no.", plan.plan_no], ["Date", fmtDate(plan.created_at)], ["Patient", `${p.name} (${p.patient_no})`], ["Doctor", plan.doctor_name], ["Plan", plan.title], ["Status", plan.status]], 3);
    doc.table(["#", "Treatment", "Tooth", "Sessions", "Estimate"], items.map((it, i) => [String(i + 1), it.description, it.tooth, String(it.sessions_planned), formatINR(it.est_price_paise)]), [0.4, 3.4, 0.8, 0.8, 1.2], { align: ["l", "l", "l", "r", "r"] });
    doc.totals([["Estimated total", formatINR(items.reduce((a, x) => a + x.est_price_paise, 0)), true]]);
    if (plan.notes) doc.field("Notes", plan.notes);
    doc.paragraph("This is an estimate. Final charges may change if the clinical situation changes during treatment; the doctor will discuss any change with you first.", 8.5);
    doc.signature(plan.signature_line || plan.doctor_name, "Treating dentist");
    doc.spacer(10);
    doc.signature("Patient / guardian signature", "I have understood the proposed treatment and estimate");
    return { doc, name: `${plan.plan_no}_estimate` };
  }));

  r.get("/api/documents/patient-summary/:id.pdf", "clinical.view", (c) => pdf(c, "patient_summary", c.params.id, async (cl) => {
    await assertClinicalAccess(c, c.params.id);
    const p = await first<any>(c.env.DB, "SELECT * FROM patients WHERE id = ?", c.params.id);
    if (!p) throw notFound("Patient");
    const mh = await first<any>(c.env.DB, "SELECT * FROM medical_histories WHERE patient_id = ? ORDER BY recorded_at DESC LIMIT 1", p.id);
    const cons = await all<any>(c.env.DB, "SELECT x.consult_date, x.diagnosis, x.recommendations, d.name AS doctor FROM consultations x LEFT JOIN doctors d ON d.id = x.doctor_id WHERE patient_id = ? ORDER BY consult_date DESC LIMIT 15", p.id);
    const sess = await all<any>(c.env.DB, "SELECT session_date, procedure_done, tooth, progress FROM treatment_sessions WHERE patient_id = ? ORDER BY session_date DESC LIMIT 25", p.id);
    const doc = new PdfDoc("A4", header(cl));
    doc.footer = `Patient summary - ${p.patient_no} - Confidential`;
    doc.title("Patient Summary", 15);
    doc.kv([["Patient ID", p.patient_no], ["Name", p.name], ["Age / Gender", `${age(p)} / ${p.gender}`], ["Mobile", p.mobile], ["Blood group", p.blood_group || "-"], ["Registered", fmtDate(p.registered_at)]], 3);
    doc.heading("Medical alerts");
    doc.kv([["Conditions", mh ? JSON.parse(mh.conditions).join(", ") : "-"], ["Allergies", mh?.allergies || "-"], ["Medication", mh?.medications || "-"]], 3);
    doc.heading("Consultations");
    if (cons.length) doc.table(["Date", "Doctor", "Diagnosis", "Recommendations"], cons.map((x) => [x.consult_date, x.doctor ?? "", x.diagnosis, x.recommendations]), [1, 1.4, 2.5, 2.5]); else doc.paragraph("None recorded.");
    doc.heading("Treatment history");
    if (sess.length) doc.table(["Date", "Procedure", "Tooth", "Progress"], sess.map((x) => [x.session_date, x.procedure_done, x.tooth, x.progress.replace("_", " ")]), [1, 3.5, 0.8, 1.2]); else doc.paragraph("None recorded.");
    return { doc, name: `${p.patient_no}_summary` };
  }));
}
