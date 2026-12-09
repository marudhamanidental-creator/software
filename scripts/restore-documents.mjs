#!/usr/bin/env node
/**
 * Puts patient documents back into the files bucket after the database has been restored.
 *
 *   node scripts/restore-documents.mjs --db <d1-name> --bucket <r2-bucket> [--local] <decrypted-folder> [<decrypted-folder> ...]
 *
 * Each <decrypted-folder> is the output of decrypt-backup.mjs for one month. Documents are archived
 * incrementally (each file lives in the month it was first uploaded), so pass the folders of EVERY month
 * that has a DOCUMENTS archive. The restored database's attachments table says where each document
 * belongs (r2_key) and its SHA-256; every file is checked before upload. Uploading the same file twice simply overwrites it
 * with identical bytes.
 * Nothing is deleted.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, 2); return v; };
const db = opt("--db");
const bucket = opt("--bucket");
const local = args.includes("--local");
const dirs = args.filter((a) => a !== "--local");
if (!db || !bucket || !dirs.length) {
  console.error("Usage: node scripts/restore-documents.mjs --db <d1-name> --bucket <r2-bucket> [--local] <decrypted-folder> ...");
  process.exit(2);
}
const where = local ? "--local" : "--remote";
const wrangler = (a) => execFileSync("npx", ["wrangler", ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });

/** Reads a STORE-only zip, as written by the backup engine. */
function readZip(buf) {
  const out = [];
  let p = 0;
  while (p + 30 <= buf.length && buf.readUInt32LE(p) === 0x04034b50) {
    const size = buf.readUInt32LE(p + 18), nlen = buf.readUInt16LE(p + 26), xlen = buf.readUInt16LE(p + 28);
    const name = buf.subarray(p + 30, p + 30 + nlen).toString("utf8");
    const start = p + 30 + nlen + xlen;
    out.push({ name, data: buf.subarray(start, start + size) });
    p = start + size;
  }
  return out;
}

const rows = JSON.parse(wrangler(["d1", "execute", db, where, "--json", "--command", "SELECT r2_key, sha256 FROM attachments"]))[0].results;
const bySha = new Map();
for (const r of rows) bySha.set(r.sha256, [...(bySha.get(r.sha256) ?? []), r.r2_key]);
console.log(`${rows.length} attachment record(s) in ${db}`);

const tmp = mkdtempSync(join(tmpdir(), "mdc-restore-"));
const done = new Set();
let uploaded = 0, bad = 0;
try {
  for (const dir of dirs) {
    const docDir = join(dir, "DOCUMENTS");
    let zips = [];
    try { zips = readdirSync(docDir).filter((n) => n.endsWith(".zip")); } catch { continue; }
    for (const z of zips) {
      for (const e of readZip(readFileSync(join(docDir, z)))) {
        const sha = createHash("sha256").update(e.data).digest("hex");
        if (!e.name.split("/")[1]?.startsWith(sha.slice(0, 16))) { console.log(`  CHECKSUM MISMATCH ${z}:${e.name}`); bad++; continue; }
        for (const key of bySha.get(sha) ?? []) {
          if (done.has(key)) continue;
          done.add(key);
          const f = join(tmp, "f");
          writeFileSync(f, e.data);
          wrangler(["r2", "object", "put", `${bucket}/${key}`, "--file", f, where]);
          uploaded++;
        }
      }
    }
  }
} finally { rmSync(tmp, { recursive: true, force: true }); }
const missing = rows.filter((r) => !done.has(r.r2_key));
for (const m of missing.slice(0, 20)) console.log(`  NOT IN ARCHIVES ${m.r2_key}`);
console.log(`Uploaded ${uploaded}, checksum failures ${bad}, not found in the given archives ${missing.length}.`);
process.exit(bad || missing.length ? 1 : 0);
