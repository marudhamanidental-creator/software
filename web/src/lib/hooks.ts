import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "./api";

export interface Query<T> { data: T | null; error: ApiError | null; loading: boolean; reload: () => void; setData: (d: T) => void }

/** Loads JSON from a GET endpoint; refetches when `path` changes. Pass null to skip. */
export function useApi<T = any>(path: string | null, deps: unknown[] = []): Query<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(!!path);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) { setLoading(false); return; }
    const ctl = new AbortController();
    setLoading(true);
    setError(null);
    api.get<T>(path, ctl.signal)
      .then((d) => { setData(d); setLoading(false); })
      .catch((e) => { if ((e as Error).name !== "AbortError") { setError(e instanceof ApiError ? e : new ApiError(0, String(e))); setLoading(false); } });
    return () => ctl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, tick, ...deps]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, loading, reload, setData };
}

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

/** Wraps an async action with a busy flag so buttons cannot double-submit. */
export function useAction<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const run = useCallback(async (...args: A): Promise<R | undefined> => {
    if (busyRef.current) return undefined;
    busyRef.current = true;
    setBusy(true);
    try { return await fn(...args); } finally { busyRef.current = false; setBusy(false); }
  }, [fn]);
  return [run, busy] as const;
}

/** Saves an unsent form draft locally (per browser) so a refresh or crash does not lose typed data. */
export function useDraft<T>(key: string | null, value: T, restore: (v: T) => void) {
  const restored = useRef(false);
  useEffect(() => {
    if (!key || restored.current) return;
    restored.current = true;
    try { const raw = sessionStorage.getItem(`draft:${key}`); if (raw) restore(JSON.parse(raw)); } catch { /* storage unavailable */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => {
    if (!key) return;
    try { sessionStorage.setItem(`draft:${key}`, JSON.stringify(value)); } catch { /* ignore */ }
  }, [key, value]);
  return () => { try { if (key) sessionStorage.removeItem(`draft:${key}`); } catch { /* ignore */ } };
}

export function useMediaQuery(q: string): boolean {
  const [m, setM] = useState(() => typeof window !== "undefined" && window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const h = () => setM(mq.matches);
    mq.addEventListener("change", h);
    return () => mq.removeEventListener("change", h);
  }, [q]);
  return m;
}
