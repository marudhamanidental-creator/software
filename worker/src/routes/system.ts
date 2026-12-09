import { z } from "zod";
import { BACKUP_FILES } from "../../../shared/domain";
import { applyRetention, createDownloadToken, runBackup, testRestore, type BackupSettings } from "../backup";
import type { Env } from "../env";
import { decryptBackup, sha256Hex } from "../lib/crypto";
import { all, audit, auditStmt, first, getSetting, istToday, nowIso } from "../lib/db";
import { deliverOutbox } from "../lib/email";
import { badRequest, conflict, fileResponse, forbidden, HttpError, json, notFound, qp, readJson, type Router } from "../lib/http";

export interface StorageStatus {
  dbBytes: number; docsBytes: number; backupBytes: number; totalBytes: number; budgetBytes: number;
  usedPct: number; remainingBytes: number; level: 0 | 1 | 2 | 3; thresholds: number[]; monthlyGrowthBytes: number | null; docCount: number;
}

/** Storage estimate against the clinic's internal budget (default 500 MB). */
export async function storageStatus(env: Env): Promise<StorageStatus> {
  const s = await getSetting<{ budgetBytes: number; warnPct: number[] }>(env, "storage");
  const budget = s.budgetBytes ?? 500 * 1024 * 1024;
  const thresholds = s.warnPct ?? [70, 85, 95];
  const r = await env.DB.prepare("SELECT (SELECT COALESCE(SUM(size_bytes),0) FROM (SELECT size_bytes FROM attachments GROUP BY r2_key)) AS docs, (SELECT COUNT(*) FROM attachments) AS n, (SELECT COALESCE(SUM(total_bytes),0) FROM backups WHERE status IN ('success','deleted','failed')) AS backups").first<{ docs: number; n: number; backups: number }>();
  const meta = await env.DB.prepare("SELECT 1").run();
  const dbBytes = Number((meta.meta as { size_after?: number }).size_after ?? 0);
  const total = dbBytes + (r?.docs ?? 0) + (r?.backups ?? 0);
  const pct = (total / budget) * 100;
  const level = (pct >= thresholds[2] ? 3 : pct >= thresholds[1] ? 2 : pct >= thresholds[0] ? 1 : 0) as StorageStatus["level"];
  const monthAgo = await first<{ db_bytes: number; docs_bytes: number; backup_bytes: number }>(env.DB, "SELECT * FROM storage_snapshots WHERE day <= date(?, '-28 days') ORDER BY day DESC LIMIT 1", istToday());
  return {
    dbBytes, docsBytes: r?.docs ?? 0, backupBytes: r?.backups ?? 0, totalBytes: total, budgetBytes: budget, usedPct: pct,
    remainingBytes: Math.max(0, budget - total), level, thresholds, docCount: r?.n ?? 0,
    monthlyGrowthBytes: monthAgo ? total - (monthAgo.db_bytes + monthAgo.docs_bytes + monthAgo.backup_bytes) : null,
  };
}

async function resolveToken(env: Env, token: string) {
  if (!token || token.length < 20 || token.length > 100) throw new HttpError(404, "This download link is invalid");
  const row = await first<{ backup_id: string; expires_at: string }>(env.DB, "SELECT backup_id, expires_at FROM backup_download_tokens WHERE token_hash = ?", await sha256Hex(token));
  if (!row) throw new HttpError(404, "This download link is invalid");
  if (Date.parse(row.expires_at) < Date.now()) throw new HttpError(410, "This download link has expired. Create a new one from Cloud Backup.");
  return row;
}

export function registerSystem(r: Router) {
  r.get("/api/storage", "storage.view", async (c) => {
    const st = await storageStatus(c.env);
    const history = await all(c.env.DB, "SELECT * FROM storage_snapshots ORDER BY day DESC LIMIT 90");
    const byKind = await all(c.env.DB, "SELECT kind, COUNT(*) n, SUM(size_bytes) bytes FROM attachments GROUP BY kind ORDER BY bytes DESC");
    const largest = await all(c.env.DB, "SELECT a.id, a.title, a.kind, a.size_bytes, a.created_at, p.name AS patient_name, p.patient_no FROM attachments a JOIN patients p ON p.id = a.patient_id ORDER BY size_bytes DESC LIMIT 10");
    const dupes = await first<{ n: number; bytes: number }>(c.env.DB, "SELECT COUNT(*) n, COALESCE(SUM(size_bytes),0) bytes FROM attachments a WHERE EXISTS (SELECT 1 FROM attachments b WHERE b.sha256 = a.sha256 AND b.id < a.id)");
    return json({ status: st, history, byKind, largest, duplicates: dupes });
  });

  /** Scans R2 directly for an exact figure (slower; admin-triggered). */
  r.post("/api/storage/recalculate", "storage.view", async (c) => {
    const scan = async (bucket: R2Bucket) => {
      let cursor: string | undefined, bytes = 0, count = 0;
      do { const l = await bucket.list({ cursor, limit: 1000 }); for (const o of l.objects) { bytes += o.size; count++; } cursor = l.truncated ? l.cursor : undefined; } while (cursor);
      return { bytes, count };
    };
    const [files, backups] = await Promise.all([scan(c.env.FILES), scan(c.env.BACKUPS)]);
    await audit(c, "storage_recalculated", "storage", null, undefined, { files, backups });
    return json({ files, backups });
  });

  // ─────────── Backups ───────────
  r.get("/api/backups", "backup.manage", async (c) => {
    const rows = await all<any>(c.env.DB, "SELECT id, period, trigger_kind, status, prefix, started_at, completed_at, db_bytes, docs_bytes, total_bytes, verified, error, email_status, restore_tested_at, restore_result, deleted_at, deleted_reason FROM backups ORDER BY started_at DESC LIMIT 100");
    const settings = await getSetting<BackupSettings>(c.env, "backup");
    return json({ backups: rows.map((b) => ({ ...b, restore_result: b.restore_result ? JSON.parse(b.restore_result) : null })), settings });
  });

  r.get("/api/backups/:id", "backup.manage", async (c) => {
    const b = await first<any>(c.env.DB, "SELECT * FROM backups WHERE id = ?", c.params.id);
    if (!b) throw notFound("Backup");
    return json({ backup: { ...b, manifest: b.manifest ? JSON.parse(b.manifest) : null, restore_result: b.restore_result ? JSON.parse(b.restore_result) : null } });
  });

  r.post("/api/backups/run", "backup.manage", async (c) => {
    const res = await runBackup(c.env, { trigger: "manual", userId: c.user.id });
    if (res.status === "already_running") throw conflict("A backup is already running. Wait for it to finish.");
    if (res.status !== "success") return json({ ok: false, id: res.id, status: res.status, error: res.error }, 500);
    return json({ ok: true, id: res.id, status: res.status });
  });

  r.post("/api/backups/:id/test-restore", "backup.manage", async (c) => {
    try {
      const res = await testRestore(c.env, c.params.id);
      await audit(c, "backup_restore_tested", "backup", c.params.id, undefined, { ok: res.ok });
      return json(res, res.ok ? 200 : 500);
    } catch (e) {
      const msg = (e as Error).message;
      await c.env.DB.prepare("UPDATE backups SET restore_tested_at = ?, restore_result = ? WHERE id = ?").bind(nowIso(), JSON.stringify({ ok: false, error: msg }), c.params.id).run();
      await audit(c, "backup_restore_tested", "backup", c.params.id, undefined, { ok: false, error: msg });
      return json({ ok: false, error: msg }, 500);
    }
  });

  r.post("/api/backups/:id/link", "backup.manage", async (c) => {
    const b = await first<any>(c.env.DB, "SELECT status FROM backups WHERE id = ?", c.params.id);
    if (!b) throw notFound("Backup");
    if (!["success", "deleted"].includes(b.status)) throw badRequest("Only completed backups can be downloaded");
    const s = await getSetting<BackupSettings>(c.env, "backup");
    const token = await createDownloadToken(c.env, c.params.id, Math.min(s.linkTtlHours ?? 24, 24), c.user.id);
    await audit(c, "backup_link_created", "backup", c.params.id);
    return json({ token, url: `/backup-download?token=${encodeURIComponent(token)}`, expiresInHours: Math.min(s.linkTtlHours ?? 24, 24) });
  });

  /** Lists the files a download token gives access to (admin session + valid token required). */
  r.get("/api/backup-download", "backup.manage", async (c) => {
    const t = await resolveToken(c.env, qp(c.url, "token"));
    const b = await first<any>(c.env.DB, "SELECT * FROM backups WHERE id = ?", t.backup_id);
    if (!b) throw notFound("Backup");
    const files: { path: string; key: string; bytes: number; encBytes: number }[] = [];
    let cursor: string | undefined;
    do {
      const l = await c.env.BACKUPS.list({ prefix: b.prefix, cursor, limit: 500 });
      for (const o of l.objects) files.push({ path: o.key.slice(b.prefix.length).replace(/\.enc$/, ""), key: o.key, bytes: o.size, encBytes: o.size });
      cursor = l.truncated ? l.cursor : undefined;
    } while (cursor);
    return json({ backup: { id: b.id, period: b.period, status: b.status, completed_at: b.completed_at, prefix: b.prefix }, files: files.map(({ key, ...f }) => f), expiresAt: t.expires_at });
  });

  r.get("/api/backup-download/file", "backup.manage", async (c) => {
    const t = await resolveToken(c.env, qp(c.url, "token"));
    const path = qp(c.url, "path");
    if (!/^[A-Z_]+\/[\w.\-]+$/.test(path)) throw badRequest("Invalid file");
    const b = await first<any>(c.env.DB, "SELECT prefix, period FROM backups WHERE id = ?", t.backup_id);
    if (!b) throw notFound("Backup");
    const encrypted = qp(c.url, "encrypted") === "1";
    const isManifest = path === BACKUP_FILES.manifest;
    const key = `${b.prefix}${path}${isManifest ? "" : ".enc"}`;
    const obj = await c.env.BACKUPS.get(key);
    if (!obj) throw notFound("Backup file");
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE backup_download_tokens SET used_count = used_count + 1 WHERE token_hash = ?").bind(await sha256Hex(qp(c.url, "token"))),
      auditStmt(c, "data_export", "backup", t.backup_id, undefined, { file: path, encrypted }),
    ]);
    const name = `${b.period}_${path.split("/").pop()}`;
    if (encrypted || isManifest) return fileResponse(obj.body, isManifest ? "application/json" : "application/octet-stream", isManifest ? name : `${name}.enc`);
    const plain = await decryptBackup(new Uint8Array(await obj.arrayBuffer()), c.env.BACKUP_ENCRYPTION_KEY, key);
    const type = path.endsWith(".pdf") ? "application/pdf" : path.endsWith(".csv") ? "text/csv" : path.endsWith(".zip") ? "application/zip" : path.endsWith(".sql") ? "application/sql" : "application/octet-stream";
    return fileResponse(plain, type, name);
  });

  r.post("/api/backups/cleanup", "backup.manage", async (c) => {
    const res = await applyRetention(c.env, await getSetting<BackupSettings>(c.env, "backup"));
    await audit(c, "backup_retention_run", "backup", null, undefined, res);
    return json(res);
  });

  /** Remove the partial objects of a FAILED attempt after an administrator has investigated it. */
  r.post("/api/backups/:id/discard-failed", "backup.manage", async (c) => {
    const b = await readJson(c.req, z.object({ confirm: z.literal(true), note: z.string().trim().min(3).max(300) }));
    const row = await first<any>(c.env.DB, "SELECT * FROM backups WHERE id = ?", c.params.id);
    if (!row) throw notFound("Backup");
    if (row.status !== "failed") throw forbidden("Only failed backup attempts can be discarded");
    let cursor: string | undefined, freed = 0;
    do {
      const l = await c.env.BACKUPS.list({ prefix: row.prefix, cursor, limit: 500 });
      if (l.objects.length) await c.env.BACKUPS.delete(l.objects.map((o) => o.key));
      freed += l.objects.reduce((a, o) => a + o.size, 0);
      cursor = l.truncated ? l.cursor : undefined;
    } while (cursor);
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE backups SET status='deleted', deleted_at=?, deleted_reason=?, total_bytes=0 WHERE id=?").bind(nowIso(), `Failed attempt discarded: ${b.note}`, c.params.id),
      auditStmt(c, "backup_deleted", "backup", c.params.id, { status: "failed" }, { freed, note: b.note }),
    ]);
    return json({ ok: true, freedBytes: freed });
  });

  // ─────────── Synchronization status ───────────
  r.get("/api/sync-status", "storage.view", async (c) => {
    const outbox = await all(c.env.DB, "SELECT status, COUNT(*) n FROM email_outbox GROUP BY status");
    const recentEmails = await all(c.env.DB, "SELECT id, to_addr, subject, kind, status, attempts, last_error, created_at, sent_at FROM email_outbox ORDER BY created_at DESC LIMIT 20");
    const events = await all(c.env.DB, "SELECT * FROM sync_events ORDER BY id DESC LIMIT 30");
    const lastCron = await first(c.env.DB, "SELECT at, status, detail FROM sync_events WHERE source = 'cron' ORDER BY id DESC LIMIT 1");
    const lastWebsite = await first(c.env.DB, "SELECT at, status, detail FROM sync_events WHERE source = 'website' ORDER BY id DESC LIMIT 1");
    const pendingWeb = await first<{ n: number }>(c.env.DB, "SELECT COUNT(*) n FROM appointments WHERE source='website' AND status='pending'");
    const lastBackup = await first(c.env.DB, "SELECT id, period, status, completed_at, email_status, verified FROM backups ORDER BY started_at DESC LIMIT 1");
    return json({ outbox, recentEmails, events, lastCron, lastWebsite, pendingWebRequests: pendingWeb?.n ?? 0, lastBackup, emailProviderConfigured: !!c.env.RESEND_API_KEY, environment: c.env.APP_ENV });
  });

  r.post("/api/email-outbox/:id/retry", "backup.manage", async (c) => {
    const res = await c.env.DB.prepare("UPDATE email_outbox SET status='pending', next_attempt_at=? WHERE id=? AND status IN ('failed','pending')").bind(nowIso(), c.params.id).run();
    if (!res.meta.changes) throw notFound("Email");
    const r2 = await deliverOutbox(c.env, c.params.id);
    await audit(c, "email_retry", "email", c.params.id, undefined, r2);
    return json(r2);
  });
}
