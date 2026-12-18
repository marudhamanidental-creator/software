import { can } from "../../shared/domain";
import { scheduled } from "./cron";
import type { Env } from "./env";
import { checkCsrf, loadSession } from "./lib/auth";
import { clientIp, HttpError, json, Router, type Ctx } from "./lib/http";
import { registerAdmin } from "./routes/admin";
import { corsHeaders, registerAppointments } from "./routes/appointments";
import { registerAuth } from "./routes/auth";
import { registerBilling } from "./routes/billing";
import { registerClinical } from "./routes/clinical";
import { registerDocuments } from "./routes/documents";
import { registerPatients } from "./routes/patients";
import { registerReports } from "./routes/reports";
import { registerSystem } from "./routes/system";

const router = new Router();
registerAuth(router);
registerAdmin(router);
registerPatients(router);
registerClinical(router);
registerAppointments(router);
registerBilling(router);
registerReports(router);
registerDocuments(router);
registerSystem(router);

const ALLOWED_WHILE_PASSWORD_CHANGE = new Set(["/api/auth/me", "/api/auth/change-password", "/api/auth/logout"]);

async function handleApi(req: Request, env: Env, exec: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  if (!env.PASSWORD_PEPPER || !env.BACKUP_ENCRYPTION_KEY) {
    console.error("Missing required secrets PASSWORD_PEPPER / BACKUP_ENCRYPTION_KEY");
    return json({ error: "Server is not configured" }, 503);
  }
  if (req.method === "OPTIONS" && url.pathname.startsWith("/api/public/")) {
    const h = corsHeaders({ req, env });
    if (!h["Access-Control-Allow-Origin"]) return new Response(null, { status: 403 });
    return new Response(null, { status: 204, headers: { ...h, "Access-Control-Allow-Methods": "GET, POST", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400" } });
  }
  const m = router.match(req.method, url.pathname);
  if (!m) return json({ error: "Not found" }, 404);
  if ("methodNotAllowed" in m) return json({ error: "Method not allowed" }, 405);
  const { route, params } = m;
  const ctx = { req, env, url, params, ip: clientIp(req), exec } as Ctx;
  if (route.perm !== "public") {
    const user = await loadSession(req, env);
    if (!user) return json({ error: "Your session has ended. Please sign in again." }, 401);
    ctx.user = user;
    if (!["GET", "HEAD"].includes(req.method)) checkCsrf(req, env, user);
    if (user.mustChangePassword && !ALLOWED_WHILE_PASSWORD_CHANGE.has(url.pathname)) return json({ error: "Please change your temporary password first.", mustChangePassword: true }, 403);
    if (route.perm !== "auth" && !can(user.role, route.perm)) return json({ error: "You do not have permission to do this" }, 403);
  }
  return route.handler(ctx);
}

export default {
  async fetch(req: Request, env: Env, exec: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/assets/")) {
      // A missing build file must never be answered with the app page: browsers would cache that HTML as the
      // script for a year (immutable) and show a blank app after the next deploy.
      const res = await env.ASSETS.fetch(req);
      if ((res.headers.get("content-type") ?? "").includes("text/html")) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain" } });
      return res;
    }
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(req);
    try {
      return await handleApi(req, env, exec);
    } catch (e) {
      if (e instanceof HttpError) {
        const extra = url.pathname.startsWith("/api/public/") ? corsHeaders({ req, env }) : {};
        return json({ error: e.message, ...(e.details && typeof e.details === "object" ? e.details : {}) }, e.status, extra);
      }
      // Never leak internals (SQL, stack traces) to the client.
      const id = crypto.randomUUID();
      console.error("Unhandled error", id, e);
      return json({ error: "Something went wrong on the server. Nothing was saved if the action did not complete.", errorId: id }, 500);
    }
  },
  async scheduled(event: ScheduledController, env: Env, exec: ExecutionContext) {
    exec.waitUntil(scheduled(env, event.cron));
  },
} satisfies ExportedHandler<Env>;
