import type { Env } from "../env";
import { conflict, HttpError, type Ctx } from "./http";

export const nowIso = () => new Date().toISOString();

/** Clinic local date (IST, UTC+05:30) as YYYY-MM-DD. */
export function istToday(d = new Date()): string {
  return new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}
export function istNowTime(d = new Date()): string {
  return new Date(d.getTime() + 330 * 60_000).toISOString().slice(11, 16);
}
/** SQL expression converting a UTC ISO column to the IST calendar date. */
export const istDate = (col: string) => `date(${col}, '+330 minutes')`;

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const MONTH_RE = /^\d{4}-\d{2}$/;

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}

const COUNTER_FORMATS: Record<string, string> = {
  patient: "MDC-P%06d",
  appointment: "APT-%06d",
  visit: "VIS-%06d",
  case_sheet: "CS-%06d",
  plan: "TP-%06d",
  prescription: "RX-%06d",
  referral: "REF-%06d",
  invoice: "INV-%06d",
  receipt: "RCP-%06d",
  refund: "RFD-%06d",
  credit_note: "CN-%06d",
  expense: "EXP-%06d",
};

/**
 * Gap-free document numbers: include `bumpCounter` and then use `counterExpr` inside the INSERT,
 * all within one db.batch() (D1 batches are atomic transactions).
 */
export function bumpCounter(db: D1Database, name: keyof typeof COUNTER_FORMATS & string): D1PreparedStatement {
  return db.prepare("UPDATE counters SET value = value + 1 WHERE name = ?").bind(name);
}
export function counterExpr(name: string): string {
  const fmt = COUNTER_FORMATS[name];
  if (!fmt) throw new Error(`unknown counter ${name}`);
  return `(SELECT printf('${fmt}', value) FROM counters WHERE name = '${name}')`;
}

/**
 * A statement that aborts the whole batch when `condition` is false.
 * json('…') on invalid text raises an error inside SQLite, which rolls back the D1 batch.
 */
export function guard(db: D1Database, condition: string, binds: unknown[] = []): D1PreparedStatement {
  return db.prepare(`SELECT CASE WHEN (${condition}) THEN 1 ELSE json('GUARD_FAILED') END AS ok`).bind(...binds);
}

export async function runBatch(db: D1Database, stmts: D1PreparedStatement[], guardMessage = "The record changed while you were working. Please refresh and try again."): Promise<D1Result[]> {
  try {
    return await db.batch(stmts);
  } catch (e) {
    const msg = String((e as Error)?.message || e);
    if (msg.includes("malformed JSON")) throw conflict(guardMessage);
    if (msg.includes("UNIQUE constraint failed")) throw conflict("A record with the same unique value already exists.");
    if (msg.includes("immutable") || msg.includes("append-only") || msg.includes("cannot be deleted")) throw conflict(msg.replace(/^.*?:\s*/, ""));
    if (msg.includes("FOREIGN KEY")) throw new HttpError(422, "A linked record does not exist.");
    throw e;
  }
}

export function auditStmt(
  c: Pick<Ctx, "env" | "ip"> & { user?: { id: string; username: string } | null },
  action: string,
  entity: string,
  entityId: string | null,
  before?: unknown,
  after?: unknown,
): D1PreparedStatement {
  const trim = (v: unknown) => (v === undefined ? null : JSON.stringify(v).slice(0, 20000));
  return c.env.DB.prepare(
    "INSERT INTO audit_logs(user_id, username, action, entity, entity_id, before_json, after_json, ip) VALUES (?,?,?,?,?,?,?,?)",
  ).bind(c.user?.id ?? null, c.user?.username ?? "system", action, entity, entityId, trim(before), trim(after), c.ip ?? null);
}

export async function audit(c: Parameters<typeof auditStmt>[0], action: string, entity: string, entityId: string | null, before?: unknown, after?: unknown) {
  await auditStmt(c, action, entity, entityId, before, after).run();
}

export async function getSetting<T = Record<string, unknown>>(env: Env, key: string): Promise<T> {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>();
  return (row ? JSON.parse(row.value) : {}) as T;
}

export async function first<T>(db: D1Database, sql: string, ...binds: unknown[]): Promise<T | null> {
  return db.prepare(sql).bind(...binds).first<T>();
}
export async function all<T>(db: D1Database, sql: string, ...binds: unknown[]): Promise<T[]> {
  const r = await db.prepare(sql).bind(...binds).all<T>();
  return r.results ?? [];
}

/** Normalise a person's name for search and duplicate detection. */
export const normName = (s: string) => s.toLowerCase().replace(/^(mr|mrs|ms|miss|dr|master|baby)\.?\s+/i, "").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
export const normMobile = (s: string) => {
  const d = s.replace(/\D/g, "");
  return d.length > 10 && d.startsWith("91") ? d.slice(-10) : d.length === 11 && d.startsWith("0") ? d.slice(1) : d;
};
/** Escape LIKE wildcards. */
export const likeEscape = (s: string) => s.replace(/[\\%_]/g, (m) => "\\" + m);

/** Idempotency for create operations (prevents duplicate invoices/payments on double-submit or retry). */
export async function withIdempotency(c: Ctx, route: string, fn: () => Promise<Response>): Promise<Response> {
  const key = c.req.headers.get("Idempotency-Key");
  if (!key) return fn();
  if (!/^[\w-]{16,80}$/.test(key)) throw new HttpError(400, "Invalid Idempotency-Key");
  const scoped = `${c.user.id}:${key}`;
  const ins = await c.env.DB.prepare("INSERT OR IGNORE INTO idempotency_keys(key, user_id, route) VALUES (?,?,?)").bind(scoped, c.user.id, route).run();
  if (!ins.meta.changes) {
    const row = await first<{ response: string | null; route: string }>(c.env.DB, "SELECT response, route FROM idempotency_keys WHERE key = ?", scoped);
    if (row?.response) {
      const saved = JSON.parse(row.response) as { status: number; body: unknown };
      return new Response(JSON.stringify(saved.body), { status: saved.status, headers: { "Content-Type": "application/json", "Idempotent-Replay": "true", "Cache-Control": "no-store" } });
    }
    throw conflict("This request is already being processed. Please wait.");
  }
  try {
    const res = await fn();
    if (res.status < 300) {
      const body = await res.clone().json();
      await c.env.DB.prepare("UPDATE idempotency_keys SET response = ? WHERE key = ?").bind(JSON.stringify({ status: res.status, body }), scoped).run();
    } else {
      await c.env.DB.prepare("DELETE FROM idempotency_keys WHERE key = ?").bind(scoped).run();
    }
    return res;
  } catch (e) {
    await c.env.DB.prepare("DELETE FROM idempotency_keys WHERE key = ?").bind(scoped).run();
    throw e;
  }
}
