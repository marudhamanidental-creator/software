#!/usr/bin/env node
/**
 * LOCAL DEVELOPMENT ONLY. Creates .dev.vars (from .dev.vars.example if missing) and fills every EMPTY
 * secret with a fresh random value. Values that are already set are never changed, because changing
 * PASSWORD_PEPPER breaks existing passwords and changing BACKUP_ENCRYPTION_KEY makes old backups unreadable.
 * RESEND_API_KEY is left empty (emails are then logged, not sent). Values are never printed.
 *
 *   npm run setup:dev
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const file = new URL("../.dev.vars", import.meta.url);
const example = new URL("../.dev.vars.example", import.meta.url);
let text = existsSync(file) ? readFileSync(file, "utf8") : readFileSync(example, "utf8");
const generated = ["PASSWORD_PEPPER", "BACKUP_ENCRYPTION_KEY", "WEBSITE_API_KEY"];
const filled = [];
for (const name of generated) {
  const re = new RegExp(`^${name}=(.*)$`, "m");
  const m = re.exec(text);
  if (m && m[1].trim()) continue;
  const value = randomBytes(32).toString("base64");
  text = m ? text.replace(re, `${name}=${value}`) : `${text.trimEnd()}\n${name}=${value}\n`;
  filled.push(name);
}
writeFileSync(file, text, { mode: 0o600 });
console.log(filled.length ? `.dev.vars: generated ${filled.join(", ")}` : ".dev.vars: all secrets already set, nothing changed");
