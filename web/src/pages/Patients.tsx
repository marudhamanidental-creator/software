import { Archive, CalendarPlus, ClipboardList, Download, Eye, FileText, Pencil, Printer, Receipt, Search, Smile, Upload, UserPlus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ATTACHMENT_KIND_LABELS, ATTACHMENT_KINDS, type AttachmentKind } from "../../../shared/domain";
import { api, ApiError, downloadFile, openFile, qs } from "../lib/api";
import { useAuth, useErrorHandler, useToast } from "../lib/app";
import { ageOf, bytes, fmtDate, fmtDateTime, genderLabel, initials, inr, istToday, titleCase } from "../lib/format";
import { useAction, useApi, useDebounced, useDraft } from "../lib/hooks";
import { Alert, ApptBadge, Async, Badge, Button, Card, DataTable, Empty, Input, Modal, PageHeader, Pager, Select, StatusBadge, Tabs, TextArea, useConfirm } from "../components/ui";

export interface Patient { id: string; patient_no: string; name: string; dob: string | null; age_years: number | null; age: number | null; gender: string; mobile: string; email: string; address: string; city: string; emergency_name: string; emergency_phone: string; blood_group: string; notes: string; registered_at: string; last_visit?: string | null }

// ─────────── Lists ───────────
function PatientTable({ rows, onOpen }: { rows: Patient[]; onOpen: (p: Patient) => void }) {
  return <DataTable rows={rows} rowKey={(p) => p.id} onRowClick={onOpen} empty={<Empty title="No patients found" />} columns={[
    { key: "n", label: "Patient", primary: true, render: (p) => <div className="row" style={{ flexWrap: "nowrap" }}><span className="avatar">{initials(p.name)}</span><div style={{ minWidth: 0 }}><div className="cell-main truncate">{p.name}</div><div className="cell-sub">{p.patient_no}</div></div></div> },
    { key: "m", label: "Mobile", render: (p) => p.mobile },
    { key: "a", label: "Age / Gender", render: (p) => `${ageOf(p)} · ${genderLabel(p.gender)}` },
    { key: "c", label: "City", render: (p) => p.city || "—", hideMobile: true },
    { key: "v", label: "Last visit", render: (p) => fmtDate(p.last_visit) },
    { key: "r", label: "Registered", render: (p) => fmtDate(p.registered_at), hideMobile: true },
  ]} />;
}

export function PatientsPage({ mode = "all" }: { mode?: "all" | "search" | "case-files" }) {
  const { can } = useAuth();
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const [q, setQ] = useState(sp.get("q") ?? "");
  const [offset, setOffset] = useState(0);
  const dq = useDebounced(q.trim(), 300);
  useEffect(() => { setOffset(0); }, [dq]);
  useEffect(() => { const v = sp.get("q"); if (v !== null && v !== q) setQ(v); }, [sp]); // eslint-disable-line react-hooks/exhaustive-deps
  const skip = mode === "search" && dq.length < 2;
  const res = useApi<{ patients: Patient[]; total: number }>(skip ? null : `/api/patients${qs({ q: dq, limit: 25, offset })}`);
  const title = mode === "search" ? "Patient search" : mode === "case-files" ? "Patient case files" : "All patients";
  const sub = mode === "case-files" ? "Each patient has one permanent case file with every visit, record, document and bill." : mode === "search" ? "Find a patient by name, patient ID or mobile number." : `${res.data?.total ?? "…"} registered patients`;
  const open = (p: Patient) => nav(`/patients/${p.id}${mode === "case-files" ? "?tab=timeline" : ""}`);
  return (
    <>
      <PageHeader title={title} subtitle={sub} actions={can("patients.write") && <Button variant="primary" icon={<UserPlus />} onClick={() => nav("/patients/new")}>Register patient</Button>} />
      <Card flush>
        <div className="filters">
          <div className="field" style={{ maxWidth: 480, flex: "1 1 280px" }}>
            <div className="topbar-search" style={{ maxWidth: "none" }}><Search />
              <input className="input" style={{ paddingLeft: 36, borderRadius: 8 }} autoFocus={mode !== "all"} placeholder="Name, patient ID (MDC-P…) or mobile" value={q} onChange={(e) => { setQ(e.target.value); if (mode === "search") setSp(e.target.value ? { q: e.target.value } : {}); }} aria-label="Search patients" />
            </div>
          </div>
        </div>
        {skip ? <Empty title="Start typing to search" icon={<Search />}>Enter at least 2 characters. Mobile numbers need at least 4 digits.</Empty> : (
          <Async q={res}>{(d) => <>
            <PatientTable rows={d.patients} onOpen={open} />
            <Pager offset={offset} limit={25} total={d.total} count={d.patients.length} onChange={setOffset} />
          </>}</Async>
        )}
      </Card>
    </>
  );
}

// ─────────── Register / edit ───────────
const BLOOD = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"];
type Form = { name: string; dob: string; ageYears: string; gender: string; mobile: string; email: string; address: string; city: string; emergencyName: string; emergencyPhone: string; bloodGroup: string; notes: string };
const blank: Form = { name: "", dob: "", ageYears: "", gender: "", mobile: "", email: "", address: "", city: "Erode", emergencyName: "", emergencyPhone: "", bloodGroup: "", notes: "" };

export function PatientFormPage() {
  const { id } = useParams();
  const editing = !!id;
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const toast = useToast();
  const onErr = useErrorHandler();
  const [f, setF] = useState<Form>(() => ({ ...blank, name: sp.get("name") ?? "", mobile: sp.get("mobile") ?? "" }));
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [dups, setDups] = useState<any[]>([]);
  const [confirmDup, setConfirmDup] = useState(false);
  const [loaded, setLoaded] = useState(!editing);
  const clearDraft = useDraft(editing ? null : "patient-new", f, (v) => { if (!sp.get("name")) setF(v); });
  useEffect(() => {
    if (!editing) return;
    api.get<{ patient: Patient }>(`/api/patients/${id}`).then(({ patient: p }) => {
      setF({ name: p.name, dob: p.dob ?? "", ageYears: p.dob ? "" : String(p.age_years ?? ""), gender: p.gender, mobile: p.mobile, email: p.email, address: p.address, city: p.city, emergencyName: p.emergency_name, emergencyPhone: p.emergency_phone, bloodGroup: p.blood_group, notes: p.notes });
      setLoaded(true);
    }).catch(onErr);
  }, [id, editing, onErr]);
  // Live duplicate check while registering.
  const dupKey = useDebounced(`${f.name}|${f.mobile}|${f.dob}`, 500);
  useEffect(() => {
    if (editing || f.name.trim().length < 2 || f.mobile.replace(/\D/g, "").length < 10) { setDups([]); return; }
    api.post<{ duplicates: any[] }>("/api/patients/check-duplicates", { name: f.name, mobile: f.mobile, dob: f.dob }).then((r) => setDups(r.duplicates)).catch(() => {});
  }, [dupKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const [save, busy] = useAction(async () => {
    const local: Record<string, string> = {};
    if (f.name.trim().length < 2) local.name = "Enter the patient's full name";
    if (!f.gender) local.gender = "Select gender";
    if (!f.dob && !f.ageYears) local.dob = "Enter date of birth or age";
    if (Object.keys(local).length) { setErrs(local); return; }
    setErrs({});
    const body = { name: f.name, dob: f.dob, ageYears: f.dob ? null : f.ageYears ? Number(f.ageYears) : null, gender: f.gender, mobile: f.mobile, email: f.email, address: f.address, city: f.city, emergencyName: f.emergencyName, emergencyPhone: f.emergencyPhone, bloodGroup: f.bloodGroup, notes: f.notes, confirmNotDuplicate: confirmDup };
    try {
      if (editing) { await api.put(`/api/patients/${id}`, body); toast("Patient details saved", "success"); nav(`/patients/${id}`); return; }
      const r = await api.post<{ id: string; patientNo: string }>("/api/patients", body);
      clearDraft();
      const appt = sp.get("appt");
      if (appt) await api.post(`/api/appointments/${appt}/link-patient`, { patientId: r.id }).catch(() => toast("Registered, but linking the appointment failed. Link it from the schedule.", "error"));
      toast(`Registered ${r.patientNo}`, "success");
      nav(`/patients/${r.id}`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.data.duplicates) { setDups(e.data.duplicates); toast(e.message, "error"); return; }
      setErrs(onErr(e));
    }
  });
  if (!loaded) return <div className="loading"><span className="spinner" />Loading…</div>;
  return (
    <div style={{ maxWidth: 920 }}>
      <PageHeader title={editing ? "Edit patient details" : "Register patient"} subtitle={editing ? undefined : "Every patient gets one permanent profile and patient ID. Search first to avoid duplicates."} />
      <form onSubmit={(e) => { e.preventDefault(); save(); }} noValidate className="stack">
        {dups.length > 0 && (
          <Alert tone="warn" title="Possible existing patient">
            <div className="stack-sm" style={{ marginTop: 6 }}>
              {dups.map((d) => <div key={d.id} className="row-between"><span><b>{d.name}</b> · {d.patient_no} · {d.mobile}{d.dob ? ` · DOB ${fmtDate(d.dob)}` : ""}</span><Link to={`/patients/${d.id}`}>Open profile</Link></div>)}
              <label className="check"><input type="checkbox" checked={confirmDup} onChange={(e) => setConfirmDup(e.target.checked)} />I have checked — this is a different person</label>
            </div>
          </Alert>
        )}
        <Card title="Personal details">
          <div className="form-grid">
            <Input wrapClass="full" label="Full name" required value={f.name} onChange={set("name")} error={errs.name} maxLength={100} autoComplete="off" autoFocus={!editing} />
            <Input label="Date of birth" type="date" max={istToday()} value={f.dob} onChange={set("dob")} error={errs.dob} />
            <Input label="Or age in years" inputMode="numeric" value={f.ageYears} onChange={(e) => setF({ ...f, ageYears: e.target.value.replace(/\D/g, "").slice(0, 3) })} disabled={!!f.dob} help="Used only when date of birth is unknown" error={errs.ageYears} />
            <Select label="Gender" required value={f.gender} onChange={set("gender")} error={errs.gender} placeholder="Select" options={[{ value: "female", label: "Female" }, { value: "male", label: "Male" }, { value: "other", label: "Other" }]} />
            <Select label="Blood group" value={f.bloodGroup} onChange={set("bloodGroup")} placeholder="Not known" options={BLOOD.map((b) => ({ value: b, label: b }))} />
          </div>
        </Card>
        <Card title="Contact">
          <div className="form-grid">
            <Input label="Mobile number" required inputMode="tel" value={f.mobile} onChange={set("mobile")} error={errs.mobile} maxLength={14} autoComplete="off" />
            <Input label="Email" type="email" value={f.email} onChange={set("email")} error={errs.email} maxLength={200} />
            <TextArea wrapClass="full" label="Address" rows={2} value={f.address} onChange={set("address")} maxLength={400} />
            <Input label="City / town" value={f.city} onChange={set("city")} maxLength={80} />
            <div />
            <Input label="Emergency contact name" value={f.emergencyName} onChange={set("emergencyName")} maxLength={100} />
            <Input label="Emergency contact phone" inputMode="tel" value={f.emergencyPhone} onChange={set("emergencyPhone")} error={errs.emergencyPhone} maxLength={20} />
            <TextArea wrapClass="full" label="Front-desk notes" rows={2} value={f.notes} onChange={set("notes")} maxLength={1000} help="Non-clinical notes only. Record medical history in the clinical section." />
          </div>
        </Card>
        <div className="sticky-actions">
          <Button onClick={() => nav(-1)}>Cancel</Button>
          <Button type="submit" variant="primary" busy={busy} disabled={dups.length > 0 && !confirmDup && !editing}>{editing ? "Save changes" : "Register patient"}</Button>
        </div>
      </form>
    </div>
  );
}

// ─────────── Attachments (X-rays, photos, consent forms) ───────────
async function compressImage(file: File): Promise<File> {
  // Large phone photos are resized to 2400 px and re-encoded; X-rays and PDFs are stored as uploaded.
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 1.5 * 1024 * 1024) return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale); canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob: Blob | null = await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.85));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" });
  } catch { return file; }
}

function Thumb({ id, mime }: { id: string; mime: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!mime.startsWith("image/")) return;
    let u: string | null = null, alive = true;
    fetch(`/api/attachments/${id}/file?inline=1`, { credentials: "same-origin" }).then((r) => (r.ok ? r.blob() : null)).then((b) => { if (b && alive) { u = URL.createObjectURL(b); setUrl(u); } }).catch(() => {});
    return () => { alive = false; if (u) URL.revokeObjectURL(u); };
  }, [id, mime]);
  return <div className="thumb">{url ? <img src={url} alt="" /> : <FileText />}</div>;
}

export function AttachmentsPanel({ patientId, entityType = "", entityId = "", defaultKind = "xray" }: { patientId: string; entityType?: string; entityId?: string; defaultKind?: AttachmentKind }) {
  const { can } = useAuth();
  const toast = useToast();
  const onErr = useErrorHandler();
  const confirm = useConfirm();
  const q = useApi<{ attachments: any[] }>(`/api/patients/${patientId}/attachments`);
  const [kind, setKind] = useState<AttachmentKind>(defaultKind);
  const [title, setTitle] = useState("");
  const [drag, setDrag] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [progress, setProgress] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const clinical = can("clinical.write");
  const [upload, busy] = useAction(async (files: FileList | File[]) => {
    for (const raw of Array.from(files)) {
      setProgress(`Preparing ${raw.name}…`);
      const file = await compressImage(raw);
      const fd = new FormData();
      fd.append("file", file); fd.append("kind", clinical ? kind : "consent"); fd.append("title", title || raw.name); fd.append("entityType", entityType); fd.append("entityId", entityId);
      setProgress(`Uploading ${raw.name} (${bytes(file.size)})…`);
      try { await api.upload(`/api/patients/${patientId}/attachments`, fd); toast(`Uploaded ${raw.name}`, "success"); }
      catch (e) { onErr(e); }
    }
    setProgress(""); setTitle(""); q.reload();
  });
  const archive = async (a: any) => {
    if (!a.archived && !(await confirm({ title: "Archive this document?", body: "It will be hidden from the case file. The original file is kept and can be restored." }))) return;
    try { await api.post(`/api/attachments/${a.id}/archive`, { archived: !a.archived }); q.reload(); } catch (e) { onErr(e); }
  };
  const list = (q.data?.attachments ?? []).filter((a) => (showArchived ? a.archived : !a.archived) && (!entityId || a.entity_id === entityId));
  return (
    <div className="stack">
      {can("attachments.upload") && (
        <Card>
          <div className="form-grid">
            <Select label="Document type" value={clinical ? kind : "consent"} disabled={!clinical} onChange={(e) => setKind(e.target.value as AttachmentKind)} options={ATTACHMENT_KINDS.map((k) => ({ value: k, label: ATTACHMENT_KIND_LABELS[k] }))} />
            <Input label="Title (optional)" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={150} placeholder="e.g. OPG, IOPA 36, Signed RCT consent" />
          </div>
          <div className={`dropzone ${drag ? "drag" : ""}`} style={{ marginTop: 12 }} role="button" tabIndex={0}
            onClick={() => input.current?.click()} onKeyDown={(e) => e.key === "Enter" && input.current?.click()}
            onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
            onDrop={(e) => { e.preventDefault(); setDrag(false); if (e.dataTransfer.files.length) upload(e.dataTransfer.files); }}>
            {busy ? <span className="row" style={{ justifyContent: "center" }}><span className="spinner" />{progress}</span> : <><Upload style={{ verticalAlign: -4 }} /> Drop files here or <b>choose files</b><div className="small">JPEG, PNG, WebP or PDF · large photos are resized automatically · duplicates are detected</div></>}
          </div>
          <input ref={input} type="file" hidden multiple accept="image/jpeg,image/png,image/webp,application/pdf" capture={undefined} onChange={(e) => { if (e.target.files?.length) upload(e.target.files); e.target.value = ""; }} />
        </Card>
      )}
      <div className="row-between"><span className="small muted">{list.length} document{list.length === 1 ? "" : "s"}</span>{clinical && <label className="check small"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />Show archived</label>}</div>
      <Async q={q}>{() => list.length ? (
        <div className="gallery">{list.map((a) => (
          <div className="doc" key={a.id}>
            <Thumb id={a.id} mime={a.mime} />
            <div className="meta">
              <div className="strong truncate" title={a.title}>{a.title}</div>
              <div className="muted truncate">{ATTACHMENT_KIND_LABELS[a.kind as AttachmentKind]} · {bytes(a.size_bytes)}</div>
              <div className="muted truncate">{fmtDate(a.created_at)} · {a.uploaded_by_name}</div>
              <div className="row" style={{ marginTop: 6, gap: 4 }}>
                <Button size="xs" icon={<Eye />} onClick={() => openFile(`/api/attachments/${a.id}/file?inline=1`).catch(onErr)}>View</Button>
                <Button size="xs" icon={<Download />} aria-label="Download" onClick={() => downloadFile(`/api/attachments/${a.id}/file`, a.filename).catch(onErr)} />
                {clinical && <Button size="xs" variant="ghost" icon={<Archive />} aria-label={a.archived ? "Restore" : "Archive"} title={a.archived ? "Restore" : "Archive"} onClick={() => archive(a)} />}
              </div>
            </div>
          </div>))}
        </div>
      ) : <Empty title={showArchived ? "No archived documents" : "No documents yet"}>X-rays, clinical photos, consent forms and reports appear here.</Empty>}</Async>
    </div>
  );
}

// ─────────── Histories ───────────
const CONDITIONS = ["Diabetes", "Hypertension", "Heart disease", "Asthma", "Thyroid disorder", "Epilepsy", "Bleeding disorder", "Hepatitis", "HIV", "Kidney disease", "Pregnancy", "Breastfeeding", "On blood thinners", "Smoker", "Tobacco chewing", "Alcohol"];

export function MedicalHistoryPanel({ patientId }: { patientId: string }) {
  const { can } = useAuth();
  const toast = useToast();
  const onErr = useErrorHandler();
  const q = useApi<{ entries: any[] }>(`/api/patients/${patientId}/medical-history`);
  const [edit, setEdit] = useState(false);
  const latest = q.data?.entries[0];
  const [f, setF] = useState({ conditions: [] as string[], allergies: "", medications: "", surgeries: "", notes: "" });
  const [other, setOther] = useState("");
  useEffect(() => { if (edit) setF(latest ? { conditions: latest.conditions, allergies: latest.allergies, medications: latest.medications, surgeries: latest.surgeries, notes: latest.notes } : { conditions: [], allergies: "", medications: "", surgeries: "", notes: "" }); }, [edit]); // eslint-disable-line react-hooks/exhaustive-deps
  const [save, busy] = useAction(async () => {
    const conditions = [...f.conditions, ...other.split(",").map((s) => s.trim()).filter(Boolean)];
    try { await api.post(`/api/patients/${patientId}/medical-history`, { ...f, conditions }); toast("Medical history recorded", "success"); setEdit(false); setOther(""); q.reload(); } catch (e) { onErr(e); }
  });
  const toggle = (c: string) => setF({ ...f, conditions: f.conditions.includes(c) ? f.conditions.filter((x) => x !== c) : [...f.conditions, c] });
  return (
    <Card title="Medical history" actions={can("clinical.write") && !edit && <Button size="sm" icon={<Pencil />} onClick={() => setEdit(true)}>{latest ? "Record update" : "Record history"}</Button>}>
      <Async q={q}>{(d) => edit ? (
        <div className="stack">
          <div className="field"><label>Conditions</label><div className="chip-select">{CONDITIONS.map((c) => <button type="button" key={c} className={f.conditions.includes(c) ? "on" : ""} aria-pressed={f.conditions.includes(c)} onClick={() => toggle(c)}>{c}</button>)}{f.conditions.filter((c) => !CONDITIONS.includes(c)).map((c) => <button type="button" key={c} className="on" onClick={() => toggle(c)}>{c} ✕</button>)}</div></div>
          <Input label="Other conditions (comma separated)" value={other} onChange={(e) => setOther(e.target.value)} />
          <div className="form-grid">
            <TextArea label="Allergies" rows={2} value={f.allergies} onChange={(e) => setF({ ...f, allergies: e.target.value })} maxLength={1000} help="Drug and material allergies, e.g. penicillin, latex" />
            <TextArea label="Current medications" rows={2} value={f.medications} onChange={(e) => setF({ ...f, medications: e.target.value })} maxLength={1000} />
            <TextArea label="Past surgeries / hospitalisations" rows={2} value={f.surgeries} onChange={(e) => setF({ ...f, surgeries: e.target.value })} maxLength={1000} />
            <TextArea label="Other relevant history" rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} maxLength={2000} />
          </div>
          <Alert tone="info">Each save is kept as a new dated version; earlier versions remain in the history below.</Alert>
          <div className="form-actions"><Button onClick={() => setEdit(false)}>Cancel</Button><Button variant="primary" busy={busy} onClick={save}>Save history</Button></div>
        </div>
      ) : d.entries.length ? (
        <div className="stack">
          {latest.allergies && <Alert tone="danger" title="Allergies">{latest.allergies}</Alert>}
          <dl className="kv">
            <div><dt>Conditions</dt><dd>{latest.conditions.length ? latest.conditions.map((c: string) => <Badge key={c} tone="warn">{c}</Badge>) : "None reported"}</dd></div>
            <div><dt>Medications</dt><dd className="pre">{latest.medications || "—"}</dd></div>
            <div><dt>Surgeries</dt><dd className="pre">{latest.surgeries || "—"}</dd></div>
            <div><dt>Other</dt><dd className="pre">{latest.notes || "—"}</dd></div>
          </dl>
          <div className="small muted">Recorded {fmtDateTime(latest.recorded_at)} by {latest.recorded_by_name}</div>
          {d.entries.length > 1 && <details><summary className="small">Earlier versions ({d.entries.length - 1})</summary><ul className="list">{d.entries.slice(1).map((e: any) => <li key={e.id}><div className="grow small"><b>{fmtDateTime(e.recorded_at)}</b> · {e.recorded_by_name}<div className="muted">{[e.conditions.join(", "), e.allergies && `Allergies: ${e.allergies}`, e.medications && `Meds: ${e.medications}`].filter(Boolean).join(" · ") || "No conditions"}</div></div></li>)}</ul></details>}
        </div>
      ) : <Empty title="No medical history recorded" />}</Async>
    </Card>
  );
}

export function DentalHistoryPanel({ patientId }: { patientId: string }) {
  const { can } = useAuth();
  const toast = useToast();
  const onErr = useErrorHandler();
  const q = useApi<{ entries: any[] }>(`/api/patients/${patientId}/dental-history`);
  const [edit, setEdit] = useState(false);
  const latest = q.data?.entries[0];
  const [f, setF] = useState({ previousProcedures: "", extractions: "", rootCanals: "", appliances: "", notes: "" });
  useEffect(() => { if (edit) setF(latest ? { previousProcedures: latest.previous_procedures, extractions: latest.extractions, rootCanals: latest.root_canals, appliances: latest.appliances, notes: latest.notes } : { previousProcedures: "", extractions: "", rootCanals: "", appliances: "", notes: "" }); }, [edit]); // eslint-disable-line react-hooks/exhaustive-deps
  const [save, busy] = useAction(async () => {
    try { await api.post(`/api/patients/${patientId}/dental-history`, f); toast("Dental history recorded", "success"); setEdit(false); q.reload(); } catch (e) { onErr(e); }
  });
  return (
    <Card title="Dental history" actions={can("clinical.write") && !edit && <Button size="sm" icon={<Pencil />} onClick={() => setEdit(true)}>{latest ? "Record update" : "Record history"}</Button>}>
      <Async q={q}>{(d) => edit ? (
        <div className="stack">
          <div className="form-grid">
            <TextArea label="Previous dental procedures" rows={2} value={f.previousProcedures} onChange={(e) => setF({ ...f, previousProcedures: e.target.value })} maxLength={2000} />
            <TextArea label="Extractions" rows={2} value={f.extractions} onChange={(e) => setF({ ...f, extractions: e.target.value })} maxLength={1000} />
            <TextArea label="Root canal treatments" rows={2} value={f.rootCanals} onChange={(e) => setF({ ...f, rootCanals: e.target.value })} maxLength={1000} />
            <TextArea label="Braces, dentures, implants" rows={2} value={f.appliances} onChange={(e) => setF({ ...f, appliances: e.target.value })} maxLength={1000} />
            <TextArea wrapClass="full" label="Notes" rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} maxLength={2000} />
          </div>
          <div className="form-actions"><Button onClick={() => setEdit(false)}>Cancel</Button><Button variant="primary" busy={busy} onClick={save}>Save history</Button></div>
        </div>
      ) : d.entries.length ? (
        <div className="stack-sm">
          <dl className="kv">
            <div><dt>Previous procedures</dt><dd className="pre">{latest.previous_procedures || "—"}</dd></div>
            <div><dt>Extractions</dt><dd className="pre">{latest.extractions || "—"}</dd></div>
            <div><dt>Root canals</dt><dd className="pre">{latest.root_canals || "—"}</dd></div>
            <div><dt>Appliances</dt><dd className="pre">{latest.appliances || "—"}</dd></div>
            <div><dt>Notes</dt><dd className="pre">{latest.notes || "—"}</dd></div>
          </dl>
          <div className="small muted">Recorded {fmtDateTime(latest.recorded_at)} by {latest.recorded_by_name}{d.entries.length > 1 ? ` · ${d.entries.length - 1} earlier version(s) kept` : ""}</div>
        </div>
      ) : <Empty title="No dental history recorded" />}</Async>
    </Card>
  );
}

// ─────────── Timeline ───────────
const TL_LINK: Record<string, (id: string) => string> = {
  case_sheet: (id) => `/case-sheets/${id}`, dental_chart: (id) => `/dental-charts/${id}`, consultation: (id) => `/consultations/${id}`, treatment_plan: (id) => `/treatment-plans/${id}`,
  prescription: (id) => `/prescriptions/${id}`, referral: (id) => `/referrals/${id}`, invoice: (id) => `/invoices/${id}`, payment: (id) => `/payments/${id}`,
};
const MONEY_TYPES = new Set(["invoice", "payment", "refund"]);
export function Timeline({ patientId }: { patientId: string }) {
  const q = useApi<{ events: any[] }>(`/api/patients/${patientId}/timeline`);
  const nav = useNavigate();
  return (
    <Async q={q}>{(d) => d.events.length ? (
      <ul className="timeline">{d.events.map((e: any) => (
        <li key={`${e.type}-${e.id}`}>
          <span className={`dot ${MONEY_TYPES.has(e.type) ? "fin" : ""}`} />
          <div className="row-between">
            <div style={{ minWidth: 0 }}>
              <div className="strong">{titleCase(e.type)} {e.ref && <span className="muted" style={{ fontWeight: 400 }}>· {e.ref}</span>}</div>
              <div className="small muted truncate">{MONEY_TYPES.has(e.type) ? inr(Number(e.summary)) : e.summary || ""}</div>
            </div>
            <div className="row">
              <span className="small muted nowrap">{fmtDate(String(e.at).slice(0, 10))}</span>
              {e.status && <StatusBadge status={e.status} />}
              {TL_LINK[e.type] && <Button size="xs" onClick={() => nav(TL_LINK[e.type](e.id))}>Open</Button>}
            </div>
          </div>
        </li>))}
      </ul>
    ) : <Empty title="No history yet">Appointments, visits, clinical records and bills will appear here in date order.</Empty>}</Async>
  );
}

// ─────────── Clinical record lists on the profile ───────────
function RecordList({ path, render, empty, onOpen }: { path: string; render: (x: any) => React.ReactNode; empty: string; onOpen: (x: any) => void }) {
  const q = useApi<{ items: any[] }>(path);
  return <Async q={q}>{(d) => d.items.length ? <ul className="list">{d.items.map((x) => <li key={x.id} style={{ cursor: "pointer" }} onClick={() => onOpen(x)}>{render(x)}</li>)}</ul> : <Empty title={empty} />}</Async>;
}

// ─────────── Profile ───────────
type Tab = "overview" | "timeline" | "clinical" | "history" | "documents" | "billing" | "appointments";
export function PatientProfilePage() {
  const { id = "" } = useParams();
  const [sp, setSp] = useSearchParams();
  const { can } = useAuth();
  const nav = useNavigate();
  const onErr = useErrorHandler();
  const q = useApi<{ patient: Patient; finance: any; medical: any; dental: any }>(`/api/patients/${id}`);
  const tab = (sp.get("tab") as Tab) || "overview";
  const setTab = (t: Tab) => setSp({ tab: t }, { replace: true });
  const clinical = can("clinical.view");
  const bills = useApi<{ invoices: any[] }>(can("billing.view") && tab === "billing" ? `/api/invoices${qs({ patientId: id, limit: 100 })}` : null);
  const appts = useApi<{ appointments: any[] }>(tab === "appointments" ? `/api/appointments${qs({ patientId: id })}` : null);
  const [newChart, setNewChart] = useState(false);
  const newCaseSheet = async () => { nav(`/case-sheets/new?patient=${id}`); };
  return (
    <Async q={q}>{({ patient: p, finance: f, medical }) => (
      <>
        <div className="card" style={{ marginBottom: 18 }}>
          <div className="card-body">
            <div className="profile-head">
              <div className="big-avatar">{initials(p.name)}</div>
              <div style={{ flex: 1, minWidth: 200 }}>
                <h1 style={{ fontSize: 22, margin: 0 }}>{p.name}</h1>
                <div className="small muted">{p.patient_no} · {ageOf(p)} · {genderLabel(p.gender)}{p.blood_group ? ` · ${p.blood_group}` : ""} · {p.mobile}</div>
                {medical?.allergies && <div style={{ marginTop: 6 }}><Badge tone="danger">Allergy: {medical.allergies.slice(0, 80)}</Badge></div>}
              </div>
              <div className="page-actions">
                {can("appointments.write") && <Button size="sm" icon={<CalendarPlus />} onClick={() => nav(`/appointments?new=1&patient=${p.id}`)}>Book</Button>}
                {can("clinical.write") && <Button size="sm" icon={<ClipboardList />} onClick={newCaseSheet}>New case sheet</Button>}
                {can("billing.write") && <Button size="sm" variant="primary" icon={<Receipt />} onClick={() => nav(`/billing?patient=${p.id}`)}>Bill</Button>}
                {can("patients.write") && <Button size="sm" icon={<Pencil />} aria-label="Edit details" onClick={() => nav(`/patients/${p.id}/edit`)} />}
                {clinical && <Button size="sm" icon={<Printer />} aria-label="Patient summary PDF" title="Patient summary PDF" onClick={() => openFile(`/api/documents/patient-summary/${p.id}.pdf`).catch(onErr)} />}
              </div>
            </div>
          </div>
        </div>
        <Tabs value={tab} onChange={setTab} tabs={[
          { value: "overview", label: "Overview" }, { value: "timeline", label: "Case file" },
          { value: "clinical", label: "Clinical records", hidden: !clinical }, { value: "history", label: "Medical & dental history", hidden: !clinical },
          { value: "documents", label: "X-rays & documents" }, { value: "billing", label: "Billing", hidden: !can("billing.view") }, { value: "appointments", label: "Appointments" },
        ]} />
        <div style={{ marginTop: 18 }}>
          {tab === "overview" && (
            <div className="split">
              <Card title="Details">
                <dl className="kv">
                  <div><dt>Patient ID</dt><dd>{p.patient_no}</dd></div>
                  <div><dt>Date of birth</dt><dd>{p.dob ? fmtDate(p.dob) : "—"}</dd></div>
                  <div><dt>Mobile</dt><dd><a href={`tel:${p.mobile}`}>{p.mobile}</a></dd></div>
                  <div><dt>Email</dt><dd>{p.email || "—"}</dd></div>
                  <div><dt>Address</dt><dd className="pre">{[p.address, p.city].filter(Boolean).join(", ") || "—"}</dd></div>
                  <div><dt>Emergency contact</dt><dd>{p.emergency_name ? `${p.emergency_name} · ${p.emergency_phone}` : "—"}</dd></div>
                  <div><dt>Registered</dt><dd>{fmtDateTime(p.registered_at)}</dd></div>
                </dl>
                {p.notes && <><hr className="divider" /><div className="small muted">Front-desk notes</div><div className="pre">{p.notes}</div></>}
              </Card>
              <div className="stack">
                {can("billing.view") && (
                  <Card title="Account">
                    <div className="totals">
                      <div className="t-row"><span>Billed</span><span>{inr(f.billedPaise - f.creditedPaise)}</span></div>
                      <div className="t-row"><span>Paid (net of refunds)</span><span>{inr(f.paidPaise - f.refundedPaise)}</span></div>
                      <div className="t-row grand"><span>Outstanding</span><span style={{ color: f.outstandingPaise > 0 ? "var(--danger)" : undefined }}>{inr(f.outstandingPaise)}</span></div>
                      {f.advanceBalancePaise > 0 && <div className="t-row"><span>Advance available</span><span>{inr(f.advanceBalancePaise)}</span></div>}
                    </div>
                  </Card>
                )}
                {clinical && <Card title="Latest clinical"><Timeline patientId={p.id} /></Card>}
              </div>
            </div>
          )}
          {tab === "timeline" && <Card><Timeline patientId={p.id} /></Card>}
          {tab === "clinical" && clinical && (
            <div className="grid grid-2">
              <Card title="Case sheets" flush actions={can("clinical.write") && <Button size="sm" onClick={newCaseSheet}>New</Button>}>
                <RecordList path={`/api/case-sheets${qs({ patientId: p.id })}`} empty="No case sheets" onOpen={(x) => nav(`/case-sheets/${x.id}`)} render={(x) => <><div className="grow"><div className="strong">{x.case_no}</div><div className="small muted">{fmtDate(x.sheet_date)} · {x.doctor_name}</div></div><StatusBadge status={x.status} /></>} />
              </Card>
              <Card title="Dental charts" flush actions={can("clinical.write") && <Button size="sm" icon={<Smile />} onClick={() => setNewChart(true)}>New</Button>}>
                <RecordList path={`/api/dental-charts${qs({ patientId: p.id })}`} empty="No dental charts" onOpen={(x) => nav(`/dental-charts/${x.id}`)} render={(x) => <><div className="grow"><div className="strong">{titleCase(x.dentition)} dentition</div><div className="small muted">{fmtDate(x.created_at)}</div></div><StatusBadge status={x.status} /></>} />
              </Card>
              <Card title="Consultations" flush actions={can("clinical.write") && <Button size="sm" onClick={() => nav(`/consultations/new?patient=${p.id}`)}>New</Button>}>
                <RecordList path={`/api/consultations${qs({ patientId: p.id })}`} empty="No consultations" onOpen={(x) => nav(`/consultations/${x.id}`)} render={(x) => <><div className="grow"><div className="strong truncate">{x.diagnosis || x.complaint || "Consultation"}</div><div className="small muted">{fmtDate(x.consult_date)} · {x.doctor_name}</div></div><StatusBadge status={x.status} /></>} />
              </Card>
              <Card title="Treatment plans" flush actions={can("clinical.write") && <Button size="sm" onClick={() => nav(`/treatment-plans/new?patient=${p.id}`)}>New</Button>}>
                <RecordList path={`/api/treatment-plans${qs({ patientId: p.id })}`} empty="No treatment plans" onOpen={(x) => nav(`/treatment-plans/${x.id}`)} render={(x) => <><div className="grow"><div className="strong truncate">{x.title}</div><div className="small muted">{x.plan_no} · est. {inr(x.estimate_paise)}</div></div><StatusBadge status={x.status} /></>} />
              </Card>
              <Card title="Prescriptions" flush actions={can("clinical.write") && <Button size="sm" onClick={() => nav(`/prescriptions/new?patient=${p.id}`)}>New</Button>}>
                <RecordList path={`/api/prescriptions${qs({ patientId: p.id })}`} empty="No prescriptions" onOpen={(x) => nav(`/prescriptions/${x.id}`)} render={(x) => <><div className="grow"><div className="strong">{x.rx_no}</div><div className="small muted">{fmtDate(x.rx_date)} · {x.doctor_name}</div></div><StatusBadge status={x.status} /></>} />
              </Card>
              <Card title="Referrals" flush actions={can("clinical.write") && <Button size="sm" onClick={() => nav(`/referrals/new?patient=${p.id}`)}>New</Button>}>
                <RecordList path={`/api/referrals${qs({ patientId: p.id })}`} empty="No referrals" onOpen={(x) => nav(`/referrals/${x.id}`)} render={(x) => <><div className="grow"><div className="strong truncate">{x.specialist_name}</div><div className="small muted">{x.ref_no} · {fmtDate(x.ref_date)}</div></div><StatusBadge status={x.status} /></>} />
              </Card>
            </div>
          )}
          {tab === "history" && clinical && <div className="grid grid-2"><MedicalHistoryPanel patientId={p.id} /><DentalHistoryPanel patientId={p.id} /></div>}
          {tab === "documents" && <AttachmentsPanel patientId={p.id} />}
          {tab === "billing" && (
            <Card flush title="Invoices" actions={can("billing.write") && <Button size="sm" variant="primary" onClick={() => nav(`/billing?patient=${p.id}`)}>New bill / payment</Button>}>
              <Async q={bills}>{(d) => <DataTable rows={d.invoices} rowKey={(i) => i.id} onRowClick={(i) => nav(`/invoices/${i.id}`)} empty={<Empty title="No invoices" />} columns={[
                { key: "n", label: "Invoice", primary: true, render: (i) => <><div className="cell-main">{i.invoice_no}</div><div className="cell-sub">{fmtDate(i.invoice_date)}</div></> },
                { key: "t", label: "Total", className: "right num", render: (i) => inr(i.total_paise) },
                { key: "p", label: "Paid", className: "right num", render: (i) => inr(i.paid_paise) },
                { key: "b", label: "Balance", className: "right num", render: (i) => inr(Math.max(0, i.balance_paise)) },
                { key: "s", label: "Status", render: (i) => i.status === "void" ? <StatusBadge status="void" /> : i.balance_paise <= 0 ? <Badge tone="ok">Paid</Badge> : i.paid_paise > 0 ? <Badge tone="warn">Partial</Badge> : <Badge tone="danger">Unpaid</Badge> },
              ]} />}</Async>
            </Card>
          )}
          {tab === "appointments" && (
            <Card flush title="Appointments" actions={can("appointments.write") && <Button size="sm" onClick={() => nav(`/appointments?new=1&patient=${p.id}`)}>Book</Button>}>
              <Async q={appts}>{(d) => <DataTable rows={d.appointments} rowKey={(a) => a.id} empty={<Empty title="No appointments" />} columns={[
                { key: "d", label: "Date", primary: true, render: (a) => <><div className="cell-main">{fmtDate(a.date)} · {a.start_time}</div><div className="cell-sub">{a.appt_no}</div></> },
                { key: "doc", label: "Doctor", render: (a) => a.doctor_name ?? "Any" },
                { key: "r", label: "Reason", render: (a) => a.reason || "—" },
                { key: "s", label: "Status", render: (a) => <ApptBadge status={a.status} /> },
              ]} />}</Async>
            </Card>
          )}
        </div>
        <NewChartModal open={newChart} onClose={() => setNewChart(false)} patientId={p.id} />
      </>
    )}</Async>
  );
}

export function NewChartModal({ open, onClose, patientId, caseSheetId }: { open: boolean; onClose: () => void; patientId: string; caseSheetId?: string }) {
  const nav = useNavigate();
  const onErr = useErrorHandler();
  const [dentition, setDentition] = useState("permanent");
  const [copy, setCopy] = useState(true);
  const [create, busy] = useAction(async () => {
    try { const r = await api.post<{ id: string }>("/api/dental-charts", { patientId, caseSheetId: caseSheetId ?? null, dentition, copyFromLatest: copy }); onClose(); nav(`/dental-charts/${r.id}`); } catch (e) { onErr(e); }
  });
  return (
    <Modal open={open} onClose={onClose} title="New dental chart" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={create}>Create chart</Button></>}>
      <div className="stack">
        <Select label="Dentition" value={dentition} onChange={(e) => setDentition(e.target.value)} options={[{ value: "permanent", label: "Permanent (32 teeth)" }, { value: "primary", label: "Primary (20 teeth)" }, { value: "mixed", label: "Mixed dentition" }]} />
        <label className="check"><input type="checkbox" checked={copy} onChange={(e) => setCopy(e.target.checked)} />Carry forward conditions from the last approved chart</label>
      </div>
    </Modal>
  );
}
