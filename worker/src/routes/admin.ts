import { z } from "zod";
import { ROLES, TREATMENT_CATEGORIES } from "../../../shared/domain";
import { hashPassword, newId, passwordProblem, randomToken } from "../lib/crypto";
import { all, auditStmt, first, likeEscape, nowIso, runBatch } from "../lib/db";
import { badRequest, conflict, HttpError, json, notFound, qint, qp, readJson, type Router } from "../lib/http";

const str = (max = 200) => z.string().trim().max(max);
const phone = z.string().trim().max(20).regex(/^[+\d\s-]*$/, "Digits only");
const email = z.union([z.literal(""), z.string().trim().max(200).email("Enter a valid email")]);

// Settings each have their own schema so only known keys and types are stored.
const SETTINGS_SCHEMAS = {
  clinic: z.object({ name: str(), shortName: str(), address: str(400), phone: str(40), email: str(), gstin: z.string().trim().toUpperCase().regex(/^$|^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, "Enter a valid 15-character GSTIN, e.g. 33ABCDE1234F1Z5"), website: str(), hours: str() }),
  billing: z.object({ receptionistMaxDiscountPct: z.number().int().min(0).max(100), taxEnabled: z.boolean(), taxInclusive: z.boolean().default(true), defaultGstBp: z.number().int().refine((v) => [0, 500, 1200, 1800, 2800].includes(v), "Choose 0, 5, 12, 18 or 28%").default(1800), sacCode: z.string().trim().regex(/^\d{0,8}$/, "SAC code is digits only").default("999312"), invoicePrefix: str(10), receiptPrefix: str(10), autoPrintReceipt: z.boolean(), receiptFooter: str(200) }),
  appointments: z.object({ slotMinutes: z.number().int().min(5).max(120), open: z.string().regex(/^\d{2}:\d{2}$/), close: z.string().regex(/^\d{2}:\d{2}$/), closedSundays: z.array(z.number().int().min(1).max(5)).max(5), emailReminders: z.boolean().optional() }),
  backup: z.object({ dayOfMonth: z.number().int().min(1).max(28), hourUtc: z.number().int().min(0).max(23), keepFullBackups: z.number().int().min(1).max(24), keepSummaries: z.number().int().min(1).max(60), adminEmails: z.array(z.string().trim().email()).max(5), linkTtlHours: z.number().int().min(1).max(72), enabled: z.boolean() }),
  storage: z.object({ budgetBytes: z.number().int().min(50 * 1024 * 1024).max(100 * 1024 ** 3), warnPct: z.array(z.number().int().min(1).max(100)).length(3), maxUploadBytes: z.number().int().min(100 * 1024).max(25 * 1024 * 1024) }),
  printing: z.object({ receiptPrinter: str(100), a4Printer: str(100), receiptPaper: z.enum(["80mm", "58mm"]), defaultCopies: z.number().int().min(1).max(5), autoPrintReceipt: z.boolean(), rxPaper: z.enum(["A4", "A5"]) }),
  security: z.object({ sessionIdleMinutes: z.number().int().min(5).max(240), sessionMaxHours: z.number().int().min(1).max(24), lockoutThreshold: z.number().int().min(3).max(20), lockoutMinutes: z.number().int().min(5).max(1440) }),
} as const;

export function registerAdmin(r: Router) {
  // ─────────── Users ───────────
  r.get("/api/users", "users.manage", async (c) => {
    const rows = await all(c.env.DB, "SELECT id, username, full_name, email, role, doctor_id, active, must_change_password, locked_until, last_login_at, created_at FROM users ORDER BY active DESC, full_name");
    return json({ users: rows });
  });

  const userSchema = z.object({
    username: z.string().trim().min(3).max(32).regex(/^[a-zA-Z0-9._-]+$/, "Letters, numbers, dot, dash, underscore"),
    fullName: str(100).min(2),
    email,
    role: z.enum(ROLES),
    doctorId: z.string().max(60).nullable().optional(),
  });

  r.post("/api/users", "users.manage", async (c) => {
    const b = await readJson(c.req, userSchema);
    if (b.role === "dentist" && !b.doctorId) throw new HttpError(422, "Link the dentist to a doctor profile", { fieldErrors: { doctorId: "Required for dentists" } });
    if (b.doctorId && !(await first(c.env.DB, "SELECT 1 FROM doctors WHERE id = ?", b.doctorId))) throw badRequest("Doctor not found");
    const temp = `Tmp-${randomToken(9)}!7`;
    const id = newId("usr");
    await runBatch(c.env.DB, [
      c.env.DB.prepare("INSERT INTO users(id, username, full_name, email, role, doctor_id, password_hash, must_change_password) VALUES (?,?,?,?,?,?,?,1)")
        .bind(id, b.username, b.fullName, b.email, b.role, b.doctorId ?? null, await hashPassword(temp, c.env.PASSWORD_PEPPER)),
      auditStmt(c, "user_created", "user", id, undefined, { username: b.username, role: b.role }),
    ]);
    // The temporary password is shown once to the administrator and never stored in plain text.
    return json({ id, temporaryPassword: temp }, 201);
  });

  r.patch("/api/users/:id", "users.manage", async (c) => {
    const b = await readJson(c.req, z.object({ fullName: str(100).min(2).optional(), email: email.optional(), role: z.enum(ROLES).optional(), doctorId: z.string().max(60).nullable().optional(), active: z.boolean().optional(), unlock: z.boolean().optional() }));
    const before = await first<Record<string, unknown>>(c.env.DB, "SELECT id, username, full_name, email, role, doctor_id, active FROM users WHERE id = ?", c.params.id);
    if (!before) throw notFound("User");
    if (c.params.id === c.user.id && (b.active === false || (b.role && b.role !== "admin"))) throw badRequest("You cannot deactivate or demote your own account");
    if ((b.active === false || (b.role && b.role !== "admin")) && before.role === "admin") {
      const admins = await first<{ n: number }>(c.env.DB, "SELECT COUNT(*) n FROM users WHERE role='admin' AND active=1 AND id <> ?", c.params.id);
      if (!admins?.n) throw badRequest("At least one active administrator is required");
    }
    const role = b.role ?? before.role;
    const doctorId = b.doctorId !== undefined ? b.doctorId : before.doctor_id;
    if (role === "dentist" && !doctorId) throw badRequest("Dentists must be linked to a doctor profile");
    const stmts = [
      c.env.DB.prepare("UPDATE users SET full_name = COALESCE(?, full_name), email = COALESCE(?, email), role = ?, doctor_id = ?, active = COALESCE(?, active) WHERE id = ?")
        .bind(b.fullName ?? null, b.email ?? null, role, doctorId ?? null, b.active === undefined ? null : b.active ? 1 : 0, c.params.id),
      auditStmt(c, b.role && b.role !== before.role ? "user_permission_changed" : "user_updated", "user", c.params.id, before, b),
    ];
    if (b.unlock) stmts.push(c.env.DB.prepare("UPDATE users SET locked_until = NULL, failed_attempts = 0 WHERE id = ?").bind(c.params.id));
    if (b.active === false || (b.role && b.role !== before.role)) stmts.push(c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(c.params.id));
    await runBatch(c.env.DB, stmts);
    return json({ ok: true });
  });

  r.post("/api/users/:id/reset-password", "users.manage", async (c) => {
    const u = await first<{ username: string }>(c.env.DB, "SELECT username FROM users WHERE id = ?", c.params.id);
    if (!u) throw notFound("User");
    const temp = `Tmp-${randomToken(9)}!7`;
    await runBatch(c.env.DB, [
      c.env.DB.prepare("UPDATE users SET password_hash = ?, must_change_password = 1, failed_attempts = 0, locked_until = NULL WHERE id = ?").bind(await hashPassword(temp, c.env.PASSWORD_PEPPER), c.params.id),
      c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(c.params.id),
      auditStmt(c, "password_reset", "user", c.params.id),
    ]);
    return json({ temporaryPassword: temp });
  });

  // ─────────── Settings ───────────
  r.get("/api/settings", "auth", async (c) => {
    const rows = await all<{ key: string; value: string }>(c.env.DB, "SELECT key, value FROM settings");
    const out: Record<string, unknown> = {};
    // Non-admins only see what they need to run the desk (clinic details, billing rules, printing, appointments).
    const visible = c.user.role === "admin" ? null : ["clinic", "billing", "printing", "appointments"];
    for (const r of rows) if (!visible || visible.includes(r.key)) out[r.key] = JSON.parse(r.value);
    return json({ settings: out });
  });

  r.put("/api/settings/:key", "settings.manage", async (c) => {
    const key = c.params.key as keyof typeof SETTINGS_SCHEMAS;
    const schema = SETTINGS_SCHEMAS[key];
    if (!schema) throw notFound("Setting");
    const value = await readJson(c.req, schema);
    if (key === "storage") {
      const v = value as z.infer<typeof SETTINGS_SCHEMAS.storage>;
      if (!(v.warnPct[0] < v.warnPct[1] && v.warnPct[1] < v.warnPct[2])) throw badRequest("Warning levels must be increasing");
    }
    const before = await first<{ value: string }>(c.env.DB, "SELECT value FROM settings WHERE key = ?", key);
    await runBatch(c.env.DB, [
      c.env.DB.prepare("INSERT INTO settings(key, value, updated_by, updated_at) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at")
        .bind(key, JSON.stringify(value), c.user.id, nowIso()),
      auditStmt(c, "settings_changed", "settings", key, before ? JSON.parse(before.value) : null, value),
    ]);
    return json({ ok: true, value });
  });

  // ─────────── Doctors ───────────
  r.get("/api/doctors", "auth", async (c) => {
    const rows = await all(c.env.DB, "SELECT * FROM doctors ORDER BY active DESC, name");
    return json({ doctors: rows.map((d: any) => ({ ...d, availability: JSON.parse(d.availability || "{}") })) });
  });
  const hhmm = z.string().regex(/^\d{2}:\d{2}$/);
  const doctorSchema = z.object({
    name: str(100).min(2), qualification: str(100), specialization: str(100), registrationNo: str(50), phone, email,
    signatureLine: str(150), color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    availability: z.record(z.enum(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]), z.union([z.tuple([hhmm, hhmm]), z.tuple([])])),
    availableToday: z.boolean(), active: z.boolean(),
  });
  r.post("/api/doctors", "doctors.write", async (c) => {
    const b = await readJson(c.req, doctorSchema);
    const id = newId("doc");
    await runBatch(c.env.DB, [
      c.env.DB.prepare("INSERT INTO doctors(id, name, qualification, specialization, registration_no, phone, email, signature_line, color, availability, available_today, active) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
        .bind(id, b.name, b.qualification, b.specialization, b.registrationNo, b.phone, b.email, b.signatureLine, b.color, JSON.stringify(b.availability), b.availableToday ? 1 : 0, b.active ? 1 : 0),
      auditStmt(c, "doctor_created", "doctor", id, undefined, b),
    ]);
    return json({ id }, 201);
  });
  r.put("/api/doctors/:id", "doctors.write", async (c) => {
    const b = await readJson(c.req, doctorSchema);
    const before = await first(c.env.DB, "SELECT * FROM doctors WHERE id = ?", c.params.id);
    if (!before) throw notFound("Doctor");
    await runBatch(c.env.DB, [
      c.env.DB.prepare("UPDATE doctors SET name=?, qualification=?, specialization=?, registration_no=?, phone=?, email=?, signature_line=?, color=?, availability=?, available_today=?, active=? WHERE id=?")
        .bind(b.name, b.qualification, b.specialization, b.registrationNo, b.phone, b.email, b.signatureLine, b.color, JSON.stringify(b.availability), b.availableToday ? 1 : 0, b.active ? 1 : 0, c.params.id),
      auditStmt(c, "doctor_updated", "doctor", c.params.id, before, b),
    ]);
    return json({ ok: true });
  });
  // Quick availability toggle from the dashboard / schedule (front desk).
  r.post("/api/doctors/:id/availability", "appointments.write", async (c) => {
    const b = await readJson(c.req, z.object({ availableToday: z.boolean() }));
    const res = await c.env.DB.prepare("UPDATE doctors SET available_today = ? WHERE id = ?").bind(b.availableToday ? 1 : 0, c.params.id).run();
    if (!res.meta.changes) throw notFound("Doctor");
    await auditStmt(c, "doctor_availability", "doctor", c.params.id, undefined, b).run();
    return json({ ok: true });
  });

  // ─────────── Staff ───────────
  r.get("/api/staff", "staff.view", async (c) => json({ staff: await all(c.env.DB, "SELECT s.*, u.username FROM staff s LEFT JOIN users u ON u.id = s.user_id ORDER BY s.active DESC, s.name") }));
  const staffSchema = z.object({ name: str(100).min(2), designation: str(100).min(2), phone, email, userId: z.string().max(60).nullable(), joinedOn: z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]), active: z.boolean() });
  r.post("/api/staff", "staff.write", async (c) => {
    const b = await readJson(c.req, staffSchema);
    const id = newId("stf");
    await runBatch(c.env.DB, [
      c.env.DB.prepare("INSERT INTO staff(id, name, designation, phone, email, user_id, joined_on, active) VALUES (?,?,?,?,?,?,?,?)").bind(id, b.name, b.designation, b.phone, b.email, b.userId, b.joinedOn || null, b.active ? 1 : 0),
      auditStmt(c, "staff_created", "staff", id, undefined, b),
    ]);
    return json({ id }, 201);
  });
  r.put("/api/staff/:id", "staff.write", async (c) => {
    const b = await readJson(c.req, staffSchema);
    const before = await first(c.env.DB, "SELECT * FROM staff WHERE id = ?", c.params.id);
    if (!before) throw notFound("Staff member");
    await runBatch(c.env.DB, [
      c.env.DB.prepare("UPDATE staff SET name=?, designation=?, phone=?, email=?, user_id=?, joined_on=?, active=? WHERE id=?").bind(b.name, b.designation, b.phone, b.email, b.userId, b.joinedOn || null, b.active ? 1 : 0, c.params.id),
      auditStmt(c, "staff_updated", "staff", c.params.id, before, b),
    ]);
    return json({ ok: true });
  });

  // ─────────── Treatment catalogue ───────────
  r.get("/api/catalogue", "auth", async (c) => {
    const activeOnly = qp(c.url, "active") === "1";
    return json({ items: await all(c.env.DB, `SELECT * FROM treatment_catalogue ${activeOnly ? "WHERE active = 1" : ""} ORDER BY category, name`) });
  });
  const catSchema = z.object({
    code: z.string().trim().min(2).max(12).regex(/^[A-Z0-9-]+$/, "Uppercase letters and numbers"),
    name: str(120).min(2), category: z.enum(TREATMENT_CATEGORIES),
    pricePaise: z.number().int().min(0).max(100_000_000), taxBp: z.number().int().min(0).max(5000), active: z.boolean(),
  });
  r.post("/api/catalogue", "catalogue.write", async (c) => {
    const b = await readJson(c.req, catSchema);
    const id = newId("tc");
    await runBatch(c.env.DB, [
      c.env.DB.prepare("INSERT INTO treatment_catalogue(id, code, name, category, price_paise, tax_bp, active, updated_at) VALUES (?,?,?,?,?,?,?,?)").bind(id, b.code, b.name, b.category, b.pricePaise, b.taxBp, b.active ? 1 : 0, nowIso()),
      auditStmt(c, "catalogue_created", "treatment_catalogue", id, undefined, b),
    ]);
    return json({ id }, 201);
  });
  r.put("/api/catalogue/:id", "catalogue.write", async (c) => {
    const b = await readJson(c.req, catSchema);
    const before = await first(c.env.DB, "SELECT * FROM treatment_catalogue WHERE id = ?", c.params.id);
    if (!before) throw notFound("Treatment");
    await runBatch(c.env.DB, [
      c.env.DB.prepare("UPDATE treatment_catalogue SET code=?, name=?, category=?, price_paise=?, tax_bp=?, active=?, updated_at=? WHERE id=?").bind(b.code, b.name, b.category, b.pricePaise, b.taxBp, b.active ? 1 : 0, nowIso(), c.params.id),
      auditStmt(c, "catalogue_updated", "treatment_catalogue", c.params.id, before, b),
    ]);
    return json({ ok: true });
  });

  /** Set one GST rate on every treatment in the price list (e.g. 18%). Audited with the previous rates. */
  r.put("/api/catalogue-gst", "catalogue.write", async (c) => {
    const b = await readJson(c.req, z.object({ taxBp: z.number().int().refine((v) => [0, 500, 1200, 1800, 2800].includes(v), "Choose 0, 5, 12, 18 or 28%") }));
    const before = await all<{ id: string; tax_bp: number }>(c.env.DB, "SELECT id, tax_bp FROM treatment_catalogue WHERE tax_bp <> ?", b.taxBp);
    await runBatch(c.env.DB, [
      c.env.DB.prepare("UPDATE treatment_catalogue SET tax_bp = ?, updated_at = ? WHERE tax_bp <> ?").bind(b.taxBp, nowIso(), b.taxBp),
      auditStmt(c, "catalogue_gst_all", "treatment_catalogue", "*", { changed: before }, b),
    ]);
    return json({ ok: true, changed: before.length });
  });

  // ─────────── Audit logs (read-only; table is append-only at the database level) ───────────
  r.get("/api/audit-logs", "audit.view", async (c) => {
    const where: string[] = [];
    const binds: unknown[] = [];
    const q = qp(c.url, "q"), entity = qp(c.url, "entity"), from = qp(c.url, "from"), to = qp(c.url, "to"), user = qp(c.url, "user");
    if (q) { where.push("(action LIKE ? ESCAPE '\\' OR entity_id LIKE ? ESCAPE '\\' OR username LIKE ? ESCAPE '\\')"); const l = `%${likeEscape(q)}%`; binds.push(l, l, l); }
    if (entity) { where.push("entity = ?"); binds.push(entity); }
    if (user) { where.push("user_id = ?"); binds.push(user); }
    if (/^\d{4}-\d{2}-\d{2}$/.test(from)) { where.push("date(at, '+330 minutes') >= ?"); binds.push(from); }
    if (/^\d{4}-\d{2}-\d{2}$/.test(to)) { where.push("date(at, '+330 minutes') <= ?"); binds.push(to); }
    const limit = qint(c.url, "limit", 50, 1, 200), offset = qint(c.url, "offset", 0, 0, 1_000_000);
    const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const rows = await all(c.env.DB, `SELECT * FROM audit_logs ${w} ORDER BY id DESC LIMIT ? OFFSET ?`, ...binds, limit, offset);
    const total = await first<{ n: number }>(c.env.DB, `SELECT COUNT(*) n FROM audit_logs ${w}`, ...binds);
    return json({ logs: rows, total: total?.n ?? 0 });
  });

  // ─────────── Print jobs ───────────
  r.post("/api/print-jobs", "print.use", async (c) => {
    const b = await readJson(c.req, z.object({ docType: z.enum(["invoice", "receipt", "case_sheet", "prescription", "referral", "estimate", "consent", "patient_summary", "dental_chart", "test", "report"]), docId: z.string().max(80), docLabel: str(120), paper: z.enum(["A4", "A5", "80mm", "58mm"]), printer: str(100), copies: z.number().int().min(1).max(10) }));
    const prior = b.docType === "test" ? null : await first(c.env.DB, "SELECT 1 FROM print_jobs WHERE doc_type = ? AND doc_id = ? LIMIT 1", b.docType, b.docId);
    const id = newId("prt");
    await c.env.DB.prepare("INSERT INTO print_jobs(id, doc_type, doc_id, doc_label, paper, printer, copies, is_reprint, printed_by, printed_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .bind(id, b.docType, b.docId, b.docLabel, b.paper, b.printer, b.copies, prior ? 1 : 0, c.user.id, nowIso()).run();
    return json({ id, isReprint: !!prior }, 201);
  });
  r.get("/api/print-jobs", "print.use", async (c) => {
    const limit = qint(c.url, "limit", 50, 1, 200), offset = qint(c.url, "offset", 0, 0, 1_000_000);
    const rows = await all(c.env.DB, "SELECT p.*, u.full_name AS printed_by_name FROM print_jobs p LEFT JOIN users u ON u.id = p.printed_by ORDER BY printed_at DESC LIMIT ? OFFSET ?", limit, offset);
    return json({ jobs: rows });
  });

  // Guard against unknown keys silently passing.
  r.get("/api/settings/:key", "settings.manage", async (c) => {
    const row = await first<{ value: string }>(c.env.DB, "SELECT value FROM settings WHERE key = ?", c.params.key);
    if (!row) throw notFound("Setting");
    return json({ value: JSON.parse(row.value) });
  });
  void conflict;
}
