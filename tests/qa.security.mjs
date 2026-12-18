/**
 * QA security suite. Runs against a local `wrangler dev` with the dev users seeded (same setup as api.e2e.mjs):
 *   npm run serve        (other terminal)
 *   npm run test:qa
 *
 * 1. Access matrix: EVERY API route is called signed-out and as each of the 5 roles. A route must answer
 *    401 signed-out and 403 for every role its permission does not include. GET routes a role may use
 *    must not crash (no 5xx) even with unknown ids.
 * 2. CSRF, cookie flags, logout, security headers, SQL-injection probe, input validation, and a scan of the
 *    built app files for secrets.
 * Only GET requests are sent with roles that are ALLOWED, so the suite never changes clinic data.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const BASE = process.env.API_BASE || "http://localhost:8787";
const ROOT = new URL("..", import.meta.url).pathname;
const USERS = { owner: ["Owner#Pass2026", "admin"], reception: ["Desk#Pass2026", "receptionist"], arun: ["Arun#Pass2026", "dentist"], accounts: ["Acct#Pass2026", "accountant"], assistant: ["Asst#Pass2026", "assistant"] };

// ── Permission matrix and route table, read from the source so the test can never drift from the code ──
const domain = readFileSync(join(ROOT, "shared/domain.ts"), "utf8");
const permBlock = domain.slice(domain.indexOf("export const PERMISSIONS"), domain.indexOf("} as const satisfies"));
const PERMS = Object.fromEntries([...permBlock.matchAll(/"([a-z_.]+)":\s*\[([^\]]*)\]/g)].map(([, k, v]) => [k, [...v.matchAll(/"(\w+)"/g)].map((m) => m[1])]));

const routes = [];
for (const f of readdirSync(join(ROOT, "worker/src/routes"))) {
  const src = readFileSync(join(ROOT, "worker/src/routes", f), "utf8");
  for (const m of src.matchAll(/r\.(get|post|put|patch|delete)\("([^"]+)",\s*"([^"]+)"/g)) routes.push({ method: m[1].toUpperCase(), path: m[2], perm: m[3], file: f });
}
const fill = (p) => p.replace(/:type/g, "gst").replace(/:[a-zA-Z]+/g, "qa_missing_id");

class Client {
  cookie = ""; csrf = "";
  async login(username) {
    const r = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: BASE }, body: JSON.stringify({ username, password: USERS[username][0] }) });
    assert.equal(r.status, 200, `login ${username}`);
    this.setCookie = r.headers.get("set-cookie");
    this.cookie = this.setCookie.split(";")[0];
    this.csrf = (await r.json()).csrf;
    return this;
  }
  async req(method, path, body, headers = {}) {
    const h = { Origin: BASE, ...(this.cookie ? { Cookie: this.cookie } : {}), ...(this.csrf ? { "X-CSRF-Token": this.csrf } : {}), ...headers };
    if (body !== undefined) h["Content-Type"] = "application/json";
    const r = await fetch(`${BASE}${path}`, { method, headers: h, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body), redirect: "manual" });
    const text = await r.text();
    return { status: r.status, text, headers: r.headers };
  }
}

const anon = new Client();
const clients = {};
for (const u of Object.keys(USERS)) clients[u] = await new Client().login(u);

test("route table was read from the source", () => {
  assert.ok(routes.length >= 100, `found ${routes.length} routes`);
  for (const r of routes) assert.ok(["auth", "public"].includes(r.perm) || PERMS[r.perm], `${r.method} ${r.path}: unknown permission ${r.perm}`);
});

test("signed-out: every protected route answers 401", async () => {
  const bad = [];
  for (const r of routes.filter((x) => x.perm !== "public")) {
    if (r.path === "/api/auth/login") continue;
    const res = await anon.req(r.method, fill(r.path), r.method === "GET" ? undefined : {});
    if (res.status !== 401) bad.push(`${r.method} ${r.path} → ${res.status}`);
  }
  assert.deepEqual(bad, [], `routes reachable without signing in:\n${bad.join("\n")}`);
});

test("roles: every route refuses roles without its permission (403)", async () => {
  const bad = [];
  for (const [u, [, role]] of Object.entries(USERS)) {
    for (const r of routes.filter((x) => PERMS[x.perm] && !PERMS[x.perm].includes(role))) {
      const res = await clients[u].req(r.method, fill(r.path), r.method === "GET" ? undefined : {});
      if (res.status !== 403) bad.push(`${role}: ${r.method} ${r.path} (${r.perm}) → ${res.status}`);
    }
  }
  assert.deepEqual(bad, [], `access not refused:\n${bad.join("\n")}`);
});

test("roles: allowed GET routes never crash (no 5xx, no internal details), even with unknown ids", async () => {
  const bad = [];
  for (const [u, [, role]] of Object.entries(USERS)) {
    for (const r of routes.filter((x) => x.method === "GET" && (x.perm === "auth" || PERMS[x.perm]?.includes(role)))) {
      if (/download|\/file|backup-download|\/pdf|export/.test(r.path)) continue; // file streams: covered by api.e2e
      const res = await clients[u].req("GET", fill(r.path));
      if (res.status >= 500) bad.push(`${role}: GET ${r.path} → ${res.status} ${res.text.slice(0, 120)}`);
      if (/SQLITE|at .*\.ts:\d+|stack/i.test(res.text)) bad.push(`${role}: GET ${r.path} leaks internals`);
    }
  }
  assert.deepEqual(bad, [], bad.join("\n"));
});

test("CSRF: state changes need the session token and the clinic's own origin", async () => {
  const o = clients.owner;
  const noToken = await fetch(`${BASE}/api/catalogue`, { method: "POST", headers: { Cookie: o.cookie, Origin: BASE, "Content-Type": "application/json" }, body: "{}" });
  assert.equal(noToken.status, 403, "missing token");
  const wrongToken = await o.req("POST", "/api/catalogue", {}, { "X-CSRF-Token": "x".repeat(32) });
  assert.equal(wrongToken.status, 403, "wrong token");
  const evilOrigin = await o.req("POST", "/api/catalogue", {}, { Origin: "https://evil.example" });
  assert.equal(evilOrigin.status, 403, "foreign origin");
});

test("session cookie is HttpOnly + SameSite=Strict, and logout really ends the session", async () => {
  const c = await new Client().login("assistant");
  assert.match(c.setCookie, /HttpOnly/i);
  assert.match(c.setCookie, /SameSite=Strict/i);
  assert.equal((await c.req("GET", "/api/auth/me")).status, 200);
  assert.equal((await c.req("POST", "/api/auth/logout", {})).status, 200);
  assert.equal((await c.req("GET", "/api/auth/me")).status, 401, "old cookie must stop working after logout");
});

test("sign-in: wrong passwords get one generic message (no user enumeration)", async () => {
  const a = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: BASE }, body: JSON.stringify({ username: "qa_no_such_user", password: "x".repeat(12) }) });
  const b = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: BASE }, body: JSON.stringify({ username: "owner", password: "definitely-wrong-1" }) });
  assert.equal(a.status, b.status);
  assert.equal((await a.json()).error, (await b.json()).error);
  // put the real account back to a clean state for the other tests
  await clients.owner.req("GET", "/api/auth/me");
});

test("security headers on the app and the API", async () => {
  const page = await fetch(`${BASE}/`);
  for (const h of ["content-security-policy", "x-content-type-options", "x-frame-options", "referrer-policy"]) assert.ok(page.headers.get(h), `page header ${h}`);
  assert.match(page.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.match(page.headers.get("content-security-policy"), /script-src 'self'/);
  const api = await clients.owner.req("GET", "/api/auth/me");
  assert.match(api.headers.get("cache-control") || "", /no-store/, "API answers must never be cached");
  assert.equal(api.headers.get("x-content-type-options"), "nosniff");
});

test("SQL injection probes return nothing and never error", async () => {
  for (const q of ["' OR '1'='1", "\" OR 1=1 --", "'; DROP TABLE patients; --", "%' UNION SELECT password_hash FROM users --"]) {
    const r = await clients.owner.req("GET", `/api/patients?q=${encodeURIComponent(q)}&limit=50`);
    assert.equal(r.status, 200, q);
    const body = JSON.parse(r.text);
    assert.equal(body.patients.length, 0, `probe ${q} must not match every patient`);
    assert.ok(!/password_hash|\$argon|pbkdf2/i.test(r.text));
  }
  assert.equal((await clients.owner.req("GET", "/api/patients?limit=1")).status, 200, "patients table still there");
});

test("bad input is refused cleanly (400/422), never 500", async () => {
  const o = clients.owner;
  const broken = await o.req("POST", "/api/patients", "{not json");
  assert.ok([400, 422].includes(broken.status), `broken JSON → ${broken.status}`);
  const huge = await o.req("POST", "/api/patients", { name: "x".repeat(5000), mobile: "1", gender: "?" });
  assert.equal(huge.status, 422);
  const neg = await o.req("POST", "/api/invoices", { patientId: "qa_missing_id", items: [{ description: "x", qty: -1, unitPricePaise: -5 }] });
  assert.ok([400, 404, 422].includes(neg.status), `negative bill → ${neg.status}`);
});

test("the built app files contain no secrets", () => {
  const dir = join(ROOT, "dist/client");
  const files = [];
  const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : files.push(p); } };
  walk(dir);
  const patterns = [/re_[A-Za-z0-9]{16,}/, /PASSWORD_PEPPER\s*[:=]/, /BACKUP_ENCRYPTION_KEY\s*[:=]/, /-----BEGIN [A-Z ]*PRIVATE KEY/, /cdc5266d-b020-4086-923f-979cad5829b0/, /#Pass2026/, /RESEND_API_KEY\s*[:=]/, /sk_live_|AKIA[0-9A-Z]{16}/];
  const hits = [];
  for (const f of files) {
    if (/\.(png|jpg|woff2?)$/.test(f)) continue;
    const s = readFileSync(f, "utf8");
    for (const p of patterns) if (p.test(s)) hits.push(`${f.replace(ROOT, "")}: ${p}`);
  }
  assert.ok(files.length > 5, "build output present (run npm run build:web first)");
  assert.deepEqual(hits, []);
});
