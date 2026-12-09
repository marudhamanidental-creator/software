import { Download, FileSpreadsheet, FileText } from "lucide-react";
import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { downloadFile, qs } from "../lib/api";
import { useAuth, useErrorHandler } from "../lib/app";
import { formatINR, istToday } from "../lib/format";
import { useAction, useApi } from "../lib/hooks";
import { Async, Button, Card, Empty, Input, PageHeader, Tabs } from "../components/ui";

const TYPES = [
  { value: "daily-collections", label: "Daily collections", filter: "date" },
  { value: "monthly-collections", label: "Monthly collections", filter: "month" },
  { value: "doctor-wise", label: "Doctor-wise", filter: "range" },
  { value: "treatment-wise", label: "Treatment-wise", filter: "range" },
  { value: "outstanding", label: "Outstanding", filter: "none" },
  { value: "financial", label: "Financial", filter: "range" },
  { value: "expenses", label: "Expenses", filter: "range" },
  { value: "registrations", label: "Registrations", filter: "range" },
  { value: "appointments", label: "Appointments", filter: "range" },
] as const;

interface Report { title: string; subtitle: string; headers: string[]; rows: (string | number | null)[][]; moneyCols: number[]; summary?: [string, string][] }

export function ReportsPage() {
  const { type = "daily-collections" } = useParams();
  const { can } = useAuth();
  const nav = useNavigate();
  const onErr = useErrorHandler();
  const today = istToday();
  const [date, setDate] = useState(today);
  const [month, setMonth] = useState(today.slice(0, 7));
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const cfg = TYPES.find((t) => t.value === type) ?? TYPES[0];
  const params = cfg.filter === "date" ? { date } : cfg.filter === "month" ? { month } : cfg.filter === "range" ? { from, to } : {};
  const q = useApi<Report>(`/api/reports/${cfg.value}${qs(params)}`);
  const [exp, busy] = useAction(async (format: "csv" | "xlsx" | "pdf") => {
    try { await downloadFile(`/api/reports/${cfg.value}${qs({ ...params, format })}`, `${cfg.value}.${format}`); } catch (e) { onErr(e); }
  });
  const visible = TYPES.filter((t) => t.value === "daily-collections" || can("reports.view"));
  return (
    <>
      <PageHeader title="Reports" subtitle="Figures are calculated from the live records. Exports are recorded in the audit log."
        actions={<>
          <Button icon={<Download />} busy={busy} onClick={() => exp("csv")}>CSV</Button>
          <Button icon={<FileSpreadsheet />} busy={busy} onClick={() => exp("xlsx")}>Excel</Button>
          <Button icon={<FileText />} busy={busy} onClick={() => exp("pdf")}>PDF</Button>
        </>} />
      {visible.length > 1 && <Tabs value={cfg.value} onChange={(v) => nav(`/reports/${v}`)} tabs={visible.map((t) => ({ value: t.value, label: t.label }))} />}
      <div style={{ marginTop: 16 }}>
        <Card flush>
          {cfg.filter !== "none" && (
            <div className="filters">
              {cfg.filter === "date" && <Input label="Date" type="date" value={date} max={today} onChange={(e) => e.target.value && setDate(e.target.value)} />}
              {cfg.filter === "month" && <Input label="Month" type="month" value={month} max={today.slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} />}
              {cfg.filter === "range" && <><Input label="From" type="date" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} /><Input label="To" type="date" value={to} onChange={(e) => e.target.value && setTo(e.target.value)} /></>}
            </div>
          )}
          <Async q={q}>{(r) => (
            <>
              <div className="card-head"><div><h2>{r.title}</h2><div className="small muted">{r.subtitle}</div></div></div>
              {r.summary?.length ? <div className="card-body"><dl className="kv">{r.summary.map(([k, v]) => <div key={k}><dt>{k}</dt><dd className="strong num">{v}</dd></div>)}</dl></div> : null}
              {r.rows.length ? (
                <div className="table-wrap">
                  <table className="table">
                    <thead><tr>{r.headers.map((h, i) => <th key={h} className={r.moneyCols.includes(i) ? "right" : ""}>{h}</th>)}</tr></thead>
                    <tbody>{r.rows.map((row, ri) => <tr key={ri}>{row.map((c, ci) => <td key={ci} className={r.moneyCols.includes(ci) ? "right num" : ""}>{r.moneyCols.includes(ci) && typeof c === "number" ? formatINR(Math.round(c * 100), { symbol: false }) : String(c ?? "")}</td>)}</tr>)}</tbody>
                  </table>
                </div>
              ) : <Empty title="No records in this period" />}
            </>
          )}</Async>
        </Card>
      </div>
    </>
  );
}
