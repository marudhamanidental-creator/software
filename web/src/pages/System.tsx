import { CheckCircle2, Cloud, Download, KeyRound, Link2, Lock, Play, Plus, RefreshCw, Send, ShieldCheck, Trash2, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { backupName, ROLE_LABELS, ROLES, type Role } from "../../../shared/domain";
import { api, ApiError, downloadFile, qs } from "../lib/api";
import { useAuth, useErrorHandler, useToast } from "../lib/app";
import { bytes, fmtDateTime, relTime, titleCase } from "../lib/format";
import { useAction, useApi, useDebounced } from "../lib/hooks";
import { Alert, Async, Badge, Button, Card, DataTable, DoctorSelect, Empty, Input, Modal, PageHeader, Pager, Select, StatusBadge, Tabs, TextArea, useConfirm } from "../components/ui";
import { clearPrintSettings } from "./Print";

// ─────────── Cloud backup ───────────
/** Turns the email provider's raw error into a plain reason and the steps that fix it. */
export function emailProblem(err: string | null | undefined, from: string): { reason: string; fix: string[] } {
  const e = String(err ?? "");
  const domain = (from.match(/@([^>\s]+)/)?.[1] ?? "").toLowerCase();
  if (/^Development:/.test(e)) return { reason: "This is the test copy of the app on this computer; it never sends real emails.", fix: ["Use Send test email on the live system to check real delivery."] };
  if (/RESEND_API_KEY|not configured/i.test(e)) return { reason: "The email service key has not been added to the live system.", fix: [
    "Create an API key at resend.com (API Keys → Create, permission: Sending access).",
    "In the clinic-app folder run: npx wrangler secret put RESEND_API_KEY --env production, and paste the key.",
    "Come back here and click Send test email." ] };
  if (/testing emails|own email address/i.test(e)) return { reason: "Resend is in test mode: until a domain is verified it only delivers to the email address the Resend account was created with.", fix: [
    "Send to that address (Settings → Backup → administrator email), or sign in to resend.com with the address you want to receive at and create the API key there.",
    "For real use: verify a domain in resend.com → Domains, set EMAIL_FROM in wrangler.jsonc to an address on it and run npm run deploy:prod." ] };
  if (/domain.*not verified|verify.*domain|not.*verified/i.test(e) || /HTTP 403/.test(e) && /domain/i.test(e)) return { reason: `The sender domain "${domain}" is not verified in Resend, so Resend refuses to send from it.`, fix: [
    `In resend.com → Domains, add "${domain}" and copy the DNS records it shows.`,
    `Add those records where "${domain}" is managed (for a domain on Cloudflare: Cloudflare → DNS), then click Verify in Resend.`,
    `Or send from a domain you already control: set EMAIL_FROM in wrangler.jsonc (env.production) to an address on a verified domain and run npm run deploy:prod.`,
    "Then click Send test email." ] };
  if (/HTTP 401|invalid.*api key|api key.*invalid/i.test(e)) return { reason: "The email service key is wrong or was deleted.", fix: [
    "Create a new API key at resend.com.", "Run: npx wrangler secret put RESEND_API_KEY --env production, and paste the new key.", "Then click Send test email." ] };
  if (/HTTP 429/.test(e)) return { reason: "The email service is limiting how fast emails are sent. It will retry automatically.", fix: ["No action needed; wait an hour, or click Send again."] };
  if (/Network error/i.test(e)) return { reason: "The email service could not be reached for a moment. It will retry automatically.", fix: ["No action needed; or click Send again."] };
  return { reason: e ? `The email service refused the message: ${e}` : "The email has not been delivered yet.", fix: ["Click Send test email to see the current reason."] };
}

const EMAIL_BADGE: Record<string, { tone: "ok" | "warn" | "danger" | "info" | ""; label: string }> = {
  sent: { tone: "ok", label: "Sent" }, retrying: { tone: "warn", label: "Not sent yet" }, failed: { tone: "danger", label: "Failed" },
  failure_notified: { tone: "info", label: "Failure alert sent" }, no_recipient: { tone: "warn", label: "No email set" }, logged_dev: { tone: "", label: "Logged (dev)" },
};

export function BackupsPage() {
  const toast = useToast();
  const onErr = useErrorHandler();
  const confirm = useConfirm();
  const nav = useNavigate();
  const q = useApi<{ backups: any[]; settings: any }>("/api/backups");
  const [detail, setDetail] = useState<any | null>(null);
  const [discard, setDiscard] = useState<any | null>(null);
  const [note, setNote] = useState("");
  const { storage } = useAuth();
  const [saveLocal, saving] = useAction(async () => {
    try { await downloadFile("/api/backups/download-now", "marudhamani_backup.sql.enc"); toast("Encrypted backup downloaded. Keep a copy somewhere safe.", "success"); } catch (e) { onErr(e); }
  });
  const [run, running] = useAction(async () => {
    if (!(await confirm({ title: "Run a backup now?", body: "This creates an encrypted copy of the database and documents, verifies every file and emails the administrator. It can take a few minutes." }))) return;
    try {
      const r = await api.post<{ ok: boolean; error?: string }>("/api/backups/run");
      toast(r.ok ? "Backup completed and verified" : `Backup failed: ${r.error}`, r.ok ? "success" : "error");
    } catch (e) { if (e instanceof ApiError && e.data.error) toast(`Backup failed: ${e.data.error}`, "error"); else onErr(e); }
    q.reload();
  });
  const [restore, restoring] = useAction(async (id: string) => {
    try {
      const r = await api.post<{ ok: boolean }>(`/api/backups/${id}/test-restore`);
      toast(r.ok ? "Restore test passed: all counts and totals match" : "Restore test found differences — see details", r.ok ? "success" : "error");
    } catch (e) { onErr(e); }
    q.reload();
  });
  const [link, linking] = useAction(async (id: string) => {
    try { const r = await api.post<{ url: string }>(`/api/backups/${id}/link`); nav(r.url); } catch (e) { onErr(e); }
  });
  const [cleanup, cleaning] = useAction(async () => {
    if (!(await confirm({ title: "Apply retention now?", body: "Deletes full backups older than the newest kept ones (after checking that the kept backups are intact). Monthly summaries, document archives and original records are never deleted." }))) return;
    try { const r = await api.post<any>("/api/backups/cleanup"); toast(r.skipped ? r.skipped : `Removed ${r.deleted.length} old full backup(s)`, r.skipped ? "error" : "success"); q.reload(); } catch (e) { onErr(e); }
  });
  const [doDiscard, discarding] = useAction(async () => {
    try { const r = await api.post<{ freedBytes: number }>(`/api/backups/${discard.id}/discard-failed`, { confirm: true, note }); toast(`Removed partial files (${bytes(r.freedBytes)})`, "success"); setDiscard(null); q.reload(); } catch (e) { onErr(e); }
  });
  const [testOpen, setTestOpen] = useState(false);
  const [testTo, setTestTo] = useState("");
  const [testResult, setTestResult] = useState<{ ok: boolean; error?: string } | null>(null);
  const [sendTest, testing] = useAction(async () => {
    try { const r = await api.post<{ ok: boolean; error?: string }>("/api/email-test", { to: testTo }); setTestResult(r); if (r.ok) toast(`Test email sent to ${testTo}`, "success"); } catch (e) { onErr(e); }
  });
  const [resend, resending] = useAction(async (emailId: string) => {
    try { const r = await api.post<{ sent: number; failed: number }>(`/api/email-outbox/${emailId}/retry`); toast(r.sent ? "Backup email sent" : "Still not sent — see the reason shown", r.sent ? "success" : "error"); } catch (e) { onErr(e); }
    q.reload();
  });
  const openTest = () => { setTestTo(q.data?.settings?.adminEmails?.[0] ?? ""); setTestResult(null); setTestOpen(true); };
  const s = q.data?.settings;
  return (
    <>
      <PageHeader title="Cloud backup" subtitle={storage.backups ? "Encrypted monthly backups in private cloud storage, verified before success is reported." : "Cloud storage is not set up yet: download an encrypted backup to this computer instead."}
        actions={<><Button icon={<Download />} busy={saving} onClick={saveLocal}>Download backup to this computer</Button><Button icon={<Send />} onClick={openTest}>Send test email</Button>{storage.backups && <><Button icon={<Trash2 />} busy={cleaning} onClick={cleanup}>Apply retention</Button><Button variant="primary" icon={<Play />} busy={running} onClick={run}>Back up now</Button></>}</>} />
      {!storage.backups && (
        <Alert tone="warn" title="Monthly cloud backup is off: cloud storage (R2) is not set up">
          Until it is, <b>download a backup to this computer at least once a week</b> and keep a copy on a pen drive or Google Drive. The file is encrypted: it can only be opened with the clinic's backup key (see README → "Restore a downloaded backup"). Cloudflare also keeps its own 7-day history of the database (Time Travel).
        </Alert>
      )}
      <Async q={q}>{(d) => (
        <div className="stack">
          <div className="grid grid-4">
            <div className="card stat"><div className="label">Schedule</div><div className="value" style={{ fontSize: 18 }}>{!storage.backups ? "Off (no cloud storage)" : s.enabled ? `Day ${s.dayOfMonth}, ${String(s.hourUtc).padStart(2, "0")}:00 UTC` : "Disabled"}</div><div className="hint">Monthly · change in Settings</div></div>
            <div className="card stat"><div className="label">Last successful</div><div className="value" style={{ fontSize: 18 }}>{d.backups.find((b) => b.status === "success")?.period.replace("_", "-") ?? "None yet"}</div><div className="hint">{d.backups.find((b) => b.status === "success")?.completed_at ? relTime(d.backups.find((b) => b.status === "success").completed_at) : "Run a backup to start"}</div></div>
            <div className="card stat"><div className="label">Retention</div><div className="value" style={{ fontSize: 18 }}>{s.keepFullBackups} full · {s.keepSummaries} summaries</div><div className="hint">Originals are never deleted</div></div>
            <div className="card stat"><div className="label">Notify</div><div className="value" style={{ fontSize: 14 }}>{s.adminEmails?.length ? s.adminEmails.join(", ") : "No email set"}</div><div className="hint">{s.adminEmails?.length ? "Gets success and failure emails" : "Add an address in Settings"}</div></div>
          </div>
          {(() => {
            const b = d.backups.find((x) => x.status === "success");
            if (!b || !b.email_id || b.email_outbox_status === "sent" || b.email_status === "sent" || !s.adminEmails?.length) return null;
            const p = emailProblem(b.email_error, (d as any).email?.from ?? "");
            return (
              <Alert tone="warn" title={`Backup email not delivered to ${s.adminEmails.join(", ")}`}>
                <p style={{ margin: "0 0 6px" }}>The backup itself is safe (saved and verified). Only the notification email failed. <b>Reason:</b> {p.reason}</p>
                <ol style={{ margin: "0 0 8px", paddingLeft: 20 }}>{p.fix.map((f) => <li key={f}>{f}</li>)}</ol>
                {b.email_outbox_status === "pending" && b.email_next_at && <p className="small muted" style={{ margin: "0 0 8px" }}>Attempt {b.email_attempts} of 8 failed; next automatic try at {fmtDateTime(b.email_next_at)}.</p>}
                <div className="row"><Button size="sm" icon={<RefreshCw />} busy={resending} onClick={() => resend(b.email_id)}>Send again</Button><Button size="sm" icon={<Send />} onClick={openTest}>Send test email</Button></div>
              </Alert>
            );
          })()}
          {!s.adminEmails?.length && <Alert tone="warn">No administrator email is configured, so backup notifications cannot be sent. Add one in Settings → Backup.</Alert>}
          <Card flush title="Backup history">
            <DataTable rows={d.backups} rowKey={(b) => b.id} onRowClick={setDetail} empty={<Empty title="No backups yet" icon={<Cloud />} />} columns={[
              { key: "p", label: "Backup", primary: true, render: (b) => <><div className="cell-main">{backupName(b.period)}</div><div className="cell-sub">{titleCase(b.trigger_kind)} · {fmtDateTime(b.started_at)}</div></> },
              { key: "s", label: "Status", render: (b) => <div className="row"><StatusBadge status={b.status} />{b.verified ? <Badge tone="ok"><ShieldCheck size={12} /> Verified</Badge> : null}</div> },
              { key: "z", label: "Size", render: (b) => bytes(b.total_bytes) },
              { key: "r", label: "Restore test", render: (b) => b.restore_result ? <Badge tone={b.restore_result.ok ? "ok" : "danger"}>{b.restore_result.ok ? "Passed" : "Failed"} · {relTime(b.restore_tested_at)}</Badge> : <span className="muted small">Not tested</span> },
              { key: "e", label: "Email", render: (b) => { const st = b.email_outbox_status === "sent" ? "sent" : b.email_status; const x = EMAIL_BADGE[st]; return x ? <Badge tone={x.tone}>{x.label}</Badge> : <span className="muted small">{st ? titleCase(st) : "—"}</span>; } },
              { key: "a", label: "", render: (b) => b.status === "success" ? <div className="row"><Button size="xs" icon={<Link2 />} busy={linking} onClick={() => link(b.id)}>Download</Button><Button size="xs" busy={restoring} onClick={() => restore(b.id)}>Test restore</Button></div> : b.status === "failed" ? <Button size="xs" variant="ghost" onClick={() => { setDiscard(b); setNote(""); }}>Discard partial files</Button> : null },
            ]} />
          </Card>
          <Alert tone="info" title="Restoring">Download the backup files, then follow docs/RESTORE.md. The "Test restore" button loads the backup into a separate scratch database and checks every table count and financial total against the backup manifest — it never touches live data. Keeping a second copy outside Cloudflare (for example on an encrypted drive in the clinic) is recommended.</Alert>
        </div>
      )}</Async>
      <Modal open={testOpen} onClose={() => setTestOpen(false)} title="Send a test email"
        footer={<><Button onClick={() => setTestOpen(false)}>Close</Button><Button variant="primary" icon={<Send />} busy={testing} disabled={!testTo} onClick={sendTest}>Send</Button></>}>
        <div className="stack-sm">
          <p className="small muted" style={{ margin: 0 }}>Sends one short email right now, to check that backup and alert emails can be delivered.</p>
          <Input label="Send to" type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)} />
          {testResult && (testResult.ok
            ? <Alert tone="ok" title="Sent">The email service accepted it. Check the inbox (and the spam folder) of {testTo}.</Alert>
            : (() => { const p = emailProblem(testResult.error, q.data ? (q.data as any).email?.from ?? "" : ""); return <Alert tone="danger" title="Not sent"><p style={{ margin: "0 0 6px" }}>{p.reason}</p><ol style={{ margin: 0, paddingLeft: 20 }}>{p.fix.map((f) => <li key={f}>{f}</li>)}</ol></Alert>; })())}
        </div>
      </Modal>
      <Modal open={!!detail} onClose={() => setDetail(null)} wide title={detail ? backupName(detail.period) : ""}>
        {detail && <div className="stack">
          <dl className="kv">
            <div><dt>Status</dt><dd><StatusBadge status={detail.status} /></dd></div>
            <div><dt>Folder</dt><dd className="small">{detail.prefix}</dd></div>
            <div><dt>Started</dt><dd>{fmtDateTime(detail.started_at)}</dd></div>
            <div><dt>Completed</dt><dd>{fmtDateTime(detail.completed_at)}</dd></div>
            <div><dt>Database</dt><dd>{bytes(detail.db_bytes)}</dd></div>
            <div><dt>Documents</dt><dd>{bytes(detail.docs_bytes)}</dd></div>
            <div><dt>Integrity</dt><dd>{detail.verified ? "All files read back and checksums match" : "Not verified"}</dd></div>
            <div><dt>Email</dt><dd>{titleCase(detail.email_status)}</dd></div>
          </dl>
          {detail.error && <Alert tone="danger" title="Error">{detail.error}</Alert>}
          {detail.deleted_reason && <Alert tone="warn">{detail.deleted_reason}</Alert>}
          {detail.restore_result && (
            <Card title={`Restore test ${detail.restore_result.ok ? "passed" : "failed"}`}>
              <dl className="kv">
                <div><dt>Tables checked</dt><dd>{detail.restore_result.tablesChecked ?? "—"}</dd></div>
                <div><dt>Rows restored</dt><dd>{detail.restore_result.rowsRestored ?? "—"}</dd></div>
                <div><dt>Documents verified</dt><dd>{detail.restore_result.documentsVerified ?? "—"}</dd></div>
                <div><dt>Foreign key issues</dt><dd>{detail.restore_result.foreignKeyViolations ?? "—"}</dd></div>
              </dl>
              {detail.restore_result.error && <Alert tone="danger">{detail.restore_result.error}</Alert>}
              {detail.restore_result.mismatches?.length > 0 && <Alert tone="danger" title="Differences">{detail.restore_result.mismatches.join("; ")}</Alert>}
            </Card>
          )}
        </div>}
      </Modal>
      <Modal open={!!discard} onClose={() => setDiscard(null)} title="Discard failed backup files" footer={<><Button onClick={() => setDiscard(null)}>Cancel</Button><Button variant="danger" busy={discarding} disabled={note.trim().length < 3} onClick={doDiscard}>Discard</Button></>}>
        <div className="stack"><Alert tone="warn">Only the partial files of this failed attempt are deleted. No patient, clinical or financial record is affected.</Alert><TextArea label="Note (what was investigated)" rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></div>
      </Modal>
    </>
  );
}

export function BackupDownloadPage() {
  const [sp] = useSearchParams();
  const token = sp.get("token") ?? "";
  const onErr = useErrorHandler();
  const q = useApi<{ backup: any; files: { path: string; bytes: number }[]; expiresAt: string }>(token ? `/api/backup-download${qs({ token })}` : null);
  const [dl, busy] = useAction(async (path: string, encrypted: boolean) => {
    try { await downloadFile(`/api/backup-download/file${qs({ token, path, encrypted: encrypted ? 1 : undefined })}`, path.split("/").pop()); } catch (e) { onErr(e); }
  });
  if (!token) return <Empty title="Missing download link">Create a download link from Cloud Backup.</Empty>;
  return (
    <>
      <PageHeader title="Backup download" subtitle={q.data ? `${backupName(q.data.backup.period)} · link expires ${fmtDateTime(q.data.expiresAt)}` : undefined} />
      <Async q={q}>{(d) => (
        <div className="stack">
          <Alert tone="warn" title="Handle with care">These files contain patient and financial records. Store them only on encrypted, clinic-controlled devices. Every download is recorded in the audit log.</Alert>
          <Card flush>
            <DataTable rows={d.files} rowKey={(f) => f.path} columns={[
              { key: "p", label: "File", primary: true, render: (f) => <><div className="cell-main">{f.path.split("/").pop()}</div><div className="cell-sub">{f.path.split("/")[0]}</div></> },
              { key: "s", label: "Size", render: (f) => bytes(f.bytes) },
              { key: "a", label: "", render: (f) => <div className="row"><Button size="xs" icon={<Download />} busy={busy} onClick={() => dl(f.path, false)}>{f.path.startsWith("MANIFEST") ? "Download" : "Decrypted"}</Button>{!f.path.startsWith("MANIFEST") && <Button size="xs" variant="ghost" icon={<Lock />} busy={busy} onClick={() => dl(f.path, true)}>Encrypted</Button>}</div> },
            ]} />
          </Card>
        </div>
      )}</Async>
    </>
  );
}

// ─────────── Synchronization status ───────────
export function SyncPage() {
  const toast = useToast();
  const onErr = useErrorHandler();
  const q = useApi<any>("/api/sync-status");
  const retry = async (id: string) => { try { const r = await api.post<any>(`/api/email-outbox/${id}/retry`); toast(r.status === "sent" ? "Email sent" : `Email ${r.status ?? "queued"}`, r.status === "sent" ? "success" : "info"); q.reload(); } catch (e) { onErr(e); } };
  return (
    <>
      <PageHeader title="Synchronization status" subtitle="Scheduled jobs, website booking intake and email delivery." actions={<Button icon={<RefreshCw />} onClick={q.reload}>Refresh</Button>} />
      <Async q={q}>{(d) => (
        <div className="stack">
          <div className="grid grid-4">
            <div className="card stat"><div className="label">Scheduled jobs</div><div className="value" style={{ fontSize: 18 }}>{d.lastCron ? relTime(d.lastCron.at) : "Not run yet"}</div><div className="hint">{d.lastCron?.detail ?? "Runs hourly in the cloud"}</div></div>
            <div className="card stat"><div className="label">Website requests</div><div className="value">{d.pendingWebRequests}</div><div className="hint">{d.lastWebsite ? `Last ${relTime(d.lastWebsite.at)}` : "None received yet"}</div></div>
            <div className="card stat"><div className="label">Last backup</div><div className="value" style={{ fontSize: 18 }}>{d.lastBackup ? d.lastBackup.period.replace("_", "-") : "None"}</div><div className="hint">{d.lastBackup ? `${titleCase(d.lastBackup.status)}${d.lastBackup.verified ? " · verified" : ""}` : ""}</div></div>
            <div className="card stat"><div className="label">Email provider</div><div className="value" style={{ fontSize: 18 }}>{d.emailProviderConfigured ? "Configured" : "Not configured"}</div><div className="hint">{d.environment}</div></div>
          </div>
          {!d.emailProviderConfigured && <Alert tone="warn">No email API key is set, so emails are logged but not sent. Set the RESEND_API_KEY secret in production.</Alert>}
          <div className="grid grid-2">
            <Card flush title="Email outbox">
              <DataTable rows={d.recentEmails} rowKey={(e: any) => String(e.id)} empty={<Empty title="No emails yet" />} columns={[
                { key: "s", label: "Email", primary: true, render: (e: any) => <><div className="cell-main truncate">{e.subject}</div><div className="cell-sub">{e.to_addr} · {relTime(e.created_at)}</div></> },
                { key: "st", label: "Status", render: (e: any) => <><StatusBadge status={e.status} />{e.last_error && <div className="tiny muted">{e.last_error.slice(0, 80)}</div>}</> },
                { key: "a", label: "", render: (e: any) => ["failed", "pending"].includes(e.status) && <Button size="xs" onClick={() => retry(e.id)}>Retry</Button> },
              ]} />
            </Card>
            <Card flush title="Event log">
              {d.events.length ? <ul className="list">{d.events.map((e: any) => <li key={e.id}><div className="grow"><div className="small"><b>{titleCase(e.source)}</b> · {e.detail}</div><div className="tiny muted">{fmtDateTime(e.at)}</div></div><StatusBadge status={e.status === "ok" ? "success" : e.status} /></li>)}</ul> : <Empty title="No events yet" />}
            </Card>
          </div>
        </div>
      )}</Async>
    </>
  );
}

// ─────────── Storage ───────────
export function StoragePage() {
  const toast = useToast();
  const onErr = useErrorHandler();
  const q = useApi<any>("/api/storage");
  const [scan, scanning] = useAction(async () => {
    try { const r = await api.post<any>("/api/storage/recalculate"); toast(`Cloud scan: documents ${bytes(r.files.bytes)} (${r.files.count} files), backups ${bytes(r.backups.bytes)}`, "success"); } catch (e) { onErr(e); }
  });
  return (
    <>
      <PageHeader title="Storage management" subtitle="Usage against the clinic's storage budget. Records are never deleted automatically to save space."
        actions={<Button icon={<RefreshCw />} busy={scanning} onClick={scan}>Exact cloud scan</Button>} />
      <Async q={q}>{(d) => {
        const st = d.status;
        const pct = (n: number) => `${Math.min(100, (n / st.budgetBytes) * 100)}%`;
        const months = st.monthlyGrowthBytes && st.monthlyGrowthBytes > 0 ? Math.floor(st.remainingBytes / st.monthlyGrowthBytes) : null;
        return (
          <div className="stack">
            {st.level >= 1 && <Alert tone={st.level >= 2 ? "danger" : "warn"} title={`Storage at ${st.usedPct.toFixed(1)}%`}>{st.level >= 3 ? "Critical. The administrator has been emailed. Uploads stop at 100%." : st.level === 2 ? "Plan to archive old backups or approve more capacity soon." : "Usage passed the first warning level."}</Alert>}
            <Card title={`${bytes(st.totalBytes)} of ${bytes(st.budgetBytes)} used`}>
              <div className="meter" role="img" aria-label={`${st.usedPct.toFixed(1)} percent used`}>
                <span style={{ width: pct(st.dbBytes), background: "var(--navy)" }} />
                <span style={{ width: pct(st.docsBytes), background: "var(--teal)" }} />
                <span style={{ width: pct(st.backupBytes), background: "var(--champagne)" }} />
              </div>
              <div className="legend" style={{ marginTop: 10 }}>
                <span><i style={{ background: "var(--navy)" }} />Database {bytes(st.dbBytes)}</span>
                <span><i style={{ background: "var(--teal)" }} />Documents {bytes(st.docsBytes)} ({st.docCount})</span>
                <span><i style={{ background: "var(--champagne)" }} />Backups {bytes(st.backupBytes)}</span>
                <span>Warnings at {st.thresholds.join("%, ")}%</span>
              </div>
              <dl className="kv" style={{ marginTop: 16 }}>
                <div><dt>Remaining</dt><dd>{bytes(st.remainingBytes)}</dd></div>
                <div><dt>Growth (last ~month)</dt><dd>{st.monthlyGrowthBytes === null ? "Not enough history yet" : bytes(st.monthlyGrowthBytes)}</dd></div>
                <div><dt>Estimated time left</dt><dd>{months === null ? "—" : `About ${months} month${months === 1 ? "" : "s"}`}</dd></div>
                <div><dt>Duplicate uploads</dt><dd>{d.duplicates.n} ({bytes(d.duplicates.bytes)}) — stored once</dd></div>
              </dl>
            </Card>
            <div className="grid grid-2">
              <Card flush title="Documents by type"><DataTable rows={d.byKind} rowKey={(r: any) => r.kind} empty={<Empty title="No documents" />} columns={[{ key: "k", label: "Type", primary: true, render: (r: any) => titleCase(r.kind) }, { key: "n", label: "Files", render: (r: any) => r.n }, { key: "b", label: "Size", render: (r: any) => bytes(r.bytes) }]} /></Card>
              <Card flush title="Largest files"><DataTable rows={d.largest} rowKey={(r: any) => r.id} empty={<Empty title="No documents" />} columns={[{ key: "t", label: "File", primary: true, render: (r: any) => <><div className="cell-main truncate">{r.title}</div><div className="cell-sub">{r.patient_name} · {r.patient_no}</div></> }, { key: "b", label: "Size", render: (r: any) => bytes(r.size_bytes) }]} /></Card>
            </div>
            <Alert tone="info">To free space safely: apply backup retention, or raise the budget in Settings after approving more capacity. Original patient documents and records are never removed automatically.</Alert>
          </div>
        );
      }}</Async>
    </>
  );
}

// ─────────── Audit logs ───────────
export function AuditPage() {
  const [q, setQ] = useState("");
  const [entity, setEntity] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [offset, setOffset] = useState(0);
  const [sel, setSel] = useState<any | null>(null);
  const dq = useDebounced(q, 300);
  useEffect(() => setOffset(0), [dq, entity, from, to]);
  const res = useApi<{ logs: any[]; total: number }>(`/api/audit-logs${qs({ q: dq, entity, from, to, limit: 50, offset })}`);
  const pretty = (s: string | null) => { if (!s) return "—"; try { return JSON.stringify(JSON.parse(s), null, 2); } catch { return s; } };
  return (
    <>
      <PageHeader title="Audit logs" subtitle="Append-only record of sign-ins, changes, approvals, exports and file access. Entries cannot be edited or deleted." />
      <Card flush>
        <div className="filters">
          <Input label="Search" placeholder="Action, record ID or user" value={q} onChange={(e) => setQ(e.target.value)} />
          <Select label="Area" value={entity} onChange={(e) => setEntity(e.target.value)} placeholder="All" options={["user", "patient", "appointment", "case_sheet", "dental_chart", "consultation", "prescription", "referral", "treatment_plan", "invoice", "payment", "refund", "expense", "attachment", "backup", "settings", "report", "doctor"].map((v) => ({ value: v, label: titleCase(v) }))} />
          <Input label="From" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          <Input label="To" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        <Async q={res}>{(d) => <>
          <DataTable rows={d.logs} rowKey={(l) => String(l.id)} onRowClick={setSel} empty={<Empty title="No matching entries" />} columns={[
            { key: "a", label: "Action", primary: true, render: (l) => <><div className="cell-main">{titleCase(l.action)}</div><div className="cell-sub">{fmtDateTime(l.at)}</div></> },
            { key: "u", label: "User", render: (l) => l.username || "System" },
            { key: "e", label: "Record", render: (l) => <><div>{titleCase(l.entity)}</div><div className="cell-sub">{l.entity_id}</div></> },
            { key: "i", label: "IP", render: (l) => l.ip || "—", hideMobile: true },
          ]} />
          <Pager offset={offset} limit={50} total={d.total} count={d.logs.length} onChange={setOffset} />
        </>}</Async>
      </Card>
      <Modal open={!!sel} onClose={() => setSel(null)} wide title={sel ? titleCase(sel.action) : ""}>
        {sel && <div className="stack">
          <dl className="kv"><div><dt>When</dt><dd>{fmtDateTime(sel.at)}</dd></div><div><dt>User</dt><dd>{sel.username || "System"}</dd></div><div><dt>Record</dt><dd>{titleCase(sel.entity)} {sel.entity_id}</dd></div><div><dt>IP</dt><dd>{sel.ip || "—"}</dd></div></dl>
          <div className="grid grid-2">
            <div><div className="small muted">Before</div><pre className="pre small" style={{ background: "var(--grey-soft)", padding: 10, borderRadius: 8, maxHeight: 320, overflow: "auto" }}>{pretty(sel.before_json)}</pre></div>
            <div><div className="small muted">After</div><pre className="pre small" style={{ background: "var(--grey-soft)", padding: 10, borderRadius: 8, maxHeight: 320, overflow: "auto" }}>{pretty(sel.after_json)}</pre></div>
          </div>
        </div>}
      </Modal>
    </>
  );
}

// ─────────── Users ───────────
export function UsersPage() {
  const { me } = useAuth();
  const toast = useToast();
  const onErr = useErrorHandler();
  const confirm = useConfirm();
  const q = useApi<{ users: any[] }>("/api/users");
  const [edit, setEdit] = useState<any | null>(null);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [temp, setTemp] = useState<{ username: string; password: string } | null>(null);
  const [save, busy] = useAction(async () => {
    try {
      if (edit.id) { await api.patch(`/api/users/${edit.id}`, { fullName: edit.full_name, email: edit.email, role: edit.role, doctorId: edit.doctor_id || null, active: !!edit.active }); toast("User updated", "success"); }
      else { const r = await api.post<{ temporaryPassword: string }>("/api/users", { username: edit.username, fullName: edit.full_name, email: edit.email ?? "", role: edit.role, doctorId: edit.doctor_id || null }); setTemp({ username: edit.username, password: r.temporaryPassword }); }
      setEdit(null); q.reload();
    } catch (e) { setErrs(onErr(e)); }
  });
  const reset = async (u: any) => {
    if (!(await confirm({ title: `Reset password for ${u.username}?`, body: "They will be signed out everywhere and must set a new password at next sign-in." }))) return;
    try { const r = await api.post<{ temporaryPassword: string }>(`/api/users/${u.id}/reset-password`); setTemp({ username: u.username, password: r.temporaryPassword }); q.reload(); } catch (e) { onErr(e); }
  };
  const unlock = async (u: any) => { try { await api.patch(`/api/users/${u.id}`, { unlock: true }); toast("Account unlocked", "success"); q.reload(); } catch (e) { onErr(e); } };
  return (
    <>
      <PageHeader title="User management" subtitle="Sign-in accounts and roles. Every account change is audited." actions={<Button variant="primary" icon={<Plus />} onClick={() => { setErrs({}); setEdit({ role: "receptionist", active: 1 }); }}>Add user</Button>} />
      <Card flush><Async q={q}>{(d) => <DataTable rows={d.users} rowKey={(u) => u.id} onRowClick={(u) => { setErrs({}); setEdit(u); }} columns={[
        { key: "n", label: "User", primary: true, render: (u) => <><div className="cell-main">{u.full_name}</div><div className="cell-sub">{u.username}{u.id === me?.id ? " (you)" : ""}</div></> },
        { key: "r", label: "Role", render: (u) => ROLE_LABELS[u.role as Role] },
        { key: "l", label: "Last sign-in", render: (u) => u.last_login_at ? relTime(u.last_login_at) : "Never", hideMobile: true },
        { key: "s", label: "Status", render: (u) => <div className="row">{u.active ? <Badge tone="ok">Active</Badge> : <Badge>Disabled</Badge>}{u.must_change_password ? <Badge tone="gold">Temp password</Badge> : null}{u.locked_until && Date.parse(u.locked_until) > Date.now() ? <Badge tone="danger">Locked</Badge> : null}</div> },
        { key: "a", label: "", render: (u) => <div className="row"><Button size="xs" icon={<KeyRound />} onClick={() => reset(u)}>Reset password</Button>{u.locked_until && Date.parse(u.locked_until) > Date.now() && <Button size="xs" onClick={() => unlock(u)}>Unlock</Button>}</div> },
      ]} />}</Async></Card>
      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? `Edit ${edit.username}` : "Add user"} footer={<><Button onClick={() => setEdit(null)}>Cancel</Button><Button variant="primary" busy={busy} onClick={save}>{edit?.id ? "Save" : "Create user"}</Button></>}>
        {edit && <div className="stack">
          {!edit.id && <Input label="Username" value={edit.username ?? ""} onChange={(e) => setEdit({ ...edit, username: e.target.value.toLowerCase() })} error={errs.username} maxLength={32} autoComplete="off" help="Letters, numbers, dot, dash or underscore" />}
          <Input label="Full name" value={edit.full_name ?? ""} onChange={(e) => setEdit({ ...edit, full_name: e.target.value })} error={errs.fullName} maxLength={100} />
          <Input label="Email" type="email" value={edit.email ?? ""} onChange={(e) => setEdit({ ...edit, email: e.target.value })} error={errs.email} maxLength={200} />
          <Select label="Role" value={edit.role} onChange={(e) => setEdit({ ...edit, role: e.target.value })} disabled={edit.id === me?.id} options={ROLES.map((r) => ({ value: r, label: ROLE_LABELS[r] }))} />
          {(edit.role === "dentist" || edit.role === "admin") && <DoctorSelect value={edit.doctor_id ?? ""} onChange={(v) => setEdit({ ...edit, doctor_id: v })} label="Linked doctor profile" allowEmpty="None" error={errs.doctorId} />}
          {(edit.role === "dentist" || edit.role === "admin") && <p className="small muted">Only users linked to a doctor profile can approve charts, finalize case sheets and sign prescriptions or referrals.</p>}
          {edit.id && edit.id !== me?.id && <label className="check"><input type="checkbox" checked={!!edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked ? 1 : 0 })} />Account active</label>}
        </div>}
      </Modal>
      <Modal open={!!temp} onClose={() => setTemp(null)} title="Temporary password" footer={<Button variant="primary" onClick={() => setTemp(null)}>Done</Button>}>
        {temp && <div className="stack">
          <Alert tone="warn">This password is shown only once. Give it to {temp.username} in person; they must change it at first sign-in.</Alert>
          <div className="row"><code style={{ fontSize: 18, padding: "8px 12px", background: "var(--grey-soft)", borderRadius: 8, userSelect: "all" }}>{temp.password}</code><Button size="sm" onClick={() => navigator.clipboard?.writeText(temp.password).then(() => toast("Copied", "success"))}>Copy</Button></div>
        </div>}
      </Modal>
    </>
  );
}

// ─────────── Settings ───────────
type Key = "clinic" | "billing" | "appointments" | "backup" | "storage" | "security";
export function SettingsPage() {
  const toast = useToast();
  const onErr = useErrorHandler();
  const { refresh } = useAuth();
  const [tab, setTab] = useState<Key>("clinic");
  const q = useApi<{ settings: Record<string, any> }>("/api/settings");
  const [v, setV] = useState<any>(null);
  const [errs, setErrs] = useState<Record<string, string>>({});
  useEffect(() => { if (q.data) setV(structuredClone(q.data.settings[tab])); setErrs({}); }, [q.data, tab]);
  const [save, busy] = useAction(async () => {
    try { await api.put(`/api/settings/${tab}`, v); toast("Settings saved", "success"); clearPrintSettings(); q.reload(); if (tab === "clinic" || tab === "security") refresh(); } catch (e) { setErrs(onErr(e)); }
  });
  const f = (k: string, label: string, opts: { type?: string; help?: string; num?: boolean } = {}) => (
    <Input label={label} type={opts.type} help={opts.help} error={errs[k]} value={v?.[k] ?? ""} onChange={(e) => setV({ ...v, [k]: opts.num ? Number(e.target.value.replace(/[^\d]/g, "")) : e.target.value })} inputMode={opts.num ? "numeric" : undefined} />
  );
  const chk = (k: string, label: string) => <label className="check"><input type="checkbox" checked={!!v?.[k]} onChange={(e) => setV({ ...v, [k]: e.target.checked })} />{label}</label>;
  const MB = 1024 * 1024;
  return (
    <>
      <PageHeader title="Settings" subtitle="Clinic-wide configuration. Changes are audited." />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: "clinic", label: "Clinic" }, { value: "billing", label: "Billing" }, { value: "appointments", label: "Appointments" }, { value: "backup", label: "Backup" }, { value: "storage", label: "Storage" }, { value: "security", label: "Security" }]} />
      <div style={{ marginTop: 16, maxWidth: 860 }}>
        <Card>{!v ? <Async q={q}>{() => null}</Async> : (
          <div className="stack">
            {tab === "clinic" && <div className="form-grid">{f("name", "Clinic name")}{f("shortName", "Short name")}<TextArea wrapClass="full" label="Address (printed on documents)" rows={2} value={v.address} onChange={(e) => setV({ ...v, address: e.target.value })} maxLength={400} />{f("phone", "Phone")}{f("email", "Email")}{f("gstin", "GSTIN", { help: "15 characters, e.g. 33ABCDE1234F1Z5. Leave blank if not registered for GST." })}{f("website", "Website")}{f("hours", "Working hours text")}</div>}
            {tab === "billing" && <div className="form-grid">
              {f("receptionistMaxDiscountPct", "Max discount without approval (%)", { num: true })}
              <div className="full stack-sm">
                {chk("taxEnabled", "Show GST on bills")}
                <span className="small muted">Each treatment's GST rate is set in the Treatment Price List (0% = exempt). Healthcare services by a clinic are generally GST-exempt, while cosmetic treatments may be taxable. Confirm the rates with your accountant. The bill prints as "Bill / Receipt", with the GST details shown when GST is charged.</span>
              </div>
              {v.taxEnabled && !q.data?.settings?.clinic?.gstin && <div className="full"><Alert tone="warn">No GSTIN is saved under the Clinic tab. Enter it there so it prints on bills and prescriptions.</Alert></div>}
              {v.taxEnabled && <>
                <div className="stack-sm">{chk("taxInclusive", "Treatment fees already include GST")}<span className="small muted">On: the patient pays the listed fee and the bill shows the GST inside it. Off: GST is added on top of the fee.</span></div>
                {f("sacCode", "SAC code printed on bills", { help: "999312 = medical and dental services" })}
                <Select label="Default GST rate" value={String(v.defaultGstBp ?? 1800)} onChange={(e) => setV({ ...v, defaultGstBp: Number(e.target.value) })} options={[0, 500, 1200, 1800, 2800].map((bp) => ({ value: String(bp), label: bp ? `${bp / 100}%` : "0% (exempt)" }))} help="Used for new treatments in the price list and for treatments typed on the Billing screen." />
              </>}
              <Input wrapClass="full" label="Receipt footer" value={v.receiptFooter} onChange={(e) => setV({ ...v, receiptFooter: e.target.value })} maxLength={200} />
              {f("invoicePrefix", "Invoice prefix (display)")}{f("receiptPrefix", "Receipt prefix (display)")}
            </div>}
            {tab === "appointments" && <div className="form-grid">
              {f("open", "Opening time", { type: "time" })}{f("close", "Closing time", { type: "time" })}{f("slotMinutes", "Slot length (minutes)", { num: true })}
              <div className="field"><label>Closed on these Sundays of the month</label><div className="chip-select">{[1, 2, 3, 4, 5].map((n) => <button type="button" key={n} className={v.closedSundays?.includes(n) ? "on" : ""} onClick={() => setV({ ...v, closedSundays: v.closedSundays?.includes(n) ? v.closedSundays.filter((x: number) => x !== n) : [...(v.closedSundays ?? []), n].sort() })}>{["1st", "2nd", "3rd", "4th", "5th"][n - 1]}</button>)}</div></div>
              <div className="full">{chk("emailReminders", "Email appointment reminders the day before (patients with an email address)")}</div>
            </div>}
            {tab === "backup" && <div className="form-grid">
              <div className="full">{chk("enabled", "Run the monthly backup automatically")}</div>
              {f("dayOfMonth", "Day of month (1–28)", { num: true })}{f("hourUtc", "Hour (UTC, 0–23)", { num: true, help: `${String(v.hourUtc).padStart(2, "0")}:00 UTC is ${String((v.hourUtc + 5) % 24).padStart(2, "0")}:30 IST` })}
              {f("keepFullBackups", "Full backups to keep", { num: true })}{f("keepSummaries", "Monthly summaries to keep", { num: true })}
              {f("linkTtlHours", "Download link valid for (hours, max 24)", { num: true })}
              <Input wrapClass="full" label="Administrator emails (comma separated)" value={(v.adminEmails ?? []).join(", ")} error={errs.adminEmails} onChange={(e) => setV({ ...v, adminEmails: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) })} />
            </div>}
            {tab === "storage" && <div className="form-grid">
              <Input label="Storage budget (MB)" inputMode="numeric" value={String(Math.round(v.budgetBytes / MB))} onChange={(e) => setV({ ...v, budgetBytes: (Number(e.target.value.replace(/\D/g, "")) || 0) * MB })} error={errs.budgetBytes} help="Default 500 MB. Raise only after approving the extra cloud capacity." />
              <Input label="Max upload size (MB)" inputMode="numeric" value={String(Math.round(v.maxUploadBytes / MB))} onChange={(e) => setV({ ...v, maxUploadBytes: (Number(e.target.value.replace(/\D/g, "")) || 0) * MB })} error={errs.maxUploadBytes} />
              <Input wrapClass="full" label="Warning levels (%)" value={(v.warnPct ?? []).join(", ")} onChange={(e) => setV({ ...v, warnPct: e.target.value.split(",").map((s) => Number(s.trim())).filter((n) => !Number.isNaN(n)) })} help="Three increasing numbers, e.g. 70, 85, 95. The administrator is emailed at the highest level." />
            </div>}
            {tab === "security" && <div className="form-grid">
              {f("sessionIdleMinutes", "Sign out after idle (minutes)", { num: true })}{f("sessionMaxHours", "Maximum session length (hours)", { num: true })}
              {f("lockoutThreshold", "Failed sign-ins before lockout", { num: true })}{f("lockoutMinutes", "Lockout duration (minutes)", { num: true })}
            </div>}
            <div className="form-actions"><Button onClick={() => setV(structuredClone(q.data!.settings[tab]))}>Reset</Button><Button data-enter-submit variant="primary" icon={<CheckCircle2 />} busy={busy} onClick={save}>Save {tab} settings</Button></div>
          </div>
        )}</Card>
      </div>
    </>
  );
}

void TriangleAlert;
