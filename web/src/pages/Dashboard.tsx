import { CalendarDays, CalendarPlus, Clock, Globe, HardDrive, IndianRupee, Receipt, TriangleAlert, UserPlus, Users } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import { useAuth, useErrorHandler, useToast } from "../lib/app";
import { bytes, fmtDate, fmtDateTime, fmtTime, inr, inr0, relTime, titleCase } from "../lib/format";
import { useApi } from "../lib/hooks";
import { ApptBadge, Async, Badge, Button, Card, Empty, PageHeader, Stat } from "../components/ui";

export function CollectionChart({ data }: { data: { d: string; total: number }[] }) {
  const max = Math.max(1, ...data.map((x) => x.total));
  const last = data[data.length - 1]?.d;
  return (
    <div className="bars" role="img" aria-label={`Daily collections for the last ${data.length} days`}>
      {data.map((x) => (
        <div className="bar-col" key={x.d}>
          <div className={`bar ${x.d === last ? "today" : ""}`} style={{ height: `${Math.max(1, (x.total / max) * 100)}%` }}>
            <span className="tip">{fmtDate(x.d, { day: "2-digit", month: "short" })}: {inr0(x.total)}</span>
          </div>
          <span className="lbl">{fmtDate(x.d, { day: "2-digit" })}</span>
        </div>
      ))}
    </div>
  );
}

export function DashboardPage() {
  const { me, can } = useAuth();
  const q = useApi<any>("/api/dashboard");
  const nav = useNavigate();
  const toast = useToast();
  const onErr = useErrorHandler();
  const toggleDoctor = async (id: string, v: boolean) => {
    try { await api.post(`/api/doctors/${id}/availability`, { availableToday: v }); toast(v ? "Marked available" : "Marked unavailable", "success"); q.reload(); } catch (e) { onErr(e); }
  };
  const hour = Number(new Date().toLocaleString("en-IN", { hour: "numeric", hour12: false, timeZone: "Asia/Kolkata" }));
  const greet = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  return (
    <>
      <PageHeader eyebrow={fmtDate(q.data?.today ?? null, { weekday: "long", day: "numeric", month: "long", year: "numeric" })} title={`${greet}, ${(me?.fullName ?? "").replace(/^(dr|mr|mrs|ms)\.?\s+/i, "").split(" ")[0]}`}
        actions={<>
          {can("appointments.write") && <Button icon={<CalendarPlus />} onClick={() => nav("/appointments?new=1")}>Book appointment</Button>}
          {can("patients.write") && <Button variant="primary" icon={<UserPlus />} onClick={() => nav("/patients/new")}>Register patient</Button>}
        </>} />
      <Async q={q}>{(d) => (
        <div className="stack">
          {d.storage && d.storage.level >= 1 && (
            <div className={`alert ${d.storage.level >= 2 ? "danger" : "warn"}`}><TriangleAlert /><div className="grow">Storage is at <b>{d.storage.usedPct.toFixed(1)}%</b> of the {bytes(d.storage.budgetBytes)} budget. <Link to="/storage">Review storage</Link></div></div>
          )}
          {d.counts.web_requests > 0 && can("appointments.write") && (
            <div className="alert info"><Globe /><div className="grow"><b>{d.counts.web_requests}</b> appointment request{d.counts.web_requests > 1 ? "s" : ""} from the website waiting for confirmation. <Link to="/appointments?status=pending">Review requests</Link></div></div>
          )}
          <div className="grid grid-4">
            <Stat icon={<CalendarDays />} label="Appointments today" value={d.counts.appts_today} hint={`${d.counts.appts_completed} completed · ${d.counts.in_clinic} in clinic`} />
            <Stat icon={<Users />} label="Total patients" value={d.counts.total_patients.toLocaleString("en-IN")} hint={`${d.counts.new_today} registered today`} />
            {d.money ? <>
              <Stat icon={<IndianRupee />} label="Collected today" value={inr0(d.money.todayRevenue)} hint={`This month ${inr0(d.money.monthRevenue)}`} />
              <Stat icon={<Receipt />} label="Outstanding dues" value={inr0(d.money.outstanding)} hint={`${d.money.outstandingInvoices} invoice${d.money.outstandingInvoices === 1 ? "" : "s"} · ${inr0(d.money.pendingToday)} from today`} />
            </> : <>
              <Stat icon={<Clock />} label="In clinic now" value={d.counts.in_clinic} hint="Checked in or in consultation" />
              <Stat icon={<CalendarDays />} label="Consultations completed" value={d.counts.consults_completed} hint="Today" />
            </>}
          </div>

          <div className="split">
            <div className="stack">
              {d.money && (
                <Card title="Daily collections" actions={can("reports.daily") && <Link className="small" to="/reports/daily-collections">Daily report</Link>}>
                  <CollectionChart data={d.chart} />
                  <p className="small muted" style={{ marginTop: 8 }}>Last 14 days, net of advance adjustments. Today is highlighted.</p>
                </Card>
              )}
              <Card title="Today's schedule" flush actions={<Link className="small" to="/schedule">Open daily schedule</Link>}>
                {d.schedule.length ? (
                  <ul className="list">{d.schedule.map((a: any) => (
                    <li key={a.id} className="clickable" style={{ cursor: "pointer" }} onClick={() => nav(`/schedule?appt=${a.id}`)}>
                      <span className="time-pill">{fmtTime(a.start_time)}</span>
                      <span style={{ width: 4, alignSelf: "stretch", borderRadius: 4, background: a.color || "var(--teal)" }} />
                      <div className="grow"><div className="strong truncate">{a.patient_name || "Unnamed request"}</div><div className="small muted truncate">{a.doctor_name ?? "Any doctor"} · {a.appt_no}{a.source === "website" ? " · Website" : ""}</div></div>
                      <ApptBadge status={a.status} />
                    </li>))}
                  </ul>
                ) : <Empty title="No appointments today" icon={<CalendarDays />} />}
              </Card>
              {d.money && (
                <Card title="Recent invoices" flush actions={<Link className="small" to="/invoices">All invoices</Link>}>
                  {d.invoices.length ? <ul className="list">{d.invoices.map((i: any) => (
                    <li key={i.id} style={{ cursor: "pointer" }} onClick={() => nav(`/invoices/${i.id}`)}>
                      <div className="grow"><div className="strong truncate">{i.patient_name}</div><div className="small muted">{i.invoice_no} · {relTime(i.created_at)}</div></div>
                      <div className="right"><div className="num strong">{inr(i.total_paise)}</div>{i.balance_paise > 0 ? <Badge tone="warn">Due {inr0(i.balance_paise)}</Badge> : <Badge tone="ok">Paid</Badge>}</div>
                    </li>))}</ul> : <Empty title="No invoices yet" />}
                </Card>
              )}
            </div>
            <div className="stack">
              <Card title="Doctor availability" flush>
                <ul className="list">{d.doctors.map((doc: any) => (
                  <li key={doc.id}>
                    <span className="avatar" style={{ background: doc.color }}>{doc.name.replace(/^Dr\.?\s*/i, "").slice(0, 1)}</span>
                    <div className="grow"><div className="strong truncate">{doc.name}</div><div className="small muted">{doc.booked} booked today</div></div>
                    {can("appointments.write")
                      ? <label className="check small"><input type="checkbox" checked={!!doc.available_today} onChange={(e) => toggleDoctor(doc.id, e.target.checked)} />{doc.available_today ? "Available" : "Away"}</label>
                      : <Badge tone={doc.available_today ? "ok" : ""}>{doc.available_today ? "Available" : "Away"}</Badge>}
                  </li>))}</ul>
              </Card>
              {d.followUps.length > 0 && (
                <Card title="Follow-ups (next 14 days)" flush>
                  <ul className="list">{d.followUps.map((f: any) => (
                    <li key={f.id} style={{ cursor: "pointer" }} onClick={() => nav(`/patients/${f.patient_id}`)}>
                      <span className="time-pill">{fmtDate(f.follow_up_date, { day: "2-digit", month: "short" })}</span>
                      <div className="grow"><div className="strong truncate">{f.patient_name}</div><div className="small muted truncate">{f.mobile} · {f.doctor_name}</div></div>
                      {f.booked ? <Badge tone="ok">Booked</Badge> : <Badge tone="gold">Not booked</Badge>}
                    </li>))}</ul>
                </Card>
              )}
              <Card title="Recent registrations" flush actions={<Link className="small" to="/patients">All patients</Link>}>
                {d.recentPatients.length ? <ul className="list">{d.recentPatients.map((p: any) => (
                  <li key={p.id} style={{ cursor: "pointer" }} onClick={() => nav(`/patients/${p.id}`)}>
                    <div className="grow"><div className="strong truncate">{p.name}</div><div className="small muted">{p.patient_no} · {p.mobile}</div></div>
                    <span className="small muted nowrap">{relTime(p.registered_at)}</span>
                  </li>))}</ul> : <Empty title="No patients yet" />}
              </Card>
              {d.lastBackup !== undefined && me?.role === "admin" && (
                <Card title="Cloud backup">
                  {d.lastBackup ? <div className="row-between"><div><div className="strong">{d.lastBackup.period.replace("_", "-")}</div><div className="small muted">{d.lastBackup.completed_at ? fmtDateTime(d.lastBackup.completed_at) : "In progress"}</div></div><Badge tone={d.lastBackup.status === "success" && d.lastBackup.verified ? "ok" : d.lastBackup.status === "failed" ? "danger" : "info"}>{d.lastBackup.status === "success" && d.lastBackup.verified ? "Verified" : titleCase(d.lastBackup.status)}</Badge></div>
                    : <div className="small muted">No backup has run yet. <Link to="/backups">Run one now</Link></div>}
                  {d.storage && <div className="small muted" style={{ marginTop: 10 }}><HardDrive size={13} style={{ verticalAlign: -2 }} /> {bytes(d.storage.totalBytes)} of {bytes(d.storage.budgetBytes)} used</div>}
                </Card>
              )}
              <Card title={can("audit.view") ? "Recent activity" : "My recent activity"} flush actions={can("audit.view") && <Link className="small" to="/audit">Audit logs</Link>}>
                {d.activity.length ? <ul className="list">{d.activity.map((a: any) => (
                  <li key={a.id}><div className="grow"><div className="small"><b>{a.username || "System"}</b> · {titleCase(a.action)}</div><div className="tiny muted">{relTime(a.at)}</div></div></li>
                ))}</ul> : <Empty title="No activity yet" />}
              </Card>
            </div>
          </div>
        </div>
      )}</Async>
    </>
  );
}
