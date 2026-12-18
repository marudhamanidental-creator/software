import { z } from "zod";
import { clearCookie, createSession, rateLimit, securitySettings, sessionCookie } from "../lib/auth";
import { hashPassword, passwordProblem, verifyPassword } from "../lib/crypto";
import { audit, auditStmt, first, nowIso } from "../lib/db";
import { HttpError, json, readJson, type Router } from "../lib/http";

// A fixed dummy hash so unknown usernames take the same time as wrong passwords.
let DUMMY_HASH: string | null = null;

export function registerAuth(r: Router) {
  r.post("/api/auth/login", "public", async (c) => {
    const body = await readJson(c.req, z.object({ username: z.string().trim().min(1).max(64), password: z.string().min(1).max(200) }));
    if (!(await rateLimit(c.env, `login:ip:${c.ip}`, 20, 15 * 60))) throw new HttpError(429, "Too many sign-in attempts. Please wait 15 minutes.");
    const sec = await securitySettings(c.env);
    const user = await first<Record<string, string | number | null>>(c.env.DB, "SELECT * FROM users WHERE username = ?", body.username);
    const generic = new HttpError(401, "Incorrect username or password.");
    if (!user) {
      DUMMY_HASH ??= await hashPassword("dummy-password-for-timing", c.env.PASSWORD_PEPPER);
      await verifyPassword(body.password, DUMMY_HASH, c.env.PASSWORD_PEPPER);
      await audit({ env: c.env, ip: c.ip, user: null }, "login_failed", "user", null, undefined, { username: body.username.slice(0, 64), reason: "unknown user" });
      throw generic;
    }
    if (!user.active) {
      await audit({ env: c.env, ip: c.ip, user: { id: String(user.id), username: String(user.username) } }, "login_failed", "user", String(user.id), undefined, { reason: "inactive" });
      throw generic;
    }
    if (user.locked_until && Date.parse(String(user.locked_until)) > Date.now()) {
      throw new HttpError(423, "This account is temporarily locked after repeated failed sign-ins. Try again later or ask the administrator.");
    }
    const ok = await verifyPassword(body.password, String(user.password_hash), c.env.PASSWORD_PEPPER);
    const actor = { env: c.env, ip: c.ip, user: { id: String(user.id), username: String(user.username) } };
    if (!ok) {
      const attempts = Number(user.failed_attempts) + 1;
      const lock = attempts >= sec.lockoutThreshold ? new Date(Date.now() + sec.lockoutMinutes * 60_000).toISOString() : null;
      await c.env.DB.batch([
        c.env.DB.prepare("UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?").bind(lock ? 0 : attempts, lock, user.id),
        auditStmt(actor, lock ? "account_locked" : "login_failed", "user", String(user.id), undefined, { attempts }),
      ]);
      throw generic;
    }
    const s = await createSession(c.env, String(user.id), c.ip, c.req.headers.get("user-agent") || "");
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = ? WHERE id = ?").bind(nowIso(), user.id),
      auditStmt(actor, "login", "user", String(user.id)),
    ]);
    return json({ ok: true, csrf: s.csrf, mustChangePassword: Boolean(user.must_change_password) }, 200, { "Set-Cookie": sessionCookie(c.env, s.token, s.maxAge) });
  });

  r.post("/api/auth/logout", "auth", async (c) => {
    await c.env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(c.user.tokenHash).run();
    await audit(c, "logout", "user", c.user.id);
    return json({ ok: true }, 200, { "Set-Cookie": clearCookie(c.env) });
  });

  r.get("/api/auth/me", "auth", async (c) => {
    const sec = await securitySettings(c.env);
    const clinic = await first<{ value: string }>(c.env.DB, "SELECT value FROM settings WHERE key='clinic'");
    const u = c.user;
    return json({
      user: { id: u.id, username: u.username, fullName: u.fullName, email: u.email, role: u.role, doctorId: u.doctorId, mustChangePassword: u.mustChangePassword },
      csrf: u.csrf,
      idleMinutes: sec.sessionIdleMinutes,
      clinic: clinic ? JSON.parse(clinic.value) : {},
      env: c.env.APP_ENV,
      storage: { documents: !!c.env.FILES, backups: !!c.env.BACKUPS },
    });
  });

  r.post("/api/auth/change-password", "auth", async (c) => {
    const body = await readJson(c.req, z.object({ current: z.string().min(1).max(200), next: z.string().min(1).max(200) }));
    if (!(await rateLimit(c.env, `pwchange:${c.user.id}`, 10, 15 * 60))) throw new HttpError(429, "Too many attempts. Please wait.");
    const row = await first<{ password_hash: string }>(c.env.DB, "SELECT password_hash FROM users WHERE id = ?", c.user.id);
    if (!row || !(await verifyPassword(body.current, row.password_hash, c.env.PASSWORD_PEPPER))) throw new HttpError(422, "Current password is incorrect", { fieldErrors: { current: "Current password is incorrect" } });
    const problem = passwordProblem(body.next, c.user.username);
    if (problem) throw new HttpError(422, problem, { fieldErrors: { next: problem } });
    if (body.next === body.current) throw new HttpError(422, "Choose a different password", { fieldErrors: { next: "Choose a different password" } });
    const hash = await hashPassword(body.next, c.env.PASSWORD_PEPPER);
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?").bind(hash, c.user.id),
      // Sign out every other session of this user.
      c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?").bind(c.user.id, c.user.tokenHash),
      auditStmt(c, "password_changed", "user", c.user.id),
    ]);
    return json({ ok: true });
  });
}
