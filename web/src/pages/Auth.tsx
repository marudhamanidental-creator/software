import { LogIn, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, ApiError, setCsrf } from "../lib/api";
import { useAuth, useToast } from "../lib/app";
import { useAction } from "../lib/hooks";
import { Alert, Button, Input, PageHeader, Card } from "../components/ui";

function Side() {
  return (
    <div className="auth-side">
      <div className="row" style={{ gap: 12 }}>
        <span className="brand-mark brand-mark-lg" aria-hidden><img src="/brand/emblem.png" alt="" /></span>
        <div><div style={{ fontFamily: "var(--font-display)", fontWeight: 600 }}>Dr. C. Marudhamani Dental Clinic</div><div className="small" style={{ opacity: 0.7 }}>Erode · Clinic Management</div></div>
      </div>
      <h1 className="desktop-only">Patient records, prescriptions and billing — kept in one secure place.</h1>
      <p className="small desktop-only" style={{ opacity: 0.65, maxWidth: 380 }}>For authorised clinic staff only. Every access to patient records is logged.</p>
    </div>
  );
}

export function LoginPage() {
  const { refresh } = useAuth();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [submit, busy] = useAction(async () => {
    setError("");
    try {
      const r = await api.post<{ csrf: string; mustChangePassword: boolean }>("/api/auth/login", { username: username.trim(), password });
      setCsrf(r.csrf);
      setPassword("");
      await refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Sign-in failed. Check the connection.");
    }
  });
  return (
    <div className="auth-wrap">
      <Side />
      <div className="auth-form">
        <form className="auth-card stack" onSubmit={(e) => { e.preventDefault(); submit(); }} noValidate>
          <div><div className="eyebrow">Staff sign-in</div><h2 style={{ fontSize: 24, margin: "6px 0 0" }}>Welcome back</h2></div>
          {error && <Alert tone="danger">{error}</Alert>}
          <Input label="Username" autoComplete="username" autoCapitalize="none" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus />
          <Input label="Password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          <Button type="submit" variant="primary" block busy={busy} disabled={!username || !password} icon={<LogIn />}>Sign in</Button>
          <p className="small muted">Forgot your password? Ask the clinic administrator to reset it. Accounts lock for a short time after repeated failed attempts.</p>
        </form>
      </div>
    </div>
  );
}

export function ChangePasswordForm({ forced }: { forced?: boolean }) {
  const { refresh, me, logout } = useAuth();
  const toast = useToast();
  const nav = useNavigate();
  const [f, setF] = useState({ current: "", next: "", confirm: "" });
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [submit, busy] = useAction(async () => {
    if (f.next !== f.confirm) { setErrs({ confirm: "Passwords do not match" }); return; }
    setErrs({});
    try {
      await api.post("/api/auth/change-password", { current: f.current, next: f.next });
      toast("Password changed. Other sessions were signed out.", "success");
      setF({ current: "", next: "", confirm: "" });
      await refresh();
      if (!forced) nav("/");
    } catch (e) {
      if (e instanceof ApiError) { setErrs(Object.keys(e.fieldErrors).length ? e.fieldErrors : { next: e.message }); }
    }
  });
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); submit(); }} noValidate>
      {forced && <Alert tone="warn" title="Set your own password">You signed in with a temporary password. Choose a new one to continue.</Alert>}
      <input type="text" autoComplete="username" value={me?.username ?? ""} readOnly hidden />
      <Input label="Current password" type="password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} error={errs.current} required />
      <Input label="New password" type="password" autoComplete="new-password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} error={errs.next} required help="At least 10 characters, with letters and numbers. Avoid your name or username." />
      <Input label="Confirm new password" type="password" autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} error={errs.confirm} required />
      <div className="form-actions">
        {forced ? <Button onClick={() => logout()}>Sign out</Button> : <Button onClick={() => nav(-1)}>Cancel</Button>}
        <Button type="submit" variant="primary" busy={busy} icon={<ShieldCheck />} disabled={!f.current || !f.next}>Change password</Button>
      </div>
    </form>
  );
}

export function ForcedPasswordChange() {
  return (
    <div className="auth-wrap">
      <Side />
      <div className="auth-form"><div className="auth-card"><h2 style={{ fontSize: 22 }}>Change password</h2><ChangePasswordForm forced /></div></div>
    </div>
  );
}

export function ChangePasswordPage() {
  return (
    <div style={{ maxWidth: 520 }}>
      <PageHeader title="Change password" subtitle="Changing your password signs out your other devices." />
      <Card><ChangePasswordForm /></Card>
    </div>
  );
}
