# QA Test Report — Release Candidate

**System:** Dr. C. Marudhamani Dental Clinic — Clinic Management & Billing
**Live address:** https://cms.drmarudhamani.in
**Test date:** 16 December 2026
**Tested on:** local test copy (Cloudflare Worker + D1 + R2 running locally), Chrome, desktop 1440 px, tablet 768 px, phone 375 px (Android touch mode)
**Result:** **PASS. Ready for production**, with the open items in section 6.

To re-run everything with one command (local server running: `npm run serve`):

```bash
npm run test:all
```

---

## 1. Summary

| Test area | Checks | Result |
|---|---|---|
| Type safety (TypeScript, server + app) | whole codebase | ✅ Pass |
| Unit tests: money, GST maths, rounding, amount in words | 22 | ✅ 22/22 |
| API integration tests: patients, billing, GST, reports, backups, audit… | 18 scenarios | ✅ 18/18 |
| Security suite (`tests/qa.security.mjs`) | 11 tests, about 560 requests | ✅ 11/11 |
| Dependency vulnerabilities (`npm audit`) | all packages | ✅ 0 found |
| Role tests in the browser (5 roles × 18 screens) | 90 screen visits | ✅ Pass |
| Screens at 3 sizes (errors, overflow, headings) | 21 screens × 3 | ✅ 0 problems |
| Typing test (letter by letter, every box) | 35 boxes × 3 sizes + 4 pop-ups | ✅ 0 cursor jumps / lost letters |
| Keyboard (Enter) flows with real key presses | sign-in, billing, prescription, case sheet, new patient, pop-ups | ✅ Pass |
| Reports: 7 reports × 4 formats (screen, CSV, Excel, PDF) | 28 downloads | ✅ all valid files |
| GST report compared with the database | Dec 2026: 121 bills | ✅ exact match |
| Print pages: bill (A4/A5/80 mm), prescription, case sheet | content + page fit | ✅ Pass |
| Installable app (PWA): manifest, icons, offline helper | Android/iOS/desktop setup | ✅ Pass (in browser) |
| Build size | first load 105 KB compressed | ✅ |

## 2. Security tests (detail)

| # | Test | Expected | Result |
|---|---|---|---|
| S1 | Every protected API route called **signed out** (115 routes) | 401 | ✅ all 401 |
| S2 | Every route called by **each role that lacks its permission** (269 checks) | 403 | ✅ all 403 |
| S3 | Every allowed read route called by each role with unknown IDs (159 checks) | no crash (5xx), no internal details | ✅ |
| S4 | Change requests without the session token, with a wrong token, or from another website | 403 | ✅ |
| S5 | Session cookie | HttpOnly, SameSite=Strict, Secure on live | ✅ |
| S6 | After sign-out the old session cookie | stops working (401) | ✅ |
| S7 | Wrong password vs unknown user | identical message (no hint which usernames exist) | ✅ |
| S8 | Security headers: CSP, no framing, nosniff, referrer policy, HSTS; API answers never cached | present | ✅ (framing also confirmed blocked in the browser) |
| S9 | SQL-injection probes in patient search | no data, no error, table intact | ✅ |
| S10 | Broken JSON, 5,000-character names, negative amounts | refused with 400/422 | ✅ |
| S11 | Built app files scanned for keys, passwords, database IDs | none found | ✅ |
| S12 | Script injection: a patient named `<script>alert(1)</script>` on screens, prints and reports | shown as plain text, never run | ✅ |
| S13 | Patient data on the phone/computer (installed app) | none stored: 0 API responses in the app's storage | ✅ |
| S14 | Live server started without its password/backup secrets | refuses to run (clear error) | ✅ (code check) |

## 3. Role access (browser)

| Role | Menu | Pages blocked (shows "You don't have access") | Errors |
|---|---|---|---|
| Owner / Administrator | everything | none | 0 |
| Receptionist | Dashboard, patients, prescription, case sheet, billing, bills, reports (daily), print centre, guide | users, backups, storage, audit, settings, price list, doctors | 0 |
| Dentist | Dashboard, patients, prescription, case sheet, print centre, guide | billing, bills, reports, admin pages | 0 |
| Accountant | Dashboard, patients (view), prescription, case sheet, bills, reports (incl. GST), print centre, guide | new patient, billing, admin pages | 0 |
| Dental Assistant | Dashboard, patients (view), prescription, case sheet, print centre, guide | new patient, billing, bills, reports, admin pages | 0 |

## 4. Defects found and fixed in this QA cycle

| ID | Severity | Defect | Fix | Re-test |
|---|---|---|---|---|
| D1 | High | In every pop-up, each letter typed moved the cursor back to the first box | Pop-up focus runs once on open | ✅ typing suite |
| D2 | Medium | Enter in patient search before results loaded lost the choice; next letters went into the patient box | Enter looks up and picks the patient | ✅ real keys |
| D3 | Medium | Phones zoomed in on every tap into a box | 16 px text on touch screens | ✅ |
| D4 | Medium | Live dashboard ran 14 database queries one after another (slow) | Run in parallel | ✅ API tests |
| D5 | Medium | GST report opened on last month and looked empty | Opens on this month; This/Last month buttons | ✅ matches DB |
| D6 | Medium | Backup email failures showed only "Retrying" with no reason; status never updated after a later success | Reason + fix steps, Send again, Send test email; status updates | ✅ |
| D7 | Low | Price List and Doctors pages opened by typing the address for non-owners (read-only) | Owner-only, like the menu | ✅ role test |
| D8 | Low | Treatment search did not find "rct", "xray" | Matches codes, first letters, punctuation-free | ✅ |
| D9 | Low | GST rate hidden on phone in Price List and billing list | Shown on all sizes | ✅ |
| D10 | Low | Long bills ran off the A4/A5 page | Measured pagination, totals kept together | ✅ |

## 5. Production configuration check

| Item | Status |
|---|---|
| Worker `marudhamani-cms`, custom domain `cms.drmarudhamani.in` | ✅ configured |
| Databases (main + restore-test), file and backup storage | ✅ correct IDs and names |
| Hourly job: email retries, storage alerts, monthly backup | ✅ |
| `APP_ENV=production` → Secure cookies, no development shortcuts | ✅ |
| Database migrations: 0001–0003 | ✅ (run `npm run db:migrate:prod`; safe to repeat) |
| Secrets: `PASSWORD_PEPPER`, `BACKUP_ENCRYPTION_KEY`, `RESEND_API_KEY` (+ `WEBSITE_API_KEY` for website bookings) | ✅ live system already signs in and backs up |
| No debug code, no test passwords in the app files | ✅ |
| Monthly backup: encrypted, verified, restore-tested | ✅ (live backup 2026-11 verified) |

## 6. Open items (must know before go-live)

1. **Email sender is in test mode.** It sends from `onboarding@resend.dev`, which only reaches the Resend account's own address. Before real use, verify a domain in Resend and set `EMAIL_FROM` to it, then deploy.
2. **Enter the real clinic GSTIN** in Settings → Clinic. On the Treatment Price List, set the GST rates, or use "Apply to all". Confirm with the CA which treatments are exempt.
3. **Not tested here:** real printers (A4, A5, 80 mm), installing on a real Android phone and a real iPhone, printing from the iPhone home-screen app, and speed over the clinic's internet connection. Do one test bill on each device after deploying.
4. **Remove test data from the live system** if any was made while trying it out. Bills are permanent by design: cancel them, don't delete them.
5. This report is a **functional and security QA**. It is not an independent penetration test, and it does not claim "zero vulnerabilities".

## 7. Release steps

```bash
npm run test:all
npm run db:migrate:prod
npm run deploy:prod
```

After deploying:
- sign in;
- make one test bill → print it;
- open the GST report;
- Cloud Backup → Send test email;
- install the app on one phone.

**QA sign-off:** all automated and manual tests in sections 1–5 passed on 16 December 2026; defects D1–D10 fixed and re-tested. Release approved, subject to the open items in section 6.
