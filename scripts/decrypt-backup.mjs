#!/usr/bin/env node
/**
 * Offline decryption of a Marudhamani backup — works without the Worker, D1 or Cloudflare.
 *
 *   BACKUP_ENCRYPTION_KEY=<base64 key> node scripts/decrypt-backup.mjs <download-folder> <output-folder>
 *   BACKUP_ENCRYPTION_KEY=<base64 key> node scripts/decrypt-backup.mjs <file.sql.enc> <output-folder>
 *
 * <download-folder> must contain backup_manifest.json and the *.enc files of ONE backup (any sub-folder
 * layout; files are matched by name). Each file is decrypted (AES-256-GCM; the original object key is the
 * authenticated data), its SHA-256 is checked against the manifest, and it is written to
 * <output-folder>/<FOLDER>/<file>. Exit code is non-zero if any file is missing, fails to decrypt or
 * does not match its checksum.
 *
 * The key is read from the environment so it never appears in shell history. Keep it offline and
 * separate from the backup files.
 */
import { createHash, webcrypto } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const [, , inDir, outDir] = process.argv;
if (!inDir || !outDir) {
  console.error("Usage: BACKUP_ENCRYPTION_KEY=<base64> node scripts/decrypt-backup.mjs <download-folder> <output-folder>");
  process.exit(2);
}
const keyB64 = process.env.BACKUP_ENCRYPTION_KEY ?? "";
const raw = Buffer.from(keyB64, "base64");
if (raw.length !== 32) { console.error("BACKUP_ENCRYPTION_KEY must be set to the 32-byte base64 key used by the clinic system."); process.exit(2); }

mkdirSync(outDir, { recursive: true });

// Single file from "Download backup to this computer" (Cloud Backup page): one encrypted SQL dump, no manifest.
if (statSync(inDir).isFile()) {
  const data = readFileSync(inDir);
  if (!data.subarray(0, 5).equals(Buffer.from("MDCB1"))) { console.error("Not a Marudhamani backup file."); process.exit(1); }
  const key1 = await webcrypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
  try {
    const plain = Buffer.from(await webcrypto.subtle.decrypt({ name: "AES-GCM", iv: data.subarray(5, 17), additionalData: Buffer.from("marudhamani-local-backup/1") }, key1, data.subarray(17)));
    const out = join(outDir, basename(inDir).replace(/\.enc$/, ""));
    writeFileSync(out, plain);
    console.log(`OK  ${out} (${plain.length} bytes)`);
    process.exit(0);
  } catch {
    console.error("FAILED: wrong key or damaged file."); process.exit(1);
  }
}

const walk = (d) => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const all = walk(inDir);
const manifestPath = all.find((p) => basename(p) === "backup_manifest.json");
if (!manifestPath) { console.error("backup_manifest.json not found in the download folder."); process.exit(2); }
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
if (manifest.format !== "marudhamani-dental-backup/1") { console.error(`Unknown backup format: ${manifest.format}`); process.exit(2); }

const key = await webcrypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
const MAGIC = Buffer.from("MDCB1");
const sha = (b) => createHash("sha256").update(b).digest("hex");
let failed = 0;
console.log(`${manifest.name} (${manifest.period}, created ${manifest.createdAt})`);
for (const f of manifest.files) {
  if (f.path.startsWith("MANIFEST/")) continue;
  const want = basename(f.key);
  const src = all.find((p) => basename(p) === want);
  if (!src) { console.log(`  MISSING  ${f.path}`); failed++; continue; }
  try {
    const data = readFileSync(src);
    if (!data.subarray(0, 5).equals(MAGIC)) throw new Error("not a backup file");
    if (sha(data) !== f.sha256Encrypted) throw new Error("encrypted file checksum differs from manifest");
    const plain = Buffer.from(await webcrypto.subtle.decrypt({ name: "AES-GCM", iv: data.subarray(5, 17), additionalData: Buffer.from(f.key) }, key, data.subarray(17)));
    if (sha(plain) !== f.sha256) throw new Error("decrypted checksum differs from manifest");
    const out = join(outDir, f.path);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, plain);
    console.log(`  OK       ${f.path} (${plain.length} bytes)`);
  } catch (e) {
    console.log(`  FAILED   ${f.path}: ${e.message === "The operation failed for an operation-specific reason" ? "wrong key or damaged file" : e.message}`);
    failed++;
  }
}
writeFileSync(join(outDir, "backup_manifest.json"), JSON.stringify(manifest, null, 2));
console.log(failed ? `\n${failed} file(s) could not be restored.` : "\nAll files decrypted and verified.");
process.exit(failed ? 1 : 0);
