# QA report — Marudhamani Dental clinic management system

Date: 9 December 2026 · Build: 1.0.0 · Environment tested: local development (`wrangler dev --local`, Miniflare D1/R2)

This report covers what was tested, what was found and fixed, and the risks that remain. **It is not a security certification.** No independent penetration test or formal security assessment has been done, so no claim is made that the system is free of vulnerabilities.

## 1. Automated checks

| Check | Result |
|---|---|
| TypeScript, Worker and frontend (`npm run typecheck`, strict mode) | Pass, 0 errors |
| Unit tests (`npm test`): money in integer paise, invoice totals, tax rounding, discount allocation, amount in words, FDI tooth set, chart and case-sheet validation, role permissions, backup naming and retention, AES-GCM tamper detection, password hashing and strength, ZIP/CSV/XLSX/PDF writers, upload content sniffing | 21 / 21 pass |
| API integration tests (`npm run test:api`) against a running local Worker | 16 / 16 pass |
| Dependency audit (`npm audit`, all dependencies) | 0 known vulnerabilities on 9 Dec 2026 |
| Production build (`npm run build:web`) | Pass (JS 537 kB, 152 kB gzipped) |

API integration tests cover:
- Unauthenticated access rejected; wrong password gives a generic message; state changes without the CSRF token blocked.
- Patient registration, validation errors, duplicate detection, search.
- Role-based access: receptionist cannot read clinical history; assistant limited to scheduled patients.
- Appointments: booking, overlap protection, status workflow, check-in creating a visit.
- Case sheet: draft, optimistic locking (stale save rejected), chart approval, finalize, finalized sheet cannot be edited, addendum.
- Prescriptions: only the prescribing doctor can approve; approved prescriptions are immutable.
- Billing: split payments across methods, no transaction-ID fields required, partial payments, overpayment blocked, idempotent retries (same Idempotency-Key does not create a second invoice).
- Discount limit needing admin approval, credit notes, refunds (receptionist blocked), advances and using advance balance.
- Patient file timeline merges every record type newest-first and hides clinical records from the receptionist; attachments list.
- Finalized financial records cannot be altered even with direct SQL (database triggers).
- Reports compute and export (CSV/XLSX/PDF).
- Public website booking API restricted by origin.
- Audit log is append-only (update/delete rejected by the database).
- Monthly backup: encrypted, verified, downloadable via a short-lived token, restore-tested.

## 2. Manual and browser verification

Done in the built-in browser against the local build, signed in as the local admin test user.

- **Every page** (46 routes plus detail pages and the three print templates) opened with no console errors and no failed API calls after the fixes below.
- **Responsive layout**: 20 key screens (dashboard, appointments calendar, schedule, patient list and profile tabs, case sheet, dental chart, prescription, billing, invoice detail, invoices, outstanding, doctors, print centre, reports, backup, storage, audit, settings) checked at 320, 360, 375, 390, 430, 768, 1024, 1280 and 1440 px for horizontal page overflow and elements extending off-screen. None found. Wide tables and the dental chart scroll inside their own container on phones (a hint is shown under the chart).
- **End-to-end flows through the UI**: registered a new patient; created an invoice from the treatment catalogue and paid ₹1,000 as ₹600 cash + ₹400 UPI; confirmed the stored payment lines; opened the 80 mm receipt (split shown, amount in words, balance ₹0).
- **Output escaping**: a test patient named `<script>alert(1)</script>` displays as plain text everywhere it was viewed.
- **Backup restore, offline**: downloaded a real local backup through the app's download link, decrypted it with `scripts/decrypt-backup.mjs` (all 7 files verified against manifest checksums), loaded the SQL into a blank SQLite database, and confirmed patient count, invoice count and payment total equal the manifest; foreign-key check clean. A wrong key is rejected for every file.

### Defects found during verification and fixed

| Defect | Fix |
|---|---|
| Patient timeline returned a server error for every patient: D1 limits how many SELECTs can be combined with UNION | Each record type is queried separately in one batch and merged; regression test added |
| Patient attachment list returned a server error (ambiguous column after a join) | Column names qualified; regression test added |
| Dashboard greeting showed "Dr." instead of the doctor's name | Title prefix stripped before taking the first name |
| Segmented controls wrapped awkwardly on 320 px phones | They now scroll horizontally on one line |
| Offline decrypt script crashed if the output folder did not exist | Folder is created first |

## 3. Security controls in place

- Passwords: PBKDF2-HMAC-SHA256, 100,000 iterations, per-user salt plus a server-side pepper; constant-time comparisons.
- Sessions: random tokens stored hashed; `HttpOnly; Secure; SameSite=Strict` cookie; idle (30 min) and absolute (12 h) timeouts, configurable.
- CSRF: per-session token header plus Origin check on every state change.
- Sign-in: rate limiting per IP; per-account lockout after 5 failures for 15 minutes; forced password change for temporary passwords.
- Authorization: permission checked on every API route on the server; clinical files hidden from non-clinical roles; signing actions restricted to the linked doctor.
- Data integrity: money in integer paise; database transactions (D1 batch) for every money operation; idempotency keys on invoices, payments, refunds, credit notes and expenses; database triggers block editing finalized invoices, payments, case sheets, prescriptions and the audit log, and block deleting attachments.
- Uploads: type decided by file content (JPEG, PNG, WebP, PDF only); PDFs with JavaScript, launch actions or embedded files rejected; size limit; served with `Content-Disposition` and `nosniff` from a private bucket.
- Output: React escaping; strict Content-Security-Policy (no inline scripts, `frame-ancestors 'none'`), HSTS, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`; CSV exports neutralise spreadsheet formulas.
- Backups: AES-256-GCM with the object path as authenticated data; separate private bucket; success only after every file is read back and checksums verified; download needs sign-in plus a short-lived token bound to one backup; every download audited.
- Secrets only in Cloudflare secrets / `.dev.vars` (git-ignored); none in frontend code.

## 4. Known limitations and accepted risks

| # | Item | Risk | Recommendation |
|---|---|---|---|
| 1 | **No independent security assessment** | Undiscovered vulnerabilities may exist | Commission a penetration test before storing real patient data at scale |
| 2 | **Printers not tested on the clinic's hardware** | Receipt width, margins or cut position may need adjusting | Test-print from Print Centre on the actual 80 mm and A4 printers before go-live |
| 3 | **Silent / automatic printing** needs a local print agent | Browsers always show the print dialog; "auto-print" opens it automatically but cannot skip it | Accept, or install a kiosk-mode browser / print agent on the front-desk PC |
| 4 | PBKDF2 (100k iterations) instead of Argon2id | Weaker against offline cracking if the database and pepper both leak | Accepted: Workers' CPU limits make Argon2id impractical; the pepper is stored separately from the database |
| 5 | No malware scanning of uploads | A malicious image or PDF could be stored | Mitigated by content-type allowlist, active-PDF rejection and download-only serving; consider a scanning service if uploads come from outside the clinic |
| 6 | All backups in the same Cloudflare account as the live system | Account compromise or loss could affect both | Keep a monthly off-site encrypted copy and the key offline (docs/RESTORE.md) |
| 7 | Email delivery not tested with a live provider | Backup and storage alert emails may need domain setup | Set `RESEND_API_KEY`, verify the domain, run a manual backup and confirm the email arrives |
| 8 | `scripts/restore-documents.mjs` not yet run against real R2 | Document re-upload step of a full restore is untested end to end (the in-app Test restore does verify every archived document decrypts and matches its checksum) | Run a full restore drill into a separate account or bucket once after go-live |
| 9 | Generated PDFs use standard Helvetica (Latin characters only) | Names or notes typed in Tamil script will not render correctly in PDFs; on-screen display is fine | Embed a Unicode font if Tamil text in printed documents is needed |
| 10 | Tested locally only | Production-only behaviour (custom domain, real cron timing, D1/R2 latency) not yet observed | Run the post-deploy checklist in the README |
| 11 | Single front-end bundle of 537 kB | Slightly slower first load on poor connections | Acceptable for a staff app; route-level code splitting can be added later |
| 12 | Clinical decision support deliberately absent | — | By design: the system never suggests diagnoses or prescriptions |

## 5. Go-live checklist

1. Production secrets set; `BACKUP_ENCRYPTION_KEY` copy stored offline.
2. Migrations applied to `DB` and `RESTORE_DB`.
3. First admin created and password changed; staff accounts created with the least role they need.
4. Backup administrator email set; manual backup run, **Verified**, **Test restore** passed, email received.
5. Receipt and A4 test prints checked on the clinic's printers.
6. Website origins configured and a test booking received as Pending.
7. Storage budget and warning levels confirmed in Settings.
