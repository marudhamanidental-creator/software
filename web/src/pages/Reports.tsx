import { Download, FileSpreadsheet, FileText } from "lucide-react";
import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { downloadFile, qs } from "../lib/api";
import { useAuth, useErrorHandler } from "../lib/app";
import { formatINR, istToday } from "../lib/format";
import { useAction, useApi } from "../lib/hooks";
import { Async, Button, Card, Empty, Input, PageHeader, Segmented, Select } from "../components/ui";

const TYPES = [
  { value: "gst", label: "GST monthly report (for auditor)", filter: "month" },
  { value: "daily-collections", label: "Daily collections", filter: "date" },
  { value: "monthly-collections", label: "Monthly collections", filter: "month" },
  { value: "doctor-wise", label: "Doctor-wise collections", filter: "range" },
  { value: "treatment-wise", label: "Treatment-wise", filter: "range" },
  { value: "financial", label: "Financial summary", filter: "range" },
  { value: "registrations", label: "New patient registrations", filter: "range" },
] as const;

type Rows = (string | number | null)[][];
interface Section { title: string; headers: string[]; rows: Rows; moneyCols: number[] }
interface Report { title: string; subtitle: string; headers: string[]; rows: Rows; moneyCols: number[]; summary?: [string, string][]; sections?: Section[]; rowsTitle?: string; notes?: string[] }

function Grid({ headers, rows, moneyCols }: { headers: string[]; rows: Rows; moneyCols: number[] }) {
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr>{headers.map((h, i) => <th key={h} className={moneyCols.includes(i) ? "right" : ""}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((row, ri) => <tr key={ri}>{row.map((c, ci) => <td key={ci} className={moneyCols.includes(ci) || typeof c === "number" ? "right num" : ""}>{moneyCols.includes(ci) && typeof c === "number" ? formatINR(Math.round(c * 100), { symbol: false }) : String(c ?? "")}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}
/** The month before `today` (GST returns are usually filed for the previous month). */
const lastMonth = (today: string) => { const [y, m] = today.slice(0, 7).split("-").map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`; };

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
      <div>
        <Card flush>
          {(
            <div className="filters">
              <Select label="Report" value={cfg.value} onChange={(e) => nav(`/reports/${e.target.value}`, { replace: true })} options={visible.map((t) => ({ value: t.value, label: t.label }))} />
              {cfg.filter === "date" && <Input label="Date" type="date" value={date} max={today} onChange={(e) => e.target.value && setDate(e.target.value)} />}
              {cfg.filter === "month" && <>
                <Input label="Month" type="month" value={month} max={today.slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} />
                <div className="field" style={{ alignSelf: "flex-end" }}><Segmented label="Quick month" value={month === today.slice(0, 7) ? "this" : month === lastMonth(today) ? "last" : ""} onChange={(v) => setMonth(v === "this" ? today.slice(0, 7) : lastMonth(today))} options={[{ value: "this", label: "This month" }, { value: "last", label: "Last month" }]} /></div>
              </>}
              {cfg.filter === "range" && <><Input label="From" type="date" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} /><Input label="To" type="date" value={to} onChange={(e) => e.target.value && setTo(e.target.value)} /></>}
            </div>
          )}
          <Async q={q}>{(r) => (
            <>
              <div className="card-head"><div><h2>{r.title}</h2><div className="small muted">{r.subtitle}</div></div></div>
              {r.summary?.length ? <div className="card-body"><dl className="kv">{r.summary.map(([k, v]) => <div key={k}><dt>{k}</dt><dd className="strong num">{v}</dd></div>)}</dl></div> : null}
              {r.sections?.map((sec) => (
                <div key={sec.title}>
                  <div className="card-head"><h3 style={{ fontSize: 14, margin: 0 }}>{sec.title}</h3></div>
                  {sec.rows.length ? <Grid headers={sec.headers} rows={sec.rows} moneyCols={sec.moneyCols} /> : <div className="card-body small muted">Nothing in this period.</div>}
                </div>
              ))}
              {r.sections && <div className="card-head"><h3 style={{ fontSize: 14, margin: 0 }}>{r.rowsTitle ?? "Details"}</h3></div>}
              {r.rows.length ? <Grid headers={r.headers} rows={r.rows} moneyCols={r.moneyCols} /> : <Empty title="No records in this period">{cfg.filter === "month" ? "No bills were made in this month. Choose another month above." : "Change the dates above to see other days."}</Empty>}
              {r.notes?.length ? <div className="card-body"><ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>{r.notes.map((n) => <li key={n}>{n}</li>)}</ul></div> : null}
            </>
          )}</Async>
        </Card>
      </div>
    </>
  );
}
