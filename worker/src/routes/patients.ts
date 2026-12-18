import { z } from "zod";
import { ATTACHMENT_KINDS, can } from "../../../shared/domain";
import { newId, sha256Hex } from "../lib/crypto";
import { all, auditStmt, bumpCounter, counterExpr, DATE_RE, first, getSetting, istToday, likeEscape, normMobile, normName, nowIso, runBatch } from "../lib/db";
import { sniffMime } from "../lib/files";
import { badRequest, conflict, fileResponse, forbidden, HttpError, json, needBucket, notFound, qint, qp, readJson, type Ctx, type Router } from "../lib/http";
import { storageStatus } from "./system";
import { assertClinicalAccess } from "./clinical";

const t = (max = 200) => z.string().trim().max(max);
export const patientSchema = z.object({
  name: t(100).min(2, "Enter the patient's full name"),
  dob: z.union([z.literal(""), z.string().regex(DATE_RE)]),
  ageYears: z.number().int().min(0).max(130).nullable(),
  gender: z.enum(["male", "female", "other"]),
  mobile: z.string().trim().transform(normMobile).pipe(z.string().regex(/^[6-9]\d{9}$/, "Enter a valid 10-digit Indian mobile number")),
  email: z.union([z.literal(""), z.string().trim().max(200).email("Enter a valid email")]),
  address: t(400), city: t(80),
  emergencyName: t(100), emergencyPhone: z.string().trim().max(20).regex(/^[+\d\s-]*$/, "Digits only"),
  bloodGroup: z.union([z.literal(""), z.enum(["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"])]),
  notes: t(1000),
});

function ageFrom(dob: string | null, ageYears: number | null): number | null {
  if (dob) {
    const d = new Date(`${dob}T00:00:00Z`), n = new Date();
    let a = n.getUTCFullYear() - d.getUTCFullYear();
    if (n.getUTCMonth() < d.getUTCMonth() || (n.getUTCMonth() === d.getUTCMonth() && n.getUTCDate() < d.getUTCDate())) a--;
    return a;
  }
  return ageYears;
}

export async function getPatientOr404(c: Ctx, id: string) {
  const p = await first<Record<string, any>>(c.env.DB, "SELECT * FROM patients WHERE id = ?", id);
  if (!p) throw notFound("Patient");
  return { ...p, age: ageFrom(p.dob, p.age_years) };
}

/** Possible duplicates: same mobile with a similar name, or same name with the same DOB. */
async function findDuplicates(c: Ctx, name: string, mobile: string, dob: string, excludeId?: string) {
  const nn = normName(name);
  const first3 = nn.split(" ")[0] ?? nn;
  const rows = await all<Record<string, any>>(
    c.env.DB,
    `SELECT id, patient_no, name, mobile, dob, age_years, gender, registered_at FROM patients
     WHERE (mobile = ? AND (name_norm = ? OR name_norm LIKE ? ESCAPE '\\'))
        OR (name_norm = ? AND ? <> '' AND dob = ?)
        OR (name_norm = ? AND mobile = ?)
     LIMIT 10`,
    mobile, nn, `${likeEscape(first3)}%`, nn, dob, dob, nn, mobile,
  );
  return rows.filter((r) => r.id !== excludeId);
}

export function registerPatients(r: Router) {
  r.get("/api/patients", "patients.view", async (c) => {
    const q = qp(c.url, "q");
    const limit = qint(c.url, "limit", 25, 1, 100), offset = qint(c.url, "offset", 0, 0, 1_000_000);
    let where = "", binds: unknown[] = [];
    if (q) {
      const digits = q.replace(/\D/g, "");
      const l = `%${likeEscape(normName(q))}%`;
      where = `WHERE p.name_norm LIKE ? ESCAPE '\\' OR p.patient_no LIKE ? ESCAPE '\\'${digits.length >= 4 ? " OR p.mobile LIKE ? ESCAPE '\\'" : ""}`;
      binds = [l, `%${likeEscape(q.toUpperCase())}%`, ...(digits.length >= 4 ? [`%${likeEscape(digits)}%`] : [])];
    }
    const rows = await all<Record<string, any>>(
      c.env.DB,
      `SELECT p.id, p.patient_no, p.name, p.gender, p.dob, p.age_years, p.mobile, p.city, p.registered_at,
        (SELECT MAX(visit_date) FROM visits v WHERE v.patient_id = p.id) AS last_visit
       FROM patients p ${where} ORDER BY ${q ? "CASE WHEN p.patient_no = ? THEN 0 WHEN p.mobile = ? THEN 1 ELSE 2 END, " : ""}p.registered_at DESC LIMIT ? OFFSET ?`,
      ...binds, ...(q ? [q.toUpperCase(), q.replace(/\D/g, "")] : []), limit, offset,
    );
    const total = await first<{ n: number }>(c.env.DB, `SELECT COUNT(*) n FROM patients p ${where}`, ...binds);
    return json({ patients: rows.map((p) => ({ ...p, age: ageFrom(p.dob, p.age_years) })), total: total?.n ?? 0 });
  });

  r.post("/api/patients/check-duplicates", "patients.write", async (c) => {
    const b = await readJson(c.req, z.object({ name: z.string().max(100), mobile: z.string().max(20), dob: z.string().max(10).default("") }));
    return json({ duplicates: await findDuplicates(c, b.name, normMobile(b.mobile), b.dob) });
  });

  r.post("/api/patients", "patients.write", async (c) => {
    const b = await readJson(c.req, patientSchema.extend({ confirmNotDuplicate: z.boolean().default(false) }));
    if (!b.dob && b.ageYears === null) throw new HttpError(422, "Enter date of birth or age", { fieldErrors: { dob: "Enter date of birth or age" } });
    if (b.dob && b.dob > istToday()) throw new HttpError(422, "Date of birth cannot be in the future", { fieldErrors: { dob: "Cannot be in the future" } });
    const dups = await findDuplicates(c, b.name, b.mobile, b.dob);
    if (dups.length && !b.confirmNotDuplicate) throw conflict("A patient with matching details already exists. Open the existing profile, or confirm this is a different person.", { duplicates: dups });
    const id = newId("pat");
    const now = nowIso();
    const res = await runBatch(c.env.DB, [
      bumpCounter(c.env.DB, "patient"),
      c.env.DB.prepare(
        `INSERT INTO patients(id, patient_no, name, name_norm, dob, age_years, gender, mobile, email, address, city, emergency_name, emergency_phone, blood_group, notes, registered_at, created_by, updated_at)
         VALUES (?, ${counterExpr("patient")}, ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING patient_no`,
      ).bind(id, b.name, normName(b.name), b.dob || null, b.dob ? null : b.ageYears, b.gender, b.mobile, b.email, b.address, b.city, b.emergencyName, b.emergencyPhone, b.bloodGroup, b.notes, now, c.user.id, now),
      auditStmt(c, "patient_created", "patient", id, undefined, { name: b.name, mobile: b.mobile, duplicateOverride: dups.length > 0 }),
    ]);
    const patientNo = (res[1].results?.[0] as { patient_no: string })?.patient_no;
    return json({ id, patientNo }, 201);
  });

  r.get("/api/patients/:id", "patients.view", async (c) => {
    const p = await getPatientOr404(c, c.params.id);
    const fin = await first<Record<string, number>>(
      c.env.DB,
      `SELECT
        (SELECT COALESCE(SUM(total_paise),0) FROM invoices WHERE patient_id = ?1 AND status='final') AS billed,
        (SELECT COALESCE(SUM(amount_paise),0) FROM credit_notes WHERE patient_id = ?1) AS credited,
        (SELECT COALESCE(SUM(p.amount_paise),0) FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE p.patient_id = ?1 AND i.status='final') AS paid,
        (SELECT COALESCE(SUM(r.amount_paise),0) FROM refunds r WHERE r.patient_id = ?1 AND r.invoice_id IS NOT NULL) AS refunded,
        (SELECT COALESCE(SUM(amount_paise),0) FROM payments WHERE patient_id = ?1 AND invoice_id IS NULL) AS advance_in,
        (SELECT COALESCE(SUM(l.amount_paise),0) FROM payment_lines l JOIN payments p ON p.id = l.payment_id WHERE p.patient_id = ?1 AND l.method = 'advance') AS advance_used,
        (SELECT COALESCE(SUM(amount_paise),0) FROM refunds WHERE patient_id = ?1 AND invoice_id IS NULL) AS advance_refunded`,
      c.params.id,
    );
    const f = fin ?? ({} as Record<string, number>);
    const clinical = can(c.user.role, "clinical.view") && (c.user.role !== "assistant" || (await assertClinicalAccess(c, c.params.id).then(() => true, () => false)));
    const medical = clinical ? await first(c.env.DB, "SELECT * FROM medical_histories WHERE patient_id = ? ORDER BY recorded_at DESC LIMIT 1", c.params.id) : null;
    const dental = clinical ? await first(c.env.DB, "SELECT * FROM dental_histories WHERE patient_id = ? ORDER BY recorded_at DESC LIMIT 1", c.params.id) : null;
    return json({
      patient: p,
      finance: {
        billedPaise: f.billed, creditedPaise: f.credited, paidPaise: f.paid, refundedPaise: f.refunded,
        outstandingPaise: f.billed - f.credited - (f.paid - f.refunded),
        advanceBalancePaise: f.advance_in - f.advance_used - f.advance_refunded,
      },
      medical: medical ? { ...medical, conditions: JSON.parse((medical as any).conditions || "[]") } : null,
      dental,
    });
  });

  r.put("/api/patients/:id", "patients.write", async (c) => {
    const b = await readJson(c.req, patientSchema.extend({ confirmNotDuplicate: z.boolean().default(false) }));
    const before = await getPatientOr404(c, c.params.id);
    const dups = await findDuplicates(c, b.name, b.mobile, b.dob, c.params.id);
    if (dups.length && !b.confirmNotDuplicate) throw conflict("These details match another patient. Confirm to save anyway.", { duplicates: dups });
    await runBatch(c.env.DB, [
      c.env.DB.prepare(
        "UPDATE patients SET name=?, name_norm=?, dob=?, age_years=?, gender=?, mobile=?, email=?, address=?, city=?, emergency_name=?, emergency_phone=?, blood_group=?, notes=?, updated_at=? WHERE id=?",
      ).bind(b.name, normName(b.name), b.dob || null, b.dob ? null : b.ageYears, b.gender, b.mobile, b.email, b.address, b.city, b.emergencyName, b.emergencyPhone, b.bloodGroup, b.notes, nowIso(), c.params.id),
      auditStmt(c, "patient_updated", "patient", c.params.id, before, b),
    ]);
    return json({ ok: true });
  });

  // ─────────── Medical & dental history (versioned, append-only) ───────────
  r.get("/api/patients/:id/medical-history", "clinical.view", async (c) => {
    await getPatientOr404(c, c.params.id);
    await assertClinicalAccess(c, c.params.id);
    const rows = await all<any>(c.env.DB, "SELECT h.*, u.full_name AS recorded_by_name FROM medical_histories h LEFT JOIN users u ON u.id = h.recorded_by WHERE patient_id = ? ORDER BY recorded_at DESC", c.params.id);
    return json({ entries: rows.map((r) => ({ ...r, conditions: JSON.parse(r.conditions || "[]") })) });
  });
  r.post("/api/patients/:id/medical-history", "clinical.write", async (c) => {
    const b = await readJson(c.req, z.object({ conditions: z.array(t(60)).max(40), allergies: t(1000), medications: t(1000), surgeries: t(1000), notes: t(2000) }));
    await getPatientOr404(c, c.params.id);
    await assertClinicalAccess(c, c.params.id);
    const id = newId("mh");
    await runBatch(c.env.DB, [
      c.env.DB.prepare("INSERT INTO medical_histories(id, patient_id, conditions, allergies, medications, surgeries, notes, recorded_by, recorded_at) VALUES (?,?,?,?,?,?,?,?,?)")
        .bind(id, c.params.id, JSON.stringify(b.conditions), b.allergies, b.medications, b.surgeries, b.notes, c.user.id, nowIso()),
      auditStmt(c, "medical_history_recorded", "patient", c.params.id, undefined, b),
    ]);
    return json({ id }, 201);
  });
  r.get("/api/patients/:id/dental-history", "clinical.view", async (c) => {
    await getPatientOr404(c, c.params.id);
    await assertClinicalAccess(c, c.params.id);
    return json({ entries: await all(c.env.DB, "SELECT h.*, u.full_name AS recorded_by_name FROM dental_histories h LEFT JOIN users u ON u.id = h.recorded_by WHERE patient_id = ? ORDER BY recorded_at DESC", c.params.id) });
  });
  r.post("/api/patients/:id/dental-history", "clinical.write", async (c) => {
    const b = await readJson(c.req, z.object({ previousProcedures: t(2000), extractions: t(1000), rootCanals: t(1000), appliances: t(1000), notes: t(2000) }));
    await getPatientOr404(c, c.params.id);
    await assertClinicalAccess(c, c.params.id);
    const id = newId("dh");
    await runBatch(c.env.DB, [
      c.env.DB.prepare("INSERT INTO dental_histories(id, patient_id, previous_procedures, extractions, root_canals, appliances, notes, recorded_by, recorded_at) VALUES (?,?,?,?,?,?,?,?,?)")
        .bind(id, c.params.id, b.previousProcedures, b.extractions, b.rootCanals, b.appliances, b.notes, c.user.id, nowIso()),
      auditStmt(c, "dental_history_recorded", "patient", c.params.id, undefined, b),
    ]);
    return json({ id }, 201);
  });

  // ─────────── Case file timeline ───────────
  r.get("/api/patients/:id/timeline", "patients.view", async (c) => {
    await getPatientOr404(c, c.params.id);
    const id = c.params.id;
    const clinical = can(c.user.role, "clinical.view");
    const billing = can(c.user.role, "billing.view");
    const parts: string[] = [
      `SELECT 'appointment' AS type, id, appt_no AS ref, date || 'T' || start_time AS at, status AS status, reason AS summary FROM appointments WHERE patient_id = ?1`,
      `SELECT 'visit', id, visit_no, visit_date, status, purpose FROM visits WHERE patient_id = ?1`,
      // Handwritten prescriptions and paper case sheets: the print itself is the record that one was issued.
      `SELECT j.doc_type || '_printed', j.id, CASE j.is_reprint WHEN 1 THEN 'Reprint' ELSE '' END, j.printed_at, 'printed', 'Printed by ' || COALESCE(u.full_name, '') FROM print_jobs j LEFT JOIN users u ON u.id = j.printed_by WHERE j.doc_id = ?1 AND j.doc_type IN ('prescription', 'case_sheet')`,
    ];
    if (clinical) parts.push(
      `SELECT 'case_sheet', id, case_no, sheet_date, status, json_extract(data, '$.complaint.main') FROM case_sheets WHERE patient_id = ?1`,
      `SELECT 'consultation', id, '', consult_date, status, diagnosis FROM consultations WHERE patient_id = ?1`,
      `SELECT 'dental_chart', id, dentition, substr(created_at,1,10), status, '' FROM dental_charts WHERE patient_id = ?1`,
      `SELECT 'treatment_plan', id, plan_no, substr(created_at,1,10), status, title FROM treatment_plans WHERE patient_id = ?1`,
      `SELECT 'treatment_session', id, tooth, session_date, progress, procedure_done FROM treatment_sessions WHERE patient_id = ?1`,
      `SELECT 'prescription', id, rx_no, rx_date, status, '' FROM prescriptions WHERE patient_id = ?1`,
      `SELECT 'referral', id, ref_no, ref_date, status, specialist_name || ' – ' || reason FROM referrals WHERE patient_id = ?1`,
      `SELECT 'attachment', id, kind, substr(created_at,1,10), CASE archived WHEN 1 THEN 'archived' ELSE 'active' END, title FROM attachments WHERE patient_id = ?1`,
      `SELECT 'medical_history', id, '', substr(recorded_at,1,10), 'recorded', allergies FROM medical_histories WHERE patient_id = ?1`,
    );
    if (billing) parts.push(
      `SELECT 'invoice', id, invoice_no, invoice_date, status, CAST(total_paise AS TEXT) FROM invoices WHERE patient_id = ?1`,
      `SELECT 'payment', id, receipt_no, substr(received_at,1,10), 'received', CAST(amount_paise AS TEXT) FROM payments WHERE patient_id = ?1`,
      `SELECT 'refund', id, refund_no, substr(refunded_at,1,10), 'refunded', CAST(amount_paise AS TEXT) FROM refunds WHERE patient_id = ?1`,
    );
    // D1 limits compound SELECTs, so each source is queried separately (one round trip via batch) and merged here.
    // A zero-row header SELECT fixes the column names for every part.
    const head = "SELECT NULL AS type, NULL AS id, NULL AS ref, NULL AS at, NULL AS status, NULL AS summary WHERE 0 UNION ALL ";
    const res = await c.env.DB.batch(parts.map((sql) => c.env.DB.prepare(`${head}${sql} ORDER BY 4 DESC LIMIT 200`).bind(id)));
    const rows = res.flatMap((r) => r.results as Record<string, unknown>[]);
    rows.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    return json({ events: rows.slice(0, 500) });
  });

  // ─────────── Attachments (R2) ───────────
  r.get("/api/patients/:id/attachments", "patients.view", async (c) => {
    await getPatientOr404(c, c.params.id);
    if (can(c.user.role, "clinical.view")) await assertClinicalAccess(c, c.params.id);
    // Receptionists/accountants only see consent forms; clinical files are restricted to clinical staff.
    const clinicalOnly = can(c.user.role, "clinical.view") ? "" : "AND a.kind IN ('consent')";
    const rows = await all(c.env.DB, `SELECT a.id, a.kind, a.title, a.filename, a.mime, a.size_bytes, a.created_at, a.archived, a.entity_type, a.entity_id, u.full_name AS uploaded_by_name FROM attachments a LEFT JOIN users u ON u.id = a.uploaded_by WHERE a.patient_id = ? ${clinicalOnly} ORDER BY a.created_at DESC`, c.params.id);
    return json({ attachments: rows });
  });

  r.post("/api/patients/:id/attachments", "attachments.upload", async (c) => {
    await getPatientOr404(c, c.params.id);
    await assertClinicalAccess(c, c.params.id);
    const storage = await getSetting<{ maxUploadBytes: number }>(c.env, "storage");
    const maxBytes = storage.maxUploadBytes ?? 10 * 1024 * 1024;
    const len = Number(c.req.headers.get("content-length") || "0");
    if (len > maxBytes + 64 * 1024) throw new HttpError(413, `File is larger than the ${Math.round(maxBytes / 1048576)} MB limit`);
    const status = await storageStatus(c.env);
    if (status.usedPct >= 100) throw new HttpError(507, "Storage budget is full. The administrator must archive data or approve more capacity before new files can be uploaded.");
    let form: FormData;
    try { form = await c.req.formData(); } catch { throw badRequest("Expected a file upload"); }
    const file = form.get("file");
    if (!file || typeof file === "string") throw badRequest("No file was attached");
    const kind = String(form.get("kind") || "other");
    if (!ATTACHMENT_KINDS.includes(kind as any)) throw badRequest("Invalid document type");
    if (!can(c.user.role, "clinical.write") && kind !== "consent") throw forbidden("Only clinical staff can upload clinical documents");
    const title = String(form.get("title") || "").trim().slice(0, 150);
    const entityType = String(form.get("entityType") || "").slice(0, 40);
    const entityId = String(form.get("entityId") || "").slice(0, 80);
    const bytes = new Uint8Array(await (file as File).arrayBuffer());
    if (bytes.length === 0) throw badRequest("The file is empty");
    if (bytes.length > maxBytes) throw new HttpError(413, `File is larger than the ${Math.round(maxBytes / 1048576)} MB limit`);
    const mime = sniffMime(bytes);
    if (mime === "application/pdf+active") throw badRequest("This PDF contains scripts or embedded files and cannot be accepted");
    if (!mime) throw badRequest("Only JPEG, PNG, WebP images and PDF files are accepted");
    const sha = await sha256Hex(bytes);
    const existing = await first<{ id: string }>(c.env.DB, "SELECT id FROM attachments WHERE patient_id = ? AND sha256 = ?", c.params.id, sha);
    if (existing) throw conflict("This exact file is already in the patient's case file.", { existingId: existing.id });
    const ext = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf" }[mime]!;
    const key = `patients/${c.params.id}/${sha}.${ext}`;
    // Re-use an identical object already stored for this patient (no second copy is written).
    const files = needBucket(c.env.FILES, "documents");
    if (!(await files.head(key))) {
      await files.put(key, bytes, { httpMetadata: { contentType: mime }, customMetadata: { patient: c.params.id, sha256: sha }, sha256: sha });
    }
    const id = newId("att");
    const safeName = String((file as File).name || `document.${ext}`).replace(/[^\w.\- ]+/g, "_").slice(0, 120);
    await runBatch(c.env.DB, [
      c.env.DB.prepare("INSERT INTO attachments(id, patient_id, kind, entity_type, entity_id, title, r2_key, filename, mime, size_bytes, sha256, uploaded_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .bind(id, c.params.id, kind, entityType, entityId, title || safeName, key, safeName, mime, bytes.length, sha, c.user.id, nowIso()),
      auditStmt(c, "attachment_uploaded", "attachment", id, undefined, { patient: c.params.id, kind, size: bytes.length, sha256: sha }),
    ]);
    return json({ id, sizeBytes: bytes.length }, 201);
  });

  r.get("/api/attachments/:id/file", "patients.view", async (c) => {
    const a = await first<Record<string, any>>(c.env.DB, "SELECT * FROM attachments WHERE id = ?", c.params.id);
    if (!a) throw notFound("Document");
    if (a.kind !== "consent" && !can(c.user.role, "clinical.view")) throw forbidden();
    await assertClinicalAccess(c, a.patient_id);
    const obj = await needBucket(c.env.FILES, "documents").get(a.r2_key);
    if (!obj) throw notFound("Stored file");
    await auditStmt(c, "attachment_viewed", "attachment", a.id).run();
    return fileResponse(obj.body, a.mime, a.filename, qp(c.url, "inline") === "1");
  });

  // Archive hides a document from the default view; the original is never deleted.
  r.post("/api/attachments/:id/archive", "clinical.write", async (c) => {
    const b = await readJson(c.req, z.object({ archived: z.boolean() }));
    const res = await c.env.DB.prepare("UPDATE attachments SET archived = ? WHERE id = ?").bind(b.archived ? 1 : 0, c.params.id).run();
    if (!res.meta.changes) throw notFound("Document");
    await auditStmt(c, b.archived ? "attachment_archived" : "attachment_restored", "attachment", c.params.id).run();
    return json({ ok: true });
  });
}
