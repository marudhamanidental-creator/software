import { CheckCircle2, FilePlus, FileText, Lock, Plus, Printer, Save, Search, Smile, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ATTACHMENT_KIND_LABELS, ATTACHMENT_KINDS, CASE_SECTION_LABELS, emptyCaseSheet, type CaseSheetData, type ChartTeeth } from "../../../shared/domain";
import { rupeesToPaise } from "../../../shared/money";
import { api, ApiError, openFile, qs } from "../lib/api";
import { useAuth, useErrorHandler, useToast } from "../lib/app";
import { ageOf, bytes, fmtDate, fmtDateTime, genderLabel, inr, istToday, titleCase } from "../lib/format";
import { useAction, useApi, useDebounced } from "../lib/hooks";
import { ChartSummary, Odontogram, type Dentition } from "../components/Odontogram";
import { Alert, Async, Badge, Button, Card, DataTable, DoctorSelect, Empty, Input, Loading, Modal, MoneyInput, PageHeader, Pager, PatientPicker, Select, StatusBadge, TextArea, useConfirm, usePatientParam, type Column, type PatientLite } from "../components/ui";
import { AttachmentsPanel, DentalHistoryPanel, MedicalHistoryPanel, NewChartModal } from "./Patients";
import { logPrint } from "./Print";

const pdf = (path: string, docType: string, docId: string, docLabel: string, paper = "A4") => {
  logPrint({ docType, docId, docLabel, paper });
  return openFile(path);
};

/** Banner showing which doctor can sign, and why the current user cannot. */
function SignerNote({ doctorId }: { doctorId?: string | null }) {
  const { me, isSigner } = useAuth();
  if (isSigner && (!doctorId || doctorId === me?.doctorId)) return null;
  return <Alert tone="info">{!isSigner ? "Only a dentist with a linked doctor profile can approve or sign this record." : "Only the treating doctor can approve or sign this record."}</Alert>;
}

function PatientStrip({ p }: { p: any }) {
  const nav = useNavigate();
  if (!p) return null;
  return (
    <div className="card" style={{ marginBottom: 16 }}><div className="card-body row-between">
      <div><div className="strong">{p.name}</div><div className="small muted">{p.patient_no} · {ageOf(p)} · {genderLabel(p.gender)} · {p.mobile}</div></div>
      <Button size="sm" onClick={() => nav(`/patients/${p.id}`)}>Open patient file</Button>
    </div></div>
  );
}

// ─────────── Generic clinical index ───────────
interface IndexCfg { title: string; subtitle: string; path: string; open: (x: any) => string; newPath?: string; columns: Column<any>[]; statuses?: { value: string; label: string }[]; extraFilters?: boolean }
function ClinicalIndex({ cfg }: { cfg: IndexCfg }) {
  const { can } = useAuth();
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [doctor, setDoctor] = useState("");
  const [offset, setOffset] = useState(0);
  const dq = useDebounced(q.trim(), 300);
  useEffect(() => setOffset(0), [dq, status, doctor]);
  const res = useApi<{ items: any[]; total: number }>(`${cfg.path}${qs({ q: dq, status, doctorId: doctor, limit: 30, offset })}`);
  return (
    <>
      <PageHeader title={cfg.title} subtitle={cfg.subtitle} actions={cfg.newPath && can("clinical.write") && <Button variant="primary" icon={<Plus />} onClick={() => nav(cfg.newPath!)}>New</Button>} />
      <Card flush>
        <div className="filters">
          <Input label="Patient" placeholder="Name, ID or mobile" value={q} onChange={(e) => setQ(e.target.value)} />
          {cfg.statuses && <Select label="Status" value={status} onChange={(e) => setStatus(e.target.value)} placeholder="All" options={cfg.statuses} />}
          {cfg.extraFilters !== false && <DoctorSelect value={doctor} onChange={setDoctor} allowEmpty="All doctors" />}
        </div>
        <Async q={res}>{(d) => <>
          <DataTable rows={d.items} rowKey={(x) => x.id} onRowClick={(x) => nav(cfg.open(x))} columns={cfg.columns} empty={<Empty title="No records found" />} />
          <Pager offset={offset} limit={30} total={d.total} count={d.items.length} onChange={setOffset} />
        </>}</Async>
      </Card>
    </>
  );
}
const patientCol: Column<any> = { key: "p", label: "Patient", primary: true, render: (x) => <><div className="cell-main">{x.patient_name}</div><div className="cell-sub">{x.patient_no}</div></> };
const statusCol: Column<any> = { key: "s", label: "Status", render: (x) => <StatusBadge status={x.status} /> };

export const CaseSheetsIndex = () => <ClinicalIndex cfg={{ title: "Dental case sheets", subtitle: "Structured examination records (sections A–J). Finalized sheets are locked; changes are added as addenda.", path: "/api/case-sheets", open: (x) => `/case-sheets/${x.id}`, newPath: "/case-sheets/new",
  statuses: [{ value: "draft", label: "Draft" }, { value: "final", label: "Finalized" }],
  columns: [patientCol, { key: "n", label: "Case no.", render: (x) => x.case_no }, { key: "d", label: "Date", render: (x) => fmtDate(x.sheet_date) }, { key: "doc", label: "Doctor", render: (x) => x.doctor_name }, statusCol] }} />;
export const ChartsIndex = () => <ClinicalIndex cfg={{ title: "Interactive dental charts", subtitle: "FDI odontograms. Charts must be approved by a dentist before they become part of the record.", path: "/api/dental-charts", open: (x) => `/dental-charts/${x.id}`, newPath: "/dental-charts/new", extraFilters: false,
  statuses: [{ value: "draft", label: "Draft" }, { value: "approved", label: "Approved" }],
  columns: [patientCol, { key: "t", label: "Dentition", render: (x) => titleCase(x.dentition) }, { key: "d", label: "Created", render: (x) => fmtDate(x.created_at) }, { key: "c", label: "Teeth recorded", render: (x) => Object.keys(JSON.parse(x.teeth || "{}")).length }, statusCol] }} />;
export const ConsultationsIndex = () => <ClinicalIndex cfg={{ title: "Doctor consultations", subtitle: "Consultation notes, findings and follow-up.", path: "/api/consultations", open: (x) => `/consultations/${x.id}`, newPath: "/consultations/new",
  statuses: [{ value: "open", label: "Open" }, { value: "completed", label: "Completed" }],
  columns: [patientCol, { key: "d", label: "Date", render: (x) => fmtDate(x.consult_date) }, { key: "c", label: "Complaint", render: (x) => <span className="truncate" style={{ display: "block", maxWidth: 280 }}>{x.complaint || "—"}</span> }, { key: "doc", label: "Doctor", render: (x) => x.doctor_name }, statusCol] }} />;
export const DiagnosisIndex = () => <ClinicalIndex cfg={{ title: "Diagnosis", subtitle: "Diagnoses recorded by the dentist in consultations. Diagnoses are never generated automatically.", path: "/api/consultations", open: (x) => `/consultations/${x.id}`, newPath: "/consultations/new",
  columns: [patientCol, { key: "d", label: "Date", render: (x) => fmtDate(x.consult_date) }, { key: "dx", label: "Diagnosis", render: (x) => x.diagnosis ? <span className="pre">{x.diagnosis}</span> : <span className="muted">Not recorded</span> }, { key: "doc", label: "Doctor", render: (x) => x.doctor_name }, statusCol] }} />;
export const PlansIndex = () => <ClinicalIndex cfg={{ title: "Treatment plans", subtitle: "Proposed and ongoing treatment with estimates.", path: "/api/treatment-plans", open: (x) => `/treatment-plans/${x.id}`, newPath: "/treatment-plans/new",
  statuses: ["proposed", "accepted", "in_progress", "completed", "cancelled"].map((s) => ({ value: s, label: titleCase(s) })),
  columns: [patientCol, { key: "t", label: "Plan", render: (x) => <><div>{x.title}</div><div className="cell-sub">{x.plan_no}</div></> }, { key: "e", label: "Estimate", className: "right num", render: (x) => inr(x.estimate_paise) }, { key: "doc", label: "Doctor", render: (x) => x.doctor_name }, statusCol] }} />;
export const SessionsIndex = () => <ClinicalIndex cfg={{ title: "Treatment history", subtitle: "Every treatment session performed, newest first.", path: "/api/treatment-sessions", open: (x) => `/patients/${x.patient_id}?tab=timeline`,
  columns: [patientCol, { key: "d", label: "Date", render: (x) => fmtDate(x.session_date) }, { key: "pr", label: "Procedure", render: (x) => <><div>{x.procedure_done}</div>{x.tooth && <div className="cell-sub">Tooth {x.tooth}</div>}</> }, { key: "doc", label: "Doctor", render: (x) => x.doctor_name }, { key: "s", label: "Progress", render: (x) => <StatusBadge status={x.progress} /> }] }} />;
export const PrescriptionsIndex = () => <ClinicalIndex cfg={{ title: "Prescriptions", subtitle: "Drafts must be approved by the prescribing doctor before printing.", path: "/api/prescriptions", open: (x) => `/prescriptions/${x.id}`, newPath: "/prescriptions/new",
  statuses: [{ value: "draft", label: "Draft" }, { value: "approved", label: "Approved" }, { value: "void", label: "Void" }],
  columns: [patientCol, { key: "n", label: "Rx no.", render: (x) => x.rx_no }, { key: "d", label: "Date", render: (x) => fmtDate(x.rx_date) }, { key: "m", label: "Medicines", render: (x) => JSON.parse(x.items || "[]").length }, { key: "doc", label: "Doctor", render: (x) => x.doctor_name }, statusCol] }} />;
export const ReferralsIndex = () => <ClinicalIndex cfg={{ title: "Referrals", subtitle: "Referral letters to specialists.", path: "/api/referrals", open: (x) => `/referrals/${x.id}`, newPath: "/referrals/new",
  statuses: [{ value: "draft", label: "Draft" }, { value: "signed", label: "Signed" }],
  columns: [patientCol, { key: "n", label: "Ref no.", render: (x) => x.ref_no }, { key: "sp", label: "Referred to", render: (x) => <><div>{x.specialist_name}</div><div className="cell-sub">{x.specialty}</div></> }, { key: "d", label: "Date", render: (x) => fmtDate(x.ref_date) }, statusCol] }} />;

// ─────────── History pages (patient picker + panel) ───────────
export function HistoryPage({ kind }: { kind: "medical" | "dental" }) {
  const [sp, setSp] = useSearchParams();
  const [p, setP] = usePatientParam(sp.get("patient"));
  return (
    <>
      <PageHeader title={kind === "medical" ? "Medical history" : "Dental history"} subtitle="Histories are versioned: each update is kept with the date and the person who recorded it." />
      <div className="stack" style={{ maxWidth: 900 }}>
        <Card><PatientPicker value={p} onChange={(x) => { setP(x); setSp(x ? { patient: x.id } : {}); }} /></Card>
        {p ? (kind === "medical" ? <MedicalHistoryPanel key={p.id} patientId={p.id} /> : <DentalHistoryPanel key={p.id} patientId={p.id} />) : <Empty title="Choose a patient" icon={<Search />} />}
      </div>
    </>
  );
}

export function AttachmentsIndexPage() {
  const nav = useNavigate();
  const onErr = useErrorHandler();
  const [sp, setSp] = useSearchParams();
  const [p, setP] = usePatientParam(sp.get("patient"));
  const [kind, setKind] = useState("");
  const [q, setQ] = useState("");
  const [offset, setOffset] = useState(0);
  const dq = useDebounced(q, 300);
  const res = useApi<{ items: any[] }>(p ? null : `/api/attachments${qs({ kind, q: dq, limit: 40, offset })}`);
  return (
    <>
      <PageHeader title="X-rays & attachments" subtitle="Radiographs, clinical photographs, consent forms and reports. Originals are never deleted." />
      <div className="stack">
        <Card><PatientPicker label="Upload for patient" value={p} onChange={(x) => { setP(x); setSp(x ? { patient: x.id } : {}); }} /></Card>
        {p ? <AttachmentsPanel key={p.id} patientId={p.id} /> : (
          <Card flush>
            <div className="filters">
              <Select label="Type" value={kind} onChange={(e) => { setKind(e.target.value); setOffset(0); }} placeholder="All types" options={ATTACHMENT_KINDS.map((k) => ({ value: k, label: ATTACHMENT_KIND_LABELS[k] }))} />
              <Input label="Search" placeholder="Patient or title" value={q} onChange={(e) => { setQ(e.target.value); setOffset(0); }} />
            </div>
            <Async q={res}>{(d) => <>
              <DataTable rows={d.items} rowKey={(a) => a.id} empty={<Empty title="No documents" />} columns={[
                { key: "t", label: "Document", primary: true, render: (a) => <><div className="cell-main">{a.title}</div><div className="cell-sub">{ATTACHMENT_KIND_LABELS[a.kind as keyof typeof ATTACHMENT_KIND_LABELS]} · {bytes(a.size_bytes)}</div></> },
                { key: "p", label: "Patient", render: (a) => <><div>{a.patient_name}</div><div className="cell-sub">{a.patient_no}</div></> },
                { key: "d", label: "Uploaded", render: (a) => fmtDate(a.created_at) },
                { key: "x", label: "", render: (a) => <div className="row"><Button size="xs" onClick={() => openFile(`/api/attachments/${a.id}/file?inline=1`).catch(onErr)}>View</Button><Button size="xs" variant="ghost" onClick={() => nav(`/patients/${a.patient_id}?tab=documents`)}>Patient</Button></div> },
              ]} />
              <Pager offset={offset} limit={40} count={d.items.length} onChange={setOffset} />
            </>}</Async>
          </Card>
        )}
      </div>
    </>
  );
}

// ─────────── "New record" starter: pick patient (and doctor) then create ───────────
function NewRecordStarter({ title, onCreate, needsDoctor = true, children }: { title: string; onCreate: (p: PatientLite, doctorId: string) => Promise<void>; needsDoctor?: boolean; children?: ReactNode }) {
  const [sp] = useSearchParams();
  const { me } = useAuth();
  const [p, setP] = usePatientParam(sp.get("patient"));
  const [doctor, setDoctor] = useState(me?.doctorId ?? "");
  const [go, busy] = useAction(async () => { if (p) await onCreate(p, doctor); });
  return (
    <div style={{ maxWidth: 640 }}>
      <PageHeader title={title} />
      <Card>
        <div className="stack">
          <PatientPicker value={p} onChange={setP} required autoFocus />
          {needsDoctor && <DoctorSelect value={doctor} onChange={setDoctor} required label="Treating doctor" />}
          {children}
          <div className="form-actions"><Button variant="primary" busy={busy} disabled={!p || (needsDoctor && !doctor)} onClick={go}>Continue</Button></div>
        </div>
      </Card>
    </div>
  );
}

export function NewCaseSheetPage() {
  const nav = useNavigate();
  const onErr = useErrorHandler();
  return <NewRecordStarter title="New dental case sheet" onCreate={async (p, doctorId) => {
    try { const r = await api.post<{ id: string }>("/api/case-sheets", { patientId: p.id, doctorId }); nav(`/case-sheets/${r.id}`, { replace: true }); } catch (e) { onErr(e); }
  }}><p className="small muted">The latest recorded medical and dental history is copied into the new sheet; you can review and update it there.</p></NewRecordStarter>;
}

export function NewChartPage() {
  const [sp] = useSearchParams();
  const [p, setP] = usePatientParam(sp.get("patient"));
  const [open, setOpen] = useState(false);
  return (
    <div style={{ maxWidth: 640 }}>
      <PageHeader title="New dental chart" />
      <Card><div className="stack"><PatientPicker value={p} onChange={setP} autoFocus /><div className="form-actions"><Button variant="primary" disabled={!p} onClick={() => setOpen(true)}>Continue</Button></div></div></Card>
      {p && <NewChartModal open={open} onClose={() => setOpen(false)} patientId={p.id} />}
    </div>
  );
}

// ─────────── Case sheet editor ───────────
function useUnsavedGuard(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <Card title={title}>{children}</Card>;
}

export function CaseSheetPage() {
  const { id = "" } = useParams();
  const { can, isSigner } = useAuth();
  const toast = useToast();
  const onErr = useErrorHandler();
  const confirm = useConfirm();
  const nav = useNavigate();
  const q = useApi<{ caseSheet: any; patient: any; addenda: any[]; chart: any }>(`/api/case-sheets/${id}`);
  const [data, setData] = useState<CaseSheetData>(emptyCaseSheet());
  const [doctorId, setDoctorId] = useState("");
  const [sheetDate, setSheetDate] = useState(istToday());
  const [revision, setRevision] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [chartModal, setChartModal] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  useUnsavedGuard(dirty);
  useEffect(() => {
    if (!q.data) return;
    const cs = q.data.caseSheet;
    setData({ ...emptyCaseSheet(), ...cs.data }); setDoctorId(cs.doctor_id); setSheetDate(cs.sheet_date); setRevision(cs.revision); setDirty(false);
  }, [q.data]);
  const final = q.data?.caseSheet.status === "final";
  const editable = !final && can("clinical.write");
  const upd = <K extends keyof CaseSheetData>(k: K, v: CaseSheetData[K]) => { setData((d) => ({ ...d, [k]: v })); setDirty(true); };
  const sub = <K extends "complaint" | "medical" | "dental" | "exam" | "followUp">(k: K, f: keyof CaseSheetData[K]) => (e: { target: { value: string } }) => upd(k, { ...data[k], [f]: e.target.value } as CaseSheetData[K]);
  const [save, saving] = useAction(useCallback(async () => {
    try { const r = await api.put<{ revision: number }>(`/api/case-sheets/${id}`, { data, doctorId, revision, sheetDate }); setRevision(r.revision); setDirty(false); toast("Draft saved", "success"); return true; }
    catch (e) { onErr(e); return false; }
  }, [id, data, doctorId, revision, sheetDate, toast, onErr]));
  const [finalize, finalizing] = useAction(async () => {
    if (dirty && !(await save())) return;
    const ok = await confirm({ title: "Finalize case sheet?", body: <>After finalizing, this case sheet is locked and signed in your name. Later changes can only be added as dated addenda or corrections.</>, confirmLabel: "Finalize and sign" });
    if (!ok) return;
    try { await api.post(`/api/case-sheets/${id}/finalize`, { revision: dirty ? revision + 1 : revision, confirm: true }); toast("Case sheet finalized", "success"); q.reload(); } catch (e) { onErr(e); q.reload(); }
  });
  const discard = async () => {
    if (!(await confirm({ title: "Discard this draft?", body: "Use this only for a sheet opened by mistake. This is recorded in the audit log.", danger: true, confirmLabel: "Discard draft" }))) return;
    try { await api.del(`/api/case-sheets/${id}`); toast("Draft discarded", "success"); nav("/case-sheets"); } catch (e) { onErr(e); }
  };
  if (q.loading && !q.data) return <Loading />;
  if (!q.data) return <Async q={q}>{() => null}</Async>;
  const { caseSheet: cs, patient: p, addenda, chart } = q.data;
  const T = (label: string, value: string, on: (e: { target: { value: string } }) => void, rows = 2, full = false) =>
    editable ? <TextArea wrapClass={full ? "full" : ""} label={label} rows={rows} value={value} onChange={on} maxLength={5000} /> : <div className={full ? "full" : ""}><div className="small muted">{label}</div><div className="pre">{value || "—"}</div></div>;
  return (
    <>
      <PageHeader eyebrow={cs.case_no} title="Dental case sheet" subtitle={final ? <>Finalized {fmtDateTime(cs.finalized_at)} by {cs.finalized_by_name} <Lock size={13} style={{ verticalAlign: -2 }} /></> : `Draft · last saved ${fmtDateTime(cs.updated_at)}`}
        actions={<>
          <StatusBadge status={cs.status} />
          <Button icon={<Printer />} onClick={() => pdf(`/api/documents/case-sheet/${id}.pdf`, "case_sheet", id, cs.case_no).catch(onErr)}>PDF / Print</Button>
        </>} />
      <PatientStrip p={p} />
      <div className="stack">
        <Section title="A. Patient & visit">
          <div className="form-grid three">
            <div><div className="small muted">Patient</div><div className="strong">{p.name}</div><div className="small">{p.patient_no} · {ageOf(p)} · {genderLabel(p.gender)}</div></div>
            {editable ? <DoctorSelect value={doctorId} onChange={(v) => { setDoctorId(v); setDirty(true); }} label="Doctor" /> : <div><div className="small muted">Doctor</div><div>{cs.doctor_name}</div></div>}
            {editable ? <Input label="Date" type="date" value={sheetDate} max={istToday()} onChange={(e) => { setSheetDate(e.target.value); setDirty(true); }} /> : <div><div className="small muted">Date</div><div>{fmtDate(cs.sheet_date)}</div></div>}
          </div>
        </Section>
        <Section title={CASE_SECTION_LABELS.complaint}>
          <div className="form-grid">
            {T("Chief complaint *", data.complaint.main, sub("complaint", "main"), 2, true)}
            {T("Location", data.complaint.location, sub("complaint", "location"), 1)}
            {T("Duration", data.complaint.duration, sub("complaint", "duration"), 1)}
            {T("Symptoms", data.complaint.symptoms, sub("complaint", "symptoms"))}
            {T("In the patient's words", data.complaint.patientReport, sub("complaint", "patientReport"))}
          </div>
        </Section>
        <Section title={CASE_SECTION_LABELS.medical}>
          {data.medical.allergies && <Alert tone="danger" title="Allergies">{data.medical.allergies}</Alert>}
          <div className="form-grid" style={{ marginTop: data.medical.allergies ? 12 : 0 }}>
            {T("Medical conditions", data.medical.conditions, sub("medical", "conditions"))}
            {T("Allergies", data.medical.allergies, sub("medical", "allergies"))}
            {T("Current medications", data.medical.medications, sub("medical", "medications"))}
            {T("Past surgeries", data.medical.surgeries, sub("medical", "surgeries"))}
            {T("Other relevant history", data.medical.relevant, sub("medical", "relevant"), 2, true)}
          </div>
        </Section>
        <Section title={CASE_SECTION_LABELS.dental}>
          <div className="form-grid">
            {T("Previous procedures", data.dental.procedures, sub("dental", "procedures"))}
            {T("Extractions", data.dental.extractions, sub("dental", "extractions"))}
            {T("Root canal treatments", data.dental.rootCanals, sub("dental", "rootCanals"))}
            {T("Braces, dentures, implants", data.dental.appliances, sub("dental", "appliances"))}
          </div>
        </Section>
        <Section title={CASE_SECTION_LABELS.exam}>
          <div className="form-grid">
            {T("Extra-oral examination", data.exam.extraoral, sub("exam", "extraoral"))}
            {T("Intra-oral examination", data.exam.intraoral, sub("exam", "intraoral"))}
            {T("Gingiva / periodontium", data.exam.gums, sub("exam", "gums"))}
            {T("Teeth", data.exam.teeth, sub("exam", "teeth"))}
            {T("Other observations", data.exam.observations, sub("exam", "observations"), 2, true)}
          </div>
        </Section>
        <Card title={CASE_SECTION_LABELS.chart} actions={chart ? <Button size="sm" icon={<Smile />} onClick={() => nav(`/dental-charts/${chart.id}`)}>{chart.status === "approved" ? "View chart" : "Edit chart"}</Button> : editable && <Button size="sm" icon={<Smile />} onClick={() => setChartModal(true)}>Add dental chart</Button>}>
          {chart ? <div className="stack-sm"><div className="row"><StatusBadge status={chart.status} /><span className="small muted">{titleCase(chart.dentition)} dentition</span></div><Odontogram teeth={chart.teeth} dentition={chart.dentition} /></div> : <p className="small muted">No chart attached. A chart is optional; if one is added it must be approved before this sheet can be finalized.</p>}
        </Card>
        <Section title={CASE_SECTION_LABELS.diagnosis}><div className="form-grid">{T("Diagnosis *", data.diagnosis, (e) => upd("diagnosis", e.target.value), 3, true)}</div>{editable && <p className="small muted" style={{ marginTop: 6 }}>Recorded by the dentist. The system never suggests or generates a diagnosis.</p>}</Section>
        <Section title={CASE_SECTION_LABELS.treatmentPlan}><div className="form-grid">{T("Treatment plan", data.treatmentPlan, (e) => upd("treatmentPlan", e.target.value), 3, true)}</div></Section>
        <Section title={CASE_SECTION_LABELS.doctorNotes}><div className="form-grid">{T("Doctor notes", data.doctorNotes, (e) => upd("doctorNotes", e.target.value), 3, true)}</div></Section>
        <Section title={CASE_SECTION_LABELS.followUp}>
          <div className="form-grid">
            {editable ? <Input label="Follow-up date" type="date" min={istToday()} value={data.followUp.date} onChange={sub("followUp", "date")} /> : <div><div className="small muted">Follow-up date</div><div>{data.followUp.date ? fmtDate(data.followUp.date) : "—"}</div></div>}
            {T("Instructions", data.followUp.instructions, sub("followUp", "instructions"))}
          </div>
        </Section>
        {final && (
          <Card title="Addenda & corrections" actions={can("clinical.write") && <Button size="sm" icon={<FilePlus />} onClick={() => setAddOpen(true)}>Add</Button>}>
            {addenda.length ? <div className="stack-sm">{addenda.map((a) => (
              <div className="addendum" key={a.id}>
                <div className="row-between"><b>{a.kind === "correction" ? "Correction" : "Addendum"}{a.section ? ` · ${a.section}` : ""}</b><span className="small muted">{fmtDateTime(a.created_at)} · {a.created_by_name}</span></div>
                <div className="pre" style={{ marginTop: 4 }}>{a.text}</div>
                {a.reason && <div className="small muted" style={{ marginTop: 4 }}>Reason: {a.reason}</div>}
              </div>))}</div> : <p className="small muted">No addenda. The original finalized content above is never changed.</p>}
          </Card>
        )}
        {!final && can("clinical.approve") && <SignerNote doctorId={doctorId} />}
      </div>
      {editable && (
        <div className="sticky-actions">
          {dirty && <span className="small muted" style={{ marginRight: "auto", alignSelf: "center" }}>Unsaved changes</span>}
          {!chart && <Button variant="ghost" icon={<Trash2 />} onClick={discard}>Discard draft</Button>}
          <Button icon={<Save />} busy={saving} onClick={save} disabled={!dirty}>Save draft</Button>
          {can("clinical.approve") && <Button variant="primary" icon={<CheckCircle2 />} busy={finalizing} disabled={!isSigner} onClick={finalize}>Finalize & sign</Button>}
        </div>
      )}
      <NewChartModal open={chartModal} onClose={() => setChartModal(false)} patientId={p.id} caseSheetId={id} />
      <AddendumModal open={addOpen} onClose={() => setAddOpen(false)} caseSheetId={id} onSaved={q.reload} />
    </>
  );
}

function AddendumModal({ open, onClose, caseSheetId, onSaved }: { open: boolean; onClose: () => void; caseSheetId: string; onSaved: () => void }) {
  const { isSigner } = useAuth();
  const toast = useToast();
  const onErr = useErrorHandler();
  const [f, setF] = useState({ kind: "addendum", section: "", text: "", reason: "" });
  useEffect(() => { if (open) setF({ kind: "addendum", section: "", text: "", reason: "" }); }, [open]);
  const [save, busy] = useAction(async () => {
    try { await api.post(`/api/case-sheets/${caseSheetId}/addenda`, f); toast("Added to the case sheet", "success"); onSaved(); onClose(); } catch (e) { onErr(e); }
  });
  return (
    <Modal open={open} onClose={onClose} title="Add to finalized case sheet" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} disabled={f.text.trim().length < 3 || (f.kind === "correction" && f.reason.trim().length < 3)} onClick={save}>Save</Button></>}>
      <div className="stack">
        <Select label="Type" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })} options={[{ value: "addendum", label: "Addendum (additional information)" }, ...(isSigner ? [{ value: "correction", label: "Correction (dentist only, reason required)" }] : [])]} />
        <Select label="Section" value={f.section} onChange={(e) => setF({ ...f, section: e.target.value })} placeholder="General" options={Object.values(CASE_SECTION_LABELS).map((s) => ({ value: s, label: s }))} />
        <TextArea data-enter="newline" label="Text" rows={4} value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} maxLength={5000} autoFocus />
        {f.kind === "correction" && <TextArea label="Reason for correction" rows={2} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} maxLength={500} />}
      </div>
    </Modal>
  );
}

// ─────────── Dental chart page ───────────
export function ChartPage() {
  const { id = "" } = useParams();
  const { can, isSigner } = useAuth();
  const toast = useToast();
  const onErr = useErrorHandler();
  const confirm = useConfirm();
  const nav = useNavigate();
  const q = useApi<{ chart: any; patient: any }>(`/api/dental-charts/${id}`);
  const [teeth, setTeeth] = useState<ChartTeeth>({});
  const [dentition, setDentition] = useState<Dentition>("permanent");
  const [updatedAt, setUpdatedAt] = useState("");
  const [dirty, setDirty] = useState(false);
  useUnsavedGuard(dirty);
  useEffect(() => { if (q.data) { setTeeth(q.data.chart.teeth); setDentition(q.data.chart.dentition); setUpdatedAt(q.data.chart.updated_at); setDirty(false); } }, [q.data]);
  const approved = q.data?.chart.status === "approved";
  const editable = !approved && can("clinical.write");
  const [save, saving] = useAction(async () => {
    try { const r = await api.put<{ updatedAt: string }>(`/api/dental-charts/${id}`, { teeth, dentition, updatedAt }); setUpdatedAt(r.updatedAt); setDirty(false); toast("Chart saved", "success"); return r.updatedAt; }
    catch (e) { onErr(e); return null; }
  });
  const [approve, approving] = useAction(async () => {
    let at: string | null | undefined = updatedAt;
    if (dirty) at = await save();
    if (!at) return;
    if (!(await confirm({ title: "Approve dental chart?", body: "You confirm you have examined the patient and this chart is accurate. Approved charts are locked; later changes need a new chart.", confirmLabel: "Approve chart" }))) return;
    try { await api.post(`/api/dental-charts/${id}/approve`, { updatedAt: at, confirm: true }); toast("Chart approved", "success"); q.reload(); } catch (e) { onErr(e); q.reload(); }
  });
  return (
    <Async q={q}>{({ chart, patient }) => (
      <>
        <PageHeader title="Interactive dental chart" subtitle={approved ? `Approved ${fmtDateTime(chart.approved_at)} by ${chart.approved_by_name}` : "Draft — requires a dentist's approval"}
          actions={<><StatusBadge status={chart.status} />{chart.case_sheet_id && <Button onClick={() => nav(`/case-sheets/${chart.case_sheet_id}`)}>Open case sheet</Button>}</>} />
        <PatientStrip p={patient} />
        <div className="stack">
          <Card title="Odontogram (FDI)" actions={editable && <Select aria-label="Dentition" value={dentition} onChange={(e) => { setDentition(e.target.value as Dentition); setDirty(true); }} options={[{ value: "permanent", label: "Permanent" }, { value: "primary", label: "Primary" }, { value: "mixed", label: "Mixed" }]} />}>
            <Odontogram teeth={teeth} dentition={dentition} onChange={editable ? (t) => { setTeeth(t); setDirty(true); } : undefined} />
          </Card>
          <Card title="Summary"><ChartSummary teeth={teeth} /></Card>
          {!approved && can("clinical.approve") && <SignerNote />}
        </div>
        {editable && (
          <div className="sticky-actions">
            {dirty && <span className="small muted" style={{ marginRight: "auto", alignSelf: "center" }}>Unsaved changes</span>}
            <Button icon={<Save />} busy={saving} disabled={!dirty} onClick={save}>Save chart</Button>
            {can("clinical.approve") && <Button variant="primary" icon={<CheckCircle2 />} busy={approving} disabled={!isSigner} onClick={approve}>Approve chart</Button>}
          </div>
        )}
      </>
    )}</Async>
  );
}

// ─────────── Consultation ───────────
export function ConsultationPage() {
  const { id } = useParams();
  const isNew = !id || id === "new";
  const [sp] = useSearchParams();
  const { me, can, isSigner } = useAuth();
  const toast = useToast();
  const onErr = useErrorHandler();
  const confirm = useConfirm();
  const nav = useNavigate();
  const q = useApi<{ consultation: any; patient: any }>(isNew ? null : `/api/consultations/${id}`);
  const [p, setP] = usePatientParam(isNew ? sp.get("patient") : null);
  const [f, setF] = useState({ doctorId: me?.doctorId ?? "", consultDate: istToday(), complaint: "", findings: "", diagnosis: "", recommendations: "", notes: "", followUpDate: "" });
  useEffect(() => { const x = q.data?.consultation; if (x) setF({ doctorId: x.doctor_id, consultDate: x.consult_date, complaint: x.complaint, findings: x.findings, diagnosis: x.diagnosis, recommendations: x.recommendations, notes: x.notes, followUpDate: x.follow_up_date ?? "" }); }, [q.data]);
  const done = q.data?.consultation.status === "completed";
  const editable = !done && can("clinical.write");
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const [save, busy] = useAction(async (complete = false) => {
    try {
      if (isNew) { if (!p) return; const r = await api.post<{ id: string }>("/api/consultations", { ...f, patientId: p.id, followUpDate: f.followUpDate || null }); toast("Consultation saved", "success"); nav(`/consultations/${r.id}`, { replace: true }); return; }
      if (complete && !(await confirm({ title: "Complete consultation?", body: "Completed consultations are locked and recorded in your name.", confirmLabel: "Complete" }))) return;
      await api.put(`/api/consultations/${id}`, { ...f, followUpDate: f.followUpDate || null, complete });
      toast(complete ? "Consultation completed" : "Saved", "success"); q.reload();
    } catch (e) { onErr(e); }
  });
  if (!isNew && !q.data) return <Async q={q}>{() => null}</Async>;
  const patient = isNew ? p : q.data!.patient;
  const T = (label: string, k: keyof typeof f, rows = 3) => editable ? <TextArea label={label} rows={rows} value={f[k]} onChange={set(k)} maxLength={4000} /> : <div><div className="small muted">{label}</div><div className="pre">{f[k] || "—"}</div></div>;
  return (
    <div style={{ maxWidth: 980 }}>
      <PageHeader title={isNew ? "New consultation" : "Consultation"} subtitle={done ? `Completed · ${q.data!.consultation.doctor_name}` : undefined} actions={!isNew && <StatusBadge status={q.data!.consultation.status} />} />
      {isNew ? <Card><PatientPicker value={p} onChange={setP} required /></Card> : <PatientStrip p={patient} />}
      <Card>
        <div className="form-grid">
          {editable ? <DoctorSelect value={f.doctorId} onChange={(v) => setF({ ...f, doctorId: v })} required /> : <div><div className="small muted">Doctor</div><div>{q.data?.consultation.doctor_name}</div></div>}
          {editable ? <Input label="Date" type="date" value={f.consultDate} max={istToday()} onChange={set("consultDate")} /> : <div><div className="small muted">Date</div><div>{fmtDate(f.consultDate)}</div></div>}
          {T("Presenting complaint", "complaint", 2)}
          {T("Clinical findings", "findings")}
          {T("Diagnosis (entered by the dentist)", "diagnosis")}
          {T("Recommendations", "recommendations")}
          {T("Notes", "notes", 2)}
          {editable ? <Input label="Follow-up date" type="date" min={istToday()} value={f.followUpDate} onChange={set("followUpDate")} /> : <div><div className="small muted">Follow-up</div><div>{f.followUpDate ? fmtDate(f.followUpDate) : "—"}</div></div>}
        </div>
      </Card>
      {!isNew && !done && can("clinical.approve") && <div style={{ marginTop: 12 }}><SignerNote /></div>}
      {editable && (
        <div className="sticky-actions">
          <Button variant={isNew ? "primary" : "secondary"} icon={<Save />} busy={busy} disabled={isNew && (!p || !f.doctorId)} onClick={() => save(false)}>Save</Button>
          {!isNew && can("clinical.approve") && <Button variant="primary" icon={<CheckCircle2 />} busy={busy} disabled={!isSigner} onClick={() => save(true)}>Complete</Button>}
        </div>
      )}
    </div>
  );
}

// ─────────── Treatment plan ───────────
interface PlanItem { catalogueId: string | null; tooth: string; description: string; estPricePaise: number; sessionsPlanned: number }
function CataloguePicker({ onPick }: { onPick: (c: any) => void }) {
  const cat = useApi<{ items: any[] }>("/api/catalogue?active=1");
  return <Select aria-label="Add from catalogue" value="" onChange={(e) => { const c = cat.data?.items.find((x) => x.id === e.target.value); if (c) onPick(c); }} placeholder="Add from treatment catalogue…" options={(cat.data?.items ?? []).map((c) => ({ value: c.id, label: `${c.category} · ${c.name} — ${inr(c.price_paise)}` }))} />;
}

export function TreatmentPlanPage() {
  const { id } = useParams();
  const isNew = !id || id === "new";
  const [sp] = useSearchParams();
  const { me, can } = useAuth();
  const toast = useToast();
  const onErr = useErrorHandler();
  const nav = useNavigate();
  const q = useApi<{ plan: any; items: any[]; sessions: any[]; patient: any }>(isNew ? null : `/api/treatment-plans/${id}`);
  const [p, setP] = usePatientParam(isNew ? sp.get("patient") : null);
  const [f, setF] = useState({ doctorId: me?.doctorId ?? "", title: "", notes: "" });
  const [items, setItems] = useState<PlanItem[]>([]);
  const [addItem, setAddItem] = useState(false);
  const [session, setSession] = useState<any | null>(null);
  const addFromCat = (c: any) => setItems((x) => [...x, { catalogueId: c.id, tooth: "", description: c.name, estPricePaise: c.price_paise, sessionsPlanned: 1 }]);
  const [create, creating] = useAction(async () => {
    if (!p) return;
    try { const r = await api.post<{ id: string }>("/api/treatment-plans", { ...f, patientId: p.id, items }); toast("Treatment plan created", "success"); nav(`/treatment-plans/${r.id}`, { replace: true }); } catch (e) { onErr(e); }
  });
  const [setStatus] = useAction(async (status: string) => {
    try { await api.post(`/api/treatment-plans/${id}/status`, { status, note: "" }); toast(`Plan ${titleCase(status).toLowerCase()}`, "success"); q.reload(); } catch (e) { onErr(e); }
  });
  const [itemStatus] = useAction(async (itemId: string, status: string) => {
    try { await api.post(`/api/treatment-plan-items/${itemId}/status`, { status }); q.reload(); } catch (e) { onErr(e); }
  });
  if (isNew) {
    const total = items.reduce((a, i) => a + i.estPricePaise, 0);
    return (
      <div style={{ maxWidth: 980 }}>
        <PageHeader title="New treatment plan" />
        <div className="stack">
          <Card><div className="form-grid"><div className="full"><PatientPicker value={p} onChange={setP} required /></div><DoctorSelect value={f.doctorId} onChange={(v) => setF({ ...f, doctorId: v })} required /><Input label="Plan title" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} maxLength={200} placeholder="e.g. Full mouth rehabilitation" /></div></Card>
          <Card title="Procedures" actions={<div style={{ minWidth: 260 }}><CataloguePicker onPick={addFromCat} /></div>}>
            {items.length ? <div className="stack-sm">{items.map((it, i) => (
              <div key={i} className="form-grid three" style={{ alignItems: "end", borderBottom: "1px solid var(--grey-soft)", paddingBottom: 10 }}>
                <Input label="Procedure" value={it.description} onChange={(e) => setItems(items.map((x, j) => j === i ? { ...x, description: e.target.value } : x))} maxLength={300} />
                <Input label="Tooth / area" value={it.tooth} onChange={(e) => setItems(items.map((x, j) => j === i ? { ...x, tooth: e.target.value } : x))} maxLength={40} placeholder="e.g. 36" />
                <div className="row" style={{ alignItems: "flex-end", flexWrap: "nowrap" }}>
                  <MoneyInput label="Estimate" valuePaise={it.estPricePaise} onChange={(v) => setItems(items.map((x, j) => j === i ? { ...x, estPricePaise: v } : x))} />
                  <Input label="Sessions" inputMode="numeric" style={{ width: 70 }} value={String(it.sessionsPlanned)} onChange={(e) => setItems(items.map((x, j) => j === i ? { ...x, sessionsPlanned: Math.max(1, Math.min(50, Number(e.target.value.replace(/\D/g, "")) || 1)) } : x))} />
                  <Button variant="ghost" icon={<Trash2 />} aria-label="Remove" onClick={() => setItems(items.filter((_, j) => j !== i))} />
                </div>
              </div>))}
              <div className="row-between"><Button size="sm" icon={<Plus />} onClick={() => setItems([...items, { catalogueId: null, tooth: "", description: "", estPricePaise: 0, sessionsPlanned: 1 }])}>Custom procedure</Button><b>Estimated total {inr(total)}</b></div>
            </div> : <Empty title="No procedures yet"><Button size="sm" icon={<Plus />} onClick={() => setItems([{ catalogueId: null, tooth: "", description: "", estPricePaise: 0, sessionsPlanned: 1 }])}>Custom procedure</Button></Empty>}
          </Card>
          <Card><TextArea label="Notes for the patient" rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} maxLength={2000} /></Card>
        </div>
        <div className="sticky-actions"><Button onClick={() => nav(-1)}>Cancel</Button><Button variant="primary" busy={creating} disabled={!p || !f.doctorId || f.title.trim().length < 2 || !items.length || items.some((i) => i.description.trim().length < 2)} onClick={create}>Create plan</Button></div>
      </div>
    );
  }
  return (
    <Async q={q}>{({ plan, items: its, sessions, patient }) => {
      const closed = ["completed", "cancelled"].includes(plan.status);
      const est = its.filter((i: any) => i.status !== "cancelled").reduce((a: number, i: any) => a + i.est_price_paise, 0);
      return (
        <>
          <PageHeader eyebrow={plan.plan_no} title={plan.title} subtitle={`${plan.doctor_name} · created ${fmtDate(plan.created_at)}`}
            actions={<>
              <StatusBadge status={plan.status} />
              <Button icon={<Printer />} onClick={() => pdf(`/api/documents/estimate/${plan.id}.pdf`, "estimate", plan.id, plan.plan_no).catch(onErr)}>Estimate PDF</Button>
              {can("clinical.write") && !closed && <>
                {plan.status === "proposed" && <Button onClick={() => setStatus("accepted")}>Patient accepted</Button>}
                <Button onClick={() => setStatus("completed")}>Mark completed</Button>
                <Button variant="ghost" onClick={() => setStatus("cancelled")}>Cancel plan</Button>
              </>}
              {can("billing.write") && <Button variant="primary" onClick={() => nav(`/billing?patient=${patient.id}`)}>Bill</Button>}
            </>} />
          <PatientStrip p={patient} />
          <div className="stack">
            <Card title="Procedures" flush actions={can("clinical.write") && !closed && <Button size="sm" icon={<Plus />} onClick={() => setAddItem(true)}>Add procedure</Button>}>
              <DataTable rows={its} rowKey={(i: any) => i.id} columns={[
                { key: "d", label: "Procedure", primary: true, render: (i: any) => <><div className="cell-main">{i.description}</div>{i.tooth && <div className="cell-sub">Tooth {i.tooth}</div>}</> },
                { key: "s", label: "Sessions", render: (i: any) => `${i.sessions_done} / ${i.sessions_planned}` },
                { key: "e", label: "Estimate", className: "right num", render: (i: any) => inr(i.est_price_paise) },
                { key: "st", label: "Status", render: (i: any) => <StatusBadge status={i.status} /> },
                { key: "a", label: "", render: (i: any) => can("clinical.write") && !closed && !["completed", "cancelled"].includes(i.status) ? <div className="row"><Button size="xs" variant="primary" onClick={() => setSession(i)}>Record session</Button><Button size="xs" variant="ghost" onClick={() => itemStatus(i.id, "cancelled")}>Cancel</Button></div> : null },
              ]} />
              <div className="card-foot row-between"><span className="small muted">Estimate excludes cancelled items</span><b>{inr(est)}</b></div>
            </Card>
            <Card title="Sessions performed" flush>
              {sessions.length ? <ul className="list">{sessions.map((s: any) => <li key={s.id}><span className="time-pill">{fmtDate(s.session_date, { day: "2-digit", month: "short" })}</span><div className="grow"><div className="strong">{s.procedure_done}{s.tooth ? ` · ${s.tooth}` : ""}</div><div className="small muted pre">{s.doctor_name}{s.notes ? ` — ${s.notes}` : ""}</div></div><StatusBadge status={s.progress} /></li>)}</ul> : <Empty title="No sessions recorded yet" />}
            </Card>
            {plan.notes && <Card title="Notes"><div className="pre">{plan.notes}</div></Card>}
          </div>
          <AddPlanItemModal open={addItem} onClose={() => setAddItem(false)} planId={plan.id} onSaved={q.reload} />
          <SessionModal item={session} patientId={patient.id} doctorId={plan.doctor_id} onClose={() => setSession(null)} onSaved={q.reload} />
        </>
      );
    }}</Async>
  );
}

function AddPlanItemModal({ open, onClose, planId, onSaved }: { open: boolean; onClose: () => void; planId: string; onSaved: () => void }) {
  const onErr = useErrorHandler();
  const [it, setIt] = useState<PlanItem>({ catalogueId: null, tooth: "", description: "", estPricePaise: 0, sessionsPlanned: 1 });
  useEffect(() => { if (open) setIt({ catalogueId: null, tooth: "", description: "", estPricePaise: 0, sessionsPlanned: 1 }); }, [open]);
  const [save, busy] = useAction(async () => { try { await api.post(`/api/treatment-plans/${planId}/items`, it); onSaved(); onClose(); } catch (e) { onErr(e); } });
  return (
    <Modal open={open} onClose={onClose} title="Add procedure" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} disabled={it.description.trim().length < 2} onClick={save}>Add</Button></>}>
      <div className="stack">
        <CataloguePicker onPick={(c) => setIt({ ...it, catalogueId: c.id, description: c.name, estPricePaise: c.price_paise })} />
        <Input label="Procedure" value={it.description} onChange={(e) => setIt({ ...it, description: e.target.value })} maxLength={300} />
        <div className="form-grid"><Input label="Tooth / area" value={it.tooth} onChange={(e) => setIt({ ...it, tooth: e.target.value })} maxLength={40} /><MoneyInput label="Estimate" valuePaise={it.estPricePaise} onChange={(v) => setIt({ ...it, estPricePaise: v })} /></div>
      </div>
    </Modal>
  );
}

function SessionModal({ item, patientId, doctorId, onClose, onSaved }: { item: any | null; patientId: string; doctorId: string; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const onErr = useErrorHandler();
  const [f, setF] = useState({ doctorId, sessionDate: istToday(), procedureDone: "", tooth: "", notes: "", progress: "in_progress" });
  useEffect(() => { if (item) setF({ doctorId, sessionDate: istToday(), procedureDone: item.description, tooth: item.tooth, notes: "", progress: item.sessions_done + 1 >= item.sessions_planned ? "completed" : "in_progress" }); }, [item, doctorId]);
  const [save, busy] = useAction(async () => {
    try { await api.post("/api/treatment-sessions", { ...f, patientId, planItemId: item.id }); toast("Session recorded", "success"); onSaved(); onClose(); } catch (e) { onErr(e); }
  });
  return (
    <Modal open={!!item} onClose={onClose} title="Record treatment session" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} disabled={f.procedureDone.trim().length < 2} onClick={save}>Save session</Button></>}>
      <div className="stack">
        <div className="form-grid"><DoctorSelect value={f.doctorId} onChange={(v) => setF({ ...f, doctorId: v })} /><Input label="Date" type="date" max={istToday()} value={f.sessionDate} onChange={(e) => setF({ ...f, sessionDate: e.target.value })} /></div>
        <Input label="Procedure performed" value={f.procedureDone} onChange={(e) => setF({ ...f, procedureDone: e.target.value })} maxLength={300} />
        <Input label="Tooth / area" value={f.tooth} onChange={(e) => setF({ ...f, tooth: e.target.value })} maxLength={40} />
        <TextArea label="Clinical notes" rows={3} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} maxLength={4000} />
        <Select label="Progress" value={f.progress} onChange={(e) => setF({ ...f, progress: e.target.value })} options={[{ value: "in_progress", label: "More sessions needed" }, { value: "completed", label: "Procedure completed" }]} />
      </div>
    </Modal>
  );
}

// ─────────── Prescription ───────────
interface RxItem { medicine: string; dosage: string; frequency: string; duration: string; instructions: string }
const blankRx = (): RxItem => ({ medicine: "", dosage: "", frequency: "", duration: "", instructions: "" });
export function PrescriptionPage() {
  const { id } = useParams();
  const isNew = !id || id === "new";
  const [sp] = useSearchParams();
  const { me, can, isSigner } = useAuth();
  const toast = useToast();
  const onErr = useErrorHandler();
  const confirm = useConfirm();
  const nav = useNavigate();
  const q = useApi<{ prescription: any; patient: any; allergies: string }>(isNew ? null : `/api/prescriptions/${id}`);
  const [p, setP] = usePatientParam(isNew ? sp.get("patient") : null);
  const allergies = useApi<{ entries: any[] }>(isNew && p ? `/api/patients/${p.id}/medical-history` : null);
  const [f, setF] = useState({ doctorId: me?.doctorId ?? "", rxDate: istToday(), advice: "" });
  const [items, setItems] = useState<RxItem[]>([blankRx()]);
  const [voidOpen, setVoidOpen] = useState(false);
  const [reason, setReason] = useState("");
  useEffect(() => { const x = q.data?.prescription; if (x) { setF({ doctorId: x.doctor_id, rxDate: x.rx_date, advice: x.advice }); setItems(x.items); } }, [q.data]);
  const rx = q.data?.prescription;
  const editable = (isNew || rx?.status === "draft") && can("clinical.write");
  const [save, busy] = useAction(async () => {
    const body = { ...f, items: items.filter((i) => i.medicine.trim()) };
    try {
      if (isNew) { if (!p) return; const r = await api.post<{ id: string }>("/api/prescriptions", { ...body, patientId: p.id }); toast("Prescription drafted", "success"); nav(`/prescriptions/${r.id}`, { replace: true }); }
      else { await api.put(`/api/prescriptions/${id}`, body); toast("Saved", "success"); q.reload(); }
    } catch (e) { onErr(e); }
  });
  const [approve, approving] = useAction(async () => {
    if (!(await confirm({ title: "Approve prescription?", body: "You confirm you prescribed these medicines. Approved prescriptions cannot be edited.", confirmLabel: "Approve" }))) return;
    try { await api.put(`/api/prescriptions/${id}`, { ...f, items: items.filter((i) => i.medicine.trim()) }); await api.post(`/api/prescriptions/${id}/approve`); toast("Prescription approved", "success"); q.reload(); } catch (e) { onErr(e); q.reload(); }
  });
  const [doVoid, voiding] = useAction(async () => { try { await api.post(`/api/prescriptions/${id}/void`, { reason }); setVoidOpen(false); toast("Prescription voided", "success"); q.reload(); } catch (e) { onErr(e); } });
  if (!isNew && !q.data) return <Async q={q}>{() => null}</Async>;
  const allergyText = isNew ? allergies.data?.entries[0]?.allergies : q.data?.allergies;
  const upd = (i: number, k: keyof RxItem, v: string) => setItems(items.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  return (
    <div style={{ maxWidth: 1000 }}>
      <PageHeader eyebrow={rx?.rx_no} title={isNew ? "New prescription" : "Prescription"} subtitle={rx?.status === "approved" ? `Approved ${fmtDateTime(rx.approved_at)} by ${rx.approved_by_name}` : rx?.status === "void" ? `Void: ${rx.void_reason}` : "Draft — not valid until approved by the prescribing doctor"}
        actions={!isNew && <>
          <StatusBadge status={rx.status} />
          {rx.status === "approved" && <>
            <Button icon={<Printer />} onClick={() => pdf(`/api/documents/prescription/${id}.pdf?paper=A5`, "prescription", id!, rx.rx_no, "A5").catch(onErr)}>Print A5</Button>
            <Button icon={<FileText />} onClick={() => pdf(`/api/documents/prescription/${id}.pdf?paper=A4`, "prescription", id!, rx.rx_no, "A4").catch(onErr)}>Print A4</Button>
            {can("prescriptions.approve") && isSigner && rx.doctor_id === me?.doctorId && <Button variant="ghost" onClick={() => setVoidOpen(true)}>Void</Button>}
          </>}
        </>} />
      {isNew ? <Card><PatientPicker value={p} onChange={setP} required /></Card> : <PatientStrip p={q.data!.patient} />}
      {allergyText && <div style={{ margin: "12px 0" }}><Alert tone="danger" title="Recorded allergies">{allergyText}</Alert></div>}
      <div className="stack" style={{ marginTop: 12 }}>
        <Card>
          <div className="form-grid">
            {editable ? <DoctorSelect value={f.doctorId} onChange={(v) => setF({ ...f, doctorId: v })} label="Prescribing doctor" required /> : <div><div className="small muted">Prescribing doctor</div><div>{rx?.doctor_name}</div></div>}
            {editable ? <Input label="Date" type="date" value={f.rxDate} max={istToday()} onChange={(e) => setF({ ...f, rxDate: e.target.value })} /> : <div><div className="small muted">Date</div><div>{fmtDate(f.rxDate)}</div></div>}
          </div>
        </Card>
        <Card title="Medicines" actions={editable && items.length < 20 && <Button size="sm" icon={<Plus />} onClick={() => setItems([...items, blankRx()])}>Add medicine</Button>}>
          {editable ? <div className="stack">{items.map((it, i) => (
            <div key={i} className="form-grid three" style={{ borderBottom: "1px solid var(--grey-soft)", paddingBottom: 12 }}>
              <Input wrapClass="span-2" label={`${i + 1}. Medicine (name & strength)`} value={it.medicine} onChange={(e) => upd(i, "medicine", e.target.value)} maxLength={150} placeholder="Type the medicine as prescribed" />
              <Input label="Dosage" value={it.dosage} onChange={(e) => upd(i, "dosage", e.target.value)} maxLength={80} placeholder="1 tablet" />
              <Input label="Frequency" value={it.frequency} onChange={(e) => upd(i, "frequency", e.target.value)} maxLength={80} placeholder="1-0-1" />
              <Input label="Duration" value={it.duration} onChange={(e) => upd(i, "duration", e.target.value)} maxLength={80} placeholder="5 days" />
              <div className="row" style={{ alignItems: "flex-end", flexWrap: "nowrap" }}><Input wrapClass="grow" label="Instructions" value={it.instructions} onChange={(e) => upd(i, "instructions", e.target.value)} maxLength={300} placeholder="After food" />{items.length > 1 && <Button variant="ghost" icon={<Trash2 />} aria-label="Remove" onClick={() => setItems(items.filter((_, j) => j !== i))} />}</div>
            </div>))}
            <p className="small muted">The system does not suggest medicines or doses. Enter exactly what the doctor prescribes.</p>
          </div> : (
            <div className="table-wrap"><table className="table"><thead><tr><th>#</th><th>Medicine</th><th>Dosage</th><th>Frequency</th><th>Duration</th><th>Instructions</th></tr></thead>
              <tbody>{items.map((it, i) => <tr key={i}><td>{i + 1}</td><td><b>{it.medicine}</b></td><td>{it.dosage}</td><td>{it.frequency}</td><td>{it.duration}</td><td>{it.instructions}</td></tr>)}</tbody></table></div>
          )}
        </Card>
        <Card>{editable ? <TextArea label="Advice" rows={2} value={f.advice} onChange={(e) => setF({ ...f, advice: e.target.value })} maxLength={2000} /> : <><div className="small muted">Advice</div><div className="pre">{f.advice || "—"}</div></>}</Card>
        {!isNew && rx.status === "draft" && can("prescriptions.approve") && <SignerNote doctorId={rx.doctor_id} />}
      </div>
      {editable && (
        <div className="sticky-actions">
          <Button variant={isNew ? "primary" : "secondary"} icon={<Save />} busy={busy} disabled={(isNew && !p) || !f.doctorId || !items.some((i) => i.medicine.trim().length >= 2)} onClick={save}>{isNew ? "Save draft" : "Save changes"}</Button>
          {!isNew && can("prescriptions.approve") && <Button variant="primary" icon={<CheckCircle2 />} busy={approving} disabled={!isSigner || rx.doctor_id !== me?.doctorId} onClick={approve}>Approve</Button>}
        </div>
      )}
      <Modal open={voidOpen} onClose={() => setVoidOpen(false)} title="Void prescription" footer={<><Button onClick={() => setVoidOpen(false)}>Cancel</Button><Button variant="danger" busy={voiding} disabled={reason.trim().length < 3} onClick={doVoid}>Void</Button></>}>
        <TextArea label="Reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} autoFocus />
      </Modal>
    </div>
  );
}

// ─────────── Referral ───────────
export function ReferralPage() {
  const { id } = useParams();
  const isNew = !id || id === "new";
  const [sp] = useSearchParams();
  const { me, can, isSigner } = useAuth();
  const toast = useToast();
  const onErr = useErrorHandler();
  const confirm = useConfirm();
  const nav = useNavigate();
  const q = useApi<{ referral: any; patient: any; attachments: any[] }>(isNew ? null : `/api/referrals/${id}`);
  const [p, setP] = usePatientParam(isNew ? sp.get("patient") : null);
  const [f, setF] = useState({ referringDoctorId: me?.doctorId ?? "", specialistName: "", specialty: "", facility: "", specialistContact: "", refDate: istToday(), reason: "", findings: "", instructions: "" });
  useEffect(() => { const x = q.data?.referral; if (x) setF({ referringDoctorId: x.referring_doctor_id, specialistName: x.specialist_name, specialty: x.specialty, facility: x.facility, specialistContact: x.specialist_contact, refDate: x.ref_date, reason: x.reason, findings: x.findings, instructions: x.instructions }); }, [q.data]);
  const ref = q.data?.referral;
  const editable = (isNew || ref?.status === "draft") && can("clinical.write");
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [save, busy] = useAction(async () => {
    try {
      if (isNew) { if (!p) return; const r = await api.post<{ id: string }>("/api/referrals", { ...f, patientId: p.id }); toast("Referral drafted", "success"); nav(`/referrals/${r.id}`, { replace: true }); }
      else { await api.put(`/api/referrals/${id}`, f); toast("Saved", "success"); q.reload(); }
    } catch (e) { setErrs(onErr(e)); }
  });
  const [sign, signing] = useAction(async () => {
    if (!(await confirm({ title: "Sign referral letter?", body: "Signed letters cannot be edited.", confirmLabel: "Sign" }))) return;
    try { await api.put(`/api/referrals/${id}`, f); await api.post(`/api/referrals/${id}/sign`); toast("Referral signed", "success"); q.reload(); } catch (e) { onErr(e); q.reload(); }
  });
  if (!isNew && !q.data) return <Async q={q}>{() => null}</Async>;
  const F = (label: string, k: keyof typeof f, multiline = false, full = false) => editable
    ? (multiline ? <TextArea wrapClass={full ? "full" : ""} label={label} rows={3} value={f[k]} onChange={set(k)} maxLength={4000} error={errs[k]} /> : <Input wrapClass={full ? "full" : ""} label={label} value={f[k]} onChange={set(k)} maxLength={200} error={errs[k]} />)
    : <div className={full ? "full" : ""}><div className="small muted">{label}</div><div className="pre">{f[k] || "—"}</div></div>;
  return (
    <div style={{ maxWidth: 980 }}>
      <PageHeader eyebrow={ref?.ref_no} title={isNew ? "New referral letter" : "Referral letter"} subtitle={ref?.status === "signed" ? `Signed ${fmtDateTime(ref.signed_at)}` : undefined}
        actions={!isNew && <><StatusBadge status={ref.status} /><Button icon={<Printer />} onClick={() => pdf(`/api/documents/referral/${id}.pdf`, "referral", id!, ref.ref_no).catch(onErr)}>{ref.status === "signed" ? "Print letter" : "Preview PDF"}</Button></>} />
      {isNew ? <Card><PatientPicker value={p} onChange={setP} required /></Card> : <PatientStrip p={q.data!.patient} />}
      <div className="stack" style={{ marginTop: 12 }}>
        <Card title="Referred to">
          <div className="form-grid">
            {F("Specialist name", "specialistName")}{F("Specialty", "specialty")}{F("Hospital / clinic", "facility")}{F("Contact", "specialistContact")}
          </div>
        </Card>
        <Card title="Letter">
          <div className="form-grid">
            {editable ? <DoctorSelect value={f.referringDoctorId} onChange={(v) => setF({ ...f, referringDoctorId: v })} label="Referring doctor" required /> : <div><div className="small muted">Referring doctor</div><div>{ref?.doctor_name}</div></div>}
            {editable ? <Input label="Date" type="date" value={f.refDate} onChange={set("refDate")} /> : <div><div className="small muted">Date</div><div>{fmtDate(f.refDate)}</div></div>}
            {F("Reason for referral", "reason", true, true)}{F("Relevant findings", "findings", true, true)}{F("Requested action / instructions", "instructions", true, true)}
          </div>
        </Card>
        {!isNew && <Card title="Attached documents"><AttachmentsPanel patientId={q.data!.patient.id} entityType="referral" entityId={id} defaultKind="referral" /></Card>}
        {!isNew && ref.status === "draft" && can("clinical.approve") && <SignerNote doctorId={ref.referring_doctor_id} />}
      </div>
      {editable && (
        <div className="sticky-actions">
          <Button variant={isNew ? "primary" : "secondary"} icon={<Save />} busy={busy} disabled={(isNew && !p) || !f.referringDoctorId} onClick={save}>{isNew ? "Save draft" : "Save changes"}</Button>
          {!isNew && can("clinical.approve") && <Button variant="primary" icon={<CheckCircle2 />} busy={signing} disabled={!isSigner || ref.referring_doctor_id !== me?.doctorId} onClick={sign}>Sign letter</Button>}
        </div>
      )}
    </div>
  );
}

void rupeesToPaise; void ApiError; void Badge;
