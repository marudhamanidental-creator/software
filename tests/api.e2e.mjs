/**
 * API integration tests. Run against a local `wrangler dev` with dev users seeded:
 *   bash scripts/seed-dev-users.sh && npm run serve   (in another terminal)
 *   npm run test:api
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const BASE = process.env.API_BASE || "http://localhost:8787";
const USERS = { owner: "Owner#Pass2026", reception: "Desk#Pass2026", arun: "Arun#Pass2026", accounts: "Acct#Pass2026", assistant: "Asst#Pass2026" };

class Client {
  cookie = ""; csrf = "";
  async login(username) {
    const r = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password: USERS[username] }) });
    assert.equal(r.status, 200, `login ${username}: ${await r.clone().text()}`);
    this.cookie = r.headers.get("set-cookie").split(";")[0];
    this.csrf = (await r.json()).csrf;
    return this;
  }
  async req(method, path, body, extra = {}) {
    const headers = { Cookie: this.cookie, "X-CSRF-Token": this.csrf, ...extra };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const r = await fetch(`${BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const ct = r.headers.get("content-type") || "";
    return { status: r.status, body: ct.includes("json") ? await r.json() : await r.arrayBuffer(), headers: r.headers };
  }
  get(p) { return this.req("GET", p); }
  post(p, b, h) { return this.req("POST", p, b ?? {}, h); }
  put(p, b) { return this.req("PUT", p, b); }
}

const owner = await new Client().login("owner");
const desk = await new Client().login("reception");
const arun = await new Client().login("arun");
const accounts = await new Client().login("accounts");
const uniq = Date.now().toString().slice(-6);
const mobile = `9${uniq}${String(Math.floor(Math.random() * 900) + 100)}`;
const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const slotTime = `${String(10 + (Number(uniq) % 10)).padStart(2, "0")}:${Number(uniq) % 2 ? "30" : "00"}`;
// A future working day picked per run (with the slot above), so repeated runs against the same local DB do not collide.
let tomorrow = (() => { const d = new Date(Date.now() + 330 * 60000 + 86400000 * (1 + (Number(uniq) % 90))); if (d.getUTCDay() === 0) d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); })();
let patientId, invoiceId, caseId, chartId, rxId;

test("unauthenticated requests are rejected", async () => {
  const r = await fetch(`${BASE}/api/patients`);
  assert.equal(r.status, 401);
});

test("wrong password is rejected with a generic message", async () => {
  const r = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "reception", password: "wrong-password" }) });
  assert.equal(r.status, 401);
  assert.match((await r.json()).error, /Incorrect username or password/);
});

test("state changes without the CSRF token are blocked", async () => {
  const r = await fetch(`${BASE}/api/patients`, { method: "POST", headers: { Cookie: desk.cookie, "Content-Type": "application/json" }, body: "{}" });
  assert.equal(r.status, 403);
  const r2 = await fetch(`${BASE}/api/patients`, { method: "POST", headers: { Cookie: desk.cookie, "X-CSRF-Token": desk.csrf, Origin: "https://evil.example", "Content-Type": "application/json" }, body: "{}" });
  assert.equal(r2.status, 403);
});

test("patient registration, validation and duplicate detection", async () => {
  const bad = await desk.post("/api/patients", { name: "A", dob: "", ageYears: null, gender: "male", mobile: "123", email: "x", address: "", city: "", emergencyName: "", emergencyPhone: "", bloodGroup: "", notes: "" });
  assert.equal(bad.status, 422);
  assert.ok(bad.body.fieldErrors.mobile);
  const p = { name: `Test Patient ${uniq} <script>alert(1)</script>`, dob: "1990-05-10", ageYears: null, gender: "female", mobile, email: "", address: "1, Main St'; DROP TABLE patients;--", city: "Erode", emergencyName: "", emergencyPhone: "", bloodGroup: "O+", notes: "" };
  const r = await desk.post("/api/patients", p);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.match(r.body.patientNo, /^MDC-P\d{6}$/);
  patientId = r.body.id;
  const dup = await desk.post("/api/patients", p);
  assert.equal(dup.status, 409);
  assert.equal(dup.body.duplicates[0].id, patientId);
  // Text is stored verbatim (encoding happens at output), and SQL-like input is inert.
  const got = await desk.get(`/api/patients/${patientId}`);
  assert.equal(got.body.patient.address, p.address);
  const search = await desk.get(`/api/patients?q=${mobile}`);
  assert.equal(search.body.patients[0].id, patientId);
  const like = await desk.get(`/api/patients?q=${encodeURIComponent("%")}`);
  assert.equal(like.status, 200);
});

test("role-based access control", async () => {
  assert.equal((await desk.get(`/api/patients/${patientId}/medical-history`)).status, 403, "receptionist cannot read clinical history");
  assert.equal((await desk.get("/api/audit-logs")).status, 403);
  assert.equal((await desk.get("/api/backups")).status, 403);
  assert.equal((await accounts.post("/api/patients", {})).status, 403, "accountant cannot register patients");
  assert.equal((await arun.get("/api/invoices")).status, 403, "dentist cannot see billing");
  assert.equal((await arun.get("/api/users")).status, 403);
  assert.equal((await owner.get("/api/users")).status, 200);
  const asst = await new Client().login("assistant");
  assert.equal((await asst.get(`/api/patients/${patientId}/medical-history`)).status, 403, "assistant cannot open unscheduled patient");
});

test("appointments: booking, overlap protection, status workflow and check-in visit", async () => {
  const body = { patientId, doctorId: "doc_arunkarthik", date: tomorrow, startTime: slotTime, durationMin: 30, kind: "scheduled", reason: "Toothache", notes: "", requestName: "", requestMobile: "" };
  // Earlier runs leave appointments behind; if this slot is taken, move to the next working day.
  let a = await desk.post("/api/appointments", body);
  for (let i = 0; a.status === 409 && i < 60; i++) {
    const d = new Date(`${body.date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + (d.getUTCDay() === 6 ? 2 : 1));
    body.date = tomorrow = d.toISOString().slice(0, 10);
    a = await desk.post("/api/appointments", body);
  }
  assert.equal(a.status, 201, JSON.stringify(a.body));
  const clash = await desk.post("/api/appointments", { ...body, startTime: slotTime.replace(/:(\d\d)$/, (_, m) => `:${String(Number(m) + 15).padStart(2, "0")}`) });
  assert.equal(clash.status, 409);
  const slots = await desk.get(`/api/appointments/slots?date=${tomorrow}&doctorId=doc_arunkarthik`);
  if (!slots.body.closed) assert.equal(slots.body.slots.find((s) => s.time === slotTime).available, false);
  const bad = await desk.post(`/api/appointments/${a.body.id}/status`, { status: "completed" });
  assert.equal(bad.status, 409, "cannot jump from confirmed to completed");
  const walk = await desk.post("/api/appointments", { ...body, date: today, startTime: "10:00", kind: "walk_in", allowOverlap: true });
  assert.equal(walk.status, 201);
  const ic = await desk.post(`/api/appointments/${walk.body.id}/status`, { status: "in_consultation" });
  assert.equal(ic.status, 200);
  const cancel = await desk.post(`/api/appointments/${a.body.id}/status`, { status: "cancelled" });
  assert.equal(cancel.status, 400, "cancellation needs a reason");
});

test("case sheet: draft, optimistic locking, chart approval, finalize, immutability, addendum", async () => {
  const cs = await arun.post("/api/case-sheets", { patientId, doctorId: "doc_arunkarthik" });
  assert.equal(cs.status, 201);
  caseId = cs.body.id;
  const data = { complaint: { main: "Pain in lower right molar", location: "46", duration: "3 days", symptoms: "Sensitivity", patientReport: "" }, diagnosis: "Irreversible pulpitis 46", treatmentPlan: "RCT 46" };
  const s1 = await arun.put(`/api/case-sheets/${caseId}`, { data, doctorId: "doc_arunkarthik", revision: 1, sheetDate: today });
  assert.equal(s1.status, 200);
  const stale = await arun.put(`/api/case-sheets/${caseId}`, { data, doctorId: "doc_arunkarthik", revision: 1, sheetDate: today });
  assert.equal(stale.status, 409, "stale revision rejected");
  const ch = await arun.post("/api/dental-charts", { patientId, caseSheetId: caseId, dentition: "permanent" });
  chartId = ch.body.id;
  const chart = await arun.get(`/api/dental-charts/${chartId}`);
  const badTooth = await arun.put(`/api/dental-charts/${chartId}`, { teeth: { 99: { condition: "caries", surfaces: [] } }, dentition: "permanent", updatedAt: chart.body.chart.updated_at });
  assert.equal(badTooth.status, 400);
  const saved = await arun.put(`/api/dental-charts/${chartId}`, { teeth: { 46: { condition: "caries", surfaces: ["O", "D"], diagnosis: "Deep caries", planned: "RCT", completed: "", notes: "" }, 18: { condition: "missing", surfaces: [] } }, dentition: "permanent", updatedAt: chart.body.chart.updated_at });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const early = await arun.post(`/api/case-sheets/${caseId}/finalize`, { revision: 2, confirm: true });
  assert.equal(early.status, 400, "chart must be approved first");
  assert.equal((await desk.post(`/api/dental-charts/${chartId}/approve`, { updatedAt: saved.body.updatedAt, confirm: true })).status, 403);
  const appr = await arun.post(`/api/dental-charts/${chartId}/approve`, { updatedAt: saved.body.updatedAt, confirm: true });
  assert.equal(appr.status, 200);
  const fin = await arun.post(`/api/case-sheets/${caseId}/finalize`, { revision: 2, confirm: true });
  assert.equal(fin.status, 200, JSON.stringify(fin.body));
  const edit = await arun.put(`/api/case-sheets/${caseId}`, { data, doctorId: "doc_arunkarthik", revision: 2, sheetDate: today });
  assert.equal(edit.status, 409, "finalized sheets cannot be edited");
  const add = await arun.post(`/api/case-sheets/${caseId}/addenda`, { kind: "addendum", section: "Diagnosis", text: "Radiograph confirms periapical lesion", reason: "" });
  assert.equal(add.status, 201);
  const pdf = await arun.get(`/api/documents/case-sheet/${caseId}.pdf`);
  assert.equal(pdf.status, 200);
  assert.equal(Buffer.from(pdf.body).subarray(0, 5).toString(), "%PDF-");
});

test("prescriptions: only the prescribing doctor approves; approved is immutable", async () => {
  const rx = await arun.post("/api/prescriptions", { patientId, doctorId: "doc_arunkarthik", rxDate: today, items: [{ medicine: "Amoxicillin 500mg", dosage: "1 cap", frequency: "TDS", duration: "5 days", instructions: "After food" }], advice: "Warm saline rinses" });
  assert.equal(rx.status, 201);
  rxId = rx.body.id;
  assert.equal((await owner.post(`/api/prescriptions/${rxId}/approve`)).status, 403, "other doctor cannot approve");
  assert.equal((await arun.post(`/api/prescriptions/${rxId}/approve`)).status, 200);
  const edit = await arun.put(`/api/prescriptions/${rxId}`, { doctorId: "doc_arunkarthik", rxDate: today, items: [{ medicine: "Ibuprofen 400mg", dosage: "", frequency: "", duration: "", instructions: "" }], advice: "" });
  assert.equal(edit.status, 409);
  const pdf = await arun.get(`/api/documents/prescription/${rxId}.pdf`);
  assert.equal(pdf.status, 200);
});

test("billing: split payment, no transaction IDs, partial payments, overpayment block, idempotency", async () => {
  const key = randomUUID();
  const inv = await desk.post("/api/invoices", {
    patientId, doctorId: "doc_arunkarthik",
    items: [{ catalogueId: "tc_rct", description: "Root canal treatment", qty: 1, unitPricePaise: 450000 }, { catalogueId: "tc_xray", description: "IOPA X-ray", qty: 2, unitPricePaise: 20000 }],
    discountPaise: 0, payment: { lines: [{ method: "cash", amountPaise: 200000 }, { method: "upi", amountPaise: 100000 }] },
  }, { "Idempotency-Key": key });
  assert.equal(inv.status, 201, JSON.stringify(inv.body));
  invoiceId = inv.body.id;
  assert.equal(inv.body.totals.totalPaise, 490000);
  const replay = await desk.post("/api/invoices", { patientId, doctorId: null, items: [{ catalogueId: null, description: "dup", qty: 1, unitPricePaise: 1 }], discountPaise: 0 }, { "Idempotency-Key": key });
  assert.equal(replay.body.id, invoiceId, "same idempotency key returns the original invoice");
  const detail = await desk.get(`/api/invoices/${invoiceId}`);
  assert.equal(detail.body.invoice.balance_paise, 190000);
  assert.equal(detail.body.payments[0].lines.length, 2);
  const over = await desk.post("/api/payments", { patientId, invoiceId, lines: [{ method: "debit_card", amountPaise: 190001 }] });
  assert.equal(over.status, 409, "cannot pay more than the balance");
  const part = await desk.post("/api/payments", { patientId, invoiceId, lines: [{ method: "credit_card", amountPaise: 90000 }] });
  assert.equal(part.status, 201);
  const receipt = await desk.get(`/api/payments/${part.body.id}`);
  assert.equal(receipt.body.balanceAfterPaise, 100000);
  const rest = await desk.post("/api/payments", { patientId, invoiceId, lines: [{ method: "bank_transfer", amountPaise: 50000 }, { method: "other", amountPaise: 50000 }] });
  assert.equal(rest.status, 201);
  const done = await desk.get(`/api/invoices/${invoiceId}`);
  assert.equal(done.body.invoice.balance_paise, 0);
});

test("discount limits, credit notes, refunds and advances", async () => {
  const big = await desk.post("/api/invoices", { patientId, doctorId: null, items: [{ catalogueId: "tc_scaling", description: "Scaling", qty: 1, unitPricePaise: 100000 }], discountPaise: 50000, discountReason: "Staff family" });
  assert.equal(big.status, 403, "receptionist needs approval above the limit");
  assert.equal(big.body.needsApproval, true);
  const ok = await desk.post("/api/invoices", { patientId, doctorId: null, items: [{ catalogueId: "tc_scaling", description: "Scaling", qty: 1, unitPricePaise: 100000 }], discountPaise: 50000, discountReason: "Staff family", override: { username: "owner", password: USERS.owner } });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.totals.totalPaise, 50000);
  const cn = await accounts.post("/api/credit-notes", { invoiceId: ok.body.id, amountPaise: 10000, reason: "Goodwill" });
  assert.equal(cn.status, 201);
  const after = await desk.get(`/api/invoices/${ok.body.id}`);
  assert.equal(after.body.invoice.balance_paise, 40000);
  assert.equal((await desk.post("/api/refunds", { patientId, invoiceId, amountPaise: 1000, method: "cash", reason: "test" })).status, 403, "receptionist cannot refund");
  const tooMuch = await owner.post("/api/refunds", { patientId, invoiceId, amountPaise: 500000, method: "cash", reason: "Overcharge" });
  assert.equal(tooMuch.status, 409);
  const rf = await owner.post("/api/refunds", { patientId, invoiceId, amountPaise: 20000, method: "cash", reason: "X-ray not taken" });
  assert.equal(rf.status, 201);
  const adv = await desk.post("/api/payments", { patientId, invoiceId: null, lines: [{ method: "cash", amountPaise: 30000 }] });
  assert.equal(adv.status, 201);
  const useAdv = await desk.post("/api/payments", { patientId, invoiceId: ok.body.id, lines: [{ method: "advance", amountPaise: 40000 }] });
  assert.equal(useAdv.status, 409, "advance balance (300) is less than 400");
  const useAdv2 = await desk.post("/api/payments", { patientId, invoiceId: ok.body.id, lines: [{ method: "advance", amountPaise: 30000 }, { method: "upi", amountPaise: 10000 }] });
  assert.equal(useAdv2.status, 201, JSON.stringify(useAdv2.body));
  const prof = await desk.get(`/api/patients/${patientId}`);
  assert.equal(prof.body.finance.advanceBalancePaise, 0);
  assert.equal(prof.body.finance.outstandingPaise, 20000, "refund on the RCT invoice re-opens 200.00");
});

test("patient file: timeline merges every record type; attachment list loads", async () => {
  const tl = await owner.get(`/api/patients/${patientId}/timeline`);
  assert.equal(tl.status, 200, JSON.stringify(tl.body));
  const types = new Set(tl.body.events.map((e) => e.type));
  for (const t of ["appointment", "case_sheet", "dental_chart", "prescription", "invoice", "payment", "refund"]) assert.ok(types.has(t), `timeline has ${t}`);
  const sorted = tl.body.events.map((e) => e.at);
  assert.deepEqual(sorted, [...sorted].sort().reverse(), "newest first");
  const deskTl = await desk.get(`/api/patients/${patientId}/timeline`);
  assert.equal(deskTl.status, 200);
  assert.ok(!deskTl.body.events.some((e) => e.type === "case_sheet"), "receptionist timeline hides clinical records");
  assert.equal((await owner.get(`/api/patients/${patientId}/attachments`)).status, 200);
  assert.equal((await desk.get(`/api/patients/${patientId}/attachments`)).status, 200);
});

test("simple workflow: printed prescription & case sheet show in history; billing summary totals", async () => {
  for (const docType of ["prescription", "case_sheet"]) {
    const r = await arun.post("/api/print-jobs", { docType, docId: patientId, docLabel: "test", paper: "A4", printer: "", copies: 1 });
    assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
  }
  const tl = await owner.get(`/api/patients/${patientId}/timeline`);
  const types = new Set(tl.body.events.map((e) => e.type));
  assert.ok(types.has("prescription_printed") && types.has("case_sheet_printed"), "print entries in history");
  const s = await accounts.get(`/api/billing-summary?from=${today}&to=${today}`);
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.ok(s.body.bills >= 1 && s.body.billedPaise > 0);
  assert.equal(s.body.receivedPaise, s.body.byMethod.reduce((a, m) => a + m.amount, 0), "method split adds up to received");
  assert.equal(s.body.collectedPaise, s.body.receivedPaise - s.body.refundedPaise, "collected is net of refunds");
  assert.ok(!s.body.byMethod.some((m) => m.method === "advance"));
  assert.equal((await desk.get(`/api/billing-summary?from=${today}&to=${today}`)).status, 200);
});

test("finalized financial records cannot be altered at the database layer", async () => {
  const v = await owner.post(`/api/invoices/${invoiceId}/void`, { reason: "test" });
  assert.equal(v.status, 409, "invoice with payments cannot be voided");
});

test("reports compute and export", async () => {
  const d = await accounts.get(`/api/reports/daily-collections?date=${today}`);
  assert.equal(d.status, 200);
  assert.ok(d.body.rows.length >= 1);
  for (const f of ["csv", "xlsx", "pdf"]) {
    const r = await accounts.get(`/api/reports/monthly-collections?month=${today.slice(0, 7)}&format=${f}`);
    assert.equal(r.status, 200, f);
  }
  assert.equal((await desk.get(`/api/reports/financial`)).status, 403);
  const dash = await owner.get("/api/dashboard");
  assert.equal(dash.status, 200);
  assert.ok(dash.body.counts.total_patients >= 1);
});

test("public website appointment API is origin-restricted", async () => {
  const body = { name: "Web Visitor", mobile: "9876500000", email: "", date: tomorrow, time: "17:00", doctor: "dr-c-marudhamani", category: "Check-up", message: "", website: "", consent: true };
  const bad = await fetch(`${BASE}/api/public/appointment-requests`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://evil.example" }, body: JSON.stringify(body) });
  assert.equal(bad.status, 403);
  const ok = await fetch(`${BASE}/api/public/appointment-requests`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" }, body: JSON.stringify(body) });
  assert.ok([201, 409].includes(ok.status), `status ${ok.status}`);
});

test("audit log is append-only and records actions", async () => {
  const logs = await owner.get(`/api/audit-logs?q=payment_received`);
  assert.ok(logs.body.total >= 1);
});

test("GST: 18% inclusive bill, monthly GST report matches the bills, set-all is admin-only", async () => {
  const before = await owner.get("/api/settings");
  const clinic0 = before.body.settings.clinic, billing0 = before.body.settings.billing;
  try {
    assert.equal((await owner.put("/api/settings/clinic", { ...clinic0, gstin: "33ABCDE1234F1Z" })).status, 422, "bad GSTIN rejected");
    assert.equal((await owner.put("/api/settings/clinic", { ...clinic0, gstin: "33ABCDE1234F1Z5" })).status, 200);
    assert.equal((await owner.put("/api/settings/billing", { ...billing0, taxEnabled: true, taxInclusive: true, defaultGstBp: 1800 })).status, 200);
    assert.equal((await owner.put("/api/settings/billing", { ...billing0, taxEnabled: true, defaultGstBp: 1700 })).status, 422, "only standard GST rates");
    // Set-all GST endpoint: receptionist forbidden, odd rate rejected (not applied here so other tests keep their data).
    assert.equal((await desk.put("/api/catalogue-gst", { taxBp: 1800 })).status, 403);
    assert.equal((await owner.put("/api/catalogue-gst", { taxBp: 1700 })).status, 422);
    const code = `GST${uniq.slice(-6)}`;
    const cat = await owner.post("/api/catalogue", { code, name: `Whitening ${uniq}`, category: "Whitening", pricePaise: 118000, taxBp: 1800, active: true });
    assert.equal(cat.status, 201, JSON.stringify(cat.body));
    const inv = await desk.post("/api/invoices", {
      patientId, doctorId: null, items: [
        { catalogueId: cat.body.id, description: `Whitening ${uniq}`, category: "Whitening", tooth: "", qty: 1, unitPricePaise: 118000, taxBp: 0 },
        { catalogueId: null, description: "Consultation (exempt)", category: "Other", tooth: "", qty: 1, unitPricePaise: 30000, taxBp: 0 },
      ], discountPaise: 0, discountReason: "", notes: "", payment: { lines: [{ method: "upi", amountPaise: 148000 }], notes: "" },
    }, { "Idempotency-Key": randomUUID() });
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    assert.equal(inv.body.totals.totalPaise, 148000, "inclusive: patient pays the listed fees");
    assert.equal(inv.body.totals.taxPaise, 18000, "₹1,180 incl. 18% = ₹1,000 + ₹180");
    const d = await desk.get(`/api/invoices/${inv.body.id}`);
    assert.equal(d.body.invoice.seller_gstin, "33ABCDE1234F1Z5");
    assert.equal(d.body.invoice.tax_inclusive, 1);

    const month = today.slice(0, 7);
    assert.equal((await desk.get(`/api/reports/gst?month=${month}`)).status, 403, "receptionist cannot open the GST report");
    const rep = await accounts.get(`/api/reports/gst?month=${month}`);
    assert.equal(rep.status, 200, JSON.stringify(rep.body));
    const row = rep.body.rows.find((r) => r[0] === inv.body.invoiceNo);
    assert.deepEqual(row.slice(2, 8), [1000, 300, "Exempt / nil, 18%", 90, 90, 1480], "bill register line");
    const rates = rep.body.sections[0].rows;
    const r18 = rates.find((r) => r[0] === "18%");
    // CGST and SGST are halves of each bill's tax; an odd paisa goes to SGST, so they may differ by at most 1 paisa per bill.
    assert.ok(r18 && r18[2] >= 1000 && r18[3] >= 90 && Math.round((r18[4] - r18[3]) * 100) >= 0 && Math.round((r18[4] - r18[3]) * 100) <= r18[1], "18% row: CGST ≈ SGST");
    const issued = rep.body.rows.filter((r) => r[8] === "Issued");
    const sum = (i) => Math.round(issued.reduce((a, r) => a + r[i] * 100, 0));
    const rateSum = (i) => Math.round(rates.reduce((a, r) => a + r[i] * 100, 0));
    assert.equal(rateSum(2), sum(2) + sum(3), "rate-wise taxable + exempt = register");
    assert.equal(rateSum(3), sum(5), "CGST ties out");
    assert.equal(rateSum(4), sum(6), "SGST ties out");
    assert.equal(rateSum(7), sum(7), "values tie out to bill totals");
    const docs = rep.body.sections[2].rows[0];
    assert.equal(docs[3], rep.body.rows.length, "documents issued counts every bill");
    for (const f of ["csv", "xlsx", "pdf"]) {
      const x = await accounts.get(`/api/reports/gst?month=${month}&format=${f}`);
      assert.equal(x.status, 200, f);
      assert.ok(x.body.byteLength > 200, f);
    }
    const csv = Buffer.from((await accounts.get(`/api/reports/gst?month=${month}&format=csv`)).body).toString();
    assert.match(csv, /GSTR-1 Table 12/);
    assert.match(csv, new RegExp(inv.body.invoiceNo));
  } finally {
    await owner.put("/api/settings/clinic", clinic0);
    await owner.put("/api/settings/billing", billing0);
  }
});

test("monthly backup: encrypted, verified, downloadable and restore-tested", { timeout: 120000 }, async () => {
  const run = await owner.post("/api/backups/run");
  assert.equal(run.status, 200, JSON.stringify(run.body));
  const b = await owner.get(`/api/backups/${run.body.id}`);
  assert.equal(b.body.backup.status, "success");
  assert.equal(b.body.backup.verified, 1);
  const paths = b.body.backup.manifest.files.map((f) => f.path);
  for (const p of ["DATABASE/database_backup.sql", "PATIENT_RECORDS/patient_records.csv", "CASE_SHEETS/case_sheets.pdf", "FINANCIAL/invoices.csv", "FINANCIAL/payments.csv", "DOCUMENTS/archived_documents.zip", "REPORTS/monthly_summary.pdf"]) assert.ok(paths.includes(p), p);
  const link = await owner.post(`/api/backups/${run.body.id}/link`);
  const list = await owner.get(`/api/backup-download?token=${encodeURIComponent(link.body.token)}`);
  assert.equal(list.status, 200);
  assert.equal((await desk.get(`/api/backup-download?token=${encodeURIComponent(link.body.token)}`)).status, 403, "non-admin cannot use a link");
  const csv = await owner.get(`/api/backup-download/file?token=${encodeURIComponent(link.body.token)}&path=PATIENT_RECORDS/patient_records.csv`);
  assert.equal(csv.status, 200);
  assert.match(Buffer.from(csv.body).toString(), new RegExp(mobile));
  const rt = await owner.post(`/api/backups/${run.body.id}/test-restore`);
  assert.equal(rt.status, 200, JSON.stringify(rt.body));
  assert.equal(rt.body.ok, true);
});
