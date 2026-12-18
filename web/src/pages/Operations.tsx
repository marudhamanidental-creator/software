import { Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { TREATMENT_CATEGORIES } from "../../../shared/domain";
import { api } from "../lib/api";
import { useAuth, useErrorHandler, useToast } from "../lib/app";
import { fmtDate, inr } from "../lib/format";
import { useAction, useApi } from "../lib/hooks";
import { Alert, Async, Badge, Button, Card, clearDoctorCache, DataTable, Empty, Input, Modal, MoneyInput, PageHeader, Select, useConfirm, type Doctor } from "../components/ui";

const GST_RATES = [0, 500, 1200, 1800, 2800];

const DAYS = [["mon", "Mon"], ["tue", "Tue"], ["wed", "Wed"], ["thu", "Thu"], ["fri", "Fri"], ["sat", "Sat"], ["sun", "Sun"]] as const;

// ─────────── Doctors ───────────
export function DoctorsPage() {
  const { can } = useAuth();
  const toast = useToast();
  const onErr = useErrorHandler();
  const q = useApi<{ doctors: Doctor[] }>("/api/doctors");
  const [edit, setEdit] = useState<Partial<Doctor> | null>(null);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [save, busy] = useAction(async () => {
    if (!edit) return;
    const availability: Record<string, string[]> = {};
    for (const [k] of DAYS) availability[k] = edit.availability?.[k] ?? ["10:00", "21:30"];
    const body = { name: edit.name ?? "", qualification: edit.qualification ?? "", specialization: edit.specialization ?? "", registrationNo: edit.registration_no ?? "", phone: edit.phone ?? "", email: edit.email ?? "", signatureLine: edit.signature_line ?? "", color: edit.color ?? "#4F7C76", availability, availableToday: !!edit.available_today, active: edit.active === undefined ? true : !!edit.active };
    try {
      if (edit.id) await api.put(`/api/doctors/${edit.id}`, body); else await api.post("/api/doctors", body);
      clearDoctorCache(); toast("Doctor saved", "success"); setEdit(null); q.reload();
    } catch (e) { setErrs(onErr(e)); }
  });
  const setDay = (k: string, v: string[] | null) => setEdit((e) => ({ ...e!, availability: { ...(e!.availability ?? {}), [k]: v ?? [] } }));
  return (
    <>
      <PageHeader title="Doctors" subtitle="Doctor profiles, weekly availability and signature details used on prescriptions and letters."
        actions={can("doctors.write") && <Button variant="primary" icon={<Plus />} onClick={() => { setErrs({}); setEdit({ active: 1, available_today: 1, color: "#4F7C76", availability: {} }); }}>Add doctor</Button>} />
      <Async q={q}>{(d) => (
        <div className="grid grid-2">{d.doctors.map((doc) => (
          <Card key={doc.id} title={<div className="row"><span className="avatar" style={{ background: doc.color }}>{doc.name.replace(/^Dr\.?\s*/i, "")[0]}</span><div><h2>{doc.name}</h2><div className="small muted">{[doc.qualification, doc.specialization].filter(Boolean).join(" · ")}</div></div></div>}
            actions={<>{!doc.active && <Badge>Inactive</Badge>}<Badge tone={doc.available_today ? "ok" : ""}>{doc.available_today ? "Available today" : "Away today"}</Badge>{can("doctors.write") && <Button size="sm" icon={<Pencil />} aria-label="Edit" onClick={() => { setErrs({}); setEdit(doc); }} />}</>}>
            <dl className="kv">
              <div><dt>Registration no.</dt><dd>{doc.registration_no || "—"}</dd></div>
              <div><dt>Phone</dt><dd>{doc.phone || "—"}</dd></div>
              <div><dt>Weekly hours</dt><dd className="small">{DAYS.map(([k, l]) => { const v = doc.availability?.[k]; return <div key={k}>{l}: {v && v.length === 0 ? "Off" : v?.length === 2 ? `${v[0]}–${v[1]}` : "Clinic hours"}</div>; })}</dd></div>
            </dl>
          </Card>))}
        </div>
      )}</Async>
      <Modal open={!!edit} onClose={() => setEdit(null)} wide title={edit?.id ? `Edit ${edit.name}` : "Add doctor"} footer={<><Button onClick={() => setEdit(null)}>Cancel</Button><Button variant="primary" busy={busy} onClick={save}>Save</Button></>}>
        {edit && <div className="stack">
          <div className="form-grid">
            <Input label="Full name" required value={edit.name ?? ""} onChange={(e) => setEdit({ ...edit, name: e.target.value })} error={errs.name} maxLength={100} placeholder="Dr. …" />
            <Input label="Qualification" value={edit.qualification ?? ""} onChange={(e) => setEdit({ ...edit, qualification: e.target.value })} maxLength={100} placeholder="BDS, MDS" />
            <Input label="Specialisation" value={edit.specialization ?? ""} onChange={(e) => setEdit({ ...edit, specialization: e.target.value })} maxLength={100} />
            <Input label="Dental Council registration no." value={edit.registration_no ?? ""} onChange={(e) => setEdit({ ...edit, registration_no: e.target.value })} maxLength={50} />
            <Input label="Phone" value={edit.phone ?? ""} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} error={errs.phone} maxLength={20} />
            <Input label="Email" type="email" value={edit.email ?? ""} onChange={(e) => setEdit({ ...edit, email: e.target.value })} error={errs.email} maxLength={200} />
            <Input label="Signature line on documents" value={edit.signature_line ?? ""} onChange={(e) => setEdit({ ...edit, signature_line: e.target.value })} maxLength={150} />
            <Input label="Calendar colour" type="color" value={edit.color ?? "#4F7C76"} onChange={(e) => setEdit({ ...edit, color: e.target.value })} />
          </div>
          <div className="field"><label>Weekly availability</label>
            <div className="stack-sm">{DAYS.map(([k, l]) => { const v = edit.availability?.[k]; const off = !!v && v.length === 0; return (
              <div key={k} className="row"><span style={{ width: 40 }}>{l}</span>
                <label className="check small"><input type="checkbox" checked={!off} onChange={(e) => setDay(k, e.target.checked ? ["10:00", "21:30"] : null)} />Working</label>
                {!off && <><input className="input" type="time" style={{ width: 120 }} aria-label={`${l} start`} value={v?.[0] ?? "10:00"} onChange={(e) => setDay(k, [e.target.value, v?.[1] ?? "21:30"])} /><span>to</span><input className="input" type="time" style={{ width: 120 }} aria-label={`${l} end`} value={v?.[1] ?? "21:30"} onChange={(e) => setDay(k, [v?.[0] ?? "10:00", e.target.value])} /></>}
              </div>); })}</div>
          </div>
          <div className="row"><label className="check"><input type="checkbox" checked={!!edit.available_today} onChange={(e) => setEdit({ ...edit, available_today: e.target.checked ? 1 : 0 })} />Available today</label><label className="check"><input type="checkbox" checked={edit.active === undefined || !!edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked ? 1 : 0 })} />Active</label></div>
        </div>}
      </Modal>
    </>
  );
}

// ─────────── Staff ───────────
export function StaffPage() {
  const { can } = useAuth();
  const toast = useToast();
  const onErr = useErrorHandler();
  const q = useApi<{ staff: any[] }>("/api/staff");
  const users = useApi<{ users: any[] }>(can("users.manage") ? "/api/users" : null);
  const [edit, setEdit] = useState<any | null>(null);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [save, busy] = useAction(async () => {
    const body = { name: edit.name ?? "", designation: edit.designation ?? "", phone: edit.phone ?? "", email: edit.email ?? "", userId: edit.user_id || null, joinedOn: edit.joined_on ?? "", active: edit.active === undefined ? true : !!edit.active };
    try { if (edit.id) await api.put(`/api/staff/${edit.id}`, body); else await api.post("/api/staff", body); toast("Staff saved", "success"); setEdit(null); q.reload(); } catch (e) { setErrs(onErr(e)); }
  });
  return (
    <>
      <PageHeader title="Staff" subtitle="Clinic team records. Sign-in accounts are managed under User Management." actions={can("staff.write") && <Button variant="primary" icon={<Plus />} onClick={() => { setErrs({}); setEdit({ active: 1 }); }}>Add staff</Button>} />
      <Card flush><Async q={q}>{(d) => <DataTable rows={d.staff} rowKey={(s) => s.id} onRowClick={can("staff.write") ? (s) => { setErrs({}); setEdit(s); } : undefined} empty={<Empty title="No staff records" />} columns={[
        { key: "n", label: "Name", primary: true, render: (s) => <><div className="cell-main">{s.name}</div><div className="cell-sub">{s.designation}</div></> },
        { key: "p", label: "Phone", render: (s) => s.phone || "—" },
        { key: "u", label: "Login", render: (s) => s.username ?? <span className="muted">None</span> },
        { key: "j", label: "Joined", render: (s) => fmtDate(s.joined_on), hideMobile: true },
        { key: "a", label: "Status", render: (s) => <Badge tone={s.active ? "ok" : ""}>{s.active ? "Active" : "Inactive"}</Badge> },
      ]} />}</Async></Card>
      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? "Edit staff" : "Add staff"} footer={<><Button onClick={() => setEdit(null)}>Cancel</Button><Button variant="primary" busy={busy} onClick={save}>Save</Button></>}>
        {edit && <div className="form-grid">
          <Input label="Name" value={edit.name ?? ""} onChange={(e) => setEdit({ ...edit, name: e.target.value })} error={errs.name} maxLength={100} />
          <Input label="Designation" value={edit.designation ?? ""} onChange={(e) => setEdit({ ...edit, designation: e.target.value })} error={errs.designation} maxLength={100} placeholder="Receptionist, Dental assistant…" />
          <Input label="Phone" value={edit.phone ?? ""} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} error={errs.phone} maxLength={20} />
          <Input label="Email" value={edit.email ?? ""} onChange={(e) => setEdit({ ...edit, email: e.target.value })} error={errs.email} maxLength={200} />
          <Input label="Joined on" type="date" value={edit.joined_on ?? ""} onChange={(e) => setEdit({ ...edit, joined_on: e.target.value })} />
          <Select label="Linked login" value={edit.user_id ?? ""} onChange={(e) => setEdit({ ...edit, user_id: e.target.value })} placeholder="None" options={(users.data?.users ?? []).map((u) => ({ value: u.id, label: `${u.full_name} (${u.username})` }))} />
          <label className="check"><input type="checkbox" checked={edit.active === undefined || !!edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked ? 1 : 0 })} />Active</label>
        </div>}
      </Modal>
    </>
  );
}

// ─────────── Treatment catalogue ───────────
export function CataloguePage() {
  const { can } = useAuth();
  const toast = useToast();
  const onErr = useErrorHandler();
  const q = useApi<{ items: any[] }>("/api/catalogue");
  const st = useApi<{ settings: { billing?: { taxEnabled?: boolean; defaultGstBp?: number } } }>("/api/settings");
  const defaultBp = st.data?.settings.billing?.defaultGstBp ?? 1800;
  const confirm = useConfirm();
  const [allBp, setAllBp] = useState(1800);
  const [setAll, allBusy] = useAction(async () => {
    const n = (q.data?.items ?? []).filter((i) => i.tax_bp !== allBp).length;
    if (!n) { toast(`All treatments are already at ${allBp ? `${allBp / 100}%` : "0% (exempt)"}`, "info"); return; }
    if (!(await confirm({ title: `Set GST to ${allBp ? `${allBp / 100}%` : "0% (exempt)"} on all treatments?`, body: `${n} treatment${n === 1 ? "" : "s"} will change. Bills already made keep their GST. New bills use the new rate. You can still change any single treatment afterwards.` }))) return;
    try { const r = await api.put<{ changed: number }>("/api/catalogue-gst", { taxBp: allBp }); toast(`GST updated on ${r.changed} treatment${r.changed === 1 ? "" : "s"}`, "success"); q.reload(); } catch (e) { onErr(e); }
  });
  const [edit, setEdit] = useState<any | null>(null);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState("");
  const [save, busy] = useAction(async () => {
    const body = { code: (edit.code ?? "").toUpperCase(), name: edit.name ?? "", category: edit.category ?? "Other", pricePaise: edit.price_paise ?? 0, taxBp: Math.round(Number(edit.taxPct ?? (edit.tax_bp ?? 0) / 100) * 100), active: edit.active === undefined ? true : !!edit.active };
    try { if (edit.id) await api.put(`/api/catalogue/${edit.id}`, body); else await api.post("/api/catalogue", body); toast("Treatment saved", "success"); setEdit(null); q.reload(); } catch (e) { setErrs(onErr(e)); }
  });
  const rows = (q.data?.items ?? []).filter((i) => !filter || i.category === filter);
  return (
    <>
      <PageHeader title="Treatment Price List" subtitle="Treatments, fees and GST rates used on bills. Changes apply to new bills only."
        actions={can("catalogue.write") && <Button variant="primary" icon={<Plus />} onClick={() => { setErrs({}); setEdit({ active: 1, category: "Consultation", price_paise: 0, tax_bp: defaultBp }); }}>Add treatment</Button>} />
      <Card flush>
        <div className="filters">
          <Select label="Category" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="All categories" options={TREATMENT_CATEGORIES.map((c) => ({ value: c, label: c }))} />
          {can("catalogue.write") && <>
            <Select label="GST for all treatments" value={String(allBp)} onChange={(e) => setAllBp(Number(e.target.value))} options={GST_RATES.map((bp) => ({ value: String(bp), label: bp ? `${bp / 100}%` : "0% (exempt)" }))} />
            <div className="field" style={{ alignSelf: "flex-end" }}><Button busy={allBusy} onClick={setAll}>Apply to all</Button></div>
          </>}
        </div>
        {st.data && !st.data.settings.billing?.taxEnabled && <div className="card-body" style={{ paddingTop: 0 }}><Alert tone="info">GST is switched off in Settings → Billing, so these rates are not charged yet.</Alert></div>}
        <Async q={q}>{() => <DataTable rows={rows} rowKey={(i) => i.id} onRowClick={can("catalogue.write") ? (i) => { setErrs({}); setEdit(i); } : undefined} empty={<Empty title="No treatments" />} columns={[
          { key: "n", label: "Treatment", primary: true, render: (i) => <><div className="cell-main">{i.name}</div><div className="cell-sub">{i.code}</div></> },
          { key: "c", label: "Category", render: (i) => i.category },
          { key: "p", label: "Price", className: "right num", render: (i) => inr(i.price_paise) },
          { key: "t", label: "GST", render: (i) => i.tax_bp ? `${(i.tax_bp / 100).toFixed(i.tax_bp % 100 ? 2 : 0)}%` : "0% (exempt)" },
          { key: "a", label: "Status", render: (i) => <Badge tone={i.active ? "ok" : ""}>{i.active ? "Active" : "Hidden"}</Badge> },
        ]} />}</Async>
      </Card>
      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? "Edit treatment" : "Add treatment"} footer={<><Button onClick={() => setEdit(null)}>Cancel</Button><Button variant="primary" busy={busy} onClick={save}>Save</Button></>}>
        {edit && <div className="form-grid">
          <Input label="Code" value={edit.code ?? ""} onChange={(e) => setEdit({ ...edit, code: e.target.value.toUpperCase() })} error={errs.code} maxLength={12} placeholder="RCT-M" />
          <Select label="Category" value={edit.category} onChange={(e) => setEdit({ ...edit, category: e.target.value })} options={TREATMENT_CATEGORIES.map((c) => ({ value: c, label: c }))} />
          <Input wrapClass="full" label="Name" value={edit.name ?? ""} onChange={(e) => setEdit({ ...edit, name: e.target.value })} error={errs.name} maxLength={120} />
          <MoneyInput label="Price" valuePaise={edit.price_paise ?? 0} onChange={(v) => setEdit({ ...edit, price_paise: v })} error={errs.pricePaise} />
          <Select label="GST" value={String(Math.round(Number(edit.taxPct ?? (edit.tax_bp ?? 0) / 100) * 100))} onChange={(e) => setEdit({ ...edit, taxPct: String(Number(e.target.value) / 100) })} options={[...new Set([...GST_RATES, edit.tax_bp ?? 0])].sort((a, b) => a - b).map((bp) => ({ value: String(bp), label: bp ? `${bp / 100}%` : "0% (exempt)" }))} help="Used only when GST is on in Settings → Billing." error={errs.taxBp} />
          <label className="check"><input type="checkbox" checked={edit.active === undefined || !!edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked ? 1 : 0 })} />Active (shown when billing)</label>
        </div>}
      </Modal>
    </>
  );
}
