import { AlertTriangle, CircleCheck, Info, Search, X, FolderOpen, RefreshCw } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { createPortal } from "react-dom";
import { APPOINTMENT_STATUS_LABELS, type AppointmentStatus } from "../../../shared/domain";
import { rupeesToPaise } from "../../../shared/money";
import { api, qs, type ApiError } from "../lib/api";
import { ageOf, genderLabel, initials, titleCase } from "../lib/format";
import { useApi, useDebounced } from "../lib/hooks";
import { advanceFrom } from "../lib/enterNav";

// ─────────── Layout primitives ───────────
export function PageHeader({ title, subtitle, actions, eyebrow }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; eyebrow?: string }) {
  return (
    <div className="page-header">
      <div className="titles">
        {eyebrow && <div className="eyebrow" style={{ marginBottom: 4 }}>{eyebrow}</div>}
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}

export function Card({ title, actions, children, footer, flush, className = "" }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; footer?: ReactNode; flush?: boolean; className?: string }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && <div className="card-head">{typeof title === "string" ? <h2>{title}</h2> : title}{actions && <div className="row">{actions}</div>}</div>}
      <div className={`card-body ${flush ? "flush" : ""}`}>{children}</div>
      {footer && <div className="card-foot">{footer}</div>}
    </section>
  );
}

export function Stat({ label, value, hint, icon }: { label: string; value: ReactNode; hint?: ReactNode; icon?: ReactNode }) {
  return <div className="card stat"><div className="label">{icon}{label}</div><div className="value">{value}</div>{hint && <div className="hint">{hint}</div>}</div>;
}

// ─────────── Buttons & form controls ───────────
type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "ghost" | "danger" | "teal"; size?: "sm" | "xs"; busy?: boolean; icon?: ReactNode; block?: boolean };
export function Button({ variant = "secondary", size, busy, icon, block, children, className = "", disabled, type = "button", ...rest }: BtnProps) {
  return (
    <button type={type} className={`btn btn-${variant} ${size ? `btn-${size}` : ""} ${block ? "btn-block" : ""} ${!children ? "btn-icon" : ""} ${className}`} disabled={disabled || busy} aria-busy={busy || undefined} {...rest}>
      {busy ? <span className="spinner" style={{ width: 14, height: 14 }} /> : icon}
      {children}
    </button>
  );
}

export function Field({ label, error, help, required, children, className = "", htmlFor }: { label?: ReactNode; error?: string; help?: ReactNode; required?: boolean; children: ReactNode; className?: string; htmlFor?: string }) {
  return (
    <div className={`field ${className}`}>
      {label && <label htmlFor={htmlFor}>{label}{required && <span className="req" aria-hidden>*</span>}</label>}
      {children}
      {error ? <span className="err" role="alert">{error}</span> : help ? <span className="help">{help}</span> : null}
    </div>
  );
}

type InputProps = InputHTMLAttributes<HTMLInputElement> & { label?: ReactNode; error?: string; help?: ReactNode; wrapClass?: string };
export function Input({ label, error, help, required, wrapClass, id, ...rest }: InputProps) {
  const auto = useId();
  const iid = id ?? auto;
  return <Field label={label} error={error} help={help} required={required} className={wrapClass} htmlFor={iid}><input id={iid} className="input" aria-invalid={!!error || undefined} required={required} {...rest} /></Field>;
}
type SelectProps = SelectHTMLAttributes<HTMLSelectElement> & { label?: ReactNode; error?: string; help?: ReactNode; wrapClass?: string; options: { value: string; label: string }[]; placeholder?: string };
export function Select({ label, error, help, required, wrapClass, options, placeholder, id, ...rest }: SelectProps) {
  const auto = useId();
  const iid = id ?? auto;
  return (
    <Field label={label} error={error} help={help} required={required} className={wrapClass} htmlFor={iid}>
      <select id={iid} className="select" aria-invalid={!!error || undefined} required={required} {...rest}>
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </Field>
  );
}
type TextAreaProps = TextareaHTMLAttributes<HTMLTextAreaElement> & { label?: ReactNode; error?: string; help?: ReactNode; wrapClass?: string };
export function TextArea({ label, error, help, required, wrapClass, id, ...rest }: TextAreaProps) {
  const auto = useId();
  const iid = id ?? auto;
  return <Field label={label} error={error} help={help} required={required} className={wrapClass} htmlFor={iid}><textarea id={iid} className="textarea" aria-invalid={!!error || undefined} required={required} {...rest} /></Field>;
}

/** Rupee input that stores integer paise. */
export function MoneyInput({ label, valuePaise, onChange, error, help, required, wrapClass, disabled, autoFocus }: { label?: ReactNode; valuePaise: number; onChange: (p: number) => void; error?: string; help?: ReactNode; required?: boolean; wrapClass?: string; disabled?: boolean; autoFocus?: boolean }) {
  const [text, setText] = useState(valuePaise ? (valuePaise / 100).toFixed(valuePaise % 100 ? 2 : 0) : "");
  const [bad, setBad] = useState(false);
  const last = useRef(valuePaise);
  useEffect(() => {
    if (valuePaise !== last.current) { last.current = valuePaise; setText(valuePaise ? (valuePaise / 100).toFixed(valuePaise % 100 ? 2 : 0) : ""); }
  }, [valuePaise]);
  const id = useId();
  return (
    <Field label={label} error={error || (bad ? "Enter an amount like 1500 or 1500.50" : undefined)} help={help} required={required} className={wrapClass} htmlFor={id}>
      <div className="input-group">
        <span className="prefix">₹</span>
        <input id={id} className="input num" inputMode="decimal" autoComplete="off" value={text} disabled={disabled} autoFocus={autoFocus} aria-invalid={!!error || bad || undefined}
          onChange={(e) => {
            const v = e.target.value.replace(/[^\d.,]/g, "");
            setText(v);
            try { const p = rupeesToPaise(v); setBad(false); last.current = p; onChange(p); } catch { setBad(true); }
          }} />
      </div>
    </Field>
  );
}

export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; label?: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => <button key={o.value} type="button" role="radio" aria-checked={value === o.value} className={value === o.value ? "on" : ""} onClick={() => onChange(o.value)}>{o.label}</button>)}
    </div>
  );
}

export function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: { value: T; label: string; count?: number; hidden?: boolean }[] }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.filter((t) => !t.hidden).map((t) => (
        <button key={t.value} role="tab" aria-selected={value === t.value} className={value === t.value ? "on" : ""} onClick={() => onChange(t.value)}>
          {t.label}{t.count !== undefined && <span className="count">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

// ─────────── Status ───────────
export function Badge({ tone = "", children, plain }: { tone?: "" | "ok" | "warn" | "danger" | "info" | "teal" | "gold"; children: ReactNode; plain?: boolean }) {
  return <span className={`badge ${tone} ${plain ? "plain" : ""}`}>{children}</span>;
}
const APPT_TONE: Record<AppointmentStatus, "" | "ok" | "warn" | "danger" | "info" | "teal" | "gold"> = { pending: "gold", confirmed: "info", checked_in: "teal", in_consultation: "warn", completed: "ok", cancelled: "danger", no_show: "" };
export const ApptBadge = ({ status }: { status: string }) => <Badge tone={APPT_TONE[status as AppointmentStatus] ?? ""}>{APPOINTMENT_STATUS_LABELS[status as AppointmentStatus] ?? status}</Badge>;
export function StatusBadge({ status }: { status: string }) {
  const tone = ({ final: "ok", approved: "ok", signed: "ok", completed: "ok", success: "ok", paid: "ok", draft: "gold", proposed: "gold", accepted: "info", in_progress: "warn", open: "info", planned: "", partial: "warn", unpaid: "danger", void: "danger", cancelled: "danger", failed: "danger", running: "info", verifying: "info", deleted: "", active: "ok", overpaid: "info" } as Record<string, any>)[status] ?? "";
  return <Badge tone={tone}>{status === "final" ? "Finalized" : titleCase(status)}</Badge>;
}

// ─────────── States ───────────
export const Loading = ({ label = "Loading…" }: { label?: string }) => <div className="loading" role="status"><span className="spinner" />{label}</div>;
export function ErrorState({ error, onRetry }: { error: ApiError | Error | null; onRetry?: () => void }) {
  return (
    <div className="empty" role="alert">
      <AlertTriangle style={{ color: "var(--danger)" }} />
      <h3>Could not load this</h3>
      <p className="small">{error?.message}</p>
      {onRetry && <div style={{ marginTop: 12 }}><Button size="sm" icon={<RefreshCw />} onClick={onRetry}>Try again</Button></div>}
    </div>
  );
}
export function Empty({ title, children, icon, action }: { title: string; children?: ReactNode; icon?: ReactNode; action?: ReactNode }) {
  return <div className="empty">{icon ?? <FolderOpen />}<h3>{title}</h3>{children && <p className="small">{children}</p>}{action && <div style={{ marginTop: 14 }}>{action}</div>}</div>;
}
export function Alert({ tone = "info", children, title }: { tone?: "info" | "warn" | "danger" | "ok"; children: ReactNode; title?: string }) {
  const Icon = tone === "ok" ? CircleCheck : tone === "info" ? Info : AlertTriangle;
  return <div className={`alert ${tone}`} role={tone === "danger" ? "alert" : undefined}><Icon /><div className="grow">{title && <div className="strong">{title}</div>}{children}</div></div>;
}

/** Renders loading / error / content for a useApi query. */
export function Async<T>({ q, children, empty }: { q: { data: T | null; error: ApiError | null; loading: boolean; reload: () => void }; children: (d: T) => ReactNode; empty?: ReactNode }) {
  if (q.loading && !q.data) return <Loading />;
  if (q.error && !q.data) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <>{empty ?? null}</>;
  return <>{children(q.data)}</>;
}

// ─────────── Modal & confirm ───────────
export function Modal({ open, onClose, title, children, footer, wide, closeDisabled }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode; wide?: boolean; closeDisabled?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  // Latest close handler and busy flag, read through refs so the effect below runs only when the
  // modal opens or closes. (Depending on them re-ran it on every keystroke, which moved the cursor
  // back to the first field after each letter typed.)
  const closeRef = useRef(onClose); closeRef.current = onClose;
  const busyRef = useRef(closeDisabled); busyRef.current = closeDisabled;
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !busyRef.current) closeRef.current(); };
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    const t = setTimeout(() => {
      const el = ref.current;
      if (el && !el.contains(document.activeElement)) el.querySelector<HTMLElement>("input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([data-close])")?.focus();
    }, 30);
    return () => { clearTimeout(t); document.removeEventListener("keydown", onKey); document.body.style.overflow = ""; prev?.focus?.(); };
  }, [open]);
  if (!open) return null;
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !closeDisabled) onClose(); }}>
      <div ref={ref} className={`modal ${wide ? "wide" : ""}`} role="dialog" aria-modal="true" aria-label={typeof title === "string" ? title : undefined}>
        <div className="modal-head"><h2>{title}</h2><button className="icon-btn" data-close aria-label="Close" onClick={onClose} disabled={closeDisabled}><X /></button></div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

interface ConfirmOpts { title: string; body?: ReactNode; confirmLabel?: string; danger?: boolean; requireText?: string }
const ConfirmCtx = createContext<(o: ConfirmOpts) => Promise<boolean>>(async () => false);
export const useConfirm = () => useContext(ConfirmCtx);
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<(ConfirmOpts & { resolve: (v: boolean) => void }) | null>(null);
  const [typed, setTyped] = useState("");
  const ask = useCallback((o: ConfirmOpts) => new Promise<boolean>((resolve) => { setTyped(""); setState({ ...o, resolve }); }), []);
  const close = (v: boolean) => { state?.resolve(v); setState(null); };
  return (
    <ConfirmCtx.Provider value={ask}>
      {children}
      <Modal open={!!state} onClose={() => close(false)} title={state?.title ?? ""}
        footer={<><Button onClick={() => close(false)}>Cancel</Button><Button variant={state?.danger ? "danger" : "primary"} disabled={!!state?.requireText && typed !== state.requireText} onClick={() => close(true)}>{state?.confirmLabel ?? "Confirm"}</Button></>}>
        <div className="stack-sm">
          {state?.body && <div>{state.body}</div>}
          {state?.requireText && <Input label={`Type ${state.requireText} to confirm`} value={typed} onChange={(e) => setTyped(e.target.value)} />}
        </div>
      </Modal>
    </ConfirmCtx.Provider>
  );
}

// ─────────── Tables ───────────
export interface Column<T> { key: string; label: string; render: (row: T) => ReactNode; className?: string; primary?: boolean; hideMobile?: boolean }
export function DataTable<T>({ rows, columns, onRowClick, rowKey, empty }: { rows: T[]; columns: Column<T>[]; onRowClick?: (r: T) => void; rowKey: (r: T) => string; empty?: ReactNode }) {
  if (!rows.length) return <>{empty ?? <Empty title="Nothing here yet" />}</>;
  return (
    <div className="table-wrap">
      <table className="table responsive">
        <thead><tr>{columns.map((c) => <th key={c.key} className={c.className}>{c.label}</th>)}</tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={rowKey(r)} className={onRowClick ? "clickable" : ""} onClick={onRowClick ? (e) => { if ((e.target as HTMLElement).closest("button, a, input, select")) return; onRowClick(r); } : undefined}
              tabIndex={onRowClick ? 0 : undefined} onKeyDown={onRowClick ? (e) => { if (e.key === "Enter") onRowClick(r); } : undefined}>
              {columns.map((c) => <td key={c.key} data-label={c.primary ? "" : c.label} className={`${c.className ?? ""} ${c.primary ? "primary-cell" : ""} ${c.hideMobile ? "desktop-only" : ""}`}>{c.render(r)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Pager({ offset, limit, total, count, onChange }: { offset: number; limit: number; total?: number; count: number; onChange: (o: number) => void }) {
  if (offset === 0 && count < limit) return total !== undefined && total > 0 ? <div className="pagination"><span>{total} record{total === 1 ? "" : "s"}</span></div> : null;
  return (
    <div className="pagination">
      <span>{total !== undefined ? `${offset + 1}–${offset + count} of ${total}` : `Showing ${offset + 1}–${offset + count}`}</span>
      <div className="row">
        <Button size="sm" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - limit))}>Previous</Button>
        <Button size="sm" disabled={count < limit || (total !== undefined && offset + count >= total)} onClick={() => onChange(offset + limit)}>Next</Button>
      </div>
    </div>
  );
}

// ─────────── Patient picker ───────────
export interface PatientLite { id: string; patient_no: string; name: string; mobile: string; gender: string; age?: number | null; dob?: string | null }
export function PatientPicker({ value, onChange, label = "Patient", error, autoFocus, required }: { value: PatientLite | null; onChange: (p: PatientLite | null) => void; label?: string; error?: string; autoFocus?: boolean; required?: boolean }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const dq = useDebounced(q, 250);
  const res = useApi<{ patients: PatientLite[] }>(dq.trim().length >= 2 ? `/api/patients${qs({ q: dq.trim(), limit: 8 })}` : null);
  const list = res.data?.patients ?? [];
  const id = useId();
  const wrap = useRef<HTMLDivElement>(null);
  // After a patient is chosen, go straight to the next field (or the main button), so Enter, Enter prints.
  const pick = (p: PatientLite) => { onChange(p); setQ(""); setTimeout(() => advanceFrom(wrap.current), 60); };
  const qRef = useRef(q); qRef.current = q;
  // Enter pressed before the results arrived: look the patient up now and pick the best match.
  const pickWhenReady = (term: string) => {
    api.get<{ patients: PatientLite[] }>(`/api/patients${qs({ q: term, limit: 8 })}`)
      .then((r) => { if (qRef.current.trim() === term && r.patients[0]) pick(r.patients[0]); })
      .catch(() => {});
  };
  if (value) {
    return (
      <div ref={wrap}><Field label={label} required={required}>
        <div className="selected-patient">
          <div className="avatar">{initials(value.name)}</div>
          <div className="grow truncate" style={{ flex: 1 }}>
            <div className="strong truncate">{value.name}</div>
            <div className="small muted">{value.patient_no} · {value.mobile} · {genderLabel(value.gender)} {value.age !== undefined ? `· ${ageOf(value)}` : ""}</div>
          </div>
          <Button size="sm" variant="ghost" onClick={() => { onChange(null); setTimeout(() => document.getElementById(id)?.focus(), 60); }}>Change</Button>
        </div>
      </Field></div>
    );
  }
  return (
    <div ref={wrap}><Field label={label} error={error} required={required} htmlFor={id} help="Search by name, patient ID or mobile number">
      <div className="combo">
        <div className="topbar-search" style={{ maxWidth: "none" }}>
          <Search />
          <input id={id} className="input" style={{ borderRadius: 8, paddingLeft: 36 }} placeholder="Type at least 2 characters" value={q} autoFocus={autoFocus} autoComplete="off"
            role="combobox" aria-expanded={open && list.length > 0} aria-controls={`${id}-list`} aria-invalid={!!error || undefined}
            onChange={(e) => { setQ(e.target.value); setOpen(true); setActive(0); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(list.length - 1, a + 1)); }
              if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
              if (e.key === "Enter") {
                if (list[active] && dq.trim() === q.trim() && !res.loading) { e.preventDefault(); pick(list[active]); }
                else if (q.trim().length >= 2) { e.preventDefault(); pickWhenReady(q.trim()); }
                else if (q.trim()) e.preventDefault();
              }
              if (e.key === "Escape" && q) { e.stopPropagation(); setQ(""); }
            }} />
        </div>
        {open && dq.trim().length >= 2 && (
          <div className="combo-list" id={`${id}-list`} role="listbox">
            {res.loading && <div className="loading" style={{ padding: 12 }}><span className="spinner" /></div>}
            {!res.loading && !list.length && <div className="small muted" style={{ padding: 12 }}>No matching patient. Register them first.</div>}
            {list.map((p, i) => (
              <button key={p.id} type="button" role="option" aria-selected={i === active} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(p)}>
                <div className="avatar">{initials(p.name)}</div>
                <div style={{ minWidth: 0 }}><div className="strong truncate">{p.name}</div><div className="small muted">{p.patient_no} · {p.mobile}</div></div>
              </button>
            ))}
          </div>
        )}
      </div>
    </Field></div>
  );
}

/**
 * Type-to-search list that adds the chosen item and stays ready for the next one (e.g. treatments on a bill).
 * Type a few letters, ↑/↓ to choose, Enter to add. Enter on an empty box moves to the next field.
 */
export function SearchAdd<T>({ items, label, placeholder, getKey, getLabel, getSub, getCode, getExtra, onAdd }: {
  items: T[]; label?: string; placeholder?: string; getKey: (t: T) => string; getLabel: (t: T) => string; getSub?: (t: T) => ReactNode;
  getCode?: (t: T) => string; getExtra?: (t: T) => string; onAdd: (t: T) => void;
}) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const id = useId();
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  // Matches the name, the short code (RCT, CONS…), the first letters of the name (rct → Root Canal Treatment) and extra words (category).
  const rank = (t: T): number => {
    if (!words.length) return 1;
    const name = getLabel(t).toLowerCase(), code = (getCode?.(t) ?? "").toLowerCase();
    const initials = name.split(/[^a-z0-9]+/).filter(Boolean).map((w) => w[0]).join("");
    const hay = `${name} ${code} ${(getExtra?.(t) ?? "").toLowerCase()}`;
    const one = words.join(" ");
    if (code && code === one.replace(/\s/g, "")) return 5;
    if (name.startsWith(one)) return 4;
    if (words.length === 1 && initials.startsWith(one)) return 3;
    const flat = (x: string) => x.replace(/[^a-z0-9]+/g, "");
    if (words.every((w) => hay.includes(w) || flat(hay).includes(flat(w)))) return name.split(/[^a-z0-9]+/).some((w) => w.startsWith(flat(words[0]))) ? 2 : 1;
    return 0;
  };
  const list = items.map((t) => [t, rank(t)] as const).filter(([, r]) => r > 0)
    .sort((a, b) => b[1] - a[1] || getLabel(a[0]).length - getLabel(b[0]).length).map(([t]) => t).slice(0, 50);
  const add = (t: T) => { onAdd(t); setQ(""); setActive(0); setOpen(false); };
  return (
    <Field label={label} htmlFor={id}>
      <div className="combo">
        <div className="topbar-search" style={{ maxWidth: "none" }}>
          <Search />
          <input id={id} className="input" style={{ borderRadius: 8, paddingLeft: 36 }} placeholder={placeholder} value={q} autoComplete="off" enterKeyHint="enter" data-enter-hint-fixed
            role="combobox" aria-expanded={open && list.length > 0} aria-controls={`${id}-list`}
            onChange={(e) => { setQ(e.target.value); setOpen(true); setActive(0); }} onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive((a) => Math.min(list.length - 1, a + 1)); }
              if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
              if (e.key === "Escape" && (q || open)) { e.stopPropagation(); setQ(""); setOpen(false); }
              if (e.key === "Enter" && (q.trim() || (open && active > 0))) { e.preventDefault(); if (list[active]) add(list[active]); }
            }} />
        </div>
        {open && list.length > 0 && (
          <div className="combo-list" id={`${id}-list`} role="listbox">
            {list.map((t, i) => (
              <button key={getKey(t)} type="button" role="option" aria-selected={i === active} tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => add(t)} onMouseEnter={() => setActive(i)}>
                <div style={{ minWidth: 0 }}><div className="strong truncate">{getLabel(t)}</div>{getSub && <div className="small muted">{getSub(t)}</div>}</div>
              </button>
            ))}
          </div>
        )}
        {open && words.length > 0 && !list.length && <div className="combo-list"><div className="small muted" style={{ padding: 12 }}>Not in the price list. Use "Treatment not in the list".</div></div>}
      </div>
    </Field>
  );
}

/** Loads a patient by id into PatientLite (for pages opened with ?patient=). */
export function usePatientParam(id: string | null): [PatientLite | null, (p: PatientLite | null) => void] {
  const [p, setP] = useState<PatientLite | null>(null);
  useEffect(() => {
    if (!id) return;
    api.get(`/api/patients/${id}`).then((r) => setP(r.patient)).catch(() => {});
  }, [id]);
  return [p, setP];
}

// ─────────── Doctors ───────────
export interface Doctor { id: string; name: string; qualification: string; specialization: string; color: string; active: number; available_today: number; availability: Record<string, string[]>; registration_no: string; phone: string; email: string; signature_line: string }
let doctorCache: Doctor[] | null = null;
export function useDoctors(): Doctor[] {
  const [d, setD] = useState<Doctor[]>(doctorCache ?? []);
  useEffect(() => {
    if (doctorCache) return;
    api.get<{ doctors: Doctor[] }>("/api/doctors").then((r) => { doctorCache = r.doctors; setD(r.doctors); }).catch(() => {});
  }, []);
  return d;
}
export const clearDoctorCache = () => { doctorCache = null; };
export function DoctorSelect({ value, onChange, label = "Doctor", error, required, allowEmpty, wrapClass }: { value: string; onChange: (v: string) => void; label?: string; error?: string; required?: boolean; allowEmpty?: string; wrapClass?: string }) {
  const doctors = useDoctors();
  return <Select label={label} value={value} onChange={(e) => onChange(e.target.value)} error={error} required={required} wrapClass={wrapClass}
    placeholder={allowEmpty ?? (value ? undefined : "Select doctor")} options={doctors.filter((d) => d.active || d.id === value).map((d) => ({ value: d.id, label: `${d.name}${d.qualification ? `, ${d.qualification}` : ""}` }))} />;
}
