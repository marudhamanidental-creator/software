# Restoring from a backup

This guide covers recovering the clinic system from a monthly backup. Read it fully before starting. A real restore should be done by someone comfortable with a terminal, with the clinic owner's approval.

**Before anything else:** if the system is still running and the problem is a bad release or a recent mistake, a full restore is probably not needed. See "Rollback plan" in the [README](../README.md) (Worker rollback, or D1 Time Travel for the last 30 days).

## What a backup contains

Each backup lives in the private `BACKUPS` bucket under:

```
MARUDHAMANI_DENTAL_BACKUPS/<YYYY>/<YYYY_MM>/
  DATABASE/database_backup.sql.enc        full database: schema, data, indexes, triggers
  PATIENT_RECORDS/patient_records.csv.enc readable patient list
  CASE_SHEETS/case_sheets.pdf.enc         case sheets of the month, printable
  FINANCIAL/invoices.csv.enc, payments.csv.enc
  DOCUMENTS/archived_documents.zip.enc    patient documents first uploaded this month (+ _partN)
  REPORTS/monthly_summary.pdf.enc         one-page summary
  MANIFEST/backup_manifest.json           checksums, table counts, financial totals (not encrypted, no patient data)
```

Manual backups use a folder ending in `_MANUAL_<timestamp>`.

- `.enc` files are AES-256-GCM encrypted with the `BACKUP_ENCRYPTION_KEY` secret. File layout: `MDCB1` (5 bytes) | IV (12 bytes) | ciphertext + tag; the full object key is the authenticated data, so a file cannot be swapped for another.
- **Documents are archived incrementally**: each document is in the backup of the month it was first uploaded. Retention cleanup never deletes `DOCUMENTS`, `REPORTS` or `MANIFEST` folders, so all months' `DOCUMENTS` archives together hold every document. A full restore needs the latest database plus the `DOCUMENTS` archives of every month.

## Check a backup without restoring (monthly)

In the app: **System → Cloud backup → Test restore** on the latest backup. It loads the backup into the separate scratch database (`RESTORE_DB`), checks every table count and financial total against the manifest, checks foreign keys, and decrypts every document and compares checksums. It never touches live data. The result shows on the backup's detail panel and in the audit log.

## Full restore

You need:
- the `BACKUP_ENCRYPTION_KEY` (from the offline copy the owner keeps),
- Node.js 22+ and this repository (`npm install` done),
- a Cloudflare account with D1 and R2 (the original one, or a new one if the account was lost).

### 1. Get the backup files

**If the system still works:** System → Cloud backup → **Download** on the backup → download every file. "Decrypted" downloads are already readable (skip step 2 for them); "Encrypted" downloads need step 2. Each download link expires (24 hours by default) and every download is recorded in the audit log.

**If the system is down but the R2 bucket exists:** download the objects directly, e.g.

```bash
npx wrangler r2 object get marudhamani-backups/MARUDHAMANI_DENTAL_BACKUPS/2026/2026_12/DATABASE/database_backup.sql.enc --file database_backup.sql.enc --remote
```

Repeat for each file of the latest backup, including `MANIFEST/backup_manifest.json`, and for the `DOCUMENTS` files of every earlier month.

**If the Cloudflare account is gone:** use the off-site copy (see "Off-site copy" below).

Put each month's files in its own folder, e.g. `restore/2026_12/`, `restore/2026_11/`, …

### 2. Decrypt and verify

```bash
BACKUP_ENCRYPTION_KEY='<key>' node scripts/decrypt-backup.mjs restore/2026_12 decrypted/2026_12
```

Run it once per month folder. It checks every file against the manifest's SHA-256 checksums and prints `All files decrypted and verified.` Anything else (missing file, wrong key, damaged file) is listed, and the exit code is non-zero — stop and use an earlier backup or the off-site copy.

### 3. Restore the database into an EMPTY database

Never import into a database that already has data.

```bash
npx wrangler d1 create marudhamani-cms-restored
```

```bash
npx wrangler d1 execute marudhamani-cms-restored --remote --file decrypted/2026_12/DATABASE/database_backup.sql
```

Check the counts against the manifest (`decrypted/2026_12/backup_manifest.json` → `tableCounts`, `financialTotals`):

```bash
npx wrangler d1 execute marudhamani-cms-restored --remote --command "SELECT (SELECT count(*) FROM patients) AS patients, (SELECT count(*) FROM invoices) AS invoices, (SELECT sum(amount_paise) FROM payments) AS payment_total_paise"
```

The numbers must equal the manifest values.

### 4. Restore patient documents

Create (or reuse) the files bucket, then upload documents from every month's archive. The script reads each file's destination and checksum from the restored database:

```bash
npx wrangler r2 bucket create marudhamani-files-restored
```

```bash
node scripts/restore-documents.mjs --db marudhamani-cms-restored --bucket marudhamani-files-restored decrypted/*
```

It reports how many files were uploaded and lists any document not found in the archives given. Documents uploaded after the last backup are not in any archive; they must be re-scanned from paper if needed.

### 5. Point the system at the restored data

In `wrangler.jsonc` → `env.production`, set the `DB` `database_id` to the restored database's ID and the `FILES` bucket name to the restored bucket. If the original secrets are lost, set them again (`wrangler secret put … --env production`); **`PASSWORD_PEPPER` must be the original value** or nobody can sign in — if it is lost, set a new one and reset every user with `scripts/seed-admin.mjs` (re-running it for an existing username resets that user's password).

```bash
npm run deploy:prod
```

### 6. After the restore

1. Sign in and check: dashboard figures, a few patient files with their documents, the latest invoices and the outstanding report.
2. Anything entered after the backup date is missing. Compare with paper receipts and the appointment book and re-enter it.
3. Run **Back up now** and **Test restore** so a fresh verified backup exists.
4. Record what happened (date, backup used, what was re-entered) for the clinic's records.

## Off-site copy (recommended)

All backups live in the same Cloudflare account as the live system. To survive account loss, once a month download the latest backup's encrypted files (they are safe to store because they are encrypted) to an encrypted drive kept at the clinic or with the owner, and keep the `BACKUP_ENCRYPTION_KEY` separately from that drive.
