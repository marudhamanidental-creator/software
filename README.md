# Marudhamani Dental — Clinic Management & Billing

Clinic management and billing system for Dr. C. Marudhamani Dental Clinic, Erode.

## Daily workflow (what the menu shows)

1. **New Patient / All Patients**: register a patient once; search by name, OPD number or mobile.
2. **Prescription**: choose the patient and print the clinic prescription sheet (A4) with name, age, date, OPD number, gender and mobile filled in. The doctor writes the medicines by hand. No approval step.
3. **Case Sheet**: prints the clinic's 10-page patient case file (A4, same layout as the paper form) with the registration details filled in; the rest is completed by hand. Single pages can be printed.
4. **Billing**: one simple screen. Choose the patient, add treatments from the price list (or type one; the fee can be edited), pick how it was paid (Cash, UPI, debit/credit card, bank transfer) and **Save & print bill**. The full amount is always collected, so no balances, dues, advances or discounts are created from this screen. Bills print on A5 by default (A4 or 80 mm receipt also available).
   - **GST** (Settings → Billing → *Show GST on bills*): each treatment's GST rate comes from the Treatment Price List (0% = exempt). By default fees *include* GST, so the patient pays the listed fee and the bill shows the GST inside it; untick *Treatment fees already include GST* to add it on top. GST is split into CGST + SGST (services given at the clinic in Tamil Nadu). The SAC code printed on bills defaults to 999312.
   - Every bill made while GST is on shows the GST columns and summary (SAC, taxable value, GST %, CGST/SGST), even when all items are exempt. The clinic GSTIN also prints under the letterhead of the prescription sheet once it is entered under Settings → Clinic. With GST on and no GSTIN saved, the Billing screen shows a warning.
   - **Bill title**: *Tax Invoice* when a GSTIN is entered under Settings → Clinic and the bill has GST; *Bill of Supply* when a GSTIN is entered but every item is exempt; otherwise *Bill / Receipt*. Each bill stores its GSTIN, SAC code and inclusive/exclusive setting when it is issued, so reprints never change when settings change later.
   - Confirm GST rates with the clinic's accountant: healthcare services by a clinic are generally exempt, while some cosmetic treatments may be taxable.
5. **Bills & Payments**: one screen for all bills and payments by date, totals by payment method, collect a pending balance, reprint.
6. **Patient profile → History**: bills, payments and every printed prescription and case sheet for that patient, newest first.
7. **Reports**: a single page with a report selector (GST monthly report, daily/monthly collections, doctor-wise, treatment-wise, financial summary, registrations) and CSV/Excel/PDF export.
   - **GST monthly report (for the auditor)**: choose the month (it opens on last month, the one being filed) and export **Excel** (one sheet per table), **PDF** or CSV. It gives the GSTIN and period, taxable value, exempt value, CGST, SGST and total GST, laid out as the auditor needs them for **GSTR-3B 3.1** and **GSTR-1 Table 7** (B2C rate-wise), **Table 8** (exempt), **Table 12** (SAC summary) and **Table 13** (documents issued), followed by a bill-by-bill register. Figures come from the saved bills, so they match what was printed; cancelled bills are listed but not counted. Patient names are left out (not needed for B2C returns). Accountant and administrator only.
   - **18% GST**: Settings → Billing → *Default GST rate* (18% by default) is used for new price-list treatments and for treatments typed on the Billing screen. Treatment Price List → *GST for all treatments* → *Apply to all* sets one rate on every treatment in one step (recorded in the audit log); single treatments can still be changed afterwards.
8. **Help → User Guide**: one page explaining every screen step by step for clinic staff.

Appointments, daily schedule, digital clinical records (consultations, diagnosis, treatment plans, digital prescriptions, referrals, X-rays), outstanding dues, refunds/credit notes and advance payments were removed from the menu at the clinic's request. Their API code and any data already stored remain in place and nothing was deleted; they are simply no longer reachable from the app's menu or routes.

| Layer | Technology |
|---|---|
| Frontend | React 19 + TypeScript (Vite), served as static assets by the Worker |
| API | Cloudflare Worker (`worker/src`), REST under `/api/*` |
| Database | Cloudflare D1 (`DB`), plus a scratch D1 (`RESTORE_DB`) used only for restore tests |
| Files | Cloudflare R2: `FILES` (patient documents), `BACKUPS` (encrypted backups, separate private bucket) |
| Scheduling | Cron Trigger, hourly (`0 * * * *`): email retries, storage checks, reminders, the monthly backup when due |
| Email | Resend (`RESEND_API_KEY`) |

Related documents:
- [docs/RESTORE.md](docs/RESTORE.md) — restoring from a backup (referenced by the backup emails)
- [docs/WEBSITE_INTEGRATION.md](docs/WEBSITE_INTEGRATION.md) — connecting the clinic website's booking form
- [docs/QA_REPORT.md](docs/QA_REPORT.md) — tests performed, security findings and accepted risks

## Layout

```
worker/src/        API: index.ts (router, security headers), routes/*.ts, backup.ts, cron.ts, lib/
web/src/           React app: pages/*, components/*, lib/*, styles/app.css
shared/            Code used by both: money (integer paise), domain rules, roles and permissions
migrations/        D1 schema (0001_init.sql) — tables, indexes, immutability triggers, seed settings
scripts/           seed-admin.mjs, seed-dev-users.sh (local only), decrypt-backup.mjs, restore-documents.mjs
tests/             unit.test.ts (vitest), api.e2e.mjs (node:test against a running local Worker)
```

## Environments

There are two environments, defined in `wrangler.jsonc`:

| | Development (default) | Production (`--env production`) |
|---|---|---|
| Worker | `marudhamani-cms-dev` (local via `wrangler dev`) | `marudhamani-cms` on `cms.drmarudhamani.in` |
| D1 | `marudhamani-cms-dev`, `marudhamani-cms-restore-dev` | `marudhamani-cms`, `marudhamani-cms-restore` |
| R2 | `marudhamani-files-dev`, `marudhamani-backups-dev` | not set up yet (free plan), see [File storage](#file-storage-r2) |
| `APP_ENV` | `development` (banner shown in the sidebar) | `production` |
| Website origins | `http://localhost:3000` | the clinic website domains |

Development and production never share a database, bucket or secret.

### Secrets

Set per environment; never put them in source code, `wrangler.jsonc` or the frontend.

| Secret | Purpose | Generate |
|---|---|---|
| `PASSWORD_PEPPER` | Mixed into every password hash | `openssl rand -base64 32` |
| `BACKUP_ENCRYPTION_KEY` | AES-256-GCM key for backups (32 bytes, base64) | `openssl rand -base64 32` |
| `WEBSITE_API_KEY` | Optional server-to-server key for website booking | `openssl rand -base64 32` |
| `RESEND_API_KEY` | Email delivery | From the Resend dashboard |

**Store `BACKUP_ENCRYPTION_KEY` offline as well** (e.g. printed and kept in the clinic safe, or in a password manager the owner controls). Without it no backup can be decrypted. Changing `PASSWORD_PEPPER` invalidates every password, so set it once.

## Local development

Requirements: Node.js 22+, npm.

```bash
npm install
```

```bash
npm run setup:dev
```

This creates `.dev.vars` and fills any empty secret with a random value. It never changes a value that is already set (a new `PASSWORD_PEPPER` would break existing local passwords; a new `BACKUP_ENCRYPTION_KEY` would make old local backups unreadable). Don't copy `.dev.vars.example` over an existing `.dev.vars`.


```bash
npm run db:migrate:local
```

```bash
bash scripts/seed-dev-users.sh
```

```bash
npm run dev
```

Open http://localhost:8787. `seed-dev-users.sh` creates one local test user per role; the usernames and test passwords are in that script. It only targets the local database.

For frontend work with hot reload, run `npm run serve` in one terminal and `npm run dev:web` in another (Vite proxies `/api` to the Worker).

### Checks

```bash
npm run typecheck
```

```bash
npm test
```

```bash
npm run test:api
```

`test:api` needs the local Worker running with the dev users seeded.

`npm run test:qa` runs the security suite: every API route × every role, CSRF, cookies, headers, SQL injection, input validation and a secret scan of the built files. `npm run test:all` runs everything (types, unit, build, API, security, dependency audit). The latest results are in [docs/QA_TEST_REPORT.md](docs/QA_TEST_REPORT.md).

```bash
npm run audit:deps
```

## Production deployment

First-time setup (once):

1. Create resources:
   ```bash
   npx wrangler d1 create marudhamani-cms
   ```
   ```bash
   npx wrangler d1 create marudhamani-cms-restore
   ```
   Put the two D1 IDs into `env.production.d1_databases` in `wrangler.jsonc`. File storage (R2) is optional: see [File storage](#file-storage-r2).
2. Set secrets (repeat for each name in the table above):
   ```bash
   npx wrangler secret put PASSWORD_PEPPER --env production
   ```
3. Verify the sending domain in Resend and set `EMAIL_FROM` in `wrangler.jsonc` to an address on it.
4. Apply migrations to both production databases:
   ```bash
   npm run db:migrate:prod
   ```
   ```bash
   npx wrangler d1 migrations apply RESTORE_DB --remote --env production
   ```
5. Deploy:
   ```bash
   npm run deploy:prod
   ```
6. Create the first administrator (prints a one-time temporary password; they must change it at first sign-in):
   ```bash
   PASSWORD_PEPPER='<same value as the secret>' node scripts/seed-admin.mjs --remote --env production --username owner --name "Dr. C. Marudhamani" --email <owner email> --doctor doc_marudhamani
   ```
7. Sign in, then in **Settings** set clinic details, backup administrator email(s) and printing preferences; in **Doctors** check availability; in **Users** create staff accounts.
8. In **Cloud backup**: with R2, run "Back up now", then "Test restore", and confirm the email arrives. Without R2, click "Download backup to this computer" and test opening it (below). Do this before relying on the system.
9. Test-print a receipt and an A4 document on the clinic's actual printers from **Print Centre** (not yet done; see the QA report).

### File storage (R2)

The system runs on the Cloudflare free plan **without R2**. Without it:
- uploading X-rays, photos and scanned files is switched off (the server answers with a clear message);
- the monthly cloud backup is off, and nothing is recorded as a failed backup.

Patients, case sheets, prescriptions, bills, GST, reports and printing work normally. Cloudflare also keeps a 7-day point-in-time history of the database (D1 Time Travel).

**Backups without R2:** an administrator opens **Cloud backup** and clicks **Download backup to this computer**, at least weekly. The file is one SQL dump of the whole database, encrypted with `BACKUP_ENCRYPTION_KEY` (AES-256-GCM); nothing is stored on the server, and each download is in the audit log. Keep copies off the computer (pen drive, Google Drive).

**Restore a downloaded backup:**
```bash
BACKUP_ENCRYPTION_KEY='<the key>' node scripts/decrypt-backup.mjs marudhamani_backup_YYYYMMDD_HHMM.sql.enc restored
```
This writes `restored/marudhamani_backup_….sql`. Load it into an **empty** database with `npx wrangler d1 execute <db> --remote --file <that file>`.

**Switching R2 on later** (no code changes needed):
1. Cloudflare dashboard → R2 Object Storage → enable.
2. Create the buckets:
   ```bash
   npx wrangler r2 bucket create marudhamani-files
   ```
   ```bash
   npx wrangler r2 bucket create marudhamani-backups
   ```
3. Uncomment the `r2_buckets` block under `env.production` in `wrangler.jsonc`, then run `npm run deploy:prod`.

Uploads and the monthly encrypted cloud backup then switch on by themselves. Never enable public access or an `r2.dev` URL on either bucket.

### Routine releases

1. `npm run typecheck && npm test`, and `npm run test:api` against a local Worker.
2. Take a manual backup in production (Cloud backup → Back up now) and confirm it shows **Verified**.
3. If the release has a new migration file, apply it: `npm run db:migrate:prod` (and the same for `RESTORE_DB`).
4. `npm run deploy:prod`.
5. Smoke test: sign in, open the dashboard, open a patient, view an invoice, open Print Centre.

### Migrations

- Schema changes go in a new numbered file in `migrations/` (`0002_….sql`). Never edit an applied migration.
- Migrations must be **additive and backward-compatible** (new tables/columns with defaults, new indexes) so the previous Worker version keeps working against the new schema. This is what makes code rollback safe.
- Clinical and financial tables have triggers that block updates or deletes of finalized records. A migration must never drop or weaken these triggers.
- Apply to `RESTORE_DB` too, so restore tests run against the same schema.
- `0003_gst_invoice.sql` adds three columns to `invoices` (`tax_inclusive`, `seller_gstin`, `sac_code`, all with defaults, so existing bills are unchanged) and the new billing settings `taxInclusive` (true) and `sacCode` (999312). Apply it in production before deploying the Worker that writes these columns.
- `0002_clinic_address.sql` sets the clinic address printed on the case sheet footer (only if it is still the default "Erode, Tamil Nadu"). Apply it in production with the usual `wrangler d1 migrations apply` step.

### Rollback plan

| Problem | Action |
|---|---|
| Bad Worker/frontend release | `npx wrangler deployments list --env production`, then `npx wrangler rollback <deployment-id> --env production`. Takes effect in seconds; data is untouched. |
| Bad data from a release (rare) | D1 Time Travel: `npx wrangler d1 time-travel info marudhamani-cms --env production`, then `npx wrangler d1 time-travel restore marudhamani-cms --env production --timestamp <ISO time before the release>`. This rewinds **all** changes after that time, including legitimate bills and payments, so note what was entered since and re-enter it. Decide with the clinic owner first. |
| Failed migration | Migrations are additive; roll the code back (first row) and fix the migration forward in a new file. If a migration partly applied, use Time Travel to the pre-migration timestamp noted in step 2 of the release. |
| Database or account loss | Restore from the monthly backup — [docs/RESTORE.md](docs/RESTORE.md). |

Record the time just before each production migration; it is the Time Travel restore point.

## Security model (summary)

- Session cookie (`HttpOnly`, `Secure`, `SameSite=Strict`) plus a CSRF token header on every state-changing request; idle and absolute session timeouts.
- Role-based access (admin, receptionist, dentist, assistant, accountant) enforced on every API route, not just hidden in the UI.
- Rate limiting and account lockout on sign-in; temporary passwords must be changed at first sign-in.
- Append-only audit log (database trigger blocks edits and deletes).
- Finalized case sheets, approved prescriptions, finalized invoices and payments cannot be edited — corrections go through addenda, credit notes and refunds.
- Strict Content-Security-Policy and security headers (`web/public/_headers`, `worker/src/index.ts`).
- Backups encrypted with AES-256-GCM in a separate private bucket; downloads need a sign-in plus a short-lived single-backup token, and every download is audited.

See [docs/QA_REPORT.md](docs/QA_REPORT.md) for what has and has not been verified.
