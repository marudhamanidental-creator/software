import type { z } from "zod";
import type { Env } from "../env";
import type { Permission, Role } from "../../../shared/domain";

export interface SessionUser {
  id: string;
  username: string;
  fullName: string;
  email: string;
  role: Role;
  doctorId: string | null;
  mustChangePassword: boolean;
  csrf: string;
  tokenHash: string;
}

export interface Ctx {
  req: Request;
  env: Env;
  url: URL;
  params: Record<string, string>;
  ip: string;
  user: SessionUser;
  exec: ExecutionContext;
}

export class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}

export const badRequest = (msg: string, details?: unknown) => new HttpError(400, msg, details);
export const notFound = (what = "Record") => new HttpError(404, `${what} not found`);
export const forbidden = (msg = "You do not have permission to do this") => new HttpError(403, msg);
export const conflict = (msg: string, details?: unknown) => new HttpError(409, msg, details);

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

export function json(data: unknown, status = 200, extra: HeadersInit = {}): Response {
  const h = new Headers({ "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS });
  new Headers(extra).forEach((v, k) => h.set(k, v));
  return new Response(JSON.stringify(data), { status, headers: h });
}

export function fileResponse(body: BodyInit, contentType: string, filename: string, inline = false): Response {
  const safe = filename.replace(/[^\w.\-]+/g, "_").slice(0, 120);
  return new Response(body, {
    headers: {
      "Content-Type": contentType,
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${safe}"`,
      "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
      ...SECURITY_HEADERS,
    },
  });
}

export async function readJson<T extends z.ZodType>(req: Request, schema: T): Promise<z.infer<T>> {
  const ct = req.headers.get("content-type") || "";
  if (!ct.includes("application/json")) throw badRequest("Expected a JSON body");
  const len = Number(req.headers.get("content-length") || "0");
  if (len > 1_000_000) throw new HttpError(413, "Request body is too large");
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw badRequest("Malformed JSON");
  }
  const r = schema.safeParse(raw);
  if (!r.success) {
    const fieldErrors: Record<string, string> = {};
    for (const i of r.error.issues) {
      const k = i.path.join(".") || "_";
      if (!fieldErrors[k]) fieldErrors[k] = i.message;
    }
    throw new HttpError(422, "Please correct the highlighted fields", { fieldErrors });
  }
  return r.data;
}

type Handler = (c: Ctx) => Promise<Response>;
interface Route {
  method: string;
  parts: string[];
  handler: Handler;
  perm: Permission | "public" | "auth";
}

/** Tiny path router: patterns like /api/patients/:id/visits. */
export class Router {
  routes: Route[] = [];
  on(method: string, pattern: string, perm: Route["perm"], handler: Handler) {
    this.routes.push({ method, parts: pattern.split("/").filter(Boolean), handler, perm });
    return this;
  }
  get(p: string, perm: Route["perm"], h: Handler) { return this.on("GET", p, perm, h); }
  post(p: string, perm: Route["perm"], h: Handler) { return this.on("POST", p, perm, h); }
  put(p: string, perm: Route["perm"], h: Handler) { return this.on("PUT", p, perm, h); }
  patch(p: string, perm: Route["perm"], h: Handler) { return this.on("PATCH", p, perm, h); }
  del(p: string, perm: Route["perm"], h: Handler) { return this.on("DELETE", p, perm, h); }

  match(method: string, path: string): { route: Route; params: Record<string, string> } | { methodNotAllowed: true } | null {
    const segs = path.split("/").filter(Boolean);
    let pathMatched = false;
    for (const r of this.routes) {
      if (r.parts.length !== segs.length) continue;
      const params: Record<string, string> = {};
      let ok = true;
      for (let i = 0; i < segs.length; i++) {
        const p = r.parts[i];
        if (p.startsWith(":")) {
          // ":id" or ":id.pdf" (param with a literal suffix)
          const [, name, suffix] = /^:(\w+)(.*)$/.exec(p)!;
          if (suffix && !segs[i].endsWith(suffix)) { ok = false; break; }
          let v: string;
          try { v = decodeURIComponent(suffix ? segs[i].slice(0, -suffix.length) : segs[i]); } catch { ok = false; break; }
          if (!/^[\w.\-]{1,100}$/.test(v)) { ok = false; break; }
          params[name] = v;
        } else if (p !== segs[i]) { ok = false; break; }
      }
      if (!ok) continue;
      pathMatched = true;
      if (r.method === method) return { route: r, params };
    }
    return pathMatched ? { methodNotAllowed: true } : null;
  }
}

export function clientIp(req: Request): string {
  return req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";
}

export function qp(url: URL, key: string, fallback = ""): string {
  return (url.searchParams.get(key) ?? fallback).trim();
}

export function qint(url: URL, key: string, fallback: number, min = 0, max = 10_000): number {
  const n = Number(url.searchParams.get(key));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

/** Returns the R2 bucket, or a clear 503 when cloud file storage is not set up yet (e.g. Cloudflare free plan without R2). */
export function needBucket(bucket: R2Bucket | undefined, what: "documents" | "backups"): R2Bucket {
  if (bucket) return bucket;
  throw new HttpError(503, what === "documents"
    ? "Document storage is not set up yet. Patient records, prescriptions and bills work normally; uploading files needs Cloudflare R2 (see README → File storage)."
    : "Cloud backup storage is not set up yet. Use \"Download backup to this computer\" instead, or set up Cloudflare R2 (see README → File storage).");
}
