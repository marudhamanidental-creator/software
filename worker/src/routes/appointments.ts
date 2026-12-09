import { z } from "zod";
import { APPOINTMENT_TRANSITIONS, type AppointmentStatus } from "../../../shared/domain";
import { rateLimit } from "../lib/auth";
import { newId, timingSafeEqual } from "../lib/crypto";
import { addDays, all, auditStmt, bumpCounter, counterExpr, DATE_RE, first, getSetting, guard, istNowTime, istToday, normMobile, normName, nowIso, runBatch } from "../lib/db";
import { badRequest, conflict, HttpError, json, notFound, qp, readJson, type Ctx, type Router } from "../lib/http";

interface ApptSettings { slotMinutes: number; open: string; close: string; closedSundays: number[] }
const toMin = (s: string) => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };
const fromMin = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
/** Doctor ids used by the public website booking form → doctor records here. */
const WEBSITE_DOCTOR_IDS: Record<string, string> = { "dr-c-marudhamani": "doc_marudhamani", "dr-m-sri-arun-karthik": "doc_arunkarthik" };
const DAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

export function isClosedDay(date: string, closedSundays: number[]) {
  const d = new Date(`${date}T00:00:00Z`);
  return d.getUTCDay() === 0 && closedSundays.includes(Math.ceil(d.getUTCDate() / 7));
}

/** Slots for a date and doctor, marking those already taken (non-cancelled bookings overlapping the slot). */
export async function computeSlots(c: Pick<Ctx, "env">, date: string, doctorId: string | null) {
  const s = await getSetting<ApptSettings>(c.env, "appointments");
  if (isClosedDay(date, s.closedSundays ?? [])) return { closed: true, slots: [] as { time: string; available: boolean }[] };
  let open = toMin(s.open), close = toMin(s.close);
  if (doctorId) {
    const doc = await first<{ availability: string; active: number }>(c.env.DB, "SELECT availability, active FROM doctors WHERE id = ?", doctorId);
    if (!doc || !doc.active) return { closed: true, slots: [] };
    const day = JSON.parse(doc.availability || "{}")[DAY_KEYS[new Date(`${date}T00:00:00Z`).getUTCDay()]] as string[] | undefined;
    if (day && day.length === 0) return { closed: true, slots: [] };
    if (day?.length === 2) { open = Math.max(open, toMin(day[0])); close = Math.min(close, toMin(day[1])); }
  }
  const booked = await all<{ start_time: string; duration_min: number }>(c.env.DB,
    `SELECT start_time, duration_min FROM appointments WHERE date = ? AND status NOT IN ('cancelled','no_show') ${doctorId ? "AND (doctor_id = ? OR doctor_id IS NULL)" : ""}`, ...(doctorId ? [date, doctorId] : [date]));
  const step = s.slotMinutes || 30;
  const today = istToday();
  const nowM = toMin(istNowTime());
  const slots: { time: string; available: boolean }[] = [];
  for (let m = open; m + step <= close; m += step) {
    const taken = booked.some((b) => { const bs = toMin(b.start_time); return m < bs + b.duration_min && bs < m + step; });
    const past = date < today || (date === today && m <= nowM);
    slots.push({ time: fromMin(m), available: !taken && !past });
  }
  return { closed: false, slots };
}

const apptSchema = z.object({
  patientId: z.string().max(60).nullable(),
  requestName: z.string().trim().max(100).default(""),
  requestMobile: z.string().trim().max(20).default(""),
  doctorId: z.string().max(60).nullable(),
  date: z.string().regex(DATE_RE),
  startTime: z.string().regex(/^\d{2}:\d{2}$/),
  durationMin: z.number().int().min(5).max(240),
  kind: z.enum(["scheduled", "walk_in", "follow_up"]),
  reason: z.string().trim().max(300),
  notes: z.string().trim().max(1000),
  allowOverlap: z.boolean().default(false),
});

async function overlapCheck(c: Ctx, date: string, start: string, duration: number, doctorId: string | null, excludeId?: string) {
  if (!doctorId) return [];
  const rows = await all<{ id: string; appt_no: string; start_time: string; duration_min: number }>(c.env.DB,
    "SELECT id, appt_no, start_time, duration_min FROM appointments WHERE date = ? AND doctor_id = ? AND status NOT IN ('cancelled','no_show','completed') AND id <> ?", date, doctorId, excludeId ?? "");
  const s = toMin(start);
  return rows.filter((r) => s < toMin(r.start_time) + r.duration_min && toMin(r.start_time) < s + duration);
}

export function registerAppointments(r: Router) {
  r.get("/api/appointments", "appointments.view", async (c) => {
    const from = qp(c.url, "from") || istToday(), to = qp(c.url, "to") || from;
    if (!DATE_RE.test(from) || !DATE_RE.test(to)) throw badRequest("Invalid date range");
    if (addDays(from, 92) < to) throw badRequest("Range too large");
    const where = ["a.date BETWEEN ? AND ?"], binds: unknown[] = [from, to];
    const doctor = qp(c.url, "doctorId"), status = qp(c.url, "status"), patient = qp(c.url, "patientId");
    if (doctor) { where.push("a.doctor_id = ?"); binds.push(doctor); }
    if (status) { where.push("a.status = ?"); binds.push(status); }
    if (patient) { where.length = 0; binds.length = 0; where.push("a.patient_id = ?"); binds.push(patient); }
    const rows = await all(c.env.DB, `SELECT a.*, p.name AS patient_name, p.patient_no, p.mobile AS patient_mobile, d.name AS doctor_name, d.color AS doctor_color
      FROM appointments a LEFT JOIN patients p ON p.id = a.patient_id LEFT JOIN doctors d ON d.id = a.doctor_id WHERE ${where.join(" AND ")} ORDER BY a.date ${patient ? "DESC" : "ASC"}, a.start_time LIMIT 500`, ...binds);
    return json({ appointments: rows });
  });

  r.get("/api/appointments/slots", "appointments.view", async (c) => {
    const date = qp(c.url, "date");
    if (!DATE_RE.test(date)) throw badRequest("Invalid date");
    return json(await computeSlots(c, date, qp(c.url, "doctorId") || null));
  });

  r.post("/api/appointments", "appointments.write", async (c) => {
    const b = await readJson(c.req, apptSchema);
    if (!b.patientId && (!b.requestName || normMobile(b.requestMobile).length !== 10)) throw new HttpError(422, "Choose a registered patient, or enter a name and 10-digit mobile", { fieldErrors: { patientId: "Required" } });
    if (b.patientId && !(await first(c.env.DB, "SELECT 1 FROM patients WHERE id = ?", b.patientId))) throw badRequest("Patient not found");
    if (b.doctorId && !(await first(c.env.DB, "SELECT 1 FROM doctors WHERE id = ? AND active = 1", b.doctorId))) throw badRequest("Doctor not found or inactive");
    if (b.kind !== "walk_in" && b.date < istToday()) throw badRequest("Appointments cannot be booked in the past");
    const clashes = await overlapCheck(c, b.date, b.startTime, b.durationMin, b.doctorId);
    if (clashes.length && !b.allowOverlap) throw conflict(`This time overlaps ${clashes.map((x) => `${x.appt_no} at ${x.start_time}`).join(", ")}. Choose another slot or confirm double-booking.`, { clashes });
    const id = newId("apt");
    const status: AppointmentStatus = b.kind === "walk_in" ? "checked_in" : "confirmed";
    const res = await runBatch(c.env.DB, [
      bumpCounter(c.env.DB, "appointment"),
      c.env.DB.prepare(`INSERT INTO appointments(id, appt_no, patient_id, request_name, request_mobile, doctor_id, date, start_time, duration_min, kind, status, reason, notes, source, created_by, created_at, updated_at)
        VALUES (?, ${counterExpr("appointment")}, ?,?,?,?,?,?,?,?,?,?,?, 'desk', ?,?,?) RETURNING appt_no`)
        .bind(id, b.patientId, b.requestName, normMobile(b.requestMobile), b.doctorId, b.date, b.startTime, b.durationMin, b.kind, status, b.reason, b.notes, c.user.id, nowIso(), nowIso()),
      auditStmt(c, "appointment_created", "appointment", id, undefined, b),
    ]);
    return json({ id, apptNo: (res[1].results?.[0] as any)?.appt_no }, 201);
  });

  r.get("/api/appointments/:id", "appointments.view", async (c) => {
    const a = await first(c.env.DB, "SELECT a.*, p.name AS patient_name, p.patient_no, p.mobile AS patient_mobile, d.name AS doctor_name FROM appointments a LEFT JOIN patients p ON p.id = a.patient_id LEFT JOIN doctors d ON d.id = a.doctor_id WHERE a.id = ?", c.params.id);
    if (!a) throw notFound("Appointment");
    return json({ appointment: a });
  });

  // Reschedule / edit details (not status).
  r.put("/api/appointments/:id", "appointments.write", async (c) => {
    const b = await readJson(c.req, apptSchema.omit({ kind: true }));
    const a = await first<any>(c.env.DB, "SELECT * FROM appointments WHERE id = ?", c.params.id);
    if (!a) throw notFound("Appointment");
    if (["completed", "cancelled", "no_show"].includes(a.status)) throw conflict("Closed appointments cannot be changed. Book a new appointment.");
    if (b.date < istToday()) throw badRequest("Cannot move an appointment into the past");
    if (b.patientId && !(await first(c.env.DB, "SELECT 1 FROM patients WHERE id = ?", b.patientId))) throw badRequest("Patient not found");
    const clashes = await overlapCheck(c, b.date, b.startTime, b.durationMin, b.doctorId, c.params.id);
    if (clashes.length && !b.allowOverlap) throw conflict(`This time overlaps ${clashes.map((x) => `${x.appt_no} at ${x.start_time}`).join(", ")}.`, { clashes });
    const rescheduled = a.date !== b.date || a.start_time !== b.startTime;
    await runBatch(c.env.DB, [
      c.env.DB.prepare("UPDATE appointments SET patient_id=?, request_name=?, request_mobile=?, doctor_id=?, date=?, start_time=?, duration_min=?, reason=?, notes=?, reminder_sent_at = CASE WHEN ? THEN NULL ELSE reminder_sent_at END, updated_at=? WHERE id=?")
        .bind(b.patientId, b.requestName, normMobile(b.requestMobile), b.doctorId, b.date, b.startTime, b.durationMin, b.reason, b.notes, rescheduled ? 1 : 0, nowIso(), c.params.id),
      auditStmt(c, rescheduled ? "appointment_rescheduled" : "appointment_updated", "appointment", c.params.id, a, b),
    ]);
    return json({ ok: true });
  });

  r.post("/api/appointments/:id/status", "appointments.write", async (c) => {
    const b = await readJson(c.req, z.object({ status: z.enum(["pending", "confirmed", "checked_in", "in_consultation", "completed", "cancelled", "no_show"]), reason: z.string().trim().max(300).default("") }));
    const a = await first<any>(c.env.DB, "SELECT * FROM appointments WHERE id = ?", c.params.id);
    if (!a) throw notFound("Appointment");
    const allowed = APPOINTMENT_TRANSITIONS[a.status as AppointmentStatus] ?? [];
    if (!allowed.includes(b.status)) throw conflict(`Cannot change status from ${a.status} to ${b.status}`);
    if (b.status === "cancelled" && b.reason.length < 3) throw badRequest("Give a cancellation reason");
    if (["checked_in", "in_consultation", "completed"].includes(b.status) && !a.patient_id) throw badRequest("Register the patient (or link an existing profile) before check-in");
    const stmts = [
      c.env.DB.prepare("UPDATE appointments SET status = ?, cancel_reason = CASE WHEN ? = 'cancelled' THEN ? ELSE cancel_reason END, updated_at = ? WHERE id = ? AND status = ?").bind(b.status, b.status, b.reason, nowIso(), c.params.id, a.status),
      guard(c.env.DB, "changes() = 1"),
      auditStmt(c, "appointment_status", "appointment", c.params.id, { status: a.status }, b),
    ];
    // Check-in opens a visit record for the day (one per appointment).
    let visitId: string | null = null;
    if (b.status === "checked_in") {
      const existing = await first<{ id: string }>(c.env.DB, "SELECT id FROM visits WHERE appointment_id = ?", c.params.id);
      if (!existing) {
        visitId = newId("vis");
        stmts.push(bumpCounter(c.env.DB, "visit"));
        stmts.push(c.env.DB.prepare(`INSERT INTO visits(id, visit_no, patient_id, doctor_id, appointment_id, visit_date, purpose, created_by, created_at) VALUES (?, ${counterExpr("visit")}, ?,?,?,?,?,?,?)`)
          .bind(visitId, a.patient_id, a.doctor_id, c.params.id, istToday(), a.reason, c.user.id, nowIso()));
      } else visitId = existing.id;
    }
    if (b.status === "completed") stmts.push(c.env.DB.prepare("UPDATE visits SET status = 'closed' WHERE appointment_id = ?").bind(c.params.id));
    await runBatch(c.env.DB, stmts, "The appointment status changed meanwhile. Refresh and try again.");
    return json({ ok: true, visitId });
  });

  // Convert a website request into a registered-patient booking.
  r.post("/api/appointments/:id/link-patient", "appointments.write", async (c) => {
    const b = await readJson(c.req, z.object({ patientId: z.string().max(60) }));
    if (!(await first(c.env.DB, "SELECT 1 FROM patients WHERE id = ?", b.patientId))) throw badRequest("Patient not found");
    const res = await c.env.DB.prepare("UPDATE appointments SET patient_id = ?, updated_at = ? WHERE id = ?").bind(b.patientId, nowIso(), c.params.id).run();
    if (!res.meta.changes) throw notFound("Appointment");
    await auditStmt(c, "appointment_patient_linked", "appointment", c.params.id, undefined, b).run();
    return json({ ok: true });
  });

  // ─────────── Public website API ───────────
  // CORS-restricted to the clinic website origins, rate-limited per IP, and write-only: it can create a
  // *pending request* and read which times are taken, never any patient data. Server-to-server callers
  // (e.g. the existing Google Apps Script) authenticate with the WEBSITE_API_KEY secret instead.
  const publicSchema = z.object({
    name: z.string().trim().min(2).max(100),
    mobile: z.string().trim().transform(normMobile).pipe(z.string().regex(/^[6-9]\d{9}$/, "Enter a valid mobile number")),
    email: z.union([z.literal(""), z.string().trim().max(200).email()]).default(""),
    date: z.string().regex(DATE_RE),
    time: z.string().regex(/^\d{2}:\d{2}$/),
    doctor: z.string().max(60).default(""),
    category: z.string().trim().max(100).default(""),
    message: z.string().trim().max(1000).default(""),
    website: z.string().max(200).default(""), // honeypot
    consent: z.literal(true, { message: "Consent is required" }),
    reference: z.string().max(40).default(""),
  });

  r.post("/api/public/appointment-requests", "public", async (c) => {
    const key = c.req.headers.get("x-api-key");
    const trustedServer = !!(key && c.env.WEBSITE_API_KEY && timingSafeEqual(key, c.env.WEBSITE_API_KEY));
    if (!trustedServer) {
      const origin = c.req.headers.get("origin") || "";
      const allowed = c.env.WEBSITE_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean);
      if (!allowed.includes(origin)) throw new HttpError(403, "Origin not allowed");
      if (!(await rateLimit(c.env, `webappt:${c.ip}`, 5, 3600))) throw new HttpError(429, "Too many requests. Please call the clinic.");
    }
    const b = await readJson(c.req, publicSchema);
    if (b.website) return json({ ok: true, id: "received" }, 201); // silently drop bots
    if (b.date < istToday() || b.date > addDays(istToday(), 90)) throw badRequest("Choose a date within the next 90 days");
    const doctorId = WEBSITE_DOCTOR_IDS[b.doctor] ?? (b.doctor.startsWith("doc_") ? b.doctor : "");
    const doctor = doctorId ? await first<{ id: string }>(c.env.DB, "SELECT id FROM doctors WHERE id = ? AND active = 1", doctorId) : null;
    const slots = await computeSlots(c, b.date, doctor?.id ?? null);
    if (slots.closed) throw conflict("The clinic is closed on that day");
    if (!slots.slots.find((s) => s.time === b.time && s.available)) throw conflict("That time is no longer available", { conflict: true });
    // Match an existing patient by mobile + name so the desk can link quickly.
    const match = await first<{ id: string }>(c.env.DB, "SELECT id FROM patients WHERE mobile = ? AND name_norm = ? LIMIT 1", b.mobile, normName(b.name));
    const id = newId("apt");
    const res = await runBatch(c.env.DB, [
      bumpCounter(c.env.DB, "appointment"),
      c.env.DB.prepare(`INSERT INTO appointments(id, appt_no, patient_id, request_name, request_mobile, request_email, doctor_id, date, start_time, duration_min, kind, status, reason, notes, source, created_at, updated_at)
        VALUES (?, ${counterExpr("appointment")}, ?,?,?,?,?,?,?, 30, 'web_request', 'pending', ?, ?, 'website', ?, ?) RETURNING appt_no`)
        .bind(id, match?.id ?? null, b.name, b.mobile, b.email, doctor?.id ?? null, b.date, b.time, b.category, [b.message, b.reference && `Website ref: ${b.reference}`].filter(Boolean).join("\n"), nowIso(), nowIso()),
      c.env.DB.prepare("INSERT INTO sync_events(source, status, detail) VALUES ('website', 'ok', ?)").bind(`Appointment request for ${b.date} ${b.time}`),
      auditStmt({ env: c.env, ip: c.ip, user: null }, "web_appointment_request", "appointment", id, undefined, { date: b.date, time: b.time, via: trustedServer ? "server" : "browser" }),
    ]);
    return json({ ok: true, id: (res[1].results?.[0] as any)?.appt_no }, 201, corsHeaders(c));
  });

  r.get("/api/public/slots", "public", async (c) => {
    const origin = c.req.headers.get("origin") || "";
    const allowed = c.env.WEBSITE_ORIGINS.split(",").map((s) => s.trim());
    if (origin && !allowed.includes(origin)) throw new HttpError(403, "Origin not allowed");
    if (!(await rateLimit(c.env, `webslots:${c.ip}`, 60, 3600))) throw new HttpError(429, "Too many requests");
    const date = qp(c.url, "date");
    if (!DATE_RE.test(date)) throw badRequest("Invalid date");
    const dq = qp(c.url, "doctor");
    const s = await computeSlots(c, date, WEBSITE_DOCTOR_IDS[dq] ?? (dq.startsWith("doc_") ? dq : null));
    return json({ ok: true, closed: s.closed, unavailable: s.slots.filter((x) => !x.available).map((x) => x.time) }, 200, corsHeaders(c));
  });
}

export function corsHeaders(c: Pick<Ctx, "req" | "env">): Record<string, string> {
  const origin = c.req.headers.get("origin") || "";
  const allowed = c.env.WEBSITE_ORIGINS.split(",").map((s) => s.trim());
  return allowed.includes(origin) ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : {};
}
