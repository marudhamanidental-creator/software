import { maybeRunScheduledBackup, type BackupSettings } from "./backup";
import type { Env } from "./env";
import { addDays, all, first, getSetting, istToday, nowIso } from "./lib/db";
import { deliverOutbox, emailLayout, htmlEsc, queueEmail } from "./lib/email";
import { storageStatus } from "./routes/system";

async function log(env: Env, status: string, detail: string) {
  await env.DB.prepare("INSERT INTO sync_events(source, status, detail) VALUES ('cron', ?, ?)").bind(status, detail.slice(0, 500)).run();
}

/** Daily storage snapshot and threshold alerts (70/85/95% by default). Never deletes anything. */
async function checkStorage(env: Env) {
  const st = await storageStatus(env);
  const day = istToday();
  const prev = await first<{ alert_level: number; day: string }>(env.DB, "SELECT alert_level, day FROM storage_snapshots WHERE day < ? ORDER BY day DESC LIMIT 1", day);
  await env.DB.prepare("INSERT INTO storage_snapshots(day, db_bytes, docs_bytes, backup_bytes, alert_level, created_at) VALUES (?,?,?,?,?,?) ON CONFLICT(day) DO UPDATE SET db_bytes=excluded.db_bytes, docs_bytes=excluded.docs_bytes, backup_bytes=excluded.backup_bytes, alert_level=MAX(storage_snapshots.alert_level, excluded.alert_level)")
    .bind(day, st.dbBytes, st.docsBytes, st.backupBytes, st.level, nowIso()).run();
  const alreadyToday = await first(env.DB, "SELECT 1 FROM email_outbox WHERE kind = 'storage_alert' AND created_at >= ?", new Date(Date.now() - 24 * 3600_000).toISOString());
  const escalated = st.level > (prev?.alert_level ?? 0);
  if (st.level === 0 || alreadyToday || (!escalated && st.level < 3)) return;
  const s = await getSetting<BackupSettings>(env, "backup");
  const to = (s.adminEmails ?? []).length ? s.adminEmails : (await all<{ email: string }>(env.DB, "SELECT email FROM users WHERE role='admin' AND active=1 AND email <> ''")).map((r) => r.email);
  const clinic = await getSetting<{ name: string }>(env, "clinic");
  const pct = st.usedPct.toFixed(1);
  const subject = `${st.level === 3 ? "ACTION REQUIRED" : "Storage notice"}: clinic system storage at ${pct}%`;
  const body = `<p>Estimated storage use is <strong>${pct}%</strong> of the ${(st.budgetBytes / 1048576).toFixed(0)} MB budget (${(st.totalBytes / 1048576).toFixed(1)} MB used: database ${(st.dbBytes / 1048576).toFixed(1)} MB, documents ${(st.docsBytes / 1048576).toFixed(1)} MB, backups ${(st.backupBytes / 1048576).toFixed(1)} MB).</p>
    ${st.level === 3 ? "<p><strong>No patient, clinical or financial records will be deleted automatically.</strong> Please decide on archival or increasing the storage budget. Duplicate uploads are already blocked; uploads stop entirely at 100%.</p>" : ""}
    <p>Open System → Storage Management for details.</p>`;
  for (const addr of to) await queueEmail(env, addr, subject, emailLayout(subject, body, clinic.name || "Dental Clinic"), subject, "storage_alert", day);
}

async function appointmentReminders(env: Env) {
  const s = await getSetting<{ emailReminders?: boolean }>(env, "appointments");
  if (!s.emailReminders) return 0;
  const istHour = new Date(Date.now() + 330 * 60_000).getUTCHours();
  if (istHour < 10 || istHour > 19) return 0;
  const tomorrow = addDays(istToday(), 1);
  const rows = await all<any>(env.DB, `SELECT a.id, a.date, a.start_time, COALESCE(p.name, a.request_name) AS name, COALESCE(NULLIF(p.email,''), a.request_email) AS email, d.name AS doctor
    FROM appointments a LEFT JOIN patients p ON p.id = a.patient_id LEFT JOIN doctors d ON d.id = a.doctor_id
    WHERE a.date = ? AND a.status = 'confirmed' AND a.reminder_sent_at IS NULL AND COALESCE(NULLIF(p.email,''), a.request_email) <> '' LIMIT 50`, tomorrow);
  const clinic = await getSetting<{ name: string; phone: string }>(env, "clinic");
  for (const a of rows) {
    const subject = `Appointment reminder – ${clinic.name}`;
    await queueEmail(env, a.email, subject, emailLayout(subject, `<p>Dear ${htmlEsc(a.name)},</p><p>This is a reminder of your dental appointment on <strong>${htmlEsc(a.date)} at ${htmlEsc(a.start_time)}</strong>${a.doctor ? ` with ${htmlEsc(a.doctor)}` : ""}.</p><p>To reschedule, please call ${htmlEsc(clinic.phone)}.</p>`, clinic.name), `Reminder: ${a.date} ${a.start_time}`, "appointment_reminder", a.id);
    await env.DB.prepare("UPDATE appointments SET reminder_sent_at = ? WHERE id = ?").bind(nowIso(), a.id).run();
  }
  return rows.length;
}

async function cleanup(env: Env) {
  const now = nowIso();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now),
    env.DB.prepare("DELETE FROM rate_limits WHERE reset_at < ?").bind(Math.floor(Date.now() / 1000) - 3600),
    env.DB.prepare("DELETE FROM idempotency_keys WHERE created_at < ?").bind(new Date(Date.now() - 3 * 86400_000).toISOString()),
    env.DB.prepare("DELETE FROM backup_download_tokens WHERE expires_at < ?").bind(now),
    env.DB.prepare("DELETE FROM sync_events WHERE at < ?").bind(new Date(Date.now() - 90 * 86400_000).toISOString()),
  ]);
}

export async function scheduled(env: Env, cron: string) {
  const done: string[] = [];
  const step = async (name: string, fn: () => Promise<unknown>) => {
    try { const r = await fn(); done.push(`${name}:${typeof r === "object" ? JSON.stringify(r) : r ?? "ok"}`); }
    catch (e) { done.push(`${name}:ERROR ${(e as Error).message}`); console.error(name, e); }
  };
  await step("outbox", () => deliverOutbox(env));
  await step("storage", () => checkStorage(env));
  await step("reminders", () => appointmentReminders(env));
  await step("backup", () => maybeRunScheduledBackup(env));
  await step("cleanup", () => cleanup(env));
  await step("outbox2", () => deliverOutbox(env));
  await log(env, done.some((d) => d.includes("ERROR")) ? "error" : "ok", `${cron} ${done.join(" | ")}`);
}
