#!/usr/bin/env node
/**
 * Creates the first administrator account with a one-time temporary password.
 *
 *   node scripts/seed-admin.mjs --local                          (uses PASSWORD_PEPPER from .dev.vars)
 *   PASSWORD_PEPPER=... node scripts/seed-admin.mjs --remote --env production --username owner --email you@clinic.com
 *
 * The admin must change the password at first sign-in. Re-running for an existing username resets it.
 * Optional: --doctor doc_marudhamani links the admin to a doctor profile so they can sign clinical records.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { webcrypto as crypto } from "node:crypto";

const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const remote = args.includes("--remote");
const envName = arg("env", "");
const username = arg("username", "admin");
const fullName = arg("name", "Clinic Administrator");
const email = arg("email", "");
const doctor = arg("doctor", "");
const role = arg("role", "admin");
const fixedPassword = arg("password", "");

let pepper = process.env.PASSWORD_PEPPER;
if (!pepper && !remote) {
  const vars = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
  pepper = /^PASSWORD_PEPPER=(.+)$/m.exec(vars)?.[1]?.trim();
}
if (!pepper) { console.error("PASSWORD_PEPPER is required (env var, or .dev.vars for --local)."); process.exit(1); }
if (!/^[a-zA-Z0-9._-]{3,32}$/.test(username)) { console.error("Invalid username"); process.exit(1); }

const enc = new TextEncoder();
const b64 = (u8) => Buffer.from(u8).toString("base64");
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const password = fixedPassword || `Tmp-${Buffer.from(rand(9)).toString("base64url")}!7`;

const hk = await crypto.subtle.importKey("raw", enc.encode(pepper), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
const peppered = new Uint8Array(await crypto.subtle.sign("HMAC", hk, enc.encode(password.normalize("NFKC"))));
const salt = rand(16);
const pk = await crypto.subtle.importKey("raw", peppered, "PBKDF2", false, ["deriveBits"]);
const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, pk, 256));
const hash = `pbkdf2-sha256$100000$${b64(salt)}$${b64(bits)}`;
const id = `usr_${Date.now().toString(36)}${Buffer.from(rand(8)).toString("hex")}`;
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const mustChange = fixedPassword ? 0 : 1;
const sql = `INSERT INTO users(id, username, full_name, email, role, doctor_id, password_hash, must_change_password) VALUES (${q(id)}, ${q(username)}, ${q(fullName)}, ${q(email)}, ${q(role)}, ${doctor ? q(doctor) : "NULL"}, ${q(hash)}, ${mustChange})
ON CONFLICT(username) DO UPDATE SET password_hash = excluded.password_hash, must_change_password = ${mustChange}, active = 1, failed_attempts = 0, locked_until = NULL, role = excluded.role, doctor_id = excluded.doctor_id;`;

const wargs = ["wrangler", "d1", "execute", "DB", remote ? "--remote" : "--local", "--command", sql, ...(envName ? ["--env", envName] : [])];
execFileSync("npx", wargs, { stdio: ["ignore", "ignore", "inherit"] });
console.log(`\nUser "${username}" (${role}) is ready.`);
if (!fixedPassword) console.log(`Temporary password (shown once, change it at first sign-in): ${password}\n`);
