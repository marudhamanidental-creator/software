# Marudhamani Dental — Clinic Management & Billing

Clinic management system for Dr. C. Marudhamani Dental Clinic, Erode: patients, appointments, case sheets, dental charts, prescriptions, referrals, billing, printing, reports, encrypted monthly backups and audit logs.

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
| Worker | `marudhamani-cms-dev` (local via `wrangler dev`) | `marudhamani-cms` on `cms.drmarudhamanidental.com` |
| D1 | `marudhamani-cms-dev`, `marudhamani-cms-restore-dev` | `marudhamani-cms`, `marudhamani-cms-restore` |
| R2 | `marudhamani-files-dev`, `marudhamani-backups-dev` | `marudhamani-files`, `marudhamani-backups` |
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
   ```bash
   npx wrangler r2 bucket create marudhamani-files
   ```
   ```bash
   npx wrangler r2 bucket create marudhamani-backups
   ```
   Put the two D1 IDs into `env.production.d1_databases` in `wrangler.jsonc`. Do **not** enable public access or a public `r2.dev` URL on either bucket.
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
8. In **Cloud backup**, run "Back up now", then "Test restore", and confirm the email arrives. Do this before relying on the system.
9. Test-print a receipt and an A4 document on the clinic's actual printers from **Print Centre** (not yet done; see the QA report).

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
