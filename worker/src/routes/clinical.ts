import { z } from "zod";
import { ALL_PERMANENT, ALL_PRIMARY, sanitizeCaseSheet, sanitizeChartTeeth, type ChartTeeth } from "../../../shared/domain";
import { newId } from "../lib/crypto";
import { all, auditStmt, bumpCounter, counterExpr, DATE_RE, first, guard, istToday, likeEscape, nowIso, runBatch } from "../lib/db";
import { badRequest, conflict, forbidden, json, notFound, qint, qp, readJson, type Ctx, type Router } from "../lib/http";
import { getPatientOr404 } from "./patients";

const t = (max = 2000) => z.string().trim().max(max);
const date = z.string().regex(DATE_RE, "Use YYYY-MM-DD");
const optDate = z.union([z.literal(""), date]).nullable().optional();

/** Approvals and signatures must come from a user linked to a doctor profile. */
export function requireDoctorSigner(c: Ctx): string {
  if (!c.user.doctorId || !["dentist", "admin"].includes(c.user.role)) throw forbidden("Only a dentist with a doctor profile can approve or sign clinical records");
  return c.user.doctorId;
}

/** Dental assistants may only open records of patients with an appointment or open visit within ±1 day. */
export async function assertClinicalAccess(c: Ctx, patientId: string) {
  if (c.user.role !== "assistant") return;
  const today = istToday();
  const ok = await first(c.env.DB,
    `SELECT 1 FROM appointments WHERE patient_id = ?1 AND date BETWEEN date(?2,'-1 day') AND date(?2,'+1 day') AND status NOT IN ('cancelled','no_show')
     UNION SELECT 1 FROM visits WHERE patient_id = ?1 AND (status = 'open' OR visit_date >= date(?2,'-1 day')) LIMIT 1`, patientId, today);
  if (!ok) throw forbidden("Dental assistants can only open records of patients scheduled for today");
}

async function patientFor(c: Ctx, patientId: string) {
  const p = await getPatientOr404(c, patientId);
  await assertClinicalAccess(c, patientId);
  return p;
}

async function doctorExists(c: Ctx, id: string) {
  if (!(await first(c.env.DB, "SELECT 1 FROM doctors WHERE id = ?", id))) throw badRequest("Doctor not found");
}

/** Generic newest-first list with patient join for the clinical index pages. */
function listRoute(r: Router, path: string, table: string, dateCol: string, extraCols = "") {
  r.get(path, "clinical.view", async (c) => {
    const q = qp(c.url, "q"), status = qp(c.url, "status"), patient = qp(c.url, "patientId"), doctor = qp(c.url, "doctorId");
    const where: string[] = [], binds: unknown[] = [];
    if (q) { where.push("(p.name_norm LIKE ? ESCAPE '\\' OR p.patient_no LIKE ? ESCAPE '\\' OR p.mobile LIKE ? ESCAPE '\\')"); const l = `%${likeEscape(q.toLowerCase())}%`; binds.push(l, `%${likeEscape(q.toUpperCase())}%`, `%${likeEscape(q)}%`); }
    if (status) { where.push("x.status = ?"); binds.push(status); }
    if (patient) { where.push("x.patient_id = ?"); binds.push(patient); }
    if (doctor && table !== "dental_charts") { where.push(`x.${table === "referrals" ? "referring_doctor_id" : "doctor_id"} = ?`); binds.push(doctor); }
    if (c.user.role === "assistant") { where.push(`x.patient_id IN (SELECT patient_id FROM appointments WHERE date BETWEEN date(?,'-1 day') AND date(?,'+1 day') AND patient_id IS NOT NULL)`); binds.push(istToday(), istToday()); }
    const limit = qint(c.url, "limit", 30, 1, 100), offset = qint(c.url, "offset", 0, 0, 1_000_000);
    const docCol = table === "referrals" ? "referring_doctor_id" : "doctor_id";
    const docJoin = table === "dental_charts" ? "" : `LEFT JOIN doctors d ON d.id = x.${docCol}`;
    const rows = await all(c.env.DB,
      `SELECT x.*, p.name AS patient_name, p.patient_no${docJoin ? ", d.name AS doctor_name" : ""}${extraCols} FROM ${table} x JOIN patients p ON p.id = x.patient_id ${docJoin}
       ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY x.${dateCol} DESC, x.created_at DESC LIMIT ? OFFSET ?`, ...binds, limit, offset);
    const total = await first<{ n: number }>(c.env.DB, `SELECT COUNT(*) n FROM ${table} x JOIN patients p ON p.id = x.patient_id ${where.length ? "WHERE " + where.join(" AND ") : ""}`, ...binds);
    return json({ items: rows, total: total?.n ?? 0 });
  });
}

export function registerClinical(r: Router) {
  // ─────────── Visits ───────────
  r.get("/api/patients/:id/visits", "patients.view", async (c) => {
    await getPatientOr404(c, c.params.id);
    return json({ visits: await all(c.env.DB, "SELECT v.*, d.name AS doctor_name FROM visits v LEFT JOIN doctors d ON d.id = v.doctor_id WHERE patient_id = ? ORDER BY visit_date DESC, created_at DESC", c.params.id) });
  });
  r.post("/api/patients/:id/visits", "patients.write", async (c) => {
    const b = await readJson(c.req, z.object({ doctorId: z.string().max(60).nullable(), purpose: t(300), appointmentId: z.string().max(60).nullable().optional() }));
    await getPatientOr404(c, c.params.id);
    if (b.doctorId) await doctorExists(c, b.doctorId);
    const id = newId("vis");
    const res = await runBatch(c.env.DB, [
      bumpCounter(c.env.DB, "visit"),
      c.env.DB.prepare(`INSERT INTO visits(id, visit_no, patient_id, doctor_id, appointment_id, visit_date, purpose, created_by, created_at) VALUES (?, ${counterExpr("visit")}, ?,?,?,?,?,?,?) RETURNING visit_no`)
        .bind(id, c.params.id, b.doctorId, b.appointmentId ?? null, istToday(), b.purpose, c.user.id, nowIso()),
      auditStmt(c, "visit_created", "visit", id, undefined, b),
    ]);
    return json({ id, visitNo: (res[1].results?.[0] as any)?.visit_no }, 201);
  });
  r.post("/api/visits/:id/close", "patients.write", async (c) => {
    const res = await c.env.DB.prepare("UPDATE visits SET status = 'closed' WHERE id = ? AND status = 'open'").bind(c.params.id).run();
    if (!res.meta.changes) throw notFound("Open visit");
    await auditStmt(c, "visit_closed", "visit", c.params.id).run();
    return json({ ok: true });
  });

  // ─────────── Case sheets ───────────
  listRoute(r, "/api/case-sheets", "case_sheets", "sheet_date");
  r.post("/api/case-sheets", "clinical.write", async (c) => {
    const b = await readJson(c.req, z.object({ patientId: z.string().max(60), doctorId: z.string().max(60), visitId: z.string().max(60).nullable().optional(), sheetDate: date.optional(), data: z.unknown().optional() }));
    await patientFor(c, b.patientId);
    await doctorExists(c, b.doctorId);
    const data = sanitizeCaseSheet(b.data ?? {});
    // Pre-fill medical/dental history from the latest recorded versions when not provided.
    if (!b.data) {
      const mh = await first<any>(c.env.DB, "SELECT * FROM medical_histories WHERE patient_id = ? ORDER BY recorded_at DESC LIMIT 1", b.patientId);
      const dh = await first<any>(c.env.DB, "SELECT * FROM dental_histories WHERE patient_id = ? ORDER BY recorded_at DESC LIMIT 1", b.patientId);
      if (mh) Object.assign(data.medical, { conditions: JSON.parse(mh.conditions || "[]").join(", "), allergies: mh.allergies, medications: mh.medications, surgeries: mh.surgeries, relevant: mh.notes });
      if (dh) Object.assign(data.dental, { procedures: dh.previous_procedures, extractions: dh.extractions, rootCanals: dh.root_canals, appliances: dh.appliances });
    }
    const id = newId("cs");
    const now = nowIso();
    const res = await runBatch(c.env.DB, [
      bumpCounter(c.env.DB, "case_sheet"),
      c.env.DB.prepare(`INSERT INTO case_sheets(id, case_no, patient_id, visit_id, doctor_id, sheet_date, data, created_by, created_at, updated_by, updated_at) VALUES (?, ${counterExpr("case_sheet")}, ?,?,?,?,?,?,?,?,?) RETURNING case_no`)
        .bind(id, b.patientId, b.visitId ?? null, b.doctorId, b.sheetDate ?? istToday(), JSON.stringify(data), c.user.id, now, c.user.id, now),
      auditStmt(c, "case_sheet_created", "case_sheet", id, undefined, { patientId: b.patientId }),
    ]);
    return json({ id, caseNo: (res[1].results?.[0] as any)?.case_no }, 201);
  });
  r.get("/api/case-sheets/:id", "clinical.view", async (c) => {
    const cs = await first<any>(c.env.DB, `SELECT cs.*, d.name AS doctor_name, d.qualification AS doctor_qualification, d.signature_line, uf.full_name AS finalized_by_name, uc.full_name AS created_by_name
      FROM case_sheets cs LEFT JOIN doctors d ON d.id = cs.doctor_id LEFT JOIN users uf ON uf.id = cs.finalized_by LEFT JOIN users uc ON uc.id = cs.created_by WHERE cs.id = ?`, c.params.id);
    if (!cs) throw notFound("Case sheet");
    const patient = await patientFor(c, cs.patient_id);
    const addenda = await all(c.env.DB, "SELECT a.*, u.full_name AS created_by_name FROM case_sheet_addenda a LEFT JOIN users u ON u.id = a.created_by WHERE case_sheet_id = ? ORDER BY created_at", c.params.id);
    const chart = cs.chart_id ? await first<any>(c.env.DB, "SELECT * FROM dental_charts WHERE id = ?", cs.chart_id) : await first<any>(c.env.DB, "SELECT * FROM dental_charts WHERE case_sheet_id = ? ORDER BY created_at DESC LIMIT 1", c.params.id);
    return json({ caseSheet: { ...cs, data: JSON.parse(cs.data) }, patient, addenda, chart: chart ? { ...chart, teeth: JSON.parse(chart.teeth) } : null });
  });
  r.put("/api/case-sheets/:id", "clinical.write", async (c) => {
    const b = await readJson(c.req, z.object({ data: z.unknown(), doctorId: z.string().max(60), revision: z.number().int(), sheetDate: date }));
    const cs = await first<any>(c.env.DB, "SELECT * FROM case_sheets WHERE id = ?", c.params.id);
    if (!cs) throw notFound("Case sheet");
    await patientFor(c, cs.patient_id);
    if (cs.status === "final") throw conflict("This case sheet is finalized. Add an addendum or correction instead.");
    if (cs.revision !== b.revision) throw conflict("Someone else saved this case sheet after you opened it. Reload to see their changes.");
    await doctorExists(c, b.doctorId);
    const data = sanitizeCaseSheet(b.data);
    await runBatch(c.env.DB, [
      c.env.DB.prepare("UPDATE case_sheets SET data = ?, doctor_id = ?, sheet_date = ?, revision = revision + 1, updated_by = ?, updated_at = ? WHERE id = ? AND revision = ? AND status = 'draft'")
        .bind(JSON.stringify(data), b.doctorId, b.sheetDate, c.user.id, nowIso(), c.params.id, b.revision),
      guard(c.env.DB, "changes() = 1"),
      auditStmt(c, "case_sheet_draft_saved", "case_sheet", c.params.id, JSON.parse(cs.data), data),
    ], "Someone else saved this case sheet after you opened it. Reload to see their changes.");
    return json({ ok: true, revision: b.revision + 1 });
  });
  r.post("/api/case-sheets/:id/finalize", "clinical.approve", async (c) => {
    const signer = requireDoctorSigner(c);
    const b = await readJson(c.req, z.object({ revision: z.number().int(), confirm: z.literal(true) }));
    const cs = await first<any>(c.env.DB, "SELECT * FROM case_sheets WHERE id = ?", c.params.id);
    if (!cs) throw notFound("Case sheet");
    if (cs.status === "final") throw conflict("Already finalized");
    if (cs.revision !== b.revision) throw conflict("The case sheet changed. Reload before finalizing.");
    const data = JSON.parse(cs.data);
    if (!data.complaint?.main?.trim()) throw badRequest("Enter the chief complaint before finalizing");
    if (!data.diagnosis?.trim()) throw badRequest("Enter the diagnosis before finalizing");
    const chart = await first<any>(c.env.DB, "SELECT id, status FROM dental_charts WHERE case_sheet_id = ? ORDER BY created_at DESC LIMIT 1", c.params.id);
    if (chart && chart.status !== "approved") throw badRequest("Approve the dental chart before finalizing the case sheet");
    await runBatch(c.env.DB, [
      c.env.DB.prepare("UPDATE case_sheets SET status = 'final', finalized_by = ?, finalized_at = ?, chart_id = ?, doctor_id = ?, updated_at = ? WHERE id = ? AND status = 'draft' AND revision = ?")
        .bind(c.user.id, nowIso(), chart?.id ?? null, signer, nowIso(), c.params.id, b.revision),
      guard(c.env.DB, "changes() = 1"),
      auditStmt(c, "case_sheet_finalized", "case_sheet", c.params.id, undefined, { signerDoctor: signer }),
    ]);
    return json({ ok: true });
  });
  r.post("/api/case-sheets/:id/addenda", "clinical.write", async (c) => {
    const b = await readJson(c.req, z.object({ kind: z.enum(["addendum", "correction"]), section: t(60), text: t(5000).min(3, "Enter the addendum text"), reason: t(500) }));
    if (b.kind === "correction" && b.reason.length < 3) throw badRequest("A correction needs a reason");
    const cs = await first<any>(c.env.DB, "SELECT patient_id, status FROM case_sheets WHERE id = ?", c.params.id);
    if (!cs) throw notFound("Case sheet");
    if (cs.status !== "final") throw badRequest("Edit the draft directly; addenda are for finalized case sheets");
    await patientFor(c, cs.patient_id);
    if (b.kind === "correction") requireDoctorSigner(c);
    const id = newId("add");
    await runBatch(c.env.DB, [
      c.env.DB.prepare("INSERT INTO case_sheet_addenda(id, case_sheet_id, kind, section, text, reason, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)").bind(id, c.params.id, b.kind, b.section, b.text, b.reason, c.user.id, nowIso()),
      auditStmt(c, `case_sheet_${b.kind}`, "case_sheet", c.params.id, undefined, b),
    ]);
    return json({ id }, 201);
  });
  r.del("/api/case-sheets/:id", "clinical.write", async (c) => {
    // Only empty drafts created by mistake may be discarded; finalized sheets are protected by a trigger.
    const cs = await first<any>(c.env.DB, "SELECT * FROM case_sheets WHERE id = ?", c.params.id);
    if (!cs) throw notFound("Case sheet");
    if (cs.status !== "draft") throw conflict("Finalized case sheets cannot be deleted");
    if (await first(c.env.DB, "SELECT 1 FROM dental_charts WHERE case_sheet_id = ?", c.params.id)) throw conflict("This draft has a dental chart. Keep it, or ask an administrator.");
    await runBatch(c.env.DB, [
      c.env.DB.prepare("DELETE FROM case_sheets WHERE id = ? AND status = 'draft'").bind(c.params.id),
      auditStmt(c, "case_sheet_draft_discarded", "case_sheet", c.params.id, { ...cs, data: JSON.parse(cs.data) }),
    ]);
    return json({ ok: true });
  });

  // ─────────── Dental charts (odontogram) ───────────
  listRoute(r, "/api/dental-charts", "dental_charts", "created_at");
  r.post("/api/dental-charts", "clinical.write", async (c) => {
    const b = await readJson(c.req, z.object({ patientId: z.string().max(60), caseSheetId: z.string().max(60).nullable().optional(), visitId: z.string().max(60).nullable().optional(), dentition: z.enum(["permanent", "primary", "mixed"]), copyFromLatest: z.boolean().default(true) }));
    await patientFor(c, b.patientId);
    if (b.caseSheetId) {
      const cs = await first<any>(c.env.DB, "SELECT patient_id, status FROM case_sheets WHERE id = ?", b.caseSheetId);
      if (!cs || cs.patient_id !== b.patientId) throw badRequest("Case sheet does not belong to this patient");
      if (cs.status === "final") throw conflict("The case sheet is finalized");
      const draft = await first<{ id: string }>(c.env.DB, "SELECT id FROM dental_charts WHERE case_sheet_id = ? AND status = 'draft'", b.caseSheetId);
      if (draft) return json({ id: draft.id, existing: true });
    }
    let teeth: ChartTeeth = {};
    if (b.copyFromLatest) {
      const prev = await first<{ teeth: string }>(c.env.DB, "SELECT teeth FROM dental_charts WHERE patient_id = ? AND status = 'approved' ORDER BY approved_at DESC LIMIT 1", b.patientId);
      if (prev) {
        const allowed = new Set((b.dentition === "permanent" ? ALL_PERMANENT : b.dentition === "primary" ? ALL_PRIMARY : [...ALL_PERMANENT, ...ALL_PRIMARY]).map(String));
        // Carry forward standing conditions only; per-visit diagnosis/plan notes start fresh.
        for (const [k, v] of Object.entries(JSON.parse(prev.teeth) as ChartTeeth)) if (allowed.has(k)) teeth[k] = { ...v, diagnosis: "", planned: "", notes: "" };
      }
    }
    const id = newId("ch");
    await runBatch(c.env.DB, [
      c.env.DB.prepare("INSERT INTO dental_charts(id, patient_id, visit_id, case_sheet_id, dentition, teeth, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
        .bind(id, b.patientId, b.visitId ?? null, b.caseSheetId ?? null, b.dentition, JSON.stringify(teeth), c.user.id, nowIso(), nowIso()),
      auditStmt(c, "dental_chart_created", "dental_chart", id, undefined, { patientId: b.patientId, caseSheetId: b.caseSheetId }),
    ]);
    return json({ id }, 201);
  });
  r.get("/api/dental-charts/:id", "clinical.view", async (c) => {
    const ch = await first<any>(c.env.DB, "SELECT ch.*, u.full_name AS approved_by_name FROM dental_charts ch LEFT JOIN users u ON u.id = ch.approved_by WHERE ch.id = ?", c.params.id);
    if (!ch) throw notFound("Dental chart");
    const patient = await patientFor(c, ch.patient_id);
    return json({ chart: { ...ch, teeth: JSON.parse(ch.teeth) }, patient });
  });
  r.put("/api/dental-charts/:id", "clinical.write", async (c) => {
    const b = await readJson(c.req, z.object({ teeth: z.unknown(), dentition: z.enum(["permanent", "primary", "mixed"]), updatedAt: z.string() }));
    const ch = await first<any>(c.env.DB, "SELECT * FROM dental_charts WHERE id = ?", c.params.id);
    if (!ch) throw notFound("Dental chart");
    await patientFor(c, ch.patient_id);
    if (ch.status === "approved") throw conflict("This chart is approved and locked. Start a new chart for changes.");
    let teeth: ChartTeeth;
    try { teeth = sanitizeChartTeeth(b.teeth); } catch (e) { throw badRequest((e as Error).message); }
    const now = nowIso();
    await runBatch(c.env.DB, [
      c.env.DB.prepare("UPDATE dental_charts SET teeth = ?, dentition = ?, updated_at = ? WHERE id = ? AND status = 'draft' AND updated_at = ?").bind(JSON.stringify(teeth), b.dentition, now, c.params.id, b.updatedAt),
      guard(c.env.DB, "changes() = 1"),
      auditStmt(c, "dental_chart_saved", "dental_chart", c.params.id, JSON.parse(ch.teeth), teeth),
    ], "The chart was changed by someone else. Reload to continue.");
    return json({ ok: true, updatedAt: now });
  });
  r.post("/api/dental-charts/:id/approve", "clinical.approve", async (c) => {
    requireDoctorSigner(c);
    const b = await readJson(c.req, z.object({ updatedAt: z.string(), confirm: z.literal(true) }));
    const ch = await first<any>(c.env.DB, "SELECT * FROM dental_charts WHERE id = ?", c.params.id);
    if (!ch) throw notFound("Dental chart");
    if (ch.status === "approved") throw conflict("Already approved");
    await runBatch(c.env.DB, [
      c.env.DB.prepare("UPDATE dental_charts SET status = 'approved', approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ? AND status = 'draft' AND updated_at = ?").bind(c.user.id, nowIso(), nowIso(), c.params.id, b.updatedAt),
      guard(c.env.DB, "changes() = 1"),
      auditStmt(c, "dental_chart_approved", "dental_chart", c.params.id, undefined, JSON.parse(ch.teeth)),
    ], "The chart changed after you opened it. Review the latest version before approving.");
    return json({ ok: true });
  });

  // ─────────── Consultations ───────────
  listRoute(r, "/api/consultations", "consultations", "consult_date");
  const consultSchema = z.object({ doctorId: z.string().max(60), visitId: z.string().max(60).nullable().optional(), consultDate: date, complaint: t(), findings: t(4000), diagnosis: t(), recommendations: t(), notes: t(4000), followUpDate: optDate });
  r.post("/api/consultations", "clinical.write", async (c) => {
    const b = await readJson(c.req, consultSchema.extend({ patientId: z.string().max(60) }));
    await patientFor(c, b.patientId);
    await doctorExists(c, b.doctorId);
    const id = newId("con");
    await runBatch(c.env.DB, [
      c.env.DB.prepare("INSERT INTO consultations(id, patient_id, visit_id, doctor_id, consult_date, complaint, findings, diagnosis, recommendations, notes, follow_up_date, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .bind(id, b.patientId, b.visitId ?? null, b.doctorId, b.consultDate, b.complaint, b.findings, b.diagnosis, b.recommendations, b.notes, b.followUpDate || null, c.user.id, nowIso(), nowIso()),
      auditStmt(c, "consultation_created", "consultation", id, undefined, b),
    ]);
    return json({ id }, 201);
  });
  r.get("/api/consultations/:id", "clinical.view", async (c) => {
    const x = await first<any>(c.env.DB, "SELECT x.*, d.name AS doctor_name FROM consultations x LEFT JOIN doctors d ON d.id = x.doctor_id WHERE x.id = ?", c.params.id);
    if (!x) throw notFound("Consultation");
    return json({ consultation: x, patient: await patientFor(c, x.patient_id) });
  });
  r.put("/api/consultations/:id", "clinical.write", async (c) => {
    const b = await readJson(c.req, consultSchema.extend({ complete: z.boolean().default(false) }));
    const x = await first<any>(c.env.DB, "SELECT * FROM consultations WHERE id = ?", c.params.id);
    if (!x) throw notFound("Consultation");
    await patientFor(c, x.patient_id);
    if (x.status === "completed") throw conflict("Completed consultations are locked");
    if (b.complete) requireDoctorSigner(c);
    await runBatch(c.env.DB, [
      c.env.DB.prepare("UPDATE consultations SET doctor_id=?, consult_date=?, complaint=?, findings=?, diagnosis=?, recommendations=?, notes=?, follow_up_date=?, status=?, updated_at=? WHERE id=? AND status='open'")
        .bind(b.doctorId, b.consultDate, b.complaint, b.findings, b.diagnosis, b.recommendations, b.notes, b.followUpDate || null, b.complete ? "completed" : "open", nowIso(), c.params.id),
      auditStmt(c, b.complete ? "consultation_completed" : "consultation_updated", "consultation", c.params.id, x, b),
    ]);
    return json({ ok: true });
  });

  // ─────────── Treatment plans & sessions ───────────
  listRoute(r, "/api/treatment-plans", "treatment_plans", "created_at", ", (SELECT COALESCE(SUM(est_price_paise),0) FROM treatment_plan_items i WHERE i.plan_id = x.id AND i.status <> 'cancelled') AS estimate_paise");
  const itemSchema = z.object({ catalogueId: z.string().max(60).nullable(), tooth: t(40), description: t(300).min(2), estPricePaise: z.number().int().min(0).max(100_000_000), sessionsPlanned: z.number().int().min(1).max(50) });
  r.post("/api/treatment-plans", "clinical.write", async (c) => {
    const b = await readJson(c.req, z.object({ patientId: z.string().max(60), doctorId: z.string().max(60), caseSheetId: z.string().max(60).nullable().optional(), title: t(200).min(2), notes: t(), items: z.array(itemSchema).min(1).max(40) }));
    await patientFor(c, b.patientId);
    await doctorExists(c, b.doctorId);
    const id = newId("tp");
    const now = nowIso();
    const res = await runBatch(c.env.DB, [
      bumpCounter(c.env.DB, "plan"),
      c.env.DB.prepare(`INSERT INTO treatment_plans(id, plan_no, patient_id, doctor_id, case_sheet_id, title, notes, created_by, created_at, updated_at) VALUES (?, ${counterExpr("plan")}, ?,?,?,?,?,?,?,?) RETURNING plan_no`)
        .bind(id, b.patientId, b.doctorId, b.caseSheetId ?? null, b.title, b.notes, c.user.id, now, now),
      ...b.items.map((it, i) => c.env.DB.prepare("INSERT INTO treatment_plan_items(id, plan_id, catalogue_id, tooth, description, est_price_paise, sessions_planned, sort) VALUES (?,?,?,?,?,?,?,?)")
        .bind(newId("tpi"), id, it.catalogueId, it.tooth, it.description, it.estPricePaise, it.sessionsPlanned, i)),
      auditStmt(c, "treatment_plan_created", "treatment_plan", id, undefined, b),
    ]);
    return json({ id, planNo: (res[1].results?.[0] as any)?.plan_no }, 201);
  });
  r.get("/api/treatment-plans/:id", "clinical.view", async (c) => {
    const plan = await first<any>(c.env.DB, "SELECT x.*, d.name AS doctor_name, d.signature_line FROM treatment_plans x LEFT JOIN doctors d ON d.id = x.doctor_id WHERE x.id = ?", c.params.id);
    if (!plan) throw notFound("Treatment plan");
    const patient = await patientFor(c, plan.patient_id);
    const items = await all(c.env.DB, "SELECT i.*, (SELECT COUNT(*) FROM treatment_sessions s WHERE s.plan_item_id = i.id) AS sessions_done FROM treatment_plan_items i WHERE plan_id = ? ORDER BY sort", c.params.id);
    const sessions = await all(c.env.DB, "SELECT s.*, d.name AS doctor_name FROM treatment_sessions s LEFT JOIN doctors d ON d.id = s.doctor_id WHERE s.plan_item_id IN (SELECT id FROM treatment_plan_items WHERE plan_id = ?) ORDER BY session_date DESC, created_at DESC", c.params.id);
    return json({ plan, items, sessions, patient });
  });
  r.post("/api/treatment-plans/:id/status", "clinical.write", async (c) => {
    const b = await readJson(c.req, z.object({ status: z.enum(["proposed", "accepted", "in_progress", "completed", "cancelled"]), note: t(500) }));
    const plan = await first<any>(c.env.DB, "SELECT * FROM treatment_plans WHERE id = ?", c.params.id);
    if (!plan) throw notFound("Treatment plan");
    await patientFor(c, plan.patient_id);
    if (["completed", "cancelled"].includes(plan.status)) throw conflict(`This plan is already ${plan.status}`);
    await runBatch(c.env.DB, [
      c.env.DB.prepare("UPDATE treatment_plans SET status = ?, notes = CASE WHEN ? <> '' THEN notes || char(10) || ? ELSE notes END, updated_at = ? WHERE id = ?").bind(b.status, b.note, `[${istToday()}] ${b.note}`, nowIso(), c.params.id),
      auditStmt(c, "treatment_plan_status", "treatment_plan", c.params.id, { status: plan.status }, b),
    ]);
    return json({ ok: true });
  });
  r.post("/api/treatment-plans/:id/items", "clinical.write", async (c) => {
    const b = await readJson(c.req, itemSchema);
    const plan = await first<any>(c.env.DB, "SELECT * FROM treatment_plans WHERE id = ?", c.params.id);
    if (!plan) throw notFound("Treatment plan");
    await patientFor(c, plan.patient_id);
    if (["completed", "cancelled"].includes(plan.status)) throw conflict("Plan is closed");
    const id = newId("tpi");
    await runBatch(c.env.DB, [
      c.env.DB.prepare("INSERT INTO treatment_plan_items(id, plan_id, catalogue_id, tooth, description, est_price_paise, sessions_planned, sort) VALUES (?,?,?,?,?,?,?, (SELECT COALESCE(MAX(sort),0)+1 FROM treatment_plan_items WHERE plan_id = ?))")
        .bind(id, c.params.id, b.catalogueId, b.tooth, b.description, b.estPricePaise, b.sessionsPlanned, c.params.id),
      auditStmt(c, "treatment_plan_item_added", "treatment_plan", c.params.id, undefined, b),
    ]);
    return json({ id }, 201);
  });
  r.post("/api/treatment-plan-items/:id/status", "clinical.write", async (c) => {
    const b = await readJson(c.req, z.object({ status: z.enum(["planned", "in_progress", "completed", "cancelled"]) }));
    const item = await first<any>(c.env.DB, "SELECT i.*, p.patient_id FROM treatment_plan_items i JOIN treatment_plans p ON p.id = i.plan_id WHERE i.id = ?", c.params.id);
    if (!item) throw notFound("Plan item");
    await patientFor(c, item.patient_id);
    await runBatch(c.env.DB, [
      c.env.DB.prepare("UPDATE treatment_plan_items SET status = ?, completed_at = CASE WHEN ? = 'completed' THEN ? ELSE NULL END WHERE id = ?").bind(b.status, b.status, nowIso(), c.params.id),
      auditStmt(c, "treatment_item_status", "treatment_plan_item", c.params.id, { status: item.status }, b),
    ]);
    return json({ ok: true });
  });
  listRoute(r, "/api/treatment-sessions", "treatment_sessions", "session_date");
  r.post("/api/treatment-sessions", "clinical.write", async (c) => {
    const b = await readJson(c.req, z.object({ patientId: z.string().max(60), planItemId: z.string().max(60).nullable(), visitId: z.string().max(60).nullable().optional(), doctorId: z.string().max(60), sessionDate: date, procedureDone: t(300).min(2), tooth: t(40), notes: t(4000), progress: z.enum(["in_progress", "completed"]) }));
    await patientFor(c, b.patientId);
    await doctorExists(c, b.doctorId);
    if (b.planItemId) {
      const it = await first<any>(c.env.DB, "SELECT p.patient_id FROM treatment_plan_items i JOIN treatment_plans p ON p.id = i.plan_id WHERE i.id = ?", b.planItemId);
      if (!it || it.patient_id !== b.patientId) throw badRequest("Plan item does not belong to this patient");
    }
    const id = newId("ts");
    const stmts = [
      c.env.DB.prepare("INSERT INTO treatment_sessions(id, patient_id, plan_item_id, visit_id, doctor_id, session_date, procedure_done, tooth, notes, progress, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
        .bind(id, b.patientId, b.planItemId, b.visitId ?? null, b.doctorId, b.sessionDate, b.procedureDone, b.tooth, b.notes, b.progress, c.user.id, nowIso()),
      auditStmt(c, "treatment_session_recorded", "treatment_session", id, undefined, b),
    ];
    if (b.planItemId) {
      stmts.push(c.env.DB.prepare("UPDATE treatment_plan_items SET status = CASE WHEN ? = 'completed' THEN 'completed' ELSE 'in_progress' END, completed_at = CASE WHEN ? = 'completed' THEN ? ELSE completed_at END WHERE id = ? AND status <> 'cancelled'").bind(b.progress, b.progress, nowIso(), b.planItemId));
      stmts.push(c.env.DB.prepare("UPDATE treatment_plans SET status = 'in_progress', updated_at = ? WHERE id = (SELECT plan_id FROM treatment_plan_items WHERE id = ?) AND status IN ('proposed','accepted')").bind(nowIso(), b.planItemId));
    }
    await runBatch(c.env.DB, stmts);
    return json({ id }, 201);
  });

  // ─────────── Prescriptions ───────────
  listRoute(r, "/api/prescriptions", "prescriptions", "rx_date");
  const rxItem = z.object({ medicine: t(150).min(2, "Medicine name required"), dosage: t(80), frequency: t(80), duration: t(80), instructions: t(300) });
  const rxSchema = z.object({ doctorId: z.string().max(60), visitId: z.string().max(60).nullable().optional(), rxDate: date, items: z.array(rxItem).min(1, "Add at least one medicine").max(20), advice: t() });
  r.post("/api/prescriptions", "clinical.write", async (c) => {
    const b = await readJson(c.req, rxSchema.extend({ patientId: z.string().max(60) }));
    await patientFor(c, b.patientId);
    await doctorExists(c, b.doctorId);
    const id = newId("rx");
    const res = await runBatch(c.env.DB, [
      bumpCounter(c.env.DB, "prescription"),
      c.env.DB.prepare(`INSERT INTO prescriptions(id, rx_no, patient_id, doctor_id, visit_id, rx_date, items, advice, created_by, created_at, updated_at) VALUES (?, ${counterExpr("prescription")}, ?,?,?,?,?,?,?,?,?) RETURNING rx_no`)
        .bind(id, b.patientId, b.doctorId, b.visitId ?? null, b.rxDate, JSON.stringify(b.items), b.advice, c.user.id, nowIso(), nowIso()),
      auditStmt(c, "prescription_drafted", "prescription", id, undefined, b),
    ]);
    return json({ id, rxNo: (res[1].results?.[0] as any)?.rx_no }, 201);
  });
  r.get("/api/prescriptions/:id", "clinical.view", async (c) => {
    const rx = await first<any>(c.env.DB, "SELECT x.*, d.name AS doctor_name, d.qualification AS doctor_qualification, d.registration_no, d.signature_line, u.full_name AS approved_by_name FROM prescriptions x LEFT JOIN doctors d ON d.id = x.doctor_id LEFT JOIN users u ON u.id = x.approved_by WHERE x.id = ?", c.params.id);
    if (!rx) throw notFound("Prescription");
    const patient = await patientFor(c, rx.patient_id);
    const allergies = await first<{ allergies: string }>(c.env.DB, "SELECT allergies FROM medical_histories WHERE patient_id = ? ORDER BY recorded_at DESC LIMIT 1", rx.patient_id);
    return json({ prescription: { ...rx, items: JSON.parse(rx.items) }, patient, allergies: allergies?.allergies ?? "" });
  });
  r.put("/api/prescriptions/:id", "clinical.write", async (c) => {
    const b = await readJson(c.req, rxSchema);
    const rx = await first<any>(c.env.DB, "SELECT * FROM prescriptions WHERE id = ?", c.params.id);
    if (!rx) throw notFound("Prescription");
    await patientFor(c, rx.patient_id);
    if (rx.status !== "draft") throw conflict("Approved prescriptions cannot be edited. Void it and write a new one.");
    await runBatch(c.env.DB, [
      c.env.DB.prepare("UPDATE prescriptions SET doctor_id=?, rx_date=?, items=?, advice=?, updated_at=? WHERE id=? AND status='draft'").bind(b.doctorId, b.rxDate, JSON.stringify(b.items), b.advice, nowIso(), c.params.id),
      auditStmt(c, "prescription_updated", "prescription", c.params.id, { ...rx, items: JSON.parse(rx.items) }, b),
    ]);
    return json({ ok: true });
  });
  r.post("/api/prescriptions/:id/approve", "prescriptions.approve", async (c) => {
    const signer = requireDoctorSigner(c);
    const rx = await first<any>(c.env.DB, "SELECT * FROM prescriptions WHERE id = ?", c.params.id);
    if (!rx) throw notFound("Prescription");
    if (rx.status !== "draft") throw conflict("Already approved or void");
    if (rx.doctor_id !== signer) throw forbidden("Only the prescribing doctor can approve this prescription");
    await runBatch(c.env.DB, [
      c.env.DB.prepare("UPDATE prescriptions SET status='approved', approved_by=?, approved_at=?, updated_at=? WHERE id=? AND status='draft'").bind(c.user.id, nowIso(), nowIso(), c.params.id),
      auditStmt(c, "prescription_approved", "prescription", c.params.id, undefined, JSON.parse(rx.items)),
    ]);
    return json({ ok: true });
  });
  r.post("/api/prescriptions/:id/void", "prescriptions.approve", async (c) => {
    requireDoctorSigner(c);
    const b = await readJson(c.req, z.object({ reason: t(300).min(3, "Give a reason") }));
    const rx = await first<any>(c.env.DB, "SELECT status FROM prescriptions WHERE id = ?", c.params.id);
    if (!rx) throw notFound("Prescription");
    if (rx.status !== "approved") throw conflict("Only approved prescriptions can be voided; edit drafts directly");
    await runBatch(c.env.DB, [
      c.env.DB.prepare("UPDATE prescriptions SET status='void', void_reason=?, updated_at=? WHERE id=? AND status='approved'").bind(b.reason, nowIso(), c.params.id),
      auditStmt(c, "prescription_voided", "prescription", c.params.id, undefined, b),
    ]);
    return json({ ok: true });
  });

  // ─────────── Referrals ───────────
  listRoute(r, "/api/referrals", "referrals", "ref_date");
  const refSchema = z.object({ referringDoctorId: z.string().max(60), specialistName: t(150).min(2), specialty: t(100), facility: t(200), specialistContact: t(200), refDate: date, reason: t().min(3, "Enter the referral reason"), findings: t(4000), instructions: t() });
  r.post("/api/referrals", "clinical.write", async (c) => {
    const b = await readJson(c.req, refSchema.extend({ patientId: z.string().max(60) }));
    await patientFor(c, b.patientId);
    await doctorExists(c, b.referringDoctorId);
    const id = newId("ref");
    const res = await runBatch(c.env.DB, [
      bumpCounter(c.env.DB, "referral"),
      c.env.DB.prepare(`INSERT INTO referrals(id, ref_no, patient_id, referring_doctor_id, specialist_name, specialty, facility, specialist_contact, ref_date, reason, findings, instructions, created_by, created_at, updated_at) VALUES (?, ${counterExpr("referral")}, ?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING ref_no`)
        .bind(id, b.patientId, b.referringDoctorId, b.specialistName, b.specialty, b.facility, b.specialistContact, b.refDate, b.reason, b.findings, b.instructions, c.user.id, nowIso(), nowIso()),
      auditStmt(c, "referral_created", "referral", id, undefined, b),
    ]);
    return json({ id, refNo: (res[1].results?.[0] as any)?.ref_no }, 201);
  });
  r.get("/api/referrals/:id", "clinical.view", async (c) => {
    const x = await first<any>(c.env.DB, "SELECT x.*, d.name AS doctor_name, d.qualification AS doctor_qualification, d.registration_no, d.signature_line FROM referrals x LEFT JOIN doctors d ON d.id = x.referring_doctor_id WHERE x.id = ?", c.params.id);
    if (!x) throw notFound("Referral");
    const patient = await patientFor(c, x.patient_id);
    const attachments = await all(c.env.DB, "SELECT id, kind, title, filename, mime, size_bytes FROM attachments WHERE entity_type = 'referral' AND entity_id = ?", c.params.id);
    return json({ referral: x, patient, attachments });
  });
  r.put("/api/referrals/:id", "clinical.write", async (c) => {
    const b = await readJson(c.req, refSchema);
    const x = await first<any>(c.env.DB, "SELECT * FROM referrals WHERE id = ?", c.params.id);
    if (!x) throw notFound("Referral");
    await patientFor(c, x.patient_id);
    if (x.status !== "draft") throw conflict("Signed referrals cannot be edited");
    await runBatch(c.env.DB, [
      c.env.DB.prepare("UPDATE referrals SET referring_doctor_id=?, specialist_name=?, specialty=?, facility=?, specialist_contact=?, ref_date=?, reason=?, findings=?, instructions=?, updated_at=? WHERE id=? AND status='draft'")
        .bind(b.referringDoctorId, b.specialistName, b.specialty, b.facility, b.specialistContact, b.refDate, b.reason, b.findings, b.instructions, nowIso(), c.params.id),
      auditStmt(c, "referral_updated", "referral", c.params.id, x, b),
    ]);
    return json({ ok: true });
  });
  r.post("/api/referrals/:id/sign", "clinical.approve", async (c) => {
    const signer = requireDoctorSigner(c);
    const x = await first<any>(c.env.DB, "SELECT * FROM referrals WHERE id = ?", c.params.id);
    if (!x) throw notFound("Referral");
    if (x.status !== "draft") throw conflict("Already signed");
    if (x.referring_doctor_id !== signer) throw forbidden("Only the referring doctor can sign this letter");
    await runBatch(c.env.DB, [
      c.env.DB.prepare("UPDATE referrals SET status='signed', signed_by=?, signed_at=?, updated_at=? WHERE id=? AND status='draft'").bind(c.user.id, nowIso(), nowIso(), c.params.id),
      auditStmt(c, "referral_signed", "referral", c.params.id),
    ]);
    return json({ ok: true });
  });

  // Global X-ray / attachment index for the clinical menu.
  r.get("/api/attachments", "clinical.view", async (c) => {
    const kind = qp(c.url, "kind"), q = qp(c.url, "q");
    const where: string[] = ["a.archived = 0"], binds: unknown[] = [];
    if (kind) { where.push("a.kind = ?"); binds.push(kind); }
    if (q) { where.push("(p.name_norm LIKE ? ESCAPE '\\' OR p.patient_no LIKE ? ESCAPE '\\' OR a.title LIKE ? ESCAPE '\\')"); const l = `%${likeEscape(q.toLowerCase())}%`; binds.push(l, `%${likeEscape(q.toUpperCase())}%`, `%${likeEscape(q)}%`); }
    const limit = qint(c.url, "limit", 40, 1, 100), offset = qint(c.url, "offset", 0, 0, 1_000_000);
    const rows = await all(c.env.DB, `SELECT a.id, a.kind, a.title, a.filename, a.mime, a.size_bytes, a.created_at, a.patient_id, p.name AS patient_name, p.patient_no FROM attachments a JOIN patients p ON p.id = a.patient_id WHERE ${where.join(" AND ")} ORDER BY a.created_at DESC LIMIT ? OFFSET ?`, ...binds, limit, offset);
    return json({ items: rows });
  });
}
