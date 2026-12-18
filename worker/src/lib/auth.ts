import type { Env } from "../env";
import type { Role } from "../../../shared/domain";
import { randomToken, sha256Hex, timingSafeEqual } from "./crypto";
import { getSetting, nowIso } from "./db";
import { HttpError, type SessionUser } from "./http";

export const isProd = (env: Env) => env.APP_ENV === "production";
export const cookieName = (env: Env) => (isProd(env) ? "__Host-mdc_session" : "mdc_session");

export interface SecuritySettings {
  sessionIdleMinutes: number;
  sessionMaxHours: number;
  lockoutThreshold: number;
  lockoutMinutes: number;
}

export async function securitySettings(env: Env): Promise<SecuritySettings> {
  const s = await getSetting<Partial<SecuritySettings>>(env, "security");
  return {
    sessionIdleMinutes: s.sessionIdleMinutes ?? 30,
    sessionMaxHours: s.sessionMaxHours ?? 12,
    lockoutThreshold: s.lockoutThreshold ?? 5,
    lockoutMinutes: s.lockoutMinutes ?? 15,
  };
}

export function sessionCookie(env: Env, token: string, maxAgeSec: number): string {
  const secure = isProd(env) || env.APP_ORIGIN.startsWith("https://");
  return `${cookieName(env)}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${secure ? "; Secure" : ""}`;
}

export function clearCookie(env: Env): string {
  return sessionCookie(env, "", 0);
}

function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

export async function createSession(env: Env, userId: string, ip: string, ua: string): Promise<{ token: string; csrf: string; maxAge: number }> {
  const s = await securitySettings(env);
  const token = randomToken(32);
  const csrf = randomToken(24);
  const now = new Date();
  const expires = new Date(now.getTime() + s.sessionMaxHours * 3600_000);
  await env.DB.prepare(
    "INSERT INTO sessions(token_hash, user_id, csrf_token, ip, user_agent, created_at, last_seen_at, expires_at) VALUES (?,?,?,?,?,?,?,?)",
  ).bind(await sha256Hex(token), userId, csrf, ip, ua.slice(0, 200), now.toISOString(), now.toISOString(), expires.toISOString()).run();
  return { token, csrf, maxAge: s.sessionMaxHours * 3600 };
}

/** Loads the session from the cookie; enforces absolute and idle expiry; slides last_seen. */
export async function loadSession(req: Request, env: Env): Promise<SessionUser | null> {
  const token = readCookie(req, cookieName(env));
  if (!token || token.length < 20 || token.length > 100) return null;
  const tokenHash = await sha256Hex(token);
  // Session and security settings are read together (one wait instead of two on every request).
  const [row, s] = await Promise.all([
    env.DB.prepare(
      `SELECT s.token_hash, s.csrf_token, s.last_seen_at, s.expires_at, u.id, u.username, u.full_name, u.email, u.role, u.doctor_id, u.must_change_password, u.active
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
    ).bind(tokenHash).first<Record<string, string | number | null>>(),
    securitySettings(env),
  ]);
  if (!row) return null;
  const now = Date.now();
  const idleExpired = now - Date.parse(String(row.last_seen_at)) > s.sessionIdleMinutes * 60_000;
  if (!row.active || idleExpired || now > Date.parse(String(row.expires_at))) {
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
    return null;
  }
  // Throttle writes: refresh last_seen at most once a minute.
  if (now - Date.parse(String(row.last_seen_at)) > 60_000) {
    await env.DB.prepare("UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?").bind(nowIso(), tokenHash).run();
  }
  return {
    id: String(row.id),
    username: String(row.username),
    fullName: String(row.full_name),
    email: String(row.email ?? ""),
    role: row.role as Role,
    doctorId: (row.doctor_id as string) ?? null,
    mustChangePassword: Boolean(row.must_change_password),
    csrf: String(row.csrf_token),
    tokenHash,
  };
}

/**
 * Fixed-window rate limiter stored in D1. Returns false when the limit is exceeded.
 * (Cloudflare WAF rate-limiting rules should also be configured in front of /api/auth/* in production.)
 */
export async function rateLimit(env: Env, key: string, limit: number, windowSec: number): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits(key, count, reset_at) VALUES (?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN rate_limits.reset_at <= ? THEN 1 ELSE rate_limits.count + 1 END,
       reset_at = CASE WHEN rate_limits.reset_at <= ? THEN excluded.reset_at ELSE rate_limits.reset_at END
     RETURNING count`,
  ).bind(key, now + windowSec, now, now).first<{ count: number }>();
  return (row?.count ?? 0) <= limit;
}

/** CSRF: SameSite=Strict cookies plus a per-session token header and an Origin check on every state change. */
export function checkCsrf(req: Request, env: Env, user: SessionUser) {
  const origin = req.headers.get("origin");
  if (origin) {
    const self = new URL(req.url).origin;
    if (origin !== self && origin !== env.APP_ORIGIN) throw new HttpError(403, "Cross-origin request blocked");
  }
  const token = req.headers.get("x-csrf-token") || "";
  if (!token || !timingSafeEqual(token, user.csrf)) throw new HttpError(403, "Your session token is invalid. Please reload the page.");
}
