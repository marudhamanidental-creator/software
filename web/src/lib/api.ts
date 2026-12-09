/** Fetch wrapper: session cookie + CSRF header, idempotency keys, typed errors, retry on network failure for reads. */

let csrfToken = "";
export const setCsrf = (t: string) => { csrfToken = t; };
type UnauthorizedHandler = () => void;
let onUnauthorized: UnauthorizedHandler = () => {};
export const setUnauthorizedHandler = (fn: UnauthorizedHandler) => { onUnauthorized = fn; };
let onActivity: () => void = () => {};
export const setActivityHandler = (fn: () => void) => { onActivity = fn; };

export class ApiError extends Error {
  constructor(public status: number, message: string, public data: Record<string, any> = {}) { super(message); }
  get fieldErrors(): Record<string, string> { return this.data.fieldErrors ?? {}; }
}

export const newIdempotencyKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`);

async function request<T>(method: string, path: string, body?: unknown, opts: { idempotencyKey?: string; signal?: AbortSignal; form?: FormData } = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (method !== "GET") headers["X-CSRF-Token"] = csrfToken;
  if (body !== undefined && !opts.form) headers["Content-Type"] = "application/json";
  if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;
  const attempts = method === "GET" ? 3 : 1;
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    let res: Response;
    try {
      res = await fetch(path, { method, headers, body: opts.form ?? (body === undefined ? undefined : JSON.stringify(body)), credentials: "same-origin", signal: opts.signal });
    } catch (e) {
      if ((e as Error).name === "AbortError") throw e;
      lastErr = e;
      if (i < attempts - 1) { await new Promise((r) => setTimeout(r, 400 * (i + 1))); continue; }
      throw new ApiError(0, "Cannot reach the server. Check the internet connection and try again.");
    }
    onActivity();
    if (res.status === 401 && !path.startsWith("/api/auth/login")) { onUnauthorized(); throw new ApiError(401, "Your session has ended. Please sign in again."); }
    const ct = res.headers.get("content-type") || "";
    const data = ct.includes("application/json") ? await res.json().catch(() => ({})) : {};
    if (!res.ok) {
      if (res.status >= 500 && method === "GET" && i < attempts - 1) { await new Promise((r) => setTimeout(r, 500)); continue; }
      throw new ApiError(res.status, (data as any).error || `Request failed (${res.status})`, data as Record<string, any>);
    }
    return data as T;
  }
  throw lastErr;
}

export const api = {
  get: <T = any>(path: string, signal?: AbortSignal) => request<T>("GET", path, undefined, { signal }),
  post: <T = any>(path: string, body: unknown = {}, idempotencyKey?: string) => request<T>("POST", path, body, { idempotencyKey }),
  put: <T = any>(path: string, body: unknown) => request<T>("PUT", path, body),
  patch: <T = any>(path: string, body: unknown) => request<T>("PATCH", path, body),
  del: <T = any>(path: string) => request<T>("DELETE", path),
  upload: <T = any>(path: string, form: FormData) => request<T>("POST", path, {}, { form }),
};

export function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : "";
}

/** Downloads a file from an authenticated GET endpoint without exposing it in a new tab. */
export async function downloadFile(path: string, fallbackName = "download") {
  const res = await fetch(path, { credentials: "same-origin" });
  if (res.status === 401) { onUnauthorized(); throw new ApiError(401, "Session ended"); }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, (data as any).error || "Download failed");
  }
  const blob = await res.blob();
  const cd = res.headers.get("content-disposition") || "";
  const name = /filename="([^"]+)"/.exec(cd)?.[1] || fallbackName;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Opens an authenticated PDF/image in a new tab via a blob URL. */
export async function openFile(path: string) {
  const w = window.open("", "_blank");
  try {
    const res = await fetch(path, { credentials: "same-origin" });
    if (!res.ok) throw new ApiError(res.status, ((await res.json().catch(() => ({}))) as any).error || "Could not open the file");
    const url = URL.createObjectURL(await res.blob());
    if (w) w.location.href = url; else window.location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 120_000);
  } catch (e) { w?.close(); throw e; }
}
