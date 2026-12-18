import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { can, type Permission, type Role } from "../../../shared/domain";
import { api, ApiError, setActivityHandler, setCsrf, setUnauthorizedHandler } from "./api";

export interface Me { id: string; username: string; fullName: string; email: string; role: Role; doctorId: string | null; mustChangePassword: boolean }
export interface Clinic { name: string; shortName: string; address: string; phone: string; email: string; gstin: string; website: string; hours: string }

interface AuthState {
  me: Me | null;
  clinic: Clinic;
  loading: boolean;
  env: string;
  /** Whether cloud file storage (R2) is set up: document uploads and cloud backups need it. */
  storage: { documents: boolean; backups: boolean };
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
  can: (p: Permission) => boolean;
  isSigner: boolean;
}
const AuthCtx = createContext<AuthState>(null as unknown as AuthState);
export const useAuth = () => useContext(AuthCtx);

const DEFAULT_CLINIC: Clinic = { name: "Dr. C. Marudhamani Dental Clinic", shortName: "Marudhamani Dental", address: "Erode, Tamil Nadu", phone: "", email: "", gstin: "", website: "", hours: "" };

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [clinic, setClinic] = useState<Clinic>(DEFAULT_CLINIC);
  const [env, setEnv] = useState("");
  const [storage, setStorage] = useState({ documents: true, backups: true });
  const [loading, setLoading] = useState(true);
  const [idleMinutes, setIdleMinutes] = useState(30);
  const [warning, setWarning] = useState(false);
  const lastActivity = useRef(Date.now());

  const refresh = useCallback(async () => {
    try {
      const r = await api.get<{ user: Me; csrf: string; clinic: Clinic; idleMinutes: number; env: string; storage?: { documents: boolean; backups: boolean } }>("/api/auth/me");
      setCsrf(r.csrf);
      setMe(r.user);
      setClinic({ ...DEFAULT_CLINIC, ...r.clinic });
      setIdleMinutes(r.idleMinutes);
      setEnv(r.env);
      if (r.storage) setStorage(r.storage);
    } catch (e) {
      if (!(e instanceof ApiError) || e.status === 401) setMe(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => setMe(null));
    setActivityHandler(() => { lastActivity.current = Date.now(); setWarning(false); });
    refresh();
  }, [refresh]);

  const logout = useCallback(async () => {
    try { await api.post("/api/auth/logout"); } catch { /* already signed out */ }
    setMe(null);
    try { for (const k of Object.keys(sessionStorage)) if (k.startsWith("draft:")) sessionStorage.removeItem(k); } catch { /* ignore */ }
  }, []);

  // Idle timeout mirror of the server's sliding session: warn 2 minutes before, then sign out.
  useEffect(() => {
    if (!me) return;
    const bump = () => { lastActivity.current = Date.now(); };
    const evs = ["pointerdown", "keydown"];
    evs.forEach((e) => window.addEventListener(e, bump, { passive: true }));
    const t = setInterval(() => {
      const idle = (Date.now() - lastActivity.current) / 60000;
      if (idle > idleMinutes) logout();
      else setWarning(idle > idleMinutes - 2);
    }, 15000);
    return () => { clearInterval(t); evs.forEach((e) => window.removeEventListener(e, bump)); };
  }, [me, idleMinutes, logout]);

  const value: AuthState = {
    me, clinic, loading, env, storage, refresh, logout,
    can: (p) => can(me?.role, p),
    isSigner: !!me?.doctorId && (me.role === "dentist" || me.role === "admin"),
  };
  return (
    <AuthCtx.Provider value={value}>
      {children}
      {warning && me && (
        <div className="toasts" role="alert"><div className="toast">You will be signed out soon for inactivity. <button className="btn btn-xs btn-secondary" onClick={() => { api.get("/api/auth/me").catch(() => {}); setWarning(false); }}>Stay signed in</button></div></div>
      )}
    </AuthCtx.Provider>
  );
}

// ─────────── Toasts ───────────
type Toast = { id: number; kind: "info" | "success" | "error"; text: string };
const ToastCtx = createContext<(text: string, kind?: Toast["kind"]) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((text: string, kind: Toast["kind"] = "info") => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x.slice(-3), { id, kind, text }]);
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), kind === "error" ? 7000 : 4000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`} role={t.kind === "error" ? "alert" : "status"}>
            <span style={{ flex: 1 }}>{t.text}</span>
            <button aria-label="Dismiss" onClick={() => setItems((x) => x.filter((y) => y.id !== t.id))}>✕</button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/** Standard error → toast helper. Returns field errors for forms. */
export function useErrorHandler() {
  const toast = useToast();
  return useCallback((e: unknown): Record<string, string> => {
    if (e instanceof ApiError) {
      toast(e.message, "error");
      return e.fieldErrors;
    }
    toast("Unexpected error. Please try again.", "error");
    return {};
  }, [toast]);
}
