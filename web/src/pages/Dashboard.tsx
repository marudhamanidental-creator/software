import { HardDrive, IndianRupee, Pill, Receipt, ReceiptText, TriangleAlert, UserPlus, Users } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../lib/app";
import { bytes, fmtDate, fmtDateTime, inr, inr0, relTime, titleCase } from "../lib/format";
import { useApi } from "../lib/hooks";
import { Async, Badge, Card, Empty, PageHeader, Stat } from "../components/ui";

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
  const hour = Number(new Date().toLocaleString("en-IN", { hour: "numeric", hour12: false, timeZone: "Asia/Kolkata" }));
  const greet = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const steps = [
    { show: can("patients.write"), icon: <UserPlus />, label: "New patient", to: "/patients/new" },
    { show: can("patients.view"), icon: <Pill />, label: "Prescription", to: "/prescriptions" },
    { show: can("billing.write"), icon: <Receipt />, label: "Billing", to: "/billing" },
    { show: can("billing.view"), icon: <ReceiptText />, label: "Bills & payments", to: "/bills" },
  ].filter((s) => s.show);
  return (
    <>
      <PageHeader eyebrow={fmtDate(q.data?.today ?? null, { weekday: "long", day: "numeric", month: "long", year: "numeric" })} title={`${greet}, ${me?.fullName ?? ""}`} />
      <div className="grid grid-4" style={{ marginBottom: 18 }}>
        {steps.map((s, i) => (
          <button key={s.to} type="button" className="card stat" style={{ cursor: "pointer", textAlign: "left", border: "1px solid var(--line)" }} onClick={() => nav(s.to)}>
            <div className="label">{s.icon}Step {i + 1}</div><div className="value" style={{ fontSize: 18 }}>{s.label}</div>
          </button>
        ))}
      </div>
      <Async q={q}>{(d) => (
        <div className="stack">
          {d.storage && d.storage.level >= 1 && (
            <div className={`alert ${d.storage.level >= 2 ? "danger" : "warn"}`}><TriangleAlert /><div className="grow">Storage is at <b>{d.storage.usedPct.toFixed(1)}%</b> of the {bytes(d.storage.budgetBytes)} budget. <Link to="/storage">Review storage</Link></div></div>
          )}
          <div className="grid grid-4">
            <Stat icon={<Users />} label="Total patients" value={d.counts.total_patients.toLocaleString("en-IN")} hint={`${d.counts.new_today} new today`} />
            {d.money && <>
              <Stat icon={<IndianRupee />} label="Collected today" value={inr0(d.money.todayRevenue)} hint={<Link to="/bills">See today's bills</Link>} />
              <Stat icon={<IndianRupee />} label="This month" value={inr0(d.money.monthRevenue)} hint="Collected" />
              <Stat icon={<Receipt />} label="Bills today" value={d.money.billsToday} hint={<Link to="/billing">New bill</Link>} />
            </>}
          </div>
          <div className="split">
            <div className="stack">
              {d.money && (
                <Card title="Daily collections" actions={can("reports.daily") && <Link className="small" to="/reports/daily-collections">Reports</Link>}>
                  <CollectionChart data={d.chart} />
                  <p className="small muted" style={{ marginTop: 8 }}>Last 14 days. Today is highlighted.</p>
                </Card>
              )}
              {d.money && (
                <Card title="Recent bills" flush actions={<Link className="small" to="/bills">All bills</Link>}>
                  {d.invoices.length ? <ul className="list">{d.invoices.map((i: any) => (
                    <li key={i.id} style={{ cursor: "pointer" }} onClick={() => nav(`/bills/${i.id}`)}>
                      <div className="grow"><div className="strong truncate">{i.patient_name}</div><div className="small muted">{i.invoice_no} · {relTime(i.created_at)}</div></div>
                      <div className="right"><div className="num strong">{inr(i.total_paise)}</div>{i.status === "void" ? <Badge tone="danger">Cancelled</Badge> : <Badge tone="ok">Paid</Badge>}</div>
                    </li>))}</ul> : <Empty title="No bills yet" />}
                </Card>
              )}
            </div>
            <div className="stack">
              <Card title="Recent patients" flush actions={<Link className="small" to="/patients">All patients</Link>}>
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
            </div>
          </div>
        </div>
      )}</Async>
    </>
  );
}
