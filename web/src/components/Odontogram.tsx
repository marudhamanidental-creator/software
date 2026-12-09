import { useState } from "react";
import {
  isAnterior, PERMANENT_LOWER, PERMANENT_UPPER, PRIMARY_LOWER, PRIMARY_UPPER, SURFACE_LABELS, TOOTH_CONDITION_META, TOOTH_CONDITIONS, TOOTH_SURFACES, toothName,
  type ChartTeeth, type ToothCondition, type ToothRecord, type ToothSurface,
} from "../../../shared/domain";
import { Button, Select, TextArea } from "./ui";

export type Dentition = "permanent" | "primary" | "mixed";
const empty = (): ToothRecord => ({ condition: "healthy", surfaces: [], diagnosis: "", planned: "", completed: "", notes: "" });

/** One tooth drawn as the classic five-surface diagram (viewed from occlusal). */
function ToothGlyph({ fdi, rec, onSurface }: { fdi: number; rec?: ToothRecord; onSurface?: (s: ToothSurface) => void }) {
  const cond = rec?.condition ?? "healthy";
  const meta = TOOTH_CONDITION_META[cond];
  const absent = cond === "missing" || cond === "extracted";
  const whole = ["crown", "rct", "implant", "impacted", "fractured"].includes(cond);
  const marked = new Set(rec?.surfaces ?? []);
  // Mesial faces the midline: for quadrants 1/4/5/8 that is the right side of the drawing.
  const q = Math.floor(fdi / 10);
  const mesialRight = [1, 4, 5, 8].includes(q);
  const upper = [1, 2, 5, 6].includes(q);
  const fill = (s: ToothSurface) => (whole ? meta.color : marked.has(s) ? meta.color : "#fff");
  const L = mesialRight ? "D" : "M", R = mesialRight ? "M" : "D";
  const T = upper ? "B" : "L", B = upper ? "L" : "B";
  const click = (s: ToothSurface) => (e: React.MouseEvent) => { if (onSurface) { e.stopPropagation(); onSurface(s); } };
  const stroke = "#3f5667";
  return (
    <svg viewBox="0 0 40 40" aria-hidden>
      <g opacity={absent ? 0.35 : 1} strokeWidth="1" stroke={stroke}>
        <path d="M2 2 L38 2 L28 12 L12 12 Z" fill={fill(T)} onClick={click(T)} />
        <path d="M38 2 L38 38 L28 28 L28 12 Z" fill={fill(R)} onClick={click(R)} />
        <path d="M38 38 L2 38 L12 28 L28 28 Z" fill={fill(B)} onClick={click(B)} />
        <path d="M2 38 L2 2 L12 12 L12 28 Z" fill={fill(L)} onClick={click(L)} />
        {isAnterior(fdi)
          ? <rect x="12" y="17" width="16" height="6" fill={fill("O")} onClick={click("O")} />
          : <rect x="12" y="12" width="16" height="16" fill={fill("O")} onClick={click("O")} />}
      </g>
      {absent && <path d="M4 4 L36 36 M36 4 L4 36" stroke={meta.color === "#B8BEC3" ? "#777f85" : "#5E6870"} strokeWidth="2.4" strokeLinecap="round" />}
    </svg>
  );
}

function Arch({ left, right, teeth, sel, onPick, numbersBelow }: { left: number[]; right: number[]; teeth: ChartTeeth; sel: number | null; onPick: (n: number) => void; numbersBelow?: boolean }) {
  const cell = (n: number) => {
    const rec = teeth[String(n)];
    const meta = TOOTH_CONDITION_META[rec?.condition ?? "healthy"];
    const label = `Tooth ${n}, ${toothName(n)}: ${meta.label}${rec?.surfaces.length ? `, surfaces ${rec.surfaces.join("")}` : ""}`;
    return (
      <button type="button" key={n} className={`tooth ${sel === n ? "sel" : ""}`} onClick={() => onPick(n)} aria-label={label} aria-pressed={sel === n} title={label}>
        {!numbersBelow && <span className="no">{n}</span>}
        <ToothGlyph fdi={n} rec={rec} />
        <span className="tag">{meta.short}</span>
        {numbersBelow && <span className="no">{n}</span>}
      </button>
    );
  };
  return (
    <div className="odo-arch">
      <div className="odo-half right">{right.map(cell)}</div>
      <div className="odo-half left">{left.map(cell)}</div>
    </div>
  );
}

export function ChartLegend() {
  return (
    <div className="legend" aria-label="Condition legend">
      {TOOTH_CONDITIONS.map((c) => <span key={c}><i style={{ background: TOOTH_CONDITION_META[c].color }} />{TOOTH_CONDITION_META[c].label}{TOOTH_CONDITION_META[c].short && <b className="muted tiny">({TOOTH_CONDITION_META[c].short})</b>}</span>)}
    </div>
  );
}

/** Interactive FDI odontogram. Read-only when `onChange` is omitted. */
export function Odontogram({ teeth, dentition, onChange }: { teeth: ChartTeeth; dentition: Dentition; onChange?: (t: ChartTeeth) => void }) {
  const [sel, setSel] = useState<number | null>(null);
  const readOnly = !onChange;
  const showPerm = dentition !== "primary", showPrim = dentition !== "permanent";
  const half = (a: number[]) => [a.slice(0, a.length / 2), a.slice(a.length / 2)] as const;
  const [pur, pul] = half(PERMANENT_UPPER), [plr, pll] = half(PERMANENT_LOWER);
  const [dur, dul] = half(PRIMARY_UPPER), [dlr, dll] = half(PRIMARY_LOWER);
  const rec = sel ? teeth[String(sel)] ?? empty() : null;
  const update = (patch: Partial<ToothRecord>) => {
    if (!sel || !onChange) return;
    const next = { ...(teeth[String(sel)] ?? empty()), ...patch };
    const copy = { ...teeth };
    const isBlank = next.condition === "healthy" && !next.surfaces.length && !next.diagnosis && !next.planned && !next.completed && !next.notes;
    if (isBlank) delete copy[String(sel)]; else copy[String(sel)] = next;
    onChange(copy);
  };
  const toggleSurface = (s: ToothSurface) => {
    if (!rec) return;
    const has = rec.surfaces.includes(s);
    const surfaces = has ? rec.surfaces.filter((x) => x !== s) : [...rec.surfaces, s];
    update({ surfaces, condition: rec.condition === "healthy" && !has ? "caries" : rec.condition });
  };
  return (
    <div className="stack">
      <div className="odo" role="group" aria-label="Dental chart (FDI numbering). Patient's right is on the left of the screen.">
        <div className="row-between small muted"><span>Patient's right</span><span>Upper</span><span>Patient's left</span></div>
        {showPerm && <Arch right={pur} left={pul} teeth={teeth} sel={sel} onPick={setSel} />}
        {showPrim && <Arch right={dur} left={dul} teeth={teeth} sel={sel} onPick={setSel} />}
        {showPrim && <Arch right={dlr} left={dll} teeth={teeth} sel={sel} onPick={setSel} numbersBelow />}
        {showPerm && <Arch right={plr} left={pll} teeth={teeth} sel={sel} onPick={setSel} numbersBelow />}
        <div className="row-between small muted"><span /><span>Lower</span><span /></div>
      </div>
      <p className="odo-hint tiny muted">Swipe the chart sideways to see all teeth.</p>
      <ChartLegend />
      {sel && rec && (
        <div className="card" style={{ boxShadow: "none" }}>
          <div className="card-head"><h2>Tooth {sel} · <span className="muted" style={{ fontWeight: 400 }}>{toothName(sel)}</span></h2><Button size="sm" variant="ghost" onClick={() => setSel(null)}>Close</Button></div>
          <div className="card-body stack">
            {readOnly ? (
              <dl className="kv">
                <div><dt>Condition</dt><dd>{TOOTH_CONDITION_META[rec.condition].label}</dd></div>
                <div><dt>Surfaces</dt><dd>{rec.surfaces.map((s) => SURFACE_LABELS[s]).join(", ") || "—"}</dd></div>
                <div><dt>Diagnosis</dt><dd className="pre">{rec.diagnosis || "—"}</dd></div>
                <div><dt>Planned</dt><dd className="pre">{rec.planned || "—"}</dd></div>
                <div><dt>Completed</dt><dd className="pre">{rec.completed || "—"}</dd></div>
                <div><dt>Notes</dt><dd className="pre">{rec.notes || "—"}</dd></div>
              </dl>
            ) : (
              <>
                <div className="form-grid">
                  <Select label="Condition" value={rec.condition} onChange={(e) => update({ condition: e.target.value as ToothCondition })} options={TOOTH_CONDITIONS.map((c) => ({ value: c, label: TOOTH_CONDITION_META[c].label }))} />
                  <div className="field">
                    <label>Affected surfaces</label>
                    <div className="row" style={{ alignItems: "flex-start" }}>
                      <div style={{ width: 72, height: 72, flexShrink: 0, cursor: "pointer" }}><ToothGlyph fdi={sel} rec={rec} onSurface={toggleSurface} /></div>
                      <div className="chip-select">
                        {TOOTH_SURFACES.map((s) => <button type="button" key={s} className={rec.surfaces.includes(s) ? "on" : ""} aria-pressed={rec.surfaces.includes(s)} onClick={() => toggleSurface(s)}>{s} · {SURFACE_LABELS[s]}</button>)}
                      </div>
                    </div>
                  </div>
                  <TextArea label="Diagnosis for this tooth" rows={2} maxLength={1000} value={rec.diagnosis} onChange={(e) => update({ diagnosis: e.target.value })} />
                  <TextArea label="Planned treatment" rows={2} maxLength={1000} value={rec.planned} onChange={(e) => update({ planned: e.target.value })} />
                  <TextArea label="Completed treatment" rows={2} maxLength={1000} value={rec.completed} onChange={(e) => update({ completed: e.target.value })} />
                  <TextArea label="Notes" rows={2} maxLength={1000} value={rec.notes} onChange={(e) => update({ notes: e.target.value })} />
                </div>
                <div className="row"><Button size="sm" variant="ghost" onClick={() => { const c = { ...teeth }; delete c[String(sel)]; onChange!(c); }}>Clear this tooth</Button></div>
              </>
            )}
          </div>
        </div>
      )}
      {!sel && <p className="small muted">{readOnly ? "Select a tooth to see its details." : "Select a tooth to record its condition, surfaces and treatment. Click a surface on the enlarged tooth to mark it."}</p>}
    </div>
  );
}

/** Compact summary table of recorded teeth (for print and review). */
export function ChartSummary({ teeth }: { teeth: ChartTeeth }) {
  const keys = Object.keys(teeth).map(Number).sort((a, b) => a - b);
  if (!keys.length) return <p className="small muted">No teeth recorded — all charted teeth are healthy.</p>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr><th>Tooth</th><th>Condition</th><th>Surfaces</th><th>Diagnosis</th><th>Planned</th><th>Completed</th></tr></thead>
        <tbody>{keys.map((k) => { const r = teeth[String(k)]; return <tr key={k}><td className="nowrap"><b>{k}</b></td><td>{TOOTH_CONDITION_META[r.condition].label}</td><td>{r.surfaces.join("") || "—"}</td><td className="pre">{r.diagnosis || "—"}</td><td className="pre">{r.planned || "—"}</td><td className="pre">{r.completed || "—"}</td></tr>; })}</tbody>
      </table>
    </div>
  );
}
