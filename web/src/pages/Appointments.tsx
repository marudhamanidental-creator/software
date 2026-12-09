import { CalendarPlus, ChevronLeft, ChevronRight, Globe, Link2, Printer, UserPlus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { APPOINTMENT_STATUS_LABELS, APPOINTMENT_TRANSITIONS, type AppointmentStatus } from "../../../shared/domain";
import { api, ApiError, qs } from "../lib/api";
import { useAuth, useErrorHandler, useToast } from "../lib/app";
import { addDays, fmtDate, fmtTime, istToday } from "../lib/format";
import { useAction, useApi, useMediaQuery } from "../lib/hooks";
import { Alert, ApptBadge, Async, Badge, Button, Card, DataTable, DoctorSelect, Empty, Input, Modal, PageHeader, PatientPicker, Segmented, Select, TextArea, useDoctors, usePatientParam, type PatientLite } from "../components/ui";

export interface Appt { id: string; appt_no: string; patient_id: string | null; patient_name: string | null; patient_no: string | null; patient_mobile: string | null; request_name: string; request_mobile: string; request_email?: string; doctor_id: string | null; doctor_name: string | null; doctor_color?: string; date: string; start_time: string; duration_min: number; kind: string; status: AppointmentStatus; reason: string; notes: string; source: string; cancel_reason?: string }

const mondayOf = (d: string) => { const day = new Date(`${d}T00:00:00Z`).getUTCDay(); return addDays(d, -((day + 6) % 7)); };
const toMin = (s: string) => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };

// ─────────── Booking / edit modal ───────────
export function AppointmentForm({ open, onClose, onSaved, appt, initialDate, initialTime, initialPatient }: { open: boolean; onClose: () => void; onSaved: () => void; appt?: Appt | null; initialDate?: string; initialTime?: string; initialPatient?: PatientLite | null }) {
  const onErr = useErrorHandler();
  const toast = useToast();
  const [patient, setPatient] = useState<PatientLite | null>(null);
  const [f, setF] = useState({ requestName: "", requestMobile: "", doctorId: "", date: istToday(), startTime: "", durationMin: 30, kind: "scheduled", reason: "", notes: "" });
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [clash, setClash] = useState<string>("");
  useEffect(() => {
    if (!open) return;
    setErrs({}); setClash("");
    if (appt) {
      setPatient(appt.patient_id ? { id: appt.patient_id, name: appt.patient_name ?? "", patient_no: appt.patient_no ?? "", mobile: appt.patient_mobile ?? "", gender: "" } : null);
      setF({ requestName: appt.request_name, requestMobile: appt.request_mobile, doctorId: appt.doctor_id ?? "", date: appt.date, startTime: appt.start_time, durationMin: appt.duration_min, kind: appt.kind, reason: appt.reason, notes: appt.notes });
    } else {
      setPatient(initialPatient ?? null);
      setF({ requestName: "", requestMobile: "", doctorId: "", date: initialDate ?? istToday(), startTime: initialTime ?? "", durationMin: 30, kind: "scheduled", reason: "", notes: "" });
    }
  }, [open, appt, initialDate, initialTime, initialPatient]);
  const slots = useApi<{ closed: boolean; slots: { time: string; available: boolean }[] }>(open && f.date ? `/api/appointments/slots${qs({ date: f.date, doctorId: f.doctorId })}` : null);
  const [save, busy] = useAction(async (allowOverlap = false) => {
    setErrs({});
    const body = { patientId: patient?.id ?? null, requestName: f.requestName, requestMobile: f.requestMobile, doctorId: f.doctorId || null, date: f.date, startTime: f.startTime, durationMin: Number(f.durationMin), kind: f.kind, reason: f.reason, notes: f.notes, allowOverlap };
    if (!f.startTime) { setErrs({ startTime: "Choose a time" }); return; }
    try {
      if (appt) { const { kind: _k, ...rest } = body; await api.put(`/api/appointments/${appt.id}`, rest); toast("Appointment updated", "success"); }
      else { const r = await api.post<{ apptNo: string }>("/api/appointments", body); toast(`Booked ${r.apptNo}`, "success"); }
      onSaved(); onClose();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.data.clashes) { setClash(e.message); return; }
      setErrs(onErr(e));
    }
  });
  const walkIn = f.kind === "walk_in";
  return (
    <Modal open={open} onClose={onClose} wide title={appt ? `Edit ${appt.appt_no}` : "Book appointment"}
      footer={<><Button onClick={onClose}>Cancel</Button>{clash && <Button variant="danger" busy={busy} onClick={() => save(true)}>Double-book anyway</Button>}<Button variant="primary" busy={busy} onClick={() => save(false)}>{appt ? "Save changes" : walkIn ? "Check in walk-in" : "Book"}</Button></>}>
      <div className="stack">
        {!appt && <Segmented label="Type" value={f.kind} onChange={(v) => setF({ ...f, kind: v, date: v === "walk_in" ? istToday() : f.date })} options={[{ value: "scheduled", label: "Scheduled" }, { value: "walk_in", label: "Walk-in" }, { value: "follow_up", label: "Follow-up" }]} />}
        <PatientPicker value={patient} onChange={setPatient} error={errs.patientId} />
        {!patient && (
          <div className="form-grid">
            <Input label="Or name (not yet registered)" value={f.requestName} onChange={(e) => setF({ ...f, requestName: e.target.value })} maxLength={100} help={walkIn ? "Walk-ins must be registered before check-in" : undefined} />
            <Input label="Mobile" inputMode="numeric" value={f.requestMobile} onChange={(e) => setF({ ...f, requestMobile: e.target.value })} maxLength={14} />
          </div>
        )}
        <div className="form-grid">
          <DoctorSelect value={f.doctorId} onChange={(v) => setF({ ...f, doctorId: v })} allowEmpty="Any available doctor" />
          <Input label="Date" type="date" value={f.date} min={walkIn ? undefined : istToday()} onChange={(e) => setF({ ...f, date: e.target.value, startTime: "" })} required disabled={walkIn} />
        </div>
        <div className="field">
          <label>Time{errs.startTime && <span className="err"> — {errs.startTime}</span>}</label>
          {slots.loading ? <div className="small muted">Loading slots…</div> : slots.data?.closed ? <Alert tone="warn">The clinic {f.doctorId ? "or this doctor " : ""}is not available on this day.</Alert> : (
            <div className="chip-select" role="radiogroup" aria-label="Available times">
              {(slots.data?.slots ?? []).map((s) => (
                <button key={s.time} type="button" role="radio" aria-checked={f.startTime === s.time} className={f.startTime === s.time ? "on" : ""} disabled={!s.available && f.startTime !== s.time && !walkIn}
                  style={!s.available ? { opacity: 0.45, textDecoration: "line-through" } : undefined} onClick={() => setF({ ...f, startTime: s.time })}>{fmtTime(s.time)}</button>
              ))}
            </div>
          )}
          <div className="row" style={{ marginTop: 8 }}><span className="small muted">Other time:</span><input className="input" type="time" style={{ width: 130 }} value={f.startTime} onChange={(e) => setF({ ...f, startTime: e.target.value })} aria-label="Custom time" /></div>
        </div>
        {clash && <Alert tone="warn">{clash}</Alert>}
        <div className="form-grid">
          <Select label="Duration" value={String(f.durationMin)} onChange={(e) => setF({ ...f, durationMin: Number(e.target.value) })} options={[15, 30, 45, 60, 90, 120].map((m) => ({ value: String(m), label: `${m} minutes` }))} />
          <Input label="Reason / treatment" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} maxLength={300} />
          <TextArea wrapClass="full" label="Notes" rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} maxLength={1000} />
        </div>
      </div>
    </Modal>
  );
}

// ─────────── Appointment detail / status actions ───────────
const NEXT_LABEL: Partial<Record<AppointmentStatus, string>> = { confirmed: "Confirm", checked_in: "Check in", in_consultation: "Start consultation", completed: "Mark completed", cancelled: "Cancel", no_show: "Mark no-show", pending: "Back to pending" };
export function AppointmentDetail({ appt, onClose, onChanged }: { appt: Appt | null; onClose: () => void; onChanged: () => void }) {
  const { can } = useAuth();
  const toast = useToast();
  const onErr = useErrorHandler();
  const nav = useNavigate();
  const [cancel, setCancel] = useState(false);
  const [reason, setReason] = useState("");
  const [edit, setEdit] = useState(false);
  const [link, setLink] = useState<PatientLite | null>(null);
  useEffect(() => { setCancel(false); setReason(""); setLink(null); }, [appt?.id]);
  const [setStatus, busy] = useAction(async (status: AppointmentStatus) => {
    if (!appt) return;
    try { await api.post(`/api/appointments/${appt.id}/status`, { status, reason }); toast(`${APPOINTMENT_STATUS_LABELS[status]}`, "success"); onChanged(); onClose(); } catch (e) { onErr(e); }
  });
  const [doLink, linking] = useAction(async () => {
    if (!appt || !link) return;
    try { await api.post(`/api/appointments/${appt.id}/link-patient`, { patientId: link.id }); toast("Patient linked", "success"); onChanged(); onClose(); } catch (e) { onErr(e); }
  });
  if (!appt) return null;
  const next = APPOINTMENT_TRANSITIONS[appt.status] ?? [];
  const writable = can("appointments.write");
  return (
    <>
      <Modal open={!!appt && !edit} onClose={onClose} title={`${appt.appt_no} · ${fmtDate(appt.date)} ${fmtTime(appt.start_time)}`}
        footer={writable ? <div className="row" style={{ justifyContent: "flex-end", width: "100%" }}>
          {!["completed", "cancelled", "no_show"].includes(appt.status) && <Button onClick={() => setEdit(true)}>Reschedule / edit</Button>}
          {next.filter((s) => s !== "cancelled").map((s) => <Button key={s} variant={s === "checked_in" || s === "completed" || s === "confirmed" ? "primary" : "secondary"} busy={busy} onClick={() => setStatus(s)}>{NEXT_LABEL[s] ?? s}</Button>)}
          {next.includes("cancelled") && <Button variant="danger" onClick={() => setCancel(true)}>Cancel</Button>}
        </div> : undefined}>
        <div className="stack">
          <div className="row-between"><ApptBadge status={appt.status} />{appt.source === "website" && <Badge tone="gold"><Globe size={12} /> Website request</Badge>}</div>
          <dl className="kv">
            <div><dt>Patient</dt><dd>{appt.patient_name ?? appt.request_name}{appt.patient_no && <div className="small muted">{appt.patient_no}</div>}</dd></div>
            <div><dt>Mobile</dt><dd>{appt.patient_mobile || appt.request_mobile || "—"}</dd></div>
            <div><dt>Doctor</dt><dd>{appt.doctor_name ?? "Any"}</dd></div>
            <div><dt>Duration</dt><dd>{appt.duration_min} min</dd></div>
            <div><dt>Type</dt><dd>{appt.kind.replace("_", " ")}</dd></div>
            <div><dt>Reason</dt><dd>{appt.reason || "—"}</dd></div>
          </dl>
          {appt.notes && <div><div className="small muted">Notes</div><div className="pre">{appt.notes}</div></div>}
          {appt.cancel_reason && <Alert tone="warn">Cancelled: {appt.cancel_reason}</Alert>}
          {!appt.patient_id && writable && (
            <Card title="Link to a patient profile">
              <div className="stack-sm">
                <p className="small muted">Before check-in, link this booking to an existing patient — or register them.</p>
                <PatientPicker value={link} onChange={setLink} label="Existing patient" />
                <div className="row">
                  <Button variant="primary" icon={<Link2 />} disabled={!link} busy={linking} onClick={doLink}>Link patient</Button>
                  <Button icon={<UserPlus />} onClick={() => nav(`/patients/new${qs({ name: appt.request_name, mobile: appt.request_mobile, appt: appt.id })}`)}>Register new patient</Button>
                </div>
              </div>
            </Card>
          )}
          {appt.patient_id && <div className="row"><Button size="sm" onClick={() => nav(`/patients/${appt.patient_id}`)}>Open patient file</Button>{can("billing.write") && <Button size="sm" onClick={() => nav(`/billing?patient=${appt.patient_id}`)}>Bill patient</Button>}</div>}
          {cancel && (
            <div className="stack-sm">
              <TextArea label="Cancellation reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} autoFocus />
              <div className="row"><Button onClick={() => setCancel(false)}>Keep appointment</Button><Button variant="danger" busy={busy} disabled={reason.trim().length < 3} onClick={() => setStatus("cancelled")}>Confirm cancellation</Button></div>
            </div>
          )}
        </div>
      </Modal>
      <AppointmentForm open={edit} appt={appt} onClose={() => setEdit(false)} onSaved={() => { onChanged(); onClose(); }} />
    </>
  );
}

// ─────────── Calendar page ───────────
export function AppointmentsPage() {
  const { can } = useAuth();
  const [sp, setSp] = useSearchParams();
  const mobile = useMediaQuery("(max-width: 767px)");
  const [view, setView] = useState<"week" | "day" | "list">(mobile ? "day" : "week");
  const [anchor, setAnchor] = useState(istToday());
  const [doctor, setDoctor] = useState("");
  const [status, setStatus] = useState(sp.get("status") ?? "");
  const [booking, setBooking] = useState<{ date?: string; time?: string } | null>(sp.get("new") ? {} : null);
  const [sel, setSel] = useState<Appt | null>(null);
  const [prefill] = usePatientParam(sp.get("patient"));
  useEffect(() => { if (mobile && view === "week") setView("day"); }, [mobile, view]);
  const from = view === "week" ? mondayOf(anchor) : view === "list" && status === "pending" ? istToday() : anchor;
  const to = view === "week" ? addDays(from, 6) : view === "list" ? addDays(from, status === "pending" ? 90 : 30) : anchor;
  const q = useApi<{ appointments: Appt[] }>(`/api/appointments${qs({ from, to, doctorId: doctor, status })}`);
  const settings = useApi<{ settings: { appointments?: { open: string; close: string; slotMinutes: number } } }>("/api/settings");
  const s = settings.data?.settings.appointments ?? { open: "10:00", close: "21:30", slotMinutes: 30 };
  const step = 30;
  const times = useMemo(() => { const out: string[] = []; for (let m = toMin(s.open); m < toMin(s.close); m += step) out.push(`${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`); return out; }, [s.open, s.close]);
  const days = view === "week" ? Array.from({ length: 7 }, (_, i) => addDays(from, i)) : [anchor];
  const appts = q.data?.appointments ?? [];
  const shift = (n: number) => setAnchor(addDays(anchor, view === "week" ? n * 7 : view === "list" ? n * 30 : n));
  const today = istToday();
  return (
    <>
      <PageHeader title="Appointments" subtitle="Calendar of bookings, walk-ins and website requests"
        actions={can("appointments.write") && <Button variant="primary" icon={<CalendarPlus />} onClick={() => setBooking({})}>Book appointment</Button>} />
      <Card flush>
        <div className="filters" style={{ alignItems: "center" }}>
          <div className="row">
            <Button size="sm" icon={<ChevronLeft />} aria-label="Previous" onClick={() => shift(-1)} />
            <Button size="sm" onClick={() => setAnchor(istToday())}>Today</Button>
            <Button size="sm" icon={<ChevronRight />} aria-label="Next" onClick={() => shift(1)} />
            <b className="nowrap">{view === "week" ? `${fmtDate(from, { day: "numeric", month: "short" })} – ${fmtDate(to)}` : view === "day" ? fmtDate(anchor, { weekday: "short", day: "numeric", month: "short", year: "numeric" }) : `${fmtDate(from)} – ${fmtDate(to)}`}</b>
          </div>
          <div className="row" style={{ marginLeft: "auto" }}>
            <Segmented label="View" value={view} onChange={setView} options={[...(mobile ? [] : [{ value: "week" as const, label: "Week" }]), { value: "day", label: "Day" }, { value: "list", label: "List" }]} />
          </div>
        </div>
        <div className="filters">
          <DoctorSelect value={doctor} onChange={setDoctor} allowEmpty="All doctors" />
          <Select label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setSp({}); if (e.target.value === "pending") setView("list"); }} placeholder="All statuses" options={Object.entries(APPOINTMENT_STATUS_LABELS).map(([value, label]) => ({ value, label }))} />
          <Input label="Go to date" type="date" value={anchor} onChange={(e) => e.target.value && setAnchor(e.target.value)} />
        </div>
        <Async q={q}>{() => view === "list" ? (
          <DataTable rows={appts} rowKey={(a) => a.id} onRowClick={setSel} empty={<Empty title="No appointments in this period" />} columns={[
            { key: "when", label: "When", primary: true, render: (a) => <><div className="cell-main">{fmtDate(a.date, { weekday: "short", day: "numeric", month: "short" })} · {fmtTime(a.start_time)}</div><div className="cell-sub">{a.appt_no}</div></> },
            { key: "p", label: "Patient", render: (a) => <><div>{a.patient_name ?? a.request_name}</div><div className="cell-sub">{a.patient_mobile || a.request_mobile}</div></> },
            { key: "d", label: "Doctor", render: (a) => a.doctor_name ?? "Any" },
            { key: "r", label: "Reason", render: (a) => a.reason || "—", hideMobile: true },
            { key: "s", label: "Status", render: (a) => <div className="row"><ApptBadge status={a.status} />{a.source === "website" && <Badge tone="gold">Web</Badge>}</div> },
          ]} />
        ) : (
          <div className="table-wrap" style={{ maxHeight: "70vh", overflow: "auto" }}>
            <div className="cal-grid" style={{ ["--days" as any]: days.length }}>
              <div className="cal-head" />
              {days.map((d) => <div key={d} className={`cal-head ${d === today ? "today" : ""}`}>{fmtDate(d, { weekday: "short", day: "numeric", month: "short" })}</div>)}
              {times.map((t) => (
                <FragmentRow key={t} t={t} days={days} appts={appts} step={step} onSlot={(d) => can("appointments.write") && d >= today && setBooking({ date: d, time: t })} onPick={setSel} />
              ))}
            </div>
          </div>
        )}</Async>
      </Card>
      <AppointmentForm open={!!booking} onClose={() => { setBooking(null); if (sp.get("new")) setSp({}); }} onSaved={q.reload} initialDate={booking?.date} initialTime={booking?.time} initialPatient={prefill} />
      <AppointmentDetail appt={sel} onClose={() => setSel(null)} onChanged={q.reload} />
    </>
  );
}

function FragmentRow({ t, days, appts, step, onSlot, onPick }: { t: string; days: string[]; appts: Appt[]; step: number; onSlot: (d: string) => void; onPick: (a: Appt) => void }) {
  const tm = toMin(t);
  return (
    <>
      <div className="cal-time">{t.endsWith(":00") ? fmtTime(t) : ""}</div>
      {days.map((d) => {
        const here = appts.filter((a) => a.date === d && toMin(a.start_time) >= tm && toMin(a.start_time) < tm + step);
        return (
          <div key={d} className="cal-cell" onClick={(e) => { if (e.target === e.currentTarget) onSlot(d); }} role="gridcell" aria-label={`${d} ${t}`}>
            {here.map((a, i) => (
              <button key={a.id} type="button" className={`cal-event ${a.status} ${a.source === "website" ? "web" : ""}`}
                style={{ top: 2 + i * 4, left: 3 + i * 6, height: Math.max(38, (a.duration_min / step) * 44 - 4), borderLeftColor: a.doctor_color || undefined, zIndex: 1 + i }}
                onClick={() => onPick(a)} title={`${fmtTime(a.start_time)} ${a.patient_name ?? a.request_name} — ${APPOINTMENT_STATUS_LABELS[a.status]}`}>
                <b className="truncate" style={{ display: "block" }}>{a.patient_name ?? a.request_name}</b>
                <span className="truncate" style={{ display: "block", opacity: 0.8 }}>{fmtTime(a.start_time)} · {APPOINTMENT_STATUS_LABELS[a.status]}</span>
              </button>
            ))}
          </div>
        );
      })}
    </>
  );
}

// ─────────── Daily schedule ───────────
export function SchedulePage() {
  const { can } = useAuth();
  const [sp] = useSearchParams();
  const [date, setDate] = useState(istToday());
  const doctors = useDoctors();
  const q = useApi<{ appointments: Appt[] }>(`/api/appointments${qs({ from: date, to: date })}`);
  const [sel, setSel] = useState<Appt | null>(null);
  const [booking, setBooking] = useState(false);
  useEffect(() => { const id = sp.get("appt"); if (id && q.data) { const a = q.data.appointments.find((x) => x.id === id); if (a) setSel(a); } }, [sp, q.data]);
  const appts = q.data?.appointments ?? [];
  const groups = [...doctors.filter((d) => d.active).map((d) => ({ id: d.id, name: d.name, color: d.color, available: !!d.available_today })), { id: "", name: "Unassigned", color: "var(--grey)", available: true }];
  const counts = (st: string[]) => appts.filter((a) => st.includes(a.status)).length;
  return (
    <>
      <PageHeader title="Daily schedule" subtitle={fmtDate(date, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
        actions={<>
          <Button icon={<ChevronLeft />} aria-label="Previous day" onClick={() => setDate(addDays(date, -1))} />
          <input className="input" type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} style={{ width: 160 }} aria-label="Date" />
          <Button icon={<ChevronRight />} aria-label="Next day" onClick={() => setDate(addDays(date, 1))} />
          <Button icon={<Printer />} onClick={() => window.open(`/print/schedule/${date}`, "_blank")}>Print</Button>
          {can("appointments.write") && <Button variant="primary" icon={<CalendarPlus />} onClick={() => setBooking(true)}>Add</Button>}
        </>} />
      <div className="grid grid-4" style={{ marginBottom: 16 }}>
        <div className="card stat"><div className="label">Booked</div><div className="value">{appts.filter((a) => a.status !== "cancelled").length}</div></div>
        <div className="card stat"><div className="label">Waiting / in chair</div><div className="value">{counts(["checked_in", "in_consultation"])}</div></div>
        <div className="card stat"><div className="label">Completed</div><div className="value">{counts(["completed"])}</div></div>
        <div className="card stat"><div className="label">No-show / cancelled</div><div className="value">{counts(["no_show", "cancelled"])}</div></div>
      </div>
      <Async q={q}>{() => (
        <div className="grid grid-2">
          {groups.map((g) => {
            const list = appts.filter((a) => (a.doctor_id ?? "") === g.id);
            if (!g.id && !list.length) return null;
            return (
              <Card key={g.id || "none"} flush title={<div className="row"><span style={{ width: 10, height: 10, borderRadius: 3, background: g.color }} /><h2>{g.name}</h2>{g.id && !g.available && <Badge>Away today</Badge>}</div>} actions={<span className="small muted">{list.length} booked</span>}>
                {list.length ? <ul className="list">{list.map((a) => (
                  <li key={a.id} style={{ cursor: "pointer", opacity: ["cancelled", "no_show"].includes(a.status) ? 0.55 : 1 }} onClick={() => setSel(a)}>
                    <span className="time-pill">{fmtTime(a.start_time)}</span>
                    <div className="grow"><div className="strong truncate">{a.patient_name ?? a.request_name}</div><div className="small muted truncate">{a.reason || a.kind.replace("_", " ")} · {a.duration_min} min</div></div>
                    <ApptBadge status={a.status} />
                  </li>))}</ul> : <Empty title="Nothing booked" />}
              </Card>
            );
          })}
        </div>
      )}</Async>
      <AppointmentForm open={booking} onClose={() => setBooking(false)} onSaved={q.reload} initialDate={date} />
      <AppointmentDetail appt={sel} onClose={() => setSel(null)} onChanged={q.reload} />
    </>
  );
}
