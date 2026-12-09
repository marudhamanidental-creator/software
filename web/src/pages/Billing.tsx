import { Banknote, Building2, CircleDollarSign, CreditCard, FileText, Plus, Printer, Receipt, RotateCcw, Smartphone, Trash2, Wallet, XCircle } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { EXPENSE_CATEGORIES, PAYMENT_METHOD_LABELS, PAYMENT_METHODS, type PaymentMethod } from "../../../shared/domain";
import { amountInWords, computeInvoice } from "../../../shared/money";
import { api, ApiError, newIdempotencyKey, openFile, qs } from "../lib/api";
import { useAuth, useErrorHandler, useToast } from "../lib/app";
import { addDays, fmtDate, fmtDateTime, inr, istToday } from "../lib/format";
import { useAction, useApi, useDebounced } from "../lib/hooks";
import { Alert, Async, Badge, Button, Card, DataTable, DoctorSelect, Empty, Input, Modal, MoneyInput, PageHeader, Pager, PatientPicker, Segmented, Select, StatusBadge, Tabs, TextArea, useConfirm, usePatientParam, type PatientLite } from "../components/ui";
import { logPrint, openReceipt, printSettings } from "./Print";

const METHOD_ICON: Record<PaymentMethod | "advance", React.ReactNode> = { cash: <Banknote />, upi: <Smartphone />, debit_card: <CreditCard />, credit_card: <CreditCard />, bank_transfer: <Building2 />, other: <CircleDollarSign />, advance: <Wallet /> };
type Lines = Partial<Record<PaymentMethod | "advance", number>>;

/** Method grid + amounts. Split payments = more than one method selected. No transaction IDs are collected. */
export function PaymentEntry({ due, lines, setLines, advanceAvailable = 0, label = "Payment received now" }: { due: number; lines: Lines; setLines: (l: Lines) => void; advanceAvailable?: number; label?: string }) {
  const methods = [...PAYMENT_METHODS, ...(advanceAvailable > 0 ? (["advance"] as const) : [])];
  const selected = Object.keys(lines) as (PaymentMethod | "advance")[];
  const total = Object.values(lines).reduce((a, v) => a + (v ?? 0), 0);
  const toggle = (m: PaymentMethod | "advance") => {
    const n = { ...lines };
    if (m in n) delete n[m];
    else { const rest = Math.max(0, due - total); n[m] = m === "advance" ? Math.min(rest, advanceAvailable) : rest; }
    setLines(n);
  };
  return (
    <div className="stack-sm">
      <div className="row-between"><b>{label}</b><span className="small muted">Select one method, or several for a split payment</span></div>
      <div className="method-grid" role="group" aria-label="Payment methods">
        {methods.map((m) => <button type="button" key={m} className={m in lines ? "on" : ""} aria-pressed={m in lines} onClick={() => toggle(m)}>{METHOD_ICON[m]}{PAYMENT_METHOD_LABELS[m]}{m === "advance" && <span className="tiny muted">{inr(advanceAvailable)} available</span>}</button>)}
      </div>
      {selected.length > 0 && (
        <div className="form-grid">
          {selected.map((m) => <MoneyInput key={m} label={PAYMENT_METHOD_LABELS[m]} valuePaise={lines[m] ?? 0} onChange={(v) => setLines({ ...lines, [m]: v })} error={m === "advance" && (lines[m] ?? 0) > advanceAvailable ? "More than the advance available" : undefined} />)}
        </div>
      )}
      {selected.length > 0 && (
        <div className="totals">
          <div className="t-row"><span>Total received</span><b className="num">{inr(total)}</b></div>
          {due > 0 && <div className="t-row"><span>{total > due ? "More than due" : "Balance after this payment"}</span><span className="num" style={{ color: total > due ? "var(--danger)" : undefined }}>{inr(Math.abs(due - total))}</span></div>}
        </div>
      )}
    </div>
  );
}
const toLines = (l: Lines) => Object.entries(l).filter(([, v]) => (v ?? 0) > 0).map(([method, amountPaise]) => ({ method, amountPaise: amountPaise! }));

async function afterPayment(paymentId: string, toast: (t: string, k?: any) => void) {
  const s = await printSettings();
  if (s.autoPrintReceipt) openReceipt(paymentId, { auto: true });
  else toast("Payment recorded. Use Print receipt to print it.", "success");
}

// ─────────── Billing desk ───────────
interface Line { key: string; catalogueId: string | null; description: string; category: string; tooth: string; qty: number; unitPricePaise: number; taxBp: number }
export function BillingPage() {
  const [sp, setSp] = useSearchParams();
  const { can } = useAuth();
  const toast = useToast();
  const onErr = useErrorHandler();
  const nav = useNavigate();
  const [patient, setPatient] = usePatientParam(sp.get("patient"));
  const [mode, setMode] = useState<"invoice" | "due" | "advance">("invoice");
  const summary = useApi<{ advanceBalancePaise: number; openInvoices: any[]; planItems: any[] }>(patient ? `/api/patients/${patient.id}/billing` : null);
  const cat = useApi<{ items: any[] }>("/api/catalogue?active=1");
  const settings = useApi<{ settings: { billing?: { receptionistMaxDiscountPct: number; taxEnabled: boolean } } }>("/api/settings");
  const billing = settings.data?.settings.billing ?? { receptionistMaxDiscountPct: 10, taxEnabled: false };
  const [doctorId, setDoctorId] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [discount, setDiscount] = useState(0);
  const [discountReason, setDiscountReason] = useState("");
  const [notes, setNotes] = useState("");
  const [pay, setPay] = useState<Lines>({});
  const [idem, setIdem] = useState(newIdempotencyKey);
  const [override, setOverride] = useState<{ open: boolean; username: string; password: string }>({ open: false, username: "", password: "" });
  const [done, setDone] = useState<{ invoiceId?: string; paymentId?: string | null; label: string } | null>(null);
  const [dueInvoice, setDueInvoice] = useState("");
  useEffect(() => { setLines([]); setDiscount(0); setDiscountReason(""); setPay({}); setDone(null); setDueInvoice(""); setIdem(newIdempotencyKey()); }, [patient?.id]);
  useEffect(() => { if (summary.data?.openInvoices.length && mode === "invoice" && !lines.length) { /* hint only */ } }, [summary.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const totals = useMemo(() => {
    try { return computeInvoice(lines.map((l) => ({ qty: l.qty, unitPricePaise: l.unitPricePaise, taxBp: l.taxBp })), discount, billing.taxEnabled); } catch { return null; }
  }, [lines, discount, billing.taxEnabled]);
  const discountPct = totals && totals.subtotalPaise ? (discount * 100) / totals.subtotalPaise : 0;
  const needsOverride = discount > 0 && discountPct > billing.receptionistMaxDiscountPct && !can("billing.discount_override");
  const addCat = (c: any) => setLines((x) => [...x, { key: crypto.randomUUID?.() ?? String(Math.random()), catalogueId: c.id, description: c.name, category: c.category, tooth: "", qty: 1, unitPricePaise: c.price_paise, taxBp: c.tax_bp }]);
  const addPlanItem = (it: any) => setLines((x) => [...x, { key: String(Math.random()), catalogueId: it.catalogue_id, description: it.description, category: "", tooth: it.tooth, qty: 1, unitPricePaise: it.est_price_paise, taxBp: cat.data?.items.find((c) => c.id === it.catalogue_id)?.tax_bp ?? 0 }]);
  const upd = (k: string, patch: Partial<Line>) => setLines(lines.map((l) => (l.key === k ? { ...l, ...patch } : l)));
  const paid = Object.values(pay).reduce((a, v) => a + (v ?? 0), 0);

  const [submitInvoice, busy] = useAction(async (withOverride = false) => {
    if (!patient || !totals) return;
    if (paid > totals.totalPaise) { toast("Amount received is more than the bill total. Record the extra as an advance.", "error"); return; }
    if ((pay.advance ?? 0) > (summary.data?.advanceBalancePaise ?? 0)) { toast("Advance used is more than the advance available", "error"); return; }
    const body = {
      patientId: patient.id, doctorId: doctorId || null,
      items: lines.map((l) => ({ catalogueId: l.catalogueId, description: l.description, category: l.category, tooth: l.tooth, qty: l.qty, unitPricePaise: l.unitPricePaise, taxBp: l.taxBp })),
      discountPaise: discount, discountReason, notes,
      override: withOverride ? { username: override.username, password: override.password } : undefined,
      payment: toLines(pay).length ? { lines: toLines(pay), notes: "" } : undefined,
    };
    try {
      const r = await api.post<{ id: string; invoiceNo: string; paymentId: string | null }>("/api/invoices", body, idem);
      setOverride({ open: false, username: "", password: "" });
      setDone({ invoiceId: r.id, paymentId: r.paymentId, label: r.invoiceNo });
      if (r.paymentId) afterPayment(r.paymentId, toast); else toast(`Invoice ${r.invoiceNo} created`, "success");
      setIdem(newIdempotencyKey()); setLines([]); setDiscount(0); setDiscountReason(""); setPay({}); summary.reload();
    } catch (e) {
      if (e instanceof ApiError && e.status === 403 && e.data.needsApproval) { setOverride((o) => ({ ...o, open: true, password: "" })); if (withOverride) toast(e.message, "error"); return; }
      onErr(e);
    }
  });
  const [submitPayment, paying] = useAction(async () => {
    if (!patient) return;
    const invoiceId = mode === "due" ? dueInvoice : null;
    if (mode === "due" && !invoiceId) { toast("Choose the invoice being paid", "error"); return; }
    try {
      const r = await api.post<{ id: string; receiptNo: string }>("/api/payments", { patientId: patient.id, invoiceId, lines: toLines(pay), notes }, idem);
      setDone({ paymentId: r.id, label: r.receiptNo });
      afterPayment(r.id, toast);
      setIdem(newIdempotencyKey()); setPay({}); setNotes(""); setDueInvoice(""); summary.reload();
    } catch (e) { onErr(e); }
  });

  const due = mode === "invoice" ? totals?.totalPaise ?? 0 : mode === "due" ? summary.data?.openInvoices.find((i) => i.id === dueInvoice)?.balance_paise ?? 0 : 0;
  return (
    <>
      <PageHeader title="Billing" subtitle="Create a bill and take payment, collect a due balance, or record an advance." />
      <div className="stack">
        <Card><PatientPicker value={patient} onChange={(p) => { setPatient(p); setSp(p ? { patient: p.id } : {}); }} autoFocus={!patient} /></Card>
        {done && (
          <Alert tone="ok" title={`${done.invoiceId ? "Invoice" : "Receipt"} ${done.label} saved`}>
            <div className="row" style={{ marginTop: 6 }}>
              {done.paymentId && <Button size="sm" variant="primary" icon={<Printer />} onClick={() => openReceipt(done.paymentId!)}>Print receipt</Button>}
              {done.invoiceId && <Button size="sm" icon={<FileText />} onClick={() => { logPrint({ docType: "invoice", docId: done.invoiceId!, docLabel: done.label, paper: "A4" }); openFile(`/api/documents/invoice/${done.invoiceId}.pdf`).catch(onErr); }}>Invoice PDF (A4)</Button>}
              {done.invoiceId && <Button size="sm" onClick={() => nav(`/invoices/${done.invoiceId}`)}>Open invoice</Button>}
              <Button size="sm" variant="ghost" onClick={() => setDone(null)}>New bill</Button>
            </div>
          </Alert>
        )}
        {patient && !done && (
          <>
            <Async q={summary}>{(s) => (s.openInvoices.length > 0 || s.advanceBalancePaise > 0) ? (
              <div className="row">
                {s.openInvoices.length > 0 && <Badge tone="warn">{s.openInvoices.length} unpaid invoice{s.openInvoices.length > 1 ? "s" : ""} · {inr(s.openInvoices.reduce((a: number, i: any) => a + i.balance_paise, 0))} due</Badge>}
                {s.advanceBalancePaise > 0 && <Badge tone="teal">Advance available {inr(s.advanceBalancePaise)}</Badge>}
              </div>
            ) : <></>}</Async>
            <Segmented label="Billing action" value={mode} onChange={(m) => { setMode(m); setPay({}); }} options={[{ value: "invoice", label: "New bill" }, { value: "due", label: "Collect due" }, { value: "advance", label: "Advance payment" }]} />
            {mode === "invoice" && (
              <div className="split">
                <div className="stack">
                  <Card title="Treatments" actions={<div style={{ minWidth: 240 }}><Select aria-label="Add treatment" value="" onChange={(e) => { const c = cat.data?.items.find((x) => x.id === e.target.value); if (c) addCat(c); }} placeholder="Add from catalogue…" options={(cat.data?.items ?? []).map((c) => ({ value: c.id, label: `${c.name} — ${inr(c.price_paise)}` }))} /></div>}>
                    {summary.data?.planItems.length ? (
                      <div className="stack-sm" style={{ marginBottom: 12 }}>
                        <div className="small muted">From treatment plans:</div>
                        <div className="chip-select">{summary.data.planItems.map((it) => <button type="button" key={it.id} onClick={() => addPlanItem(it)}>+ {it.description}{it.tooth ? ` (${it.tooth})` : ""} · {inr(it.est_price_paise)}</button>)}</div>
                      </div>
                    ) : null}
                    <div className="bill-lines">
                      <div className="line head"><span>Treatment</span><span>Qty</span><span>Price</span><span className="right">Amount</span><span /></div>
                      {lines.map((l) => (
                        <div className="line" key={l.key}>
                          <div className="stack-sm" style={{ gap: 4 }}>
                            <input className="input" aria-label="Description" value={l.description} maxLength={200} onChange={(e) => upd(l.key, { description: e.target.value })} />
                            <input className="input" aria-label="Tooth" placeholder="Tooth / area (optional)" value={l.tooth} maxLength={40} onChange={(e) => upd(l.key, { tooth: e.target.value })} style={{ height: 32, fontSize: 12.5 }} />
                          </div>
                          <input className="input num" aria-label="Quantity" inputMode="numeric" value={String(l.qty)} onChange={(e) => upd(l.key, { qty: Math.max(1, Math.min(1000, Number(e.target.value.replace(/\D/g, "")) || 1)) })} />
                          <MoneyInput valuePaise={l.unitPricePaise} onChange={(v) => upd(l.key, { unitPricePaise: v })} />
                          <span className="right num strong">{inr(l.qty * l.unitPricePaise)}</span>
                          <Button variant="ghost" size="sm" icon={<Trash2 />} aria-label="Remove line" onClick={() => setLines(lines.filter((x) => x.key !== l.key))} />
                        </div>
                      ))}
                      {!lines.length && <Empty title="No items yet">Add treatments from the catalogue or a treatment plan.</Empty>}
                    </div>
                    <div className="row" style={{ marginTop: 10 }}><Button size="sm" icon={<Plus />} onClick={() => setLines([...lines, { key: String(Math.random()), catalogueId: null, description: "", category: "Other", tooth: "", qty: 1, unitPricePaise: 0, taxBp: 0 }])}>Custom item</Button></div>
                  </Card>
                  <Card><div className="form-grid"><DoctorSelect value={doctorId} onChange={setDoctorId} allowEmpty="Not specified" label="Treating doctor" /><TextArea label="Invoice notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} /></div></Card>
                </div>
                <div className="stack">
                  <Card title="Summary">
                    <div className="stack">
                      <MoneyInput label="Discount" valuePaise={discount} onChange={setDiscount} help={discount > 0 ? `${discountPct.toFixed(1)}% of subtotal${needsOverride ? ` — above ${billing.receptionistMaxDiscountPct}%, needs administrator approval` : ""}` : `Up to ${billing.receptionistMaxDiscountPct}% without approval`} error={totals === null && discount > 0 ? "Discount is more than the subtotal" : undefined} />
                      {discount > 0 && <Input label="Reason for discount" value={discountReason} onChange={(e) => setDiscountReason(e.target.value)} maxLength={200} required />}
                      <div className="totals">
                        <div className="t-row"><span>Subtotal</span><span>{inr(totals?.subtotalPaise ?? 0)}</span></div>
                        {discount > 0 && <div className="t-row"><span>Discount</span><span>-{inr(totals?.discountPaise ?? 0)}</span></div>}
                        {billing.taxEnabled && <div className="t-row"><span>Tax</span><span>{inr(totals?.taxPaise ?? 0)}</span></div>}
                        <div className="t-row grand"><span>Total</span><span>{inr(totals?.totalPaise ?? 0)}</span></div>
                        {totals && totals.totalPaise > 0 && <div className="tiny muted">{amountInWords(totals.totalPaise)}</div>}
                      </div>
                    </div>
                  </Card>
                  <Card><PaymentEntry due={totals?.totalPaise ?? 0} lines={pay} setLines={setPay} advanceAvailable={summary.data?.advanceBalancePaise ?? 0} label="Payment now (optional)" /></Card>
                  <Button variant="primary" block busy={busy} icon={<Receipt />} disabled={!lines.length || !totals || totals.totalPaise <= 0 || lines.some((l) => l.description.trim().length < 2) || (discount > 0 && discountReason.trim().length < 3) || paid > (totals?.totalPaise ?? 0)} onClick={() => submitInvoice(false)}>
                    {paid > 0 ? `Create invoice & record ${inr(paid)}` : "Create invoice (unpaid)"}
                  </Button>
                  <p className="tiny muted">Invoices cannot be edited after they are created. Corrections are made with a credit note or refund, both recorded in the audit log.</p>
                </div>
              </div>
            )}
            {mode === "due" && (
              <Async q={summary}>{(s) => s.openInvoices.length ? (
                <div className="split">
                  <Card title="Unpaid invoices" flush>
                    <ul className="list">{s.openInvoices.map((i: any) => (
                      <li key={i.id}><label className="check grow"><input type="radio" name="inv" checked={dueInvoice === i.id} onChange={() => { setDueInvoice(i.id); setPay({}); }} /><div><div className="strong">{i.invoice_no}</div><div className="small muted">{fmtDate(i.invoice_date)} · total {inr(i.total_paise)}</div></div></label><b className="num">{inr(i.balance_paise)}</b></li>
                    ))}</ul>
                  </Card>
                  <div className="stack">
                    <Card><PaymentEntry due={due} lines={pay} setLines={setPay} advanceAvailable={s.advanceBalancePaise} /></Card>
                    <Button variant="primary" block busy={paying} disabled={!dueInvoice || paid <= 0 || paid > due} onClick={submitPayment}>Record {inr(paid)}</Button>
                  </div>
                </div>
              ) : <Empty title="No dues">This patient has no unpaid invoices.</Empty>}</Async>
            )}
            {mode === "advance" && (
              <div className="split">
                <Card title="Advance payment">
                  <div className="stack">
                    <p className="small muted">Money paid before treatment is billed. It is held on the patient's account and can be adjusted against future invoices, or refunded by the administrator.</p>
                    <PaymentEntry due={0} lines={pay} setLines={setPay} label="Amount received" />
                    <Input label="Note (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={300} placeholder="e.g. Advance for implant" />
                  </div>
                </Card>
                <div className="stack"><Button variant="primary" block busy={paying} disabled={paid <= 0 || "advance" in pay} onClick={submitPayment}>Record advance {inr(paid)}</Button></div>
              </div>
            )}
          </>
        )}
        {!patient && <Empty title="Choose a patient to start billing" icon={<Receipt />} />}
      </div>
      <Modal open={override.open} onClose={() => setOverride({ open: false, username: "", password: "" })} title="Administrator approval needed"
        footer={<><Button onClick={() => setOverride({ open: false, username: "", password: "" })}>Cancel</Button><Button variant="primary" busy={busy} disabled={!override.username || !override.password} onClick={() => submitInvoice(true)}>Approve discount</Button></>}>
        <div className="stack">
          <p className="small">A discount of {inr(discount)} ({discountPct.toFixed(1)}%) is above the {billing.receptionistMaxDiscountPct}% limit. An administrator must enter their own credentials at this desk to approve it. The approval is recorded on the invoice and in the audit log.</p>
          <Input label="Administrator username" autoComplete="off" value={override.username} onChange={(e) => setOverride({ ...override, username: e.target.value })} />
          <Input label="Administrator password" type="password" autoComplete="off" value={override.password} onChange={(e) => setOverride({ ...override, password: e.target.value })} />
        </div>
      </Modal>
    </>
  );
}

// ─────────── Invoices ───────────
const payBadge = (i: any) => i.status === "void" ? <StatusBadge status="void" /> : i.balance_paise <= 0 ? <Badge tone="ok">Paid</Badge> : i.paid_paise > 0 ? <Badge tone="warn">Partial</Badge> : <Badge tone="danger">Unpaid</Badge>;
export function InvoicesPage() {
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [from, setFrom] = useState(addDays(istToday(), -30));
  const [to, setTo] = useState(istToday());
  const [offset, setOffset] = useState(0);
  const dq = useDebounced(q, 300);
  useEffect(() => setOffset(0), [dq, status, from, to]);
  const res = useApi<{ invoices: any[]; total: number }>(`/api/invoices${qs({ q: dq, status, from, to, limit: 30, offset })}`);
  return (
    <>
      <PageHeader title="Invoices" subtitle="All bills. Finalized invoices are never edited." />
      <Card flush>
        <div className="filters">
          <Input label="Search" placeholder="Invoice no., patient, mobile" value={q} onChange={(e) => setQ(e.target.value)} />
          <Select label="Status" value={status} onChange={(e) => setStatus(e.target.value)} placeholder="All" options={[{ value: "unpaid", label: "Unpaid / partial" }, { value: "paid", label: "Paid" }, { value: "void", label: "Void" }]} />
          <Input label="From" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          <Input label="To" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        <Async q={res}>{(d) => <>
          <DataTable rows={d.invoices} rowKey={(i) => i.id} onRowClick={(i) => nav(`/invoices/${i.id}`)} empty={<Empty title="No invoices in this period" />} columns={[
            { key: "n", label: "Invoice", primary: true, render: (i) => <><div className="cell-main">{i.invoice_no}</div><div className="cell-sub">{fmtDate(i.invoice_date)}</div></> },
            { key: "p", label: "Patient", render: (i) => <><div>{i.patient_name}</div><div className="cell-sub">{i.patient_no}</div></> },
            { key: "d", label: "Doctor", render: (i) => i.doctor_name ?? "—", hideMobile: true },
            { key: "t", label: "Total", className: "right num", render: (i) => inr(i.total_paise) },
            { key: "b", label: "Balance", className: "right num", render: (i) => i.status === "void" ? "—" : inr(Math.max(0, i.balance_paise)) },
            { key: "s", label: "Status", render: payBadge },
          ]} />
          <Pager offset={offset} limit={30} total={d.total} count={d.invoices.length} onChange={setOffset} />
        </>}</Async>
      </Card>
    </>
  );
}

export function InvoiceDetailPage() {
  const { id = "" } = useParams();
  const { can } = useAuth();
  const toast = useToast();
  const onErr = useErrorHandler();
  const confirm = useConfirm();
  const nav = useNavigate();
  const q = useApi<{ invoice: any; items: any[]; payments: any[]; refunds: any[]; creditNotes: any[]; patient: any }>(`/api/invoices/${id}`);
  const adv = useApi<{ advanceBalancePaise: number }>(q.data ? `/api/patients/${q.data.patient.id}/billing` : null);
  const [modal, setModal] = useState<"" | "pay" | "credit" | "refund" | "void">("");
  const [pay, setPay] = useState<Lines>({});
  const [amount, setAmount] = useState(0);
  const [reason, setReason] = useState("");
  const [method, setMethod] = useState<PaymentMethod>("cash");
  const [idem, setIdem] = useState(newIdempotencyKey);
  const open = (m: typeof modal) => { setPay({}); setAmount(0); setReason(""); setMethod("cash"); setIdem(newIdempotencyKey()); setModal(m); };
  const [act, busy] = useAction(async () => {
    const inv = q.data!.invoice;
    try {
      if (modal === "pay") { const r = await api.post<{ id: string }>("/api/payments", { patientId: inv.patient_id, invoiceId: id, lines: toLines(pay), notes: "" }, idem); afterPayment(r.id, toast); }
      if (modal === "credit") { if (!(await confirm({ title: "Issue credit note?", body: `${inr(amount)} will be credited against ${inv.invoice_no}. This reduces the amount owed and cannot be undone.` }))) return; await api.post("/api/credit-notes", { invoiceId: id, amountPaise: amount, reason }, idem); toast("Credit note issued", "success"); }
      if (modal === "refund") { if (!(await confirm({ title: "Issue refund?", body: `Refund ${inr(amount)} by ${PAYMENT_METHOD_LABELS[method]}. Hand over the money before confirming.`, danger: true }))) return; await api.post("/api/refunds", { patientId: inv.patient_id, invoiceId: id, amountPaise: amount, method, reason }, idem); toast("Refund recorded", "success"); }
      if (modal === "void") { await api.post(`/api/invoices/${id}/void`, { reason }); toast("Invoice voided", "success"); }
      setModal(""); q.reload(); adv.reload();
    } catch (e) { onErr(e); }
  });
  return (
    <Async q={q}>{({ invoice: inv, items, payments, refunds, creditNotes, patient }) => {
      const paid = inv.paid_paise, bal = inv.balance_paise, credited = creditNotes.reduce((a: number, c: any) => a + c.amount_paise, 0);
      const live = inv.status === "final";
      const payTotal = Object.values(pay).reduce((a, v) => a + (v ?? 0), 0);
      return (
        <>
          <PageHeader eyebrow={fmtDate(inv.invoice_date)} title={`Invoice ${inv.invoice_no}`} subtitle={`${patient.name} · ${patient.patient_no}${inv.doctor_name ? ` · ${inv.doctor_name}` : ""}`}
            actions={<>
              {payBadge(inv)}
              <Button icon={<Printer />} onClick={() => { logPrint({ docType: "invoice", docId: id, docLabel: inv.invoice_no, paper: "A4" }); openFile(`/api/documents/invoice/${id}.pdf`).catch(onErr); }}>A4 invoice</Button>
              {live && bal > 0 && can("billing.write") && <Button variant="primary" onClick={() => open("pay")}>Record payment</Button>}
            </>} />
          {inv.status === "void" && <div style={{ marginBottom: 12 }}><Alert tone="danger">This invoice is void: {inv.void_reason}</Alert></div>}
          <div className="split">
            <div className="stack">
              <Card title="Items" flush>
                <DataTable rows={items} rowKey={(i: any) => i.id} columns={[
                  { key: "d", label: "Treatment", primary: true, render: (i: any) => <><div className="cell-main">{i.description}</div><div className="cell-sub">{[i.category, i.tooth && `Tooth ${i.tooth}`].filter(Boolean).join(" · ")}</div></> },
                  { key: "q", label: "Qty", render: (i: any) => i.qty },
                  { key: "u", label: "Rate", className: "right num", render: (i: any) => inr(i.unit_price_paise) },
                  { key: "t", label: "Amount", className: "right num", render: (i: any) => inr(i.line_total_paise) },
                ]} />
              </Card>
              <Card title="Payments" flush>
                {payments.length ? <ul className="list">{payments.map((p: any) => (
                  <li key={p.id}>
                    <div className="grow"><div className="strong">{p.receipt_no} · {inr(p.amount_paise)}</div><div className="small muted">{fmtDateTime(p.received_at)} · {p.lines.map((l: any) => `${PAYMENT_METHOD_LABELS[l.method as PaymentMethod]} ${inr(l.amount_paise)}`).join(" + ")} · {p.received_by_name}</div></div>
                    <Button size="xs" icon={<Printer />} onClick={() => openReceipt(p.id)}>Receipt</Button>
                  </li>))}</ul> : <Empty title="No payments yet" />}
              </Card>
              {(refunds.length > 0 || creditNotes.length > 0) && (
                <Card title="Adjustments" flush>
                  <ul className="list">
                    {creditNotes.map((c: any) => <li key={c.id}><div className="grow"><div className="strong">Credit note {c.cn_no} · {inr(c.amount_paise)}</div><div className="small muted">{fmtDateTime(c.created_at)} · {c.reason} · {c.created_by_name}</div></div></li>)}
                    {refunds.map((r: any) => <li key={r.id}><div className="grow"><div className="strong">Refund {r.refund_no} · {inr(r.amount_paise)}</div><div className="small muted">{fmtDateTime(r.refunded_at)} · {PAYMENT_METHOD_LABELS[r.method as PaymentMethod]} · {r.reason} · {r.refunded_by_name}</div></div></li>)}
                  </ul>
                </Card>
              )}
            </div>
            <div className="stack">
              <Card title="Totals">
                <div className="totals">
                  <div className="t-row"><span>Subtotal</span><span>{inr(inv.subtotal_paise)}</span></div>
                  {inv.discount_paise > 0 && <div className="t-row"><span>Discount</span><span>-{inr(inv.discount_paise)}</span></div>}
                  {inv.tax_paise > 0 && <div className="t-row"><span>Tax</span><span>{inr(inv.tax_paise)}</span></div>}
                  <div className="t-row grand"><span>Total</span><span>{inr(inv.total_paise)}</span></div>
                  {credited > 0 && <div className="t-row"><span>Credit notes</span><span>-{inr(credited)}</span></div>}
                  <div className="t-row"><span>Paid (net of refunds)</span><span>{inr(paid)}</span></div>
                  <div className="t-row strong"><span>Balance</span><span style={{ color: bal > 0 ? "var(--danger)" : undefined }}>{inr(Math.max(0, bal))}</span></div>
                </div>
                {inv.discount_paise > 0 && <p className="tiny muted" style={{ marginTop: 10 }}>Discount reason: {inv.discount_reason} · approved by {inv.discount_approved_by_name}</p>}
                {inv.notes && <p className="small" style={{ marginTop: 10 }}>{inv.notes}</p>}
                <p className="tiny muted" style={{ marginTop: 10 }}>Created {fmtDateTime(inv.created_at)} by {inv.created_by_name}</p>
              </Card>
              {live && (can("billing.credit_note") || can("billing.refund") || can("billing.void")) && (
                <Card title="Corrections">
                  <div className="stack-sm">
                    {can("billing.credit_note") && <Button block icon={<FileText />} disabled={inv.total_paise - credited <= 0} onClick={() => open("credit")}>Issue credit note</Button>}
                    {can("billing.refund") && <Button block icon={<RotateCcw />} disabled={paid <= 0} onClick={() => open("refund")}>Refund payment</Button>}
                    {can("billing.void") && <Button block variant="ghost" icon={<XCircle />} disabled={paid > 0} onClick={() => open("void")}>Void invoice</Button>}
                    <p className="tiny muted">The original invoice is never changed. Every correction is a separate numbered record.</p>
                  </div>
                </Card>
              )}
              <Button variant="ghost" onClick={() => nav(`/patients/${patient.id}?tab=billing`)}>Patient account</Button>
            </div>
          </div>
          <Modal open={!!modal} onClose={() => setModal("")} title={{ pay: "Record payment", credit: "Credit note", refund: "Refund", void: "Void invoice", "": "" }[modal]}
            footer={<><Button onClick={() => setModal("")}>Cancel</Button><Button variant={modal === "void" || modal === "refund" ? "danger" : "primary"} busy={busy} onClick={act}
              disabled={modal === "pay" ? payTotal <= 0 || payTotal > bal : modal === "void" ? reason.trim().length < 3 : amount <= 0 || reason.trim().length < 3 || (modal === "refund" && amount > paid) || (modal === "credit" && amount > inv.total_paise - credited)}>
              {modal === "pay" ? `Record ${inr(payTotal)}` : modal === "void" ? "Void invoice" : "Confirm"}</Button></>}>
            {modal === "pay" && <PaymentEntry due={bal} lines={pay} setLines={setPay} advanceAvailable={adv.data?.advanceBalancePaise ?? 0} />}
            {(modal === "credit" || modal === "refund") && (
              <div className="stack">
                <MoneyInput label="Amount" valuePaise={amount} onChange={setAmount} help={modal === "refund" ? `Up to ${inr(paid)} paid on this invoice` : `Up to ${inr(inv.total_paise - credited)}`} autoFocus />
                {modal === "refund" && <Select label="Refunded by" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)} options={PAYMENT_METHODS.map((m) => ({ value: m, label: PAYMENT_METHOD_LABELS[m] }))} />}
                <TextArea label="Reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
              </div>
            )}
            {modal === "void" && <div className="stack"><Alert tone="warn">Voiding cancels the whole invoice. It stays in the records, marked void.</Alert><TextArea label="Reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} autoFocus /></div>}
          </Modal>
        </>
      );
    }}</Async>
  );
}

// ─────────── Payments ───────────
export function PaymentsPage() {
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const [method, setMethod] = useState("");
  const [from, setFrom] = useState(istToday());
  const [to, setTo] = useState(istToday());
  const [offset, setOffset] = useState(0);
  const dq = useDebounced(q, 300);
  useEffect(() => setOffset(0), [dq, method, from, to]);
  const res = useApi<{ payments: any[] }>(`/api/payments${qs({ q: dq, method, from, to, limit: 30, offset })}`);
  const total = (res.data?.payments ?? []).reduce((a, p) => a + p.amount_paise, 0);
  return (
    <>
      <PageHeader title="Payments & receipts" subtitle="Every payment received. Click a receipt to reprint it." />
      <Card flush>
        <div className="filters">
          <Input label="Search" placeholder="Receipt no. or patient" value={q} onChange={(e) => setQ(e.target.value)} />
          <Select label="Method" value={method} onChange={(e) => setMethod(e.target.value)} placeholder="All methods" options={[...PAYMENT_METHODS, "advance" as const].map((m) => ({ value: m, label: PAYMENT_METHOD_LABELS[m] }))} />
          <Input label="From" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          <Input label="To" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        <Async q={res}>{(d) => <>
          <DataTable rows={d.payments} rowKey={(p) => p.id} empty={<Empty title="No payments in this period" />} columns={[
            { key: "r", label: "Receipt", primary: true, render: (p) => <><div className="cell-main">{p.receipt_no}</div><div className="cell-sub">{fmtDateTime(p.received_at)}</div></> },
            { key: "p", label: "Patient", render: (p) => <><div>{p.patient_name}</div><div className="cell-sub">{p.patient_no}</div></> },
            { key: "i", label: "For", render: (p) => p.invoice_no ? <a href={`/invoices/${p.invoice_id}`} onClick={(e) => { e.preventDefault(); nav(`/invoices/${p.invoice_id}`); }}>{p.invoice_no}</a> : <Badge tone="teal">Advance</Badge> },
            { key: "m", label: "Method", render: (p) => p.lines.map((l: any) => PAYMENT_METHOD_LABELS[l.method as PaymentMethod]).join(" + ") },
            { key: "a", label: "Amount", className: "right num", render: (p) => inr(p.amount_paise) },
            { key: "x", label: "", render: (p) => <Button size="xs" icon={<Printer />} onClick={() => openReceipt(p.id)}>Receipt</Button> },
          ]} />
          {d.payments.length > 0 && <div className="card-foot row-between"><span className="small muted">Total on this page</span><b className="num">{inr(total)}</b></div>}
          <Pager offset={offset} limit={30} count={d.payments.length} onChange={setOffset} />
        </>}</Async>
      </Card>
    </>
  );
}

// ─────────── Outstanding ───────────
export function OutstandingPage() {
  const nav = useNavigate();
  const res = useApi<{ invoices: any[]; totalPaise: number; buckets: Record<string, number> }>("/api/outstanding");
  return (
    <>
      <PageHeader title="Outstanding dues" subtitle="Unpaid and partly paid invoices, oldest first." />
      <Async q={res}>{(d) => (
        <div className="stack">
          <div className="grid grid-4">
            {Object.entries(d.buckets).map(([k, v]) => <div key={k} className="card stat"><div className="label">{k} days</div><div className="value">{inr(v)}</div></div>)}
          </div>
          <Card flush title={`Total outstanding ${inr(d.totalPaise)}`}>
            <DataTable rows={d.invoices} rowKey={(i) => i.id} onRowClick={(i) => nav(`/invoices/${i.id}`)} empty={<Empty title="No outstanding dues" />} columns={[
              { key: "p", label: "Patient", primary: true, render: (i) => <><div className="cell-main">{i.patient_name}</div><div className="cell-sub">{i.patient_no} · {i.mobile}</div></> },
              { key: "n", label: "Invoice", render: (i) => <><div>{i.invoice_no}</div><div className="cell-sub">{fmtDate(i.invoice_date)}</div></> },
              { key: "a", label: "Age", render: (i) => <Badge tone={i.age_days > 60 ? "danger" : i.age_days > 30 ? "warn" : ""}>{i.age_days} days</Badge> },
              { key: "t", label: "Total", className: "right num", render: (i) => inr(i.total_paise), hideMobile: true },
              { key: "b", label: "Balance", className: "right num", render: (i) => <b>{inr(i.balance_paise)}</b> },
              { key: "x", label: "", render: (i) => <Button size="xs" onClick={() => nav(`/billing?patient=${i.patient_id}`)}>Collect</Button> },
            ]} />
          </Card>
        </div>
      )}</Async>
    </>
  );
}

// ─────────── Refunds & credit notes ───────────
export function RefundsPage() {
  const { can } = useAuth();
  const toast = useToast();
  const onErr = useErrorHandler();
  const confirm = useConfirm();
  const nav = useNavigate();
  const [tab, setTab] = useState<"refunds" | "credit">("refunds");
  const refunds = useApi<{ refunds: any[] }>("/api/refunds");
  const credits = useApi<{ creditNotes: any[] }>("/api/credit-notes");
  const [open, setOpen] = useState(false);
  const [patient, setPatient] = useState<PatientLite | null>(null);
  const adv = useApi<{ advanceBalancePaise: number }>(patient ? `/api/patients/${patient.id}/billing` : null);
  const [amount, setAmount] = useState(0);
  const [method, setMethod] = useState<PaymentMethod>("cash");
  const [reason, setReason] = useState("");
  const [idem, setIdem] = useState(newIdempotencyKey);
  const [refundAdvance, busy] = useAction(async () => {
    if (!patient) return;
    if (!(await confirm({ title: "Refund advance?", body: `Refund ${inr(amount)} of ${patient.name}'s advance by ${PAYMENT_METHOD_LABELS[method]}.`, danger: true }))) return;
    try { await api.post("/api/refunds", { patientId: patient.id, invoiceId: null, amountPaise: amount, method, reason }, idem); toast("Advance refunded", "success"); setOpen(false); setIdem(newIdempotencyKey()); refunds.reload(); } catch (e) { onErr(e); }
  });
  return (
    <>
      <PageHeader title="Refunds & credit notes" subtitle="Refunds of invoice payments are issued from the invoice. Advance refunds are issued here."
        actions={can("billing.refund") && <Button variant="primary" icon={<RotateCcw />} onClick={() => { setOpen(true); setPatient(null); setAmount(0); setReason(""); }}>Refund an advance</Button>} />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: "refunds", label: "Refunds", count: refunds.data?.refunds.length }, { value: "credit", label: "Credit notes", count: credits.data?.creditNotes.length }]} />
      <div style={{ marginTop: 16 }}>
        {tab === "refunds" ? <Card flush><Async q={refunds}>{(d) => <DataTable rows={d.refunds} rowKey={(r) => r.id} onRowClick={(r) => r.invoice_id && nav(`/invoices/${r.invoice_id}`)} empty={<Empty title="No refunds" />} columns={[
          { key: "n", label: "Refund", primary: true, render: (r) => <><div className="cell-main">{r.refund_no}</div><div className="cell-sub">{fmtDateTime(r.refunded_at)}</div></> },
          { key: "p", label: "Patient", render: (r) => <><div>{r.patient_name}</div><div className="cell-sub">{r.patient_no}</div></> },
          { key: "i", label: "Against", render: (r) => r.invoice_no ?? <Badge tone="teal">Advance</Badge> },
          { key: "m", label: "Method", render: (r) => PAYMENT_METHOD_LABELS[r.method as PaymentMethod] },
          { key: "r", label: "Reason", render: (r) => r.reason, hideMobile: true },
          { key: "a", label: "Amount", className: "right num", render: (r) => inr(r.amount_paise) },
        ]} />}</Async></Card>
        : <Card flush><Async q={credits}>{(d) => <DataTable rows={d.creditNotes} rowKey={(r) => r.id} onRowClick={(r) => nav(`/invoices/${r.invoice_id}`)} empty={<Empty title="No credit notes" />} columns={[
          { key: "n", label: "Credit note", primary: true, render: (r) => <><div className="cell-main">{r.cn_no}</div><div className="cell-sub">{fmtDateTime(r.created_at)}</div></> },
          { key: "p", label: "Patient", render: (r) => r.patient_name },
          { key: "i", label: "Invoice", render: (r) => r.invoice_no },
          { key: "r", label: "Reason", render: (r) => r.reason },
          { key: "a", label: "Amount", className: "right num", render: (r) => inr(r.amount_paise) },
        ]} />}</Async></Card>}
      </div>
      <Modal open={open} onClose={() => setOpen(false)} title="Refund an advance" footer={<><Button onClick={() => setOpen(false)}>Cancel</Button><Button variant="danger" busy={busy} disabled={!patient || amount <= 0 || amount > (adv.data?.advanceBalancePaise ?? 0) || reason.trim().length < 3} onClick={refundAdvance}>Refund</Button></>}>
        <div className="stack">
          <PatientPicker value={patient} onChange={setPatient} />
          {patient && <Alert tone="info">Advance available: <b>{inr(adv.data?.advanceBalancePaise ?? 0)}</b></Alert>}
          <MoneyInput label="Amount" valuePaise={amount} onChange={setAmount} />
          <Select label="Refunded by" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)} options={PAYMENT_METHODS.map((m) => ({ value: m, label: PAYMENT_METHOD_LABELS[m] }))} />
          <TextArea label="Reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
        </div>
      </Modal>
    </>
  );
}

// ─────────── Expenses ───────────
export function ExpensesPage() {
  const { can } = useAuth();
  const toast = useToast();
  const onErr = useErrorHandler();
  const [from, setFrom] = useState(`${istToday().slice(0, 7)}-01`);
  const [to, setTo] = useState(istToday());
  const res = useApi<{ expenses: any[] }>(`/api/expenses${qs({ from, to })}`);
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ expenseDate: istToday(), category: "Dental supplies", description: "", vendor: "", amountPaise: 0, method: "cash" });
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [idem, setIdem] = useState(newIdempotencyKey);
  const [voidRow, setVoidRow] = useState<any | null>(null);
  const [reason, setReason] = useState("");
  const [save, busy] = useAction(async () => {
    try { await api.post("/api/expenses", f, idem); toast("Expense recorded", "success"); setOpen(false); setIdem(newIdempotencyKey()); res.reload(); } catch (e) { setErrs(onErr(e)); }
  });
  const [doVoid, voiding] = useAction(async () => { try { await api.post(`/api/expenses/${voidRow.id}/void`, { reason }); toast("Expense voided", "success"); setVoidRow(null); res.reload(); } catch (e) { onErr(e); } });
  const active = (res.data?.expenses ?? []).filter((e) => e.status === "active");
  return (
    <>
      <PageHeader title="Expenses" subtitle={`Total for the period: ${inr(active.reduce((a, e) => a + e.amount_paise, 0))}`}
        actions={can("expenses.write") && <Button variant="primary" icon={<Plus />} onClick={() => { setF({ expenseDate: istToday(), category: "Dental supplies", description: "", vendor: "", amountPaise: 0, method: "cash" }); setErrs({}); setOpen(true); }}>Record expense</Button>} />
      <Card flush>
        <div className="filters"><Input label="From" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /><Input label="To" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
        <Async q={res}>{(d) => <DataTable rows={d.expenses} rowKey={(e) => e.id} empty={<Empty title="No expenses in this period" />} columns={[
          { key: "d", label: "Expense", primary: true, render: (e) => <><div className="cell-main" style={e.status === "void" ? { textDecoration: "line-through" } : undefined}>{e.description}</div><div className="cell-sub">{e.expense_no} · {fmtDate(e.expense_date)}</div></> },
          { key: "c", label: "Category", render: (e) => e.category },
          { key: "v", label: "Vendor", render: (e) => e.vendor || "—", hideMobile: true },
          { key: "m", label: "Paid by", render: (e) => PAYMENT_METHOD_LABELS[e.method as PaymentMethod] },
          { key: "a", label: "Amount", className: "right num", render: (e) => inr(e.amount_paise) },
          { key: "s", label: "", render: (e) => e.status === "void" ? <span title={e.void_reason}><StatusBadge status="void" /></span> : can("expenses.write") && <Button size="xs" variant="ghost" onClick={() => { setVoidRow(e); setReason(""); }}>Void</Button> },
        ]} />}</Async>
      </Card>
      <Modal open={open} onClose={() => setOpen(false)} title="Record expense" footer={<><Button onClick={() => setOpen(false)}>Cancel</Button><Button variant="primary" busy={busy} disabled={f.amountPaise <= 0 || f.description.trim().length < 2} onClick={save}>Save</Button></>}>
        <div className="form-grid">
          <Input label="Date" type="date" max={istToday()} value={f.expenseDate} onChange={(e) => setF({ ...f, expenseDate: e.target.value })} error={errs.expenseDate} />
          <Select label="Category" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} options={EXPENSE_CATEGORIES.map((c) => ({ value: c, label: c }))} />
          <Input wrapClass="full" label="Description" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} maxLength={300} error={errs.description} />
          <Input label="Vendor" value={f.vendor} onChange={(e) => setF({ ...f, vendor: e.target.value })} maxLength={150} />
          <MoneyInput label="Amount" valuePaise={f.amountPaise} onChange={(v) => setF({ ...f, amountPaise: v })} error={errs.amountPaise} />
          <Select label="Paid by" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })} options={PAYMENT_METHODS.map((m) => ({ value: m, label: PAYMENT_METHOD_LABELS[m] }))} />
        </div>
      </Modal>
      <Modal open={!!voidRow} onClose={() => setVoidRow(null)} title="Void expense" footer={<><Button onClick={() => setVoidRow(null)}>Cancel</Button><Button variant="danger" busy={voiding} disabled={reason.trim().length < 3} onClick={doVoid}>Void</Button></>}>
        <TextArea label="Reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} autoFocus />
      </Modal>
    </>
  );
}
