/**
 * Monthly backup engine.
 *
 * Layout in the BACKUPS R2 bucket (never public; separate bucket from patient files):
 *   MARUDHAMANI_DENTAL_BACKUPS/<YYYY>/<YYYY_MM>/DATABASE/database_backup.sql.enc
 *                                            /PATIENT_RECORDS/patient_records.csv.enc
 *                                            /CASE_SHEETS/case_sheets.pdf.enc
 *                                            /FINANCIAL/invoices.csv.enc, payments.csv.enc
 *                                            /DOCUMENTS/archived_documents.zip.enc (+ _partN)
 *                                            /REPORTS/monthly_summary.pdf.enc
 *                                            /MANIFEST/backup_manifest.json
 *   MARUDHAMANI_DENTAL_BACKUPS/BACKUP_LOGS/<YYYY_MM>_<id>.json
 *
 * Every file except the manifest is encrypted with AES-256-GCM (BACKUP_ENCRYPTION_KEY secret; the object
 * path is bound as additional authenticated data). A backup is only marked successful after every object
 * has been read back from R2 and its ciphertext and plaintext SHA-256 checksums verified.
 *
 * Documents are archived incrementally: each document goes into the backup of the month it first appears
 * in, and DOCUMENTS archives are never removed by retention cleanup, so the set of archives always holds
 * every original document exactly once (this keeps the 500 MB budget realistic).
 */
import { BACKUP_FILES, BACKUP_ROOT, backupName, backupPeriod, backupPrefix, planRetention, PAYMENT_METHOD_LABELS } from "../../shared/domain";
import { formatINR } from "../../shared/money";
import type { Env } from "./env";
import { decryptBackup, encryptBackup, newId, randomToken, sha256Hex } from "./lib/crypto";
import { all, first, getSetting, istDate, monthRange, nowIso } from "./lib/db";
import { emailLayout, htmlEsc, queueEmail, deliverOutbox } from "./lib/email";
import { buildZip, readZip, toCsv } from "./lib/files";
import { needBucket } from "./lib/http";
import { PdfDoc } from "./lib/pdf";
import { addCaseSheet } from "./routes/documents";

/** The backup bucket; throws a clear 503 when cloud backup storage (R2) is not set up. */
const bucket = (env: Env) => needBucket(env.BACKUPS, "backups");

export interface BackupSettings { dayOfMonth: number; hourUtc: number; keepFullBackups: number; keepSummaries: number; adminEmails: string[]; linkTtlHours: number; enabled: boolean }

/** Tables in foreign-key dependency order. Unknown tables are appended at the end. */
const TABLE_ORDER = ["d1_migrations", "settings", "counters", "doctors", "users", "sessions", "rate_limits", "staff", "idempotency_keys", "audit_logs", "patients", "medical_histories", "dental_histories", "appointments", "visits", "case_sheets", "case_sheet_addenda", "dental_charts", "consultations", "treatment_catalogue", "treatment_plans", "treatment_plan_items", "treatment_sessions", "prescriptions", "referrals", "attachments", "invoices", "invoice_items", "payments", "payment_lines", "refunds", "credit_notes", "expenses", "print_jobs", "email_outbox", "backups", "backup_download_tokens", "backup_document_store", "storage_snapshots", "sync_events"];
/** Volatile security tables: schema is backed up, rows are not. */
const SKIP_DATA = new Set(["sessions", "rate_limits", "idempotency_keys", "backup_download_tokens"]);
const DOC_PART_LIMIT = 40 * 1024 * 1024;

const enc = new TextEncoder();
const oneLine = (sql: string) => sql.split("\n").map((l) => l.replace(/--.*$/, "")).join(" ").replace(/\s+/g, " ").trim();

function sqlValue(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "NULL";
  if (typeof v === "bigint") return v.toString();
  if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) {
    const b = v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array((v as ArrayBufferView).buffer);
    return `X'${[...b].map((x) => x.toString(16).padStart(2, "0")).join("")}'`;
  }
  if (Array.isArray(v)) return `X'${v.map((x: number) => x.toString(16).padStart(2, "0")).join("")}'`;
  const s = String(v);
  // Keep one statement per line: text with line breaks is hex-encoded.
  if (/[\r\n]/.test(s)) return `CAST(X'${[...enc.encode(s)].map((x) => x.toString(16).padStart(2, "0")).join("")}' AS TEXT)`;
  return `'${s.replace(/'/g, "''")}'`;
}

/** Full logical dump of the D1 database, one statement per line. */
export async function dumpDatabase(db: D1Database): Promise<{ sql: string; counts: Record<string, number> }> {
  const objs = await all<{ type: string; name: string; tbl_name: string; sql: string | null }>(db,
    "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'");
  const tables = objs.filter((o) => o.type === "table").map((o) => o.name);
  tables.sort((a, b) => (TABLE_ORDER.indexOf(a) + 1 || 999) - (TABLE_ORDER.indexOf(b) + 1 || 999));
  const out: string[] = [
    `-- ${backupName("dump")} SQL dump generated ${nowIso()}`,
    "-- Restore into an EMPTY D1 database: wrangler d1 execute <db> --remote --file database_backup.sql",
    "PRAGMA defer_foreign_keys = true;",
  ];
  for (const t of tables) out.push(`${oneLine(objs.find((o) => o.name === t)!.sql!)};`);
  const counts: Record<string, number> = {};
  for (const t of tables) {
    counts[t] = 0;
    if (SKIP_DATA.has(t)) continue;
    for (let offset = 0; ; offset += 500) {
      const rows = (await db.prepare(`SELECT * FROM "${t}" ORDER BY rowid LIMIT 500 OFFSET ${offset}`).all<Record<string, unknown>>()).results ?? [];
      if (!rows.length) break;
      const cols = Object.keys(rows[0]);
      for (const r of rows) out.push(`INSERT INTO "${t}" (${cols.map((c) => `"${c}"`).join(",")}) VALUES (${cols.map((c) => sqlValue(r[c])).join(",")});`);
      counts[t] += rows.length;
      if (rows.length < 500) break;
    }
  }
  for (const o of objs.filter((o) => o.type === "index")) out.push(`${oneLine(o.sql!)};`);
  for (const o of objs.filter((o) => o.type === "trigger")) out.push(`${oneLine(o.sql!)};`);
  return { sql: out.join("\n") + "\n", counts };
}

/** Splits a dump produced by dumpDatabase into statements. */
export function splitDump(sql: string): string[] {
  return sql.split("\n").filter((l) => l.trim() && !l.startsWith("--"));
}

async function financialTotals(db: D1Database) {
  return (await first<Record<string, number>>(db, `SELECT
    (SELECT COUNT(*) FROM invoices) AS invoices, (SELECT COALESCE(SUM(total_paise),0) FROM invoices) AS invoice_total_paise,
    (SELECT COUNT(*) FROM payments) AS payments, (SELECT COALESCE(SUM(amount_paise),0) FROM payments) AS payment_total_paise,
    (SELECT COALESCE(SUM(amount_paise),0) FROM refunds) AS refund_total_paise, (SELECT COUNT(*) FROM patients) AS patients`))!;
}

function previousPeriod(now: Date): string {
  return backupPeriod(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)));
}

async function summaryPdf(env: Env, period: string, clinic: Record<string, string>, extra: { dbBytes: number; docsCount: number }) {
  const { from, to } = monthRange(period.replace("_", "-"));
  const q = async (sql: string, ...b: unknown[]) => (await first<Record<string, number>>(env.DB, sql, ...b)) ?? {};
  const pat = await q(`SELECT COUNT(*) n FROM patients WHERE ${istDate("registered_at")} BETWEEN ? AND ?`, from, to);
  const appt = await all<{ status: string; n: number }>(env.DB, "SELECT status, COUNT(*) n FROM appointments WHERE date BETWEEN ? AND ? GROUP BY status", from, to);
  const cs = await q("SELECT COUNT(*) n, SUM(status='final') f FROM case_sheets WHERE sheet_date BETWEEN ? AND ?", from, to);
  const inv = await q("SELECT COUNT(*) n, COALESCE(SUM(total_paise),0) t FROM invoices WHERE status='final' AND invoice_date BETWEEN ? AND ?", from, to);
  const methods = await all<{ method: string; t: number }>(env.DB, `SELECT l.method, SUM(l.amount_paise) t FROM payment_lines l JOIN payments p ON p.id = l.payment_id WHERE l.method <> 'advance' AND ${istDate("p.received_at")} BETWEEN ? AND ? GROUP BY l.method`, from, to);
  const ref = await q(`SELECT COALESCE(SUM(amount_paise),0) t FROM refunds WHERE ${istDate("refunded_at")} BETWEEN ? AND ?`, from, to);
  const exp = await q("SELECT COALESCE(SUM(amount_paise),0) t FROM expenses WHERE status='active' AND expense_date BETWEEN ? AND ?", from, to);
  const doc = new PdfDoc("A4", { title: clinic.name || "Dental Clinic", lines: [clinic.address || ""] });
  doc.footer = `${backupName(period)} - monthly summary`;
  doc.title(`Monthly Summary - ${period.replace("_", "-")}`);
  doc.heading("Clinical activity");
  doc.kv([["New patients", String(pat.n ?? 0)], ["Case sheets", `${cs.n ?? 0} (${cs.f ?? 0} finalized)`], ["Appointments", appt.map((a) => `${a.status}: ${a.n}`).join(", ") || "0"]], 3);
  doc.heading("Finance");
  const gross = methods.reduce((a, m) => a + m.t, 0);
  doc.kv([["Invoices", `${inv.n ?? 0} (${formatINR(inv.t ?? 0)})`], ...methods.map((m) => [PAYMENT_METHOD_LABELS[m.method as keyof typeof PAYMENT_METHOD_LABELS] ?? m.method, formatINR(m.t)] as [string, string]),
    ["Gross collections", formatINR(gross)], ["Refunds", formatINR(ref.t ?? 0)], ["Net collections", formatINR(gross - (ref.t ?? 0))], ["Expenses", formatINR(exp.t ?? 0)]], 3);
  doc.heading("Backup");
  doc.kv([["Database size", `${(extra.dbBytes / 1048576).toFixed(2)} MB`], ["New documents archived", String(extra.docsCount)], ["Generated", nowIso()]], 3);
  return doc.build();
}

interface FileRec { path: string; key: string; bytes: number; encBytes: number; sha256: string; sha256Encrypted: string }

export async function runBackup(env: Env, opts: { trigger: "scheduled" | "manual"; userId?: string | null; now?: Date }): Promise<{ id: string; status: string; error?: string }> {
  if (!env.BACKUPS) return { id: "", status: "not_configured", error: "Cloud backup storage (R2) is not set up" };
  const now = opts.now ?? new Date();
  const running = await first(env.DB, "SELECT id FROM backups WHERE status IN ('running','verifying') AND started_at > ?", new Date(now.getTime() - 2 * 3600_000).toISOString());
  if (running) return { id: (running as any).id, status: "already_running" };
  const period = opts.trigger === "scheduled" ? previousPeriod(now) : backupPeriod(now);
  const prefix = opts.trigger === "scheduled" ? backupPrefix(period) : `${backupPrefix(period).slice(0, -1)}_MANUAL_${now.toISOString().slice(0, 19).replace(/[-:T]/g, "")}/`;
  const id = newId("bkp");
  await env.DB.prepare("INSERT INTO backups(id, period, trigger_kind, status, prefix, started_at, created_by) VALUES (?,?,?,'running',?,?,?)").bind(id, period, opts.trigger, prefix, nowIso(), opts.userId ?? null).run();
  await env.DB.prepare("INSERT INTO audit_logs(user_id, username, action, entity, entity_id, after_json) VALUES (?,?,?,?,?,?)").bind(opts.userId ?? null, opts.userId ? null : "system", "backup_started", "backup", id, JSON.stringify({ period, trigger: opts.trigger })).run();
  const files: FileRec[] = [];
  const settings = await getSetting<BackupSettings>(env, "backup");
  const clinic = await getSetting<Record<string, string>>(env, "clinic");

  const put = async (path: string, data: Uint8Array, plain = false) => {
    const key = `${prefix}${path}${plain ? "" : ".enc"}`;
    const body = plain ? data : await encryptBackup(data, env.BACKUP_ENCRYPTION_KEY, key);
    await bucket(env).put(key, body, { httpMetadata: { contentType: plain ? "application/json" : "application/octet-stream" }, customMetadata: { backup: id } });
    const rec = { path, key, bytes: data.length, encBytes: body.length, sha256: await sha256Hex(data), sha256Encrypted: await sha256Hex(body) };
    files.push(rec);
    return rec;
  };

  try {
    // 1. Database
    const dump = await dumpDatabase(env.DB);
    const dbBytes = enc.encode(dump.sql);
    await put(BACKUP_FILES.database, dbBytes);
    const totals = await financialTotals(env.DB);

    // 2. Patient records
    const pats = await all<any>(env.DB, "SELECT patient_no, name, gender, dob, age_years, mobile, email, address, city, emergency_name, emergency_phone, blood_group, registered_at FROM patients ORDER BY registered_at");
    await put(BACKUP_FILES.patients, enc.encode(toCsv(["Patient ID", "Name", "Gender", "DOB", "Age", "Mobile", "Email", "Address", "City", "Emergency contact", "Emergency phone", "Blood group", "Registered (UTC)"],
      pats.map((p) => [p.patient_no, p.name, p.gender, p.dob, p.age_years, p.mobile, p.email, p.address, p.city, p.emergency_name, p.emergency_phone, p.blood_group, p.registered_at]))));

    // 3. Case sheets of the period (human-readable copy; all case sheets are also in the SQL dump)
    const { from, to } = monthRange(period.replace("_", "-"));
    const sheets = await all<any>(env.DB, "SELECT cs.*, d.name AS doctor_name, d.signature_line FROM case_sheets cs LEFT JOIN doctors d ON d.id = cs.doctor_id WHERE cs.sheet_date BETWEEN ? AND ? ORDER BY cs.sheet_date, cs.case_no", from, to);
    const csDoc = new PdfDoc("A4", { title: clinic.name || "Dental Clinic", lines: [`Case sheets ${from} to ${to} - CONFIDENTIAL`] });
    csDoc.footer = `${backupName(period)} - case sheets`;
    if (!sheets.length) csDoc.paragraph("No case sheets were recorded in this period.");
    for (const [i, cs] of sheets.entries()) {
      if (i > 0) csDoc.newPage();
      const p = await first<any>(env.DB, "SELECT * FROM patients WHERE id = ?", cs.patient_id);
      const chart = cs.chart_id ? await first(env.DB, "SELECT * FROM dental_charts WHERE id = ?", cs.chart_id) : await first(env.DB, "SELECT * FROM dental_charts WHERE case_sheet_id = ? ORDER BY created_at DESC LIMIT 1", cs.id);
      const add = await all(env.DB, "SELECT a.*, u.full_name AS created_by_name FROM case_sheet_addenda a LEFT JOIN users u ON u.id = a.created_by WHERE case_sheet_id = ?", cs.id);
      addCaseSheet(csDoc, cs, p, chart, add);
    }
    await put(BACKUP_FILES.caseSheets, csDoc.build());

    // 4. Financial exports
    const invs = await all<any>(env.DB, `SELECT i.invoice_no, i.invoice_date, p.patient_no, p.name, i.subtotal_paise, i.discount_paise, i.tax_paise, i.total_paise, i.status,
      COALESCE((SELECT SUM(amount_paise) FROM payments WHERE invoice_id = i.id),0) paid, COALESCE((SELECT SUM(amount_paise) FROM refunds WHERE invoice_id = i.id),0) refunded,
      COALESCE((SELECT SUM(amount_paise) FROM credit_notes WHERE invoice_id = i.id),0) credited FROM invoices i JOIN patients p ON p.id = i.patient_id ORDER BY i.created_at`);
    await put(BACKUP_FILES.invoices, enc.encode(toCsv(["Invoice", "Date", "Patient ID", "Patient", "Subtotal (paise)", "Discount (paise)", "Tax (paise)", "Total (paise)", "Status", "Paid (paise)", "Refunded (paise)", "Credit notes (paise)", "Balance (paise)"],
      invs.map((r) => [r.invoice_no, r.invoice_date, r.patient_no, r.name, r.subtotal_paise, r.discount_paise, r.tax_paise, r.total_paise, r.status, r.paid, r.refunded, r.credited, r.status === "final" ? r.total_paise - r.credited - r.paid + r.refunded : 0]))));
    const pays = await all<any>(env.DB, `SELECT p.receipt_no, p.received_at, pt.patient_no, pt.name, i.invoice_no, l.method, l.amount_paise FROM payments p JOIN payment_lines l ON l.payment_id = p.id JOIN patients pt ON pt.id = p.patient_id LEFT JOIN invoices i ON i.id = p.invoice_id ORDER BY p.received_at`);
    await put(BACKUP_FILES.payments, enc.encode(toCsv(["Receipt", "Received (UTC)", "Patient ID", "Patient", "Invoice", "Method", "Amount (paise)"], pays.map((r) => [r.receipt_no, r.received_at, r.patient_no, r.name, r.invoice_no ?? "ADVANCE", r.method, r.amount_paise]))));

    // 5. Documents not yet archived in any backup (incremental, deduplicated by SHA-256)
    const docs = await all<any>(env.DB, "SELECT a.id, a.patient_id, a.r2_key, a.filename, a.sha256, a.size_bytes, a.kind FROM attachments a WHERE a.sha256 NOT IN (SELECT sha256 FROM backup_document_store) GROUP BY a.sha256 ORDER BY a.created_at");
    const docIndex: { attachmentId: string; patientId: string; sha256: string; entry: string; part: string }[] = [];
    let part: { name: string; data: Uint8Array }[] = [], partSize = 0, partNo = 1;
    const missing: string[] = [];
    const flush = async () => {
      if (!part.length && partNo > 1) return;
      const path = partNo === 1 ? BACKUP_FILES.documents : BACKUP_FILES.documents.replace(".zip", `_part${partNo}.zip`);
      await put(path, buildZip(part));
      part = []; partSize = 0; partNo++;
    };
    for (const d of docs) {
      const obj = await needBucket(env.FILES, "documents").get(d.r2_key);
      if (!obj) { missing.push(d.r2_key); continue; }
      const data = new Uint8Array(await obj.arrayBuffer());
      if ((await sha256Hex(data)) !== d.sha256) throw new Error(`Document ${d.id} failed its checksum in primary storage`);
      if (partSize + data.length > DOC_PART_LIMIT && part.length) await flush();
      const entry = `${d.patient_id}/${d.sha256.slice(0, 16)}_${d.filename}`;
      part.push({ name: entry, data });
      partSize += data.length;
      docIndex.push({ attachmentId: d.id, patientId: d.patient_id, sha256: d.sha256, entry, part: partNo === 1 ? BACKUP_FILES.documents : BACKUP_FILES.documents.replace(".zip", `_part${partNo}.zip`) });
    }
    if (missing.length) throw new Error(`${missing.length} document(s) are missing from primary storage: ${missing.slice(0, 3).join(", ")}`);
    await flush();

    // 6. Monthly summary
    await put(BACKUP_FILES.summary, await summaryPdf(env, period, clinic, { dbBytes: dbBytes.length, docsCount: docIndex.length }));

    // 7. Manifest (no patient-identifying content: ids, sizes and checksums only)
    const manifest = {
      format: "marudhamani-dental-backup/1", name: backupName(period), backupId: id, period, trigger: opts.trigger, prefix, createdAt: nowIso(),
      encryption: { algorithm: "AES-256-GCM", layout: "MDCB1(5 bytes) | IV(12) | ciphertext+tag", aad: "full object key" },
      tableCounts: dump.counts, financialTotals: totals, files, documents: docIndex,
    };
    await env.DB.prepare("UPDATE backups SET status = 'verifying' WHERE id = ?").bind(id).run();

    // 8. Verify every object by reading it back.
    for (const f of files) {
      const obj = await bucket(env).get(f.key);
      if (!obj) throw new Error(`Verification: ${f.path} is missing in R2`);
      const body = new Uint8Array(await obj.arrayBuffer());
      if ((await sha256Hex(body)) !== f.sha256Encrypted) throw new Error(`Verification: ${f.path} ciphertext checksum mismatch`);
      const plain = await decryptBackup(body, env.BACKUP_ENCRYPTION_KEY, f.key);
      if ((await sha256Hex(plain)) !== f.sha256) throw new Error(`Verification: ${f.path} plaintext checksum mismatch`);
      if (f.path === BACKUP_FILES.database) {
        const lines = splitDump(new TextDecoder().decode(plain));
        for (const [t, n] of Object.entries(dump.counts)) {
          const got = lines.filter((l) => l.startsWith(`INSERT INTO "${t}" `)).length;
          if (got !== n) throw new Error(`Verification: table ${t} has ${got} rows in the dump, expected ${n}`);
        }
      }
    }
    const manifestBytes = enc.encode(JSON.stringify(manifest, null, 2));
    const mkey = `${prefix}${BACKUP_FILES.manifest}`;
    await bucket(env).put(mkey, manifestBytes, { httpMetadata: { contentType: "application/json" } });
    const mcheck = await bucket(env).get(mkey);
    if (!mcheck || (await sha256Hex(new Uint8Array(await mcheck.arrayBuffer()))) !== (await sha256Hex(manifestBytes))) throw new Error("Verification: manifest mismatch");

    const docsBytes = files.filter((f) => f.path.startsWith("DOCUMENTS/")).reduce((a, f) => a + f.encBytes, 0);
    const total = files.reduce((a, f) => a + f.encBytes, 0) + manifestBytes.length;
    const stmts = [
      env.DB.prepare("UPDATE backups SET status='success', verified=1, completed_at=?, db_bytes=?, docs_bytes=?, total_bytes=?, manifest=? WHERE id=?")
        .bind(nowIso(), files.find((f) => f.path === BACKUP_FILES.database)!.encBytes, docsBytes, total, JSON.stringify({ ...manifest, documents: manifest.documents.length }), id),
      ...docIndex.map((d) => env.DB.prepare("INSERT OR IGNORE INTO backup_document_store(sha256, backup_key, size_bytes, first_backup_id, created_at) VALUES (?,?,?,?,?)").bind(d.sha256, `${prefix}${d.part}.enc#${d.entry}`, 0, id, nowIso())),
      env.DB.prepare("INSERT INTO audit_logs(user_id, username, action, entity, entity_id, after_json) VALUES (?,?,?,?,?,?)").bind(opts.userId ?? null, opts.userId ? null : "system", "backup_created", "backup", id, JSON.stringify({ period, total, files: files.length })),
    ];
    for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
    await writeLog(env, period, id, { status: "success", total, files: files.length, verified: true });
    await notifySuccess(env, id, period, settings, clinic, { dbBytes: files.find((f) => f.path === BACKUP_FILES.database)!.encBytes, docsBytes, total });
    await applyRetention(env, settings);
    return { id, status: "success" };
  } catch (e) {
    const msg = (e as Error).message || String(e);
    await env.DB.prepare("UPDATE backups SET status='failed', error=?, completed_at=? WHERE id=?").bind(msg.slice(0, 1000), nowIso(), id).run();
    await env.DB.prepare("INSERT INTO audit_logs(username, action, entity, entity_id, after_json) VALUES ('system','backup_failed','backup',?,?)").bind(id, JSON.stringify({ error: msg.slice(0, 500) })).run();
    await writeLog(env, period, id, { status: "failed", error: msg });
    await notifyFailure(env, id, period, settings, clinic, msg);
    return { id, status: "failed", error: msg };
  }
}

async function writeLog(env: Env, period: string, id: string, data: unknown) {
  try {
    await bucket(env).put(`${BACKUP_ROOT}/BACKUP_LOGS/${period}_${id}.json`, JSON.stringify({ at: nowIso(), id, period, ...(data as object) }), { httpMetadata: { contentType: "application/json" } });
  } catch { /* logging must never mask the backup result */ }
}

async function adminRecipients(env: Env, s: BackupSettings): Promise<string[]> {
  const fromSettings = (s.adminEmails ?? []).filter(Boolean);
  if (fromSettings.length) return fromSettings;
  return (await all<{ email: string }>(env.DB, "SELECT email FROM users WHERE role='admin' AND active=1 AND email <> ''")).map((r) => r.email);
}

export async function createDownloadToken(env: Env, backupId: string, ttlHours: number, userId: string | null): Promise<string> {
  const token = randomToken(32);
  await env.DB.prepare("INSERT INTO backup_download_tokens(token_hash, backup_id, user_id, expires_at, created_at) VALUES (?,?,?,?,?)")
    .bind(await sha256Hex(token), backupId, userId, new Date(Date.now() + ttlHours * 3600_000).toISOString(), nowIso()).run();
  return token;
}

const mb = (b: number) => `${(b / 1048576).toFixed(2)} MB`;

async function notifySuccess(env: Env, id: string, period: string, s: BackupSettings, clinic: Record<string, string>, sizes: { dbBytes: number; docsBytes: number; total: number }) {
  const to = await adminRecipients(env, s);
  const { storageStatus } = await import("./routes/system");
  const st = await storageStatus(env);
  const monthName = new Date(`${period.replace("_", "-")}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  const subject = `Monthly Dental Clinic Backup – ${monthName}`;
  if (!to.length) {
    await env.DB.prepare("UPDATE backups SET email_status = 'no_recipient' WHERE id = ?").bind(id).run();
    return;
  }
  for (const addr of to) {
    // One short-lived link per recipient. Opening it still requires signing in as an administrator.
    const token = await createDownloadToken(env, id, s.linkTtlHours ?? 24, null);
    const link = `${env.APP_ORIGIN}/backup-download?token=${encodeURIComponent(token)}`;
    const rows: [string, string][] = [
      ["Status", "Completed and verified"], ["Backup", backupName(period)], ["Completed", `${new Date().toISOString().replace("T", " ").slice(0, 16)} UTC`],
      ["Database backup", mb(sizes.dbBytes)], ["Document archive", mb(sizes.docsBytes)], ["Total backup size", mb(sizes.total)],
      ["Storage usage", `${mb(st.totalBytes)} of ${mb(st.budgetBytes)} (${st.usedPct.toFixed(1)}%)`], ["Integrity check", "All files read back and SHA-256 verified"],
    ];
    const html = emailLayout(subject, `<table style="width:100%;border-collapse:collapse;font-size:14px">${rows.map(([k, v]) => `<tr><td style="padding:6px 0;color:#777F85">${htmlEsc(k)}</td><td style="padding:6px 0;text-align:right"><strong>${htmlEsc(v)}</strong></td></tr>`).join("")}</table>
      <p style="margin:20px 0"><a href="${htmlEsc(link)}" style="background:#183448;color:#F7F5F0;padding:12px 20px;border-radius:999px;text-decoration:none;font-size:13px">Open secure backup download</a></p>
      <p style="font-size:12px;color:#777F85">The link expires in ${s.linkTtlHours ?? 24} hours and only works after you sign in with an administrator account.</p>
      <h2 style="font-size:15px;margin-top:24px">Restoring this backup</h2>
      <ol style="font-size:13px;line-height:1.6;padding-left:18px"><li>Sign in, open System → Cloud Backup and run <em>Test restore</em> to confirm the backup is readable.</li>
      <li>For a real recovery, download <code>DATABASE/database_backup.sql</code> from the link above.</li>
      <li>Create an empty D1 database and run <code>wrangler d1 execute &lt;db&gt; --remote --file database_backup.sql</code>.</li>
      <li>Restore documents from the DOCUMENTS archives (all months) into the files bucket, then point the Worker at the restored database. Full steps: docs/RESTORE.md.</li></ol>
      <p style="font-size:12px;color:#777F85">The monthly summary PDF is available from the same link (REPORTS/monthly_summary.pdf). Large archives are never attached to email.</p>`, clinic.name || "Dental Clinic");
    const text = `${subject}\n\n${rows.map(([k, v]) => `${k}: ${v}`).join("\n")}\n\nSecure download (sign-in required, expires in ${s.linkTtlHours ?? 24}h): ${link}\n\nRestore: see docs/RESTORE.md or System > Cloud Backup > Test restore.`;
    await queueEmail(env, addr, subject, html, text, "backup_success", id);
  }
  await deliverOutbox(env);
  const st2 = await first<{ pending: number; sent: number; logged: number }>(env.DB, "SELECT SUM(status='pending') pending, SUM(status='sent') sent, SUM(status='logged') logged FROM email_outbox WHERE ref_id = ? AND kind = 'backup_success'", id);
  await env.DB.prepare("UPDATE backups SET email_status = ? WHERE id = ?").bind(st2?.sent ? "sent" : st2?.logged ? "logged_dev" : "retrying", id).run();
}

async function notifyFailure(env: Env, id: string, period: string, s: BackupSettings, clinic: Record<string, string>, error: string) {
  const to = await adminRecipients(env, s);
  const subject = `FAILED: Monthly Dental Clinic Backup – ${period.replace("_", "-")}`;
  for (const addr of to) {
    await queueEmail(env, addr, subject, emailLayout(subject, `<p>The backup <strong>${htmlEsc(backupName(period))}</strong> did not complete and has <strong>not</strong> been marked as successful.</p><p style="background:#F1E9DC;padding:12px;border-radius:8px;font-family:monospace;font-size:12px">${htmlEsc(error.slice(0, 500))}</p><p>Sign in and open System → Cloud Backup to retry. Previous successful backups are untouched.</p>`, clinic.name || "Dental Clinic"), `${subject}\n\n${error}`, "backup_failure", id);
  }
  await deliverOutbox(env);
  await env.DB.prepare("UPDATE backups SET email_status = ? WHERE id = ?").bind(to.length ? "failure_notified" : "no_recipient", id).run();
}

/** Deletes objects under a prefix, optionally keeping some sub-paths. Returns bytes removed. */
async function deletePrefix(env: Env, prefix: string, keep: (key: string) => boolean): Promise<number> {
  let cursor: string | undefined, removed = 0;
  do {
    const list = await bucket(env).list({ prefix, cursor, limit: 500 });
    const del = list.objects.filter((o) => !keep(o.key));
    if (del.length) await bucket(env).delete(del.map((o) => o.key));
    removed += del.reduce((a, o) => a + o.size, 0);
    cursor = list.truncated ? list.cursor : undefined;
  } while (cursor);
  return removed;
}

/** Confirms every file listed in a backup's manifest is still present with the recorded size. */
async function backupIntact(env: Env, b: { prefix: string; manifest: string | null }): Promise<boolean> {
  if (!b.manifest) return false;
  const m = JSON.parse(b.manifest) as { files: FileRec[] };
  for (const f of m.files) {
    const h = await bucket(env).head(f.key);
    if (!h || h.size !== f.encBytes) return false;
  }
  return !!(await bucket(env).head(`${b.prefix}${BACKUP_FILES.manifest}`));
}

/**
 * Retention: keep the newest N verified full backups (database + exports), keep monthly summaries for M
 * months, and NEVER delete DOCUMENTS archives (they hold the only backup copy of each original document).
 * Nothing is deleted unless all kept newer backups are confirmed intact in R2.
 */
export async function applyRetention(env: Env, s: BackupSettings): Promise<{ deleted: string[]; summariesPruned: number; skipped?: string }> {
  if (!env.BACKUPS) return { deleted: [], summariesPruned: 0, skipped: "Cloud backup storage is not set up, so there is nothing to clean up." };
  const rows = await all<any>(env.DB, "SELECT id, period, status, verified, prefix, manifest FROM backups WHERE status IN ('success','deleted') ORDER BY period DESC, started_at DESC");
  const plan = planRetention(rows.filter((r) => r.status === "success").map((r) => ({ id: r.id, period: r.period, status: r.status, verified: !!r.verified })), s.keepFullBackups ?? 3);
  if (plan.deletable.length) {
    for (const keptId of plan.kept) {
      const k = rows.find((r) => r.id === keptId);
      if (!k || !(await backupIntact(env, k))) {
        await env.DB.prepare("INSERT INTO audit_logs(username, action, entity, entity_id, after_json) VALUES ('system','backup_retention_skipped','backup',?,?)").bind(keptId, JSON.stringify({ reason: "newer backup failed integrity check" })).run();
        return { deleted: [], summariesPruned: 0, skipped: `Backup ${keptId} failed its integrity check; nothing was deleted.` };
      }
    }
  }
  const deleted: string[] = [];
  for (const bid of plan.deletable) {
    const b = rows.find((r) => r.id === bid)!;
    const freed = await deletePrefix(env, b.prefix, (key) => key.includes("/DOCUMENTS/") || key.includes("/REPORTS/") || key.includes("/MANIFEST/"));
    await env.DB.batch([
      env.DB.prepare("UPDATE backups SET status='deleted', deleted_at=?, deleted_reason=?, total_bytes = MAX(total_bytes - ?, docs_bytes) WHERE id=?").bind(nowIso(), `Retention: keep newest ${s.keepFullBackups}`, freed, bid),
      env.DB.prepare("INSERT INTO audit_logs(username, action, entity, entity_id, after_json) VALUES ('system','backup_deleted','backup',?,?)").bind(bid, JSON.stringify({ reason: "retention", freedBytes: freed, kept: "DOCUMENTS, REPORTS, MANIFEST" })),
    ]);
    deleted.push(bid);
  }
  // Monthly summaries beyond the summary retention window.
  let summariesPruned = 0;
  const periods = [...new Set(rows.map((r) => r.period))].sort().reverse();
  const oldPeriods = new Set(periods.slice(s.keepSummaries ?? 12));
  for (const r of rows.filter((x) => oldPeriods.has(x.period) && x.status === "deleted")) {
    const freed = await deletePrefix(env, `${r.prefix}REPORTS/`, () => false);
    if (freed) { summariesPruned++; await env.DB.prepare("INSERT INTO audit_logs(username, action, entity, entity_id, after_json) VALUES ('system','backup_summary_pruned','backup',?,?)").bind(r.id, JSON.stringify({ freedBytes: freed })).run(); }
  }
  // Expired download links.
  await env.DB.prepare("DELETE FROM backup_download_tokens WHERE expires_at < ?").bind(nowIso()).run();
  return { deleted, summariesPruned };
}

/**
 * Restore test: decrypts the backup, verifies checksums, loads the SQL dump into the separate RESTORE_DB
 * database and compares row counts and financial totals with the manifest. Production data is untouched.
 */
export async function testRestore(env: Env, backupId: string): Promise<{ ok: boolean; details: Record<string, unknown> }> {
  const b = await first<any>(env.DB, "SELECT * FROM backups WHERE id = ?", backupId);
  if (!b || b.status !== "success") throw new Error("Only successful backups can be restore-tested");
  const obj = await bucket(env).get(`${b.prefix}${BACKUP_FILES.manifest}`);
  if (!obj) throw new Error("Manifest missing");
  const manifest = JSON.parse(await obj.text()) as { files: FileRec[]; tableCounts: Record<string, number>; financialTotals: Record<string, number>; documents: { sha256: string; entry: string; part: string }[] };
  const details: Record<string, unknown> = {};
  const read = async (f: FileRec) => {
    const o = await bucket(env).get(f.key);
    if (!o) throw new Error(`${f.path} missing`);
    const plain = await decryptBackup(new Uint8Array(await o.arrayBuffer()), env.BACKUP_ENCRYPTION_KEY, f.key);
    if ((await sha256Hex(plain)) !== f.sha256) throw new Error(`${f.path} checksum mismatch`);
    return plain;
  };
  const dbFile = manifest.files.find((f) => f.path === BACKUP_FILES.database)!;
  const sql = new TextDecoder().decode(await read(dbFile));

  // Wipe the scratch restore database.
  const existing = await all<{ type: string; name: string }>(env.RESTORE_DB, "SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND type IN ('table','trigger')");
  const drops = [...existing.filter((o) => o.type === "trigger").map((o) => `DROP TRIGGER IF EXISTS "${o.name}"`), ...existing.filter((o) => o.type === "table").map((o) => `DROP TABLE IF EXISTS "${o.name}"`)];
  if (drops.length) await env.RESTORE_DB.batch([env.RESTORE_DB.prepare("PRAGMA defer_foreign_keys = true"), ...drops.map((d) => env.RESTORE_DB.prepare(d))]);

  const stmts = splitDump(sql);
  for (let i = 0; i < stmts.length; i += 80) await env.RESTORE_DB.batch(stmts.slice(i, i + 80).map((s) => env.RESTORE_DB.prepare(s)));
  const mismatches: string[] = [];
  for (const [t, n] of Object.entries(manifest.tableCounts)) {
    if (SKIP_DATA.has(t)) continue;
    const got = await first<{ n: number }>(env.RESTORE_DB, `SELECT COUNT(*) n FROM "${t}"`);
    if (got?.n !== n) mismatches.push(`${t}: ${got?.n} vs ${n}`);
  }
  const restoredTotals = await financialTotals(env.RESTORE_DB);
  for (const [k, v] of Object.entries(manifest.financialTotals)) if (restoredTotals[k] !== v) mismatches.push(`${k}: ${restoredTotals[k]} vs ${v}`);
  const fk = await env.RESTORE_DB.prepare("PRAGMA foreign_key_check").all().catch(() => ({ results: [] }));
  details.tablesChecked = Object.keys(manifest.tableCounts).length;
  details.rowsRestored = Object.values(manifest.tableCounts).reduce((a, n) => a + n, 0);
  details.financialTotals = restoredTotals;
  details.foreignKeyViolations = (fk.results ?? []).length;

  // Documents: every archived entry must decrypt and match its checksum.
  let docsOk = 0;
  for (const f of manifest.files.filter((x) => x.path.startsWith("DOCUMENTS/"))) {
    const entries = readZip(await read(f));
    for (const e of entries) {
      const want = manifest.documents.find((d) => d.entry === e.name);
      if (!want || (await sha256Hex(e.data)) !== want.sha256) mismatches.push(`document ${e.name}`);
      else docsOk++;
    }
  }
  details.documentsVerified = docsOk;
  for (const f of manifest.files.filter((x) => !x.path.startsWith("DOCUMENTS/") && x.path !== BACKUP_FILES.database)) await read(f);
  details.otherFilesVerified = manifest.files.length;
  details.mismatches = mismatches;
  const ok = mismatches.length === 0 && details.foreignKeyViolations === 0;
  await env.DB.prepare("UPDATE backups SET restore_tested_at = ?, restore_result = ? WHERE id = ?").bind(nowIso(), JSON.stringify({ ok, ...details }), backupId).run();
  return { ok, details };
}

/** Called hourly: runs the scheduled monthly backup when due and not yet done for the period. */
export async function maybeRunScheduledBackup(env: Env, now = new Date()): Promise<string | null> {
  if (!env.BACKUPS) return null; // no cloud storage yet: monthly backup is off, nothing is recorded as failed
  const s = await getSetting<BackupSettings>(env, "backup");
  if (!s.enabled) return null;
  if (now.getUTCDate() < (s.dayOfMonth ?? 1)) return null;
  if (now.getUTCDate() === (s.dayOfMonth ?? 1) && now.getUTCHours() < (s.hourUtc ?? 2)) return null;
  const period = previousPeriod(now);
  const done = await first(env.DB, "SELECT 1 FROM backups WHERE period = ? AND trigger_kind = 'scheduled' AND status IN ('success','running','verifying','deleted')", period);
  if (done) return null;
  // Retry failed scheduled attempts at most every 6 hours.
  const lastFail = await first<{ started_at: string }>(env.DB, "SELECT started_at FROM backups WHERE period = ? AND trigger_kind = 'scheduled' AND status = 'failed' ORDER BY started_at DESC LIMIT 1", period);
  if (lastFail && now.getTime() - Date.parse(lastFail.started_at) < 6 * 3600_000) return null;
  const r = await runBackup(env, { trigger: "scheduled", now });
  return r.status;
}
