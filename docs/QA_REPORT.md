# QA report — Marudhamani Dental clinic management system

Date: 9 December 2026 · Build: 1.0.0 · Environment tested: local development (`wrangler dev --local`, Miniflare D1/R2)

This report covers what was tested, what was found and fixed, and the risks that remain. **It is not a security certification.** No independent penetration test or formal security assessment has been done, so no claim is made that the system is free of vulnerabilities.

## 1. Automated checks

| Check | Result |
|---|---|
| TypeScript, Worker and frontend (`npm run typecheck`, strict mode) | Pass, 0 errors |
| Unit tests (`npm test`): money in integer paise, invoice totals, tax rounding, discount allocation, amount in words, FDI tooth set, chart and case-sheet validation, role permissions, backup naming and retention, AES-GCM tamper detection, password hashing and strength, ZIP/CSV/XLSX/PDF writers, upload content sniffing | 22 / 22 pass |
| API integration tests (`npm run test:api`) against a running local Worker, including the simplified workflow (print history, billing summary) | 18 / 18 pass |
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
| After a rebuild, a browser that asked for an old script file got the app page (HTML) back with a one-year cache header, leaving a blank screen | Missing `/assets/*` files now return 404 with `no-store`; real assets are unchanged |
| A5 bill cut off the OPD number and age/gender | Bill header rows rebalanced; checked on A4, A5 and 80 mm with no clipped fields |
| Appointment API test could collide with data from an earlier run on the same day | Test date and slot now vary per run |
| Bills could have been printed with a balance or advance; billing UI was complex | Billing screen always records the full amount in one payment method; balance line printed only for older part-paid bills |

### Simplified workflow (December 2026) — checked in the browser

- Menu order: Dashboard → New Patient → All Patients → Prescription → Case Sheet → Billing → Bills & Payments → Reports → Admin. Removed pages return "Page not found"; old `/invoices/…` and `/payments` links forward to Bills & Payments.
- Case sheet: all 10 A4 pages measured on screen. Content ends above the footer on every page, and no filled field is clipped.
- Prescription sheet, bill (A4 / A5 / 80 mm), Billing → save → bill print, Bills & Payments (both tabs), patient profile (Details / Bills & payments / History) and Reports load without errors.
- GST bill (December 2026): with GST on and fees inclusive, a ₹8,000 treatment at 18% plus a ₹1,000 exempt treatment billed ₹9,000 total, taxable ₹7,779.66, CGST ₹610.17 + SGST ₹610.17. Unit tests cover inclusive GST, rounding and the CGST/SGST split. A4, A5 and 80 mm prints were measured: nothing clipped, nothing over the footer, the PAID stamp does not overlap the signature lines. An older bill made before GST was switched on still prints as "Bill / Receipt" without GST columns. Invalid GSTINs are rejected in Settings.
- GST monthly report (December 2026): API test makes an 18% inclusive bill (₹1,180 + ₹300 exempt) and checks the report row (taxable ₹1,000, exempt ₹300, CGST ₹90, SGST ₹90, total ₹1,480), that rate-wise totals equal the bill register to the paisa for taxable, exempt, CGST, SGST and bill totals, that documents issued counts every bill, that CSV/Excel/PDF export, that a receptionist cannot open it, and that invalid GSTINs and non-standard GST rates are rejected. The Excel file has five sheets; the PDF was checked page by page. The report is a working for the auditor, not a filed return.
- **Not verified on real printers.** Print sizes were checked in the browser preview only. Print one case sheet, one prescription and one A5 bill on the clinic's own printer (A4/A5 paper, margins "None", scale 100%) before going live.

### Full test round (10 December 2026)

**Screens and sizes.** An automated sweep opened all 26 screens at desktop (1440 px), tablet (768 px) and mobile (375 px), and checked each one for script errors, failed requests (any 4xx/5xx except the sign-in check), error panels, and anything wider than the screen. The screens: dashboard, new/all/edit patient, patient file, prescription, case sheet, billing, bills & payments, all 7 reports, price list, doctors, Print Centre, users, backups, storage, audit logs, settings, change password, user guide. Result: **0 problems at all three sizes**. Billing, bills, the price list and the guide were also checked by eye on mobile.

**GST report.** Defect: it opened on the previous month, so on a system that only has this month's bills it showed ₹0.00 everywhere and looked broken. Fixed: all month reports now open on the current month, with **This month** / **Last month** buttons and a clear "no bills in this month" message. December figures were recomputed straight from the database and match the report exactly: 105 bills, total ₹10,54,540.00, taxable ₹6,46,813.58, exempt ₹2,91,300.00, GST ₹1,16,426.42.

**Other defects fixed**
| Defect | Fix |
|---|---|
| On mobile the Treatment Price List hid each treatment's GST rate | GST column shown on all screen sizes; 0% reads "0% (exempt)" |
| The Billing treatment list did not say which treatments carry GST | Each option shows "GST 18%" or "Exempt" when GST is on |
| Long bills ran off the bottom of the A4/A5 sheet | Rows are measured and continue on further pages; totals kept together on the last page |

**Speed**
- The dashboard's 14 database queries ran one after another; they now run at the same time. On the live database, where each query waits for a network round trip, this removes most of the dashboard's waiting time.
- Every request read the session and the security settings one after the other; they are now read together.
- First download cut from 462 KB to 322 KB (138 KB → 102 KB compressed). Other screens load on demand; the everyday ones (billing, bills, patients, prints, reports) are fetched in the background right after sign-in, so the first click on them is instant. If a new version is deployed while a tab is open, the tab reloads itself once instead of showing a blank screen.
- Locally every API call answers in under 20 ms; screen changes complete in under 50 ms. The live system adds network time; this was not measured on the live system.

**User guide.** New **Help → User Guide** page for every role: the daily routine; registering patients; prescriptions; case sheets; billing and GST; finding and reprinting bills; printing tips; reports and the monthly GST report for the auditor; owner setup; staff roles; backups; passwords; common problems. Each step links to its screen. The statements were checked against the screens.

**Checks:** typecheck clean, unit tests 22/22, API tests 18/18 (two runs), `npm audit`: 0 known vulnerabilities.

**Not covered:** real printers, the live system's speed over the internet, very old browsers, and screen readers. Not a security audit.

### Typing, keyboard and installable app (16 December 2026)

**Defect: the cursor jumped while typing in pop-ups.** In every pop-up window (add user, add doctor, add treatment, send test email…), each letter typed in the second or later box moved the cursor back to the first box. Cause: the pop-up's "focus the first box" step re-ran on every keystroke. Fixed: it runs once, when the pop-up opens.

**Defect: Enter in the patient search was lost if pressed before the results appeared**, so the next letters went into the patient box. Fixed: Enter now looks the patient up and picks the best match.

**Defect: phones zoomed in when tapping a box** (text smaller than 16px). Fixed: boxes use 16px on touch screens.

**Keyboard flow added (all screens).** Enter moves to the next box; Enter in the last box presses the screen's main button (Save & print bill, Print prescription, Print case sheet, Register patient, Save settings, the pop-up's main button). Shift+Enter adds a new line. A failed save puts the cursor in the first wrong box. Billing has a type-to-search treatment box matching names, codes and first letters (rct, cons, scal, xray). Adding the same treatment again raises its quantity.

**Installable app (PWA).** It has an app manifest, icons (Android maskable and iPhone) and a service worker. The service worker stores only the app's own files: checked to hold **0** patient or API responses. Other additions:
- an "Install app on this device" menu item (Android, Chrome, Edge) and iPhone instructions;
- an offline warning bar;
- notch and safe-area spacing;
- in the installed app, print pages open inside the app.

**Tested:**
- **Automated typing test:** letter-by-letter typing in every box of 21 screens at 375, 768 and 1440 px, plus 4 pop-ups. 0 cursor jumps, 0 lost letters, 0 console errors, nothing wider than the screen.
- **Real key presses:**
  - sign-in;
  - Billing from patient to saved bill (INV-000115, local test data) using only Enter;
  - Prescription, Case Sheet and New Patient Enter flows;
  - Add-treatment pop-up.
- **Automated checks:** typecheck clean, unit tests 22/22, API tests 18/18.

**Not covered:** installing and printing on a real Android phone and a real iPhone, and real printers. Printing from an iPhone home-screen app depends on the iOS version.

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
