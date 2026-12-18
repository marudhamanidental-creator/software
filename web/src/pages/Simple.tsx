/** The simplified clinic workflow: prescription pad, case sheet print, one-screen billing, bills & payments history. */
import { ClipboardList, Pill, Plus, Printer, Receipt, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { PAYMENT_METHOD_LABELS, PAYMENT_METHODS, type PaymentMethod } from "../../../shared/domain";
import { amountInWords, computeInvoice, splitGst } from "../../../shared/money";
import { api, ApiError, newIdempotencyKey, qs } from "../lib/api";
import { useAuth, useErrorHandler, useToast } from "../lib/app";
import { addDays, ageOf, fmtDate, fmtDateTime, genderLabel, inr, inr0, istToday } from "../lib/format";
import { useAction, useApi, useDebounced } from "../lib/hooks";
import { Alert, Async, Badge, Button, Card, DataTable, DoctorSelect, Empty, Input, Modal, MoneyInput, PageHeader, Pager, PatientPicker, SearchAdd, Select, Stat, StatusBadge, Tabs, usePatientParam, type PatientLite } from "../components/ui";
import { CASE_PAGES } from "./Forms";

/** Opens a print view in a new tab. Call directly from a click so the browser allows it. */
export const openPrint = (path: string) => openPrintPage(path);
import { isStandalone, openPrintPage } from "../lib/pwa";

function PatientCard({ id }: { id: string }) {
  const q = useApi<{ patient: any }>(`/api/patients/${id}`);
  return (
    <Async q={q}>{({ patient: p }) => (
      <dl className="kv">
        <div><dt>Name</dt><dd className="strong">{p.name}</dd></div>
        <div><dt>OPD Reg No</dt><dd>{p.patient_no}</dd></div>
        <div><dt>Age / Gender</dt><dd>{ageOf(p)} · {genderLabel(p.gender)}</dd></div>
        <div><dt>Mobile</dt><dd>{p.mobile}</dd></div>
      </dl>
    )}</Async>
  );
}

// ─────────── 2–3. Prescription (doctor writes by hand) ───────────
export function PrescriptionPadPage() {
  const [sp, setSp] = useSearchParams();
  const { me } = useAuth();
  const [patient, setPatient] = usePatientParam(sp.get("patient"));
  const [doctorId, setDoctorId] = useState(me?.doctorId ?? "");
  const [date, setDate] = useState(istToday());
  return (
    <>
      <PageHeader title="Prescription" subtitle="Prints the clinic prescription sheet with the patient's details filled in. The doctor writes the medicines by hand." />
      <div className="split">
        <div className="stack">
          <Card><PatientPicker value={patient} onChange={(p) => { setPatient(p); setSp(p ? { patient: p.id } : {}); }} autoFocus={!patient} /></Card>
          {patient ? <Card title="Patient details on the sheet"><PatientCard id={patient.id} /></Card> : <Empty title="Choose a patient" icon={<Pill />}>Search by name, OPD number or mobile. New patient? Register them first.</Empty>}
        </div>
        <div className="stack">
          <Card title="Sheet details">
            <div className="stack">
              <DoctorSelect value={doctorId} onChange={setDoctorId} label="Doctor (printed at the signature)" allowEmpty="Dr. C. Marudhamani (default)" />
              <Input label="Date" type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
            </div>
          </Card>
          <Button data-enter-submit variant="primary" block icon={<Printer />} disabled={!patient} onClick={() => patient && openPrint(`/print/prescription/${patient.id}${qs({ doctor: doctorId || undefined, date, auto: 1 })}`)}>Print prescription</Button>
          <p className="tiny muted">A4 sheet in the clinic's layout. Each print is recorded in the patient's history.</p>
        </div>
      </div>
    </>
  );
}

// ─────────── 7. Case sheet (paper case file) ───────────
export function CaseSheetDeskPage() {
  const [sp, setSp] = useSearchParams();
  const [patient, setPatient] = usePatientParam(sp.get("patient"));
  const [pages, setPages] = useState<number[]>(CASE_PAGES.map((_, i) => i + 1));
  const toggle = (n: number) => setPages((p) => (p.includes(n) ? p.filter((x) => x !== n) : [...p, n].sort((a, b) => a - b)));
  return (
    <>
      <PageHeader title="Case sheet" subtitle="Prints the clinic's patient case file (A4) with the patient's registration details filled in. The doctor completes the rest by hand." />
      <div className="split">
        <div className="stack">
          <Card><PatientPicker value={patient} onChange={(p) => { setPatient(p); setSp(p ? { patient: p.id } : {}); }} autoFocus={!patient} /></Card>
          {patient ? <Card title="Filled in on page 1"><PatientCard id={patient.id} /></Card> : <Empty title="Choose a patient" icon={<ClipboardList />} />}
        </div>
        <div className="stack">
          <Card title="Pages to print" actions={<Button size="xs" variant="ghost" onClick={() => setPages(pages.length === 10 ? [] : CASE_PAGES.map((_, i) => i + 1))}>{pages.length === 10 ? "Clear" : "All"}</Button>}>
            <div className="stack-sm">{CASE_PAGES.map((t, i) => <label className="check" key={t}><input type="checkbox" checked={pages.includes(i + 1)} onChange={() => toggle(i + 1)} />{i + 1}. {t}</label>)}</div>
          </Card>
          <Button data-enter-submit variant="primary" block icon={<Printer />} disabled={!patient || !pages.length} onClick={() => patient && openPrint(`/print/case-sheet/${patient.id}${qs({ pages: pages.length === 10 ? undefined : pages.join(","), auto: 1 })}`)}>
            Print {pages.length === 10 ? "full case sheet" : `${pages.length} page${pages.length === 1 ? "" : "s"}`}
          </Button>
        </div>
      </div>
    </>
  );
}

// ─────────── 4–5. Billing: full amount paid at the counter, then print ───────────
interface Line { key: string; catalogueId: string | null; description: string; category: string; qty: number; unitPricePaise: number; taxBp: number }
const newKey = () => crypto.randomUUID?.() ?? String(Math.random());
const PAY_OPTIONS: { value: PaymentMethod; label: string }[] = [
  { value: "cash", label: "Cash" }, { value: "upi", label: "UPI / GPay" }, { value: "debit_card", label: "Debit card" },
  { value: "credit_card", label: "Credit card" }, { value: "bank_transfer", label: "Bank transfer" },
];
export function SimpleBillingPage() {
  const [sp, setSp] = useSearchParams();
  const { me, can } = useAuth();
  const nav = useNavigate();
  const toast = useToast();
  const onErr = useErrorHandler();
  const [patient, setPatient] = usePatientParam(sp.get("patient"));
  const cat = useApi<{ items: any[] }>("/api/catalogue?active=1");
  const settings = useApi<{ settings: { billing?: { taxEnabled: boolean; taxInclusive?: boolean; defaultGstBp?: number }; clinic?: { gstin?: string } } }>("/api/settings");
  const defaultBp = settings.data?.settings.billing?.defaultGstBp ?? 1800;
  const noGstin = !!settings.data?.settings.billing?.taxEnabled && !settings.data?.settings.clinic?.gstin;
  const taxEnabled = settings.data?.settings.billing?.taxEnabled ?? false;
  const taxInclusive = settings.data?.settings.billing?.taxInclusive !== false;
  const [doctorId, setDoctorId] = useState(me?.doctorId ?? "");
  const [lines, setLines] = useState<Line[]>([]);
  const [method, setMethod] = useState<PaymentMethod>("cash");
  const [idem, setIdem] = useState(newIdempotencyKey);
  const [done, setDone] = useState<{ id: string; no: string; total: number; method: PaymentMethod; name: string } | null>(null);
  const reset = () => { setLines([]); setMethod("cash"); setIdem(newIdempotencyKey()); };
  useEffect(() => { reset(); }, [patient?.id]);

  const totals = useMemo(() => {
    try { return computeInvoice(lines.map((l) => ({ qty: l.qty, unitPricePaise: l.unitPricePaise, taxBp: l.taxBp })), 0, taxEnabled, taxInclusive); } catch { return null; }
  }, [lines, taxEnabled, taxInclusive]);
  const gst = totals ? splitGst(totals.taxPaise) : { cgst: 0, sgst: 0 };
  const total = totals?.totalPaise ?? 0;
  const upd = (k: string, patch: Partial<Line>) => setLines(lines.map((l) => (l.key === k ? { ...l, ...patch } : l)));
  // Adding the same price-list treatment again raises its quantity instead of adding a second line.
  const addCat = (c: any) => setLines((x) => x.some((l) => l.catalogueId === c.id)
    ? x.map((l) => l.catalogueId === c.id ? { ...l, qty: Math.min(100, l.qty + 1) } : l)
    : [...x, { key: newKey(), catalogueId: c.id, description: c.name, category: c.category, qty: 1, unitPricePaise: c.price_paise, taxBp: c.tax_bp }]);
  const addOther = () => {
    const key = newKey();
    setLines([...lines, { key, catalogueId: null, description: "", category: "Other", qty: 1, unitPricePaise: 0, taxBp: taxEnabled ? defaultBp : 0 }]);
    setTimeout(() => document.querySelector<HTMLInputElement>(`[data-line="${key}"]`)?.focus(), 30);
  };
  const problem = !patient ? "Choose the patient" : !lines.length ? "Add at least one treatment"
    : lines.some((l) => l.description.trim().length < 2) ? "Type the treatment name" : lines.some((l) => l.unitPricePaise <= 0) ? "Enter the fee for every treatment" : !totals || total <= 0 ? "Total must be more than ₹0" : "";

  const [save, busy] = useAction(async (print: boolean) => {
    if (!patient || problem) return;
    // Open the print tab inside the click so pop-up blockers allow it; it is pointed at the bill once saved.
    const inApp = isStandalone();
    const win = print && !inApp ? window.open("about:blank", "_blank") : null;
    try {
      const r = await api.post<{ id: string; invoiceNo: string }>("/api/invoices", {
        patientId: patient.id, doctorId: doctorId || null,
        items: lines.map((l) => ({ catalogueId: l.catalogueId, description: l.description.trim(), category: l.category, tooth: "", qty: l.qty, unitPricePaise: l.unitPricePaise, taxBp: l.taxBp })),
        discountPaise: 0, discountReason: "", notes: "",
        payment: { lines: [{ method, amountPaise: total }], notes: "" }, // always the full amount: no balances
      }, idem);
      if (win) win.location.href = `/print/bill/${r.id}?auto=1`;
      if (print && inApp) { window.location.assign(`/print/bill/${r.id}?auto=1`); return; } // installed app: print inside the app
      setDone({ id: r.id, no: r.invoiceNo, total, method, name: patient.name });
      toast(`Bill ${r.invoiceNo} saved`, "success");
      reset();
    } catch (e) { win?.close(); onErr(e); }
  });

  if (done) return (
    <>
      <PageHeader title="Billing" />
      <div className="simple-bill">
        <Card>
          <div className="sb-done">
            <div className="sb-done-tick">✓</div>
            <div className="sb-done-title">Bill {done.no} saved</div>
            <div className="muted">{done.name} · {inr(done.total)} paid by {PAYMENT_METHOD_LABELS[done.method]}</div>
            <div className="row" style={{ justifyContent: "center", marginTop: 18 }}>
              <Button variant="primary" icon={<Printer />} onClick={() => openPrint(`/print/bill/${done.id}?auto=1`)}>Print bill</Button>
              <Button data-enter-submit autoFocus icon={<Plus />} onClick={() => { setDone(null); setPatient(null); setSp({}); }}>New bill (Enter)</Button>
            </div>
          </div>
        </Card>
      </div>
    </>
  );

  return (
    <>
      <PageHeader title="Billing" subtitle="Patient → treatments → how paid → print." />
      <div className="simple-bill stack">
        {noGstin && <Alert tone="warn" title="GST is on, but the clinic GSTIN is not entered">Bills will show GST but print as "Bill / Receipt" without a GSTIN. {can("settings.manage") ? <>Enter it in <a href="/settings" onClick={(e) => { e.preventDefault(); nav("/settings"); }}>Settings → Clinic</a>.</> : "Ask the administrator to enter it in Settings → Clinic."}</Alert>}
        <Card title="1. Patient">
          <PatientPicker value={patient} onChange={(p: PatientLite | null) => { setPatient(p); setSp(p ? { patient: p.id } : {}); }} autoFocus={!patient} />
        </Card>

        <Card title="2. Treatments">
          <div className="stack">
            <SearchAdd items={cat.data?.items ?? []} placeholder="Type a treatment, e.g. cons, scaling, RCT…  (Enter to add)" getKey={(c) => c.id} getLabel={(c) => c.name} getCode={(c) => c.code ?? ""} getExtra={(c) => c.category ?? ""}
              getSub={(c) => <>{inr0(c.price_paise)}{taxEnabled ? (c.tax_bp ? ` · GST ${c.tax_bp / 100}%` : " · Exempt") : ""}</>} onAdd={addCat} />
            {lines.length > 0 && (
              <div className="sb-lines">
                {lines.map((l) => (
                  <div className={`sb-line ${taxEnabled ? "gst" : ""}`} key={l.key}>
                    <input className="input" aria-label="Treatment" placeholder="Treatment name" data-line={l.key} data-enter={l.catalogueId ? "skip" : undefined} value={l.description} maxLength={200} onChange={(e) => upd(l.key, { description: e.target.value })} />
                    <div className="sb-qty">
                      <button type="button" aria-label="Less" onClick={() => upd(l.key, { qty: Math.max(1, l.qty - 1) })}>−</button>
                      <span>{l.qty}</span>
                      <button type="button" aria-label="More" onClick={() => upd(l.key, { qty: Math.min(100, l.qty + 1) })}>+</button>
                    </div>
                    <div data-enter={l.catalogueId ? "skip" : undefined}><MoneyInput valuePaise={l.unitPricePaise} onChange={(v) => upd(l.key, { unitPricePaise: v })} /></div>
                    {taxEnabled && (l.catalogueId
                      ? <span className="sb-gst" title="GST rate from the price list">{l.taxBp ? `GST ${l.taxBp / 100}%` : "Exempt"}</span>
                      : <select className="input sb-gst-sel" aria-label="GST rate" value={l.taxBp} onChange={(e) => upd(l.key, { taxBp: Number(e.target.value) })}>
                          {[0, 500, 1200, 1800, 2800].map((bp) => <option key={bp} value={bp}>{bp ? `GST ${bp / 100}%` : "Exempt"}</option>)}
                        </select>)}
                    <Button variant="ghost" size="sm" icon={<Trash2 />} aria-label="Remove" onClick={() => setLines(lines.filter((x) => x.key !== l.key))} />
                  </div>
                ))}
              </div>
            )}
            <div><Button size="sm" variant="ghost" icon={<Plus />} onClick={addOther}>Treatment not in the list</Button></div>
            <DoctorSelect value={doctorId} onChange={setDoctorId} allowEmpty="Not specified" label="Doctor" />
          </div>
        </Card>

        <Card title="3. Paid by">
          <div className="sb-pay" role="radiogroup" aria-label="Payment method">
            {PAY_OPTIONS.map((o) => <button key={o.value} type="button" role="radio" aria-checked={method === o.value} className={method === o.value ? "on" : ""} onClick={() => setMethod(o.value)}>{o.label}</button>)}
          </div>
        </Card>

        <div className="sb-total">
          <div>
            <div className="sb-total-label">Total to collect</div>
            <div className="sb-total-amt">{inr(total)}</div>
            {total > 0 && <div className="tiny muted">{amountInWords(total)}</div>}
            {totals && totals.taxPaise > 0 && (
              <div className="sb-gst-break">
                <span>Taxable {inr(totals.lines.reduce((a, l) => a + l.taxablePaise, 0))}</span>
                <span>CGST {inr(gst.cgst)}</span><span>SGST {inr(gst.sgst)}</span>
                <span className="muted">{taxInclusive ? "(included in the fees)" : "(added to the fees)"}</span>
              </div>
            )}
          </div>
          <div className="sb-total-actions">
            <Button data-enter-submit variant="primary" busy={busy} icon={<Printer />} disabled={!!problem} onClick={() => save(true)}>Save & print bill</Button>
            <Button size="sm" variant="ghost" busy={busy} disabled={!!problem} onClick={() => save(false)}>Save without printing</Button>
          </div>
        </div>
        {problem && patient && <p className="small muted" style={{ textAlign: "right" }}>{problem}</p>}
      </div>
    </>
  );
}

// ─────────── 6. Bills & payments history ───────────
const billBadge = (i: any) => i.status === "void" ? <StatusBadge status="void" /> : i.balance_paise <= 0 ? <Badge tone="ok">Paid</Badge> : <Badge tone="warn">Balance {inr(i.balance_paise)}</Badge>;
export function BillsPage() {
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const tab = (sp.get("tab") as "bills" | "payments") || "bills";
  const today = istToday();
  const [range, setRange] = useState<"today" | "week" | "month" | "custom">("today");
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [q, setQ] = useState("");
    const [method, setMethod] = useState("");
  const [offset, setOffset] = useState(0);
  const dq = useDebounced(q, 300);
  const pick = (r: typeof range) => {
    setRange(r);
    if (r === "today") { setFrom(today); setTo(today); }
    if (r === "week") { setFrom(addDays(today, -6)); setTo(today); }
    if (r === "month") { setFrom(`${today.slice(0, 7)}-01`); setTo(today); }
  };
  useEffect(() => setOffset(0), [dq, method, from, to, tab]);
  const sum = useApi<{ bills: number; billedPaise: number; receivedPaise: number; refundedPaise: number; collectedPaise: number; byMethod: { method: string; amount: number }[] }>(`/api/billing-summary${qs({ from, to })}`);
  const bills = useApi<{ invoices: any[]; total: number }>(tab === "bills" ? `/api/invoices${qs({ q: dq, from, to, limit: 30, offset })}` : null);
  const pays = useApi<{ payments: any[] }>(tab === "payments" ? `/api/payments${qs({ q: dq, method, from, to, limit: 30, offset })}` : null);
  return (
    <>
      <PageHeader title="Bills & Payments" subtitle="Every bill and payment, by date. Click a bill to see it or reprint." />
      <div className="stack">
        <Card>
          <div className="filters" style={{ padding: 0, border: 0 }}>
            <Select label="Period" value={range} onChange={(e) => pick(e.target.value as typeof range)} options={[{ value: "today", label: "Today" }, { value: "week", label: "Last 7 days" }, { value: "month", label: "This month" }, { value: "custom", label: "Choose dates" }]} />
            <Input label="From" type="date" value={from} onChange={(e) => { if (e.target.value) { setFrom(e.target.value); setRange("custom"); } }} />
            <Input label="To" type="date" value={to} onChange={(e) => { if (e.target.value) { setTo(e.target.value); setRange("custom"); } }} />
            <Input label="Search" placeholder="Patient, OPD no., bill no." value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        </Card>
        <Async q={sum}>{(s) => (
          <div className="grid grid-3">
            <Stat label="Bills" value={s.bills} hint={`Billed ${inr(s.billedPaise)}`} />
            <Stat label="Collected" value={inr(s.collectedPaise)} hint={s.refundedPaise > 0 ? `Received ${inr(s.receivedPaise)} less ${inr(s.refundedPaise)} refunded` : fmtDate(from) + (from !== to ? ` – ${fmtDate(to)}` : "")} />
            <div className="card stat"><div className="label">By payment method</div>{s.byMethod.length ? s.byMethod.map((m) => <div key={m.method} className="row-between small"><span>{PAYMENT_METHOD_LABELS[m.method as PaymentMethod] ?? m.method}</span><b className="num">{inr(m.amount)}</b></div>) : <div className="small muted">No payments</div>}</div>
          </div>
        )}</Async>
        <Tabs value={tab} onChange={(t) => setSp({ tab: t }, { replace: true })} tabs={[{ value: "bills", label: "Bills" }, { value: "payments", label: "Payments" }]} />
        {tab === "bills" && (
          <Card flush>
            <Async q={bills}>{(d) => <>
              <DataTable rows={d.invoices} rowKey={(i) => i.id} onRowClick={(i) => nav(`/bills/${i.id}`)} empty={<Empty title="No bills in this period" />} columns={[
                { key: "n", label: "Bill", primary: true, render: (i) => <><div className="cell-main">{i.invoice_no}</div><div className="cell-sub">{fmtDate(i.invoice_date)}</div></> },
                { key: "p", label: "Patient", render: (i) => <><div>{i.patient_name}</div><div className="cell-sub">{i.patient_no}</div></> },
                { key: "t", label: "Total", className: "right num", render: (i) => inr(i.total_paise) },
                { key: "s", label: "", render: billBadge },
                { key: "x", label: "", render: (i) => <Button size="xs" icon={<Printer />} onClick={(e) => { e.stopPropagation(); openPrint(`/print/bill/${i.id}`); }}>Print</Button> },
              ]} />
              <Pager offset={offset} limit={30} total={d.total} count={d.invoices.length} onChange={setOffset} />
            </>}</Async>
          </Card>
        )}
        {tab === "payments" && (
          <Card flush>
            <div className="filters"><Select label="Method" value={method} onChange={(e) => setMethod(e.target.value)} placeholder="All methods" options={PAYMENT_METHODS.map((m) => ({ value: m, label: PAYMENT_METHOD_LABELS[m] }))} /></div>
            <Async q={pays}>{(d) => <>
              <DataTable rows={d.payments} rowKey={(p) => p.id} onRowClick={(p) => p.invoice_id && nav(`/bills/${p.invoice_id}`)} empty={<Empty title="No payments in this period" />} columns={[
                { key: "r", label: "Receipt", primary: true, render: (p) => <><div className="cell-main">{p.receipt_no}</div><div className="cell-sub">{fmtDateTime(p.received_at)}</div></> },
                { key: "p", label: "Patient", render: (p) => <><div>{p.patient_name}</div><div className="cell-sub">{p.patient_no}</div></> },
                { key: "i", label: "Bill", render: (p) => p.invoice_no ?? "—" },
                { key: "m", label: "Method", render: (p) => p.lines.map((l: any) => PAYMENT_METHOD_LABELS[l.method as PaymentMethod] ?? l.method).join(" + ") },
                { key: "a", label: "Amount", className: "right num", render: (p) => inr(p.amount_paise) },
              ]} />
              <Pager offset={offset} limit={30} count={d.payments.length} onChange={setOffset} />
            </>}</Async>
          </Card>
        )}
      </div>
    </>
  );
}
