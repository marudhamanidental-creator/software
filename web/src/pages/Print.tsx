import { Printer, RotateCcw, TestTube } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { PAYMENT_METHOD_LABELS } from "../../../shared/domain";
import { amountInWords } from "../../../shared/money";
import { api, openFile, qs } from "../lib/api";
import { useAuth, useErrorHandler, useToast } from "../lib/app";
import { fmtDate, fmtDateTime, fmtTime, inr, titleCase } from "../lib/format";
import { useApi } from "../lib/hooks";
import { Alert, Async, Badge, Button, Card, DataTable, Empty, Input, Loading, PageHeader, Pager, Select } from "../components/ui";

export interface PrintSettings { receiptPrinter: string; a4Printer: string; receiptPaper: "80mm" | "58mm"; defaultCopies: number; autoPrintReceipt: boolean; rxPaper: "A4" | "A5" }
let cached: PrintSettings | null = null;
export async function printSettings(): Promise<PrintSettings> {
  if (cached) return cached;
  try { const r = await api.get<{ settings: { printing?: PrintSettings } }>("/api/settings"); cached = r.settings.printing ?? null; } catch { /* use defaults */ }
  return cached ?? { receiptPrinter: "", a4Printer: "", receiptPaper: "80mm", defaultCopies: 1, autoPrintReceipt: false, rxPaper: "A5" };
}
export const clearPrintSettings = () => { cached = null; };

/** Records a print in the print history (best effort; printing itself is never blocked). */
export async function logPrint(o: { docType: string; docId: string; docLabel: string; paper: string; copies?: number }) {
  try {
    const s = await printSettings();
    const printer = o.paper === "80mm" || o.paper === "58mm" ? s.receiptPrinter : s.a4Printer;
    await api.post("/api/print-jobs", { docType: o.docType, docId: o.docId, docLabel: o.docLabel.slice(0, 120), paper: o.paper, printer: printer || "Browser default", copies: o.copies ?? s.defaultCopies ?? 1 });
  } catch { /* history is best effort */ }
}

/** Opens the print view for a receipt in a new tab (auto-prints there). */
export function openReceipt(paymentId: string, opts: { paper?: string; auto?: boolean } = {}) {
  window.open(`/print/receipt/${paymentId}${qs({ paper: opts.paper, auto: opts.auto ? 1 : undefined })}`, "_blank", "noopener");
}

function PrintShell({ paper, children, onPrinted, auto, label }: { paper: "80mm" | "58mm" | "A4"; children: React.ReactNode; onPrinted: () => void; auto: boolean; label: string }) {
  const done = useRef(false);
  const print = () => { onPrinted(); window.print(); };
  useEffect(() => {
    document.title = label;
    if (auto && !done.current) { done.current = true; setTimeout(print, 350); }
  }, [auto]); // eslint-disable-line react-hooks/exhaustive-deps
  const width = paper === "80mm" ? "72mm" : paper === "58mm" ? "48mm" : "190mm";
  return (
    <>
      <style>{`
        @page { size: ${paper === "A4" ? "A4" : `${paper} auto`}; margin: ${paper === "A4" ? "12mm" : "3mm"}; }
        body { background: ${paper === "A4" ? "#fff" : "#eee"}; }
        .print-page { width: ${width}; margin: 16px auto; background: #fff; color: #000; padding: ${paper === "A4" ? "0" : "4mm 3mm"}; font-family: ${paper === "A4" ? "var(--font-sans)" : "'Courier New', ui-monospace, monospace"}; font-size: ${paper === "58mm" ? "10.5px" : paper === "80mm" ? "12px" : "12.5px"}; line-height: 1.35; box-shadow: 0 1px 6px rgba(0,0,0,.12); }
        .print-page h1 { font-size: 1.25em; margin: 0; font-family: inherit; color: #000; }
        .print-page .c { text-align: center; } .print-page .r { text-align: right; }
        .print-page hr { border: 0; border-top: 1px dashed #000; margin: 6px 0; }
        .print-page table { width: 100%; border-collapse: collapse; } .print-page td, .print-page th { padding: 2px 0; vertical-align: top; text-align: left; }
        .print-page .tot td { font-weight: 700; }
        .print-toolbar { position: sticky; top: 0; display: flex; gap: 8px; justify-content: center; padding: 10px; background: var(--ivory); border-bottom: 1px solid var(--line); flex-wrap: wrap; }
        @media print { .print-toolbar { display: none; } body { background: #fff; } .print-page { margin: 0; box-shadow: none; width: auto; } }
      `}</style>
      <div className="print-toolbar"><Button variant="primary" icon={<Printer />} onClick={print}>Print</Button><Button onClick={() => window.close()}>Close</Button><span className="small muted" style={{ alignSelf: "center" }}>Paper: {paper}. Choose the {paper === "A4" ? "A4" : "thermal receipt"} printer in the print dialog.</span></div>
      <div className="print-page">{children}</div>
    </>
  );
}

function ClinicHead({ compact }: { compact?: boolean }) {
  const { clinic } = useAuth();
  return (
    <div className="c">
      <h1>{clinic.name}</h1>
      <div>{clinic.address}</div>
      {clinic.phone && <div>Ph: {clinic.phone}</div>}
      {!compact && clinic.email && <div>{clinic.email}</div>}
      {clinic.gstin && <div>GSTIN: {clinic.gstin}</div>}
    </div>
  );
}

export function ReceiptPrint() {
  const { id = "" } = useParams();
  const [sp] = useSearchParams();
  const q = useApi<any>(`/api/payments/${id}`);
  const settings = useApi<{ settings: { printing?: PrintSettings; billing?: { receiptFooter: string } } }>("/api/settings");
  if (!q.data || !settings.data) return <Async q={q.data ? settings : q}>{() => <Loading />}</Async>;
  const paper = ((sp.get("paper") as "80mm" | "58mm") || settings.data.settings.printing?.receiptPaper || "80mm");
  const { payment: p, patient, invoice, items, balanceAfterPaise } = q.data;
  const footer = settings.data.settings.billing?.receiptFooter;
  return (
    <PrintShell paper={paper} auto={sp.get("auto") === "1"} label={p.receipt_no} onPrinted={() => logPrint({ docType: "receipt", docId: id, docLabel: p.receipt_no, paper })}>
      <ClinicHead compact />
      <hr />
      <div className="c"><b>PAYMENT RECEIPT</b></div>
      <table><tbody>
        <tr><td>Receipt</td><td className="r"><b>{p.receipt_no}</b></td></tr>
        <tr><td>Date</td><td className="r">{fmtDateTime(p.received_at)}</td></tr>
        <tr><td>Patient</td><td className="r">{patient.name}</td></tr>
        <tr><td>Patient ID</td><td className="r">{patient.patient_no}</td></tr>
        {invoice && <tr><td>Invoice</td><td className="r">{invoice.invoice_no}</td></tr>}
        {invoice?.doctor_name && <tr><td>Doctor</td><td className="r">{invoice.doctor_name}</td></tr>}
      </tbody></table>
      {items.length > 0 && <><hr /><table><tbody>{items.map((it: any, i: number) => <tr key={i}><td>{it.description}{it.tooth ? ` (${it.tooth})` : ""}{it.qty > 1 ? ` x${it.qty}` : ""}</td><td className="r">{inr(it.line_total_paise)}</td></tr>)}</tbody></table></>}
      <hr />
      <table><tbody>
        {invoice && <tr><td>Invoice total</td><td className="r">{inr(invoice.total_paise)}</td></tr>}
        {invoice && invoice.discount_paise > 0 && <tr><td>Incl. discount</td><td className="r">-{inr(invoice.discount_paise)}</td></tr>}
        {invoice && <tr><td>Paid earlier</td><td className="r">{inr(invoice.previously_paid_paise)}</td></tr>}
        {p.lines.map((l: any) => <tr key={l.method}><td>{PAYMENT_METHOD_LABELS[l.method as keyof typeof PAYMENT_METHOD_LABELS]}</td><td className="r">{inr(l.amount_paise)}</td></tr>)}
        <tr className="tot"><td>Amount received</td><td className="r">{inr(p.amount_paise)}</td></tr>
        {invoice ? <tr className="tot"><td>Balance due</td><td className="r">{inr(Math.max(0, balanceAfterPaise))}</td></tr> : <tr><td colSpan={2}>Advance payment — held on the patient's account</td></tr>}
      </tbody></table>
      <div style={{ marginTop: 4 }}>{amountInWords(p.amount_paise)}</div>
      <hr />
      <div>Received by: {p.received_by_name}</div>
      {footer && <div className="c" style={{ marginTop: 6 }}>{footer}</div>}
      <div className="c" style={{ marginTop: 4, fontSize: "0.85em" }}>Computer-generated receipt</div>
    </PrintShell>
  );
}

export function SchedulePrint() {
  const { id: date = "" } = useParams();
  const q = useApi<{ appointments: any[] }>(`/api/appointments${qs({ from: date, to: date })}`);
  return (
    <Async q={q}>{(d) => (
      <PrintShell paper="A4" auto={false} label={`Schedule ${date}`} onPrinted={() => logPrint({ docType: "report", docId: `schedule-${date}`, docLabel: `Schedule ${date}`, paper: "A4" })}>
        <ClinicHead />
        <h2 style={{ fontSize: 16, margin: "14px 0 8px" }}>Daily schedule — {fmtDate(date, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</h2>
        <table style={{ borderTop: "1px solid #000" }}>
          <thead><tr><th>Time</th><th>Patient</th><th>Mobile</th><th>Doctor</th><th>Reason</th><th>Status</th></tr></thead>
          <tbody>{d.appointments.filter((a) => a.status !== "cancelled").map((a) => <tr key={a.id} style={{ borderBottom: "1px solid #ccc" }}><td>{fmtTime(a.start_time)}</td><td>{a.patient_name ?? a.request_name}<div style={{ fontSize: 10 }}>{a.patient_no}</div></td><td>{a.patient_mobile || a.request_mobile}</td><td>{a.doctor_name ?? "Any"}</td><td>{a.reason}</td><td>{titleCase(a.status)}</td></tr>)}</tbody>
        </table>
        <p style={{ fontSize: 10, marginTop: 12 }}>Printed {fmtDateTime(new Date().toISOString())}</p>
      </PrintShell>
    )}</Async>
  );
}

export function TestPrint() {
  const [sp] = useSearchParams();
  const paper = (sp.get("paper") as "80mm" | "58mm" | "A4") || "80mm";
  const cols = paper === "58mm" ? 32 : 42;
  return (
    <PrintShell paper={paper} auto={sp.get("auto") === "1"} label={`Test print ${paper}`} onPrinted={() => logPrint({ docType: "test", docId: `test-${paper}`, docLabel: `Test page ${paper}`, paper })}>
      <ClinicHead compact={paper !== "A4"} />
      <hr />
      <div className="c"><b>PRINTER TEST PAGE — {paper}</b></div>
      <div>{"1234567890".repeat(5).slice(0, cols)}</div>
      <div>{"-".repeat(cols)}</div>
      <table><tbody>
        <tr><td>Left aligned</td><td className="r">Right aligned</td></tr>
        <tr><td>Rupee amounts</td><td className="r">{inr(123456789)}</td></tr>
        <tr className="tot"><td>Bold total</td><td className="r">{inr(150000)}</td></tr>
      </tbody></table>
      <hr />
      <div>Check that: text is not cut at the right edge; the paper width is {paper}; the dashed lines span the page; the paper feeds and cuts cleanly.</div>
      <div className="c" style={{ marginTop: 6 }}>{fmtDateTime(new Date().toISOString())}</div>
    </PrintShell>
  );
}

// ─────────── Print Centre ───────────
const DOC_LABEL: Record<string, string> = { invoice: "Invoice", receipt: "Receipt", case_sheet: "Case sheet", prescription: "Prescription", referral: "Referral", estimate: "Estimate", consent: "Consent", patient_summary: "Patient summary", dental_chart: "Dental chart", test: "Test page", report: "Report" };
export function reprintPath(docType: string, docId: string, paper: string): string | null {
  switch (docType) {
    case "receipt": return `/print/receipt/${docId}?paper=${paper}`;
    case "invoice": return `/api/documents/invoice/${docId}.pdf`;
    case "case_sheet": return `/api/documents/case-sheet/${docId}.pdf`;
    case "prescription": return `/api/documents/prescription/${docId}.pdf?paper=${paper === "A5" ? "A5" : "A4"}`;
    case "referral": return `/api/documents/referral/${docId}.pdf`;
    case "estimate": return `/api/documents/estimate/${docId}.pdf`;
    case "patient_summary": return `/api/documents/patient-summary/${docId}.pdf`;
    case "test": return `/print/test?paper=${paper}`;
    default: return docId.startsWith("schedule-") ? `/print/schedule/${docId.slice(9)}` : null;
  }
}

export function PrintCentrePage() {
  const { can } = useAuth();
  const toast = useToast();
  const onErr = useErrorHandler();
  const nav = useNavigate();
  const [offset, setOffset] = useState(0);
  const jobs = useApi<{ jobs: any[] }>(`/api/print-jobs${qs({ limit: 30, offset })}`);
  const settings = useApi<{ settings: { printing?: PrintSettings } }>("/api/settings");
  const ps = settings.data?.settings.printing;
  const [f, setF] = useState<PrintSettings | null>(null);
  useEffect(() => { if (ps) setF(ps); }, [ps]);
  const saveSettings = async () => {
    if (!f) return;
    try { await api.put("/api/settings/printing", f); clearPrintSettings(); toast("Printer settings saved", "success"); settings.reload(); } catch (e) { onErr(e); }
  };
  const reprint = async (j: any) => {
    const path = reprintPath(j.doc_type, j.doc_id, j.paper);
    if (!path) return toast("This document type cannot be reprinted from here", "error");
    if (path.startsWith("/api/")) { await logPrint({ docType: j.doc_type, docId: j.doc_id, docLabel: j.doc_label, paper: j.paper }); openFile(path).catch(onErr); }
    else window.open(path, "_blank", "noopener");
    setTimeout(jobs.reload, 800);
  };
  return (
    <>
      <PageHeader title="Print Centre" subtitle="Printer preferences, test pages, reprints and print history." />
      <div className="split">
        <Card flush title="Print history" actions={<Button size="sm" icon={<RotateCcw />} onClick={jobs.reload}>Refresh</Button>}>
          <Async q={jobs}>{(d) => <>
            <DataTable rows={d.jobs} rowKey={(j) => j.id} empty={<Empty title="Nothing printed yet" icon={<Printer />} />} columns={[
              { key: "d", label: "Document", primary: true, render: (j) => <><div className="cell-main">{DOC_LABEL[j.doc_type] ?? j.doc_type} · {j.doc_label}</div><div className="cell-sub">{fmtDateTime(j.printed_at)}</div></> },
              { key: "p", label: "Paper", render: (j) => <>{j.paper} · {j.copies}×{j.is_reprint ? <> <Badge tone="gold">Reprint</Badge></> : null}</> },
              { key: "pr", label: "Printer", render: (j) => j.printer, hideMobile: true },
              { key: "u", label: "By", render: (j) => j.printed_by_name, hideMobile: true },
              { key: "a", label: "", render: (j) => reprintPath(j.doc_type, j.doc_id, j.paper) && <Button size="xs" icon={<Printer />} onClick={() => reprint(j)}>Reprint</Button> },
            ]} />
            <Pager offset={offset} limit={30} count={d.jobs.length} onChange={setOffset} />
          </>}</Async>
        </Card>
        <div className="stack">
          <Card title="Test print">
            <div className="stack-sm">
              <p className="small muted">Print a test page to check alignment and paper width on each printer.</p>
              <div className="row">
                <Button size="sm" icon={<TestTube />} onClick={() => window.open("/print/test?paper=80mm", "_blank", "noopener")}>80 mm</Button>
                <Button size="sm" icon={<TestTube />} onClick={() => window.open("/print/test?paper=58mm", "_blank", "noopener")}>58 mm</Button>
                <Button size="sm" icon={<TestTube />} onClick={() => window.open("/print/test?paper=A4", "_blank", "noopener")}>A4</Button>
              </div>
            </div>
          </Card>
          <Card title="Printer preferences">
            {f ? <div className="stack">
              <Input label="Receipt printer name" value={f.receiptPrinter} onChange={(e) => setF({ ...f, receiptPrinter: e.target.value })} disabled={!can("settings.manage")} maxLength={100} help="Recorded in print history. Select the same printer in the print dialog." />
              <Input label="A4 printer name" value={f.a4Printer} onChange={(e) => setF({ ...f, a4Printer: e.target.value })} disabled={!can("settings.manage")} maxLength={100} />
              <div className="form-grid">
                <Select label="Receipt paper" value={f.receiptPaper} onChange={(e) => setF({ ...f, receiptPaper: e.target.value as "80mm" })} disabled={!can("settings.manage")} options={[{ value: "80mm", label: "80 mm thermal" }, { value: "58mm", label: "58 mm thermal" }]} />
                <Select label="Prescription paper" value={f.rxPaper} onChange={(e) => setF({ ...f, rxPaper: e.target.value as "A5" })} disabled={!can("settings.manage")} options={[{ value: "A5", label: "A5" }, { value: "A4", label: "A4" }]} />
                <Select label="Default copies" value={String(f.defaultCopies)} onChange={(e) => setF({ ...f, defaultCopies: Number(e.target.value) })} disabled={!can("settings.manage")} options={[1, 2, 3].map((n) => ({ value: String(n), label: String(n) }))} />
              </div>
              <label className="check"><input type="checkbox" checked={f.autoPrintReceipt} disabled={!can("settings.manage")} onChange={(e) => setF({ ...f, autoPrintReceipt: e.target.checked })} />Open the print dialog automatically after each payment</label>
              {can("settings.manage") ? <div className="form-actions"><Button variant="primary" onClick={saveSettings}>Save preferences</Button></div> : <p className="small muted">Only the administrator can change printer preferences.</p>}
            </div> : <Loading />}
          </Card>
          <Alert tone="info" title="How printing works">Browsers always show a print dialog; choose the receipt or A4 printer there. Fully silent printing needs a small local print agent on the front-desk computer and was not set up here. Printer output has not been checked on the clinic's actual printers yet — print a test page on each printer before going live.</Alert>
          <Button variant="ghost" onClick={() => nav("/payments")}>Find a receipt to print</Button>
        </div>
      </div>
    </>
  );
}
