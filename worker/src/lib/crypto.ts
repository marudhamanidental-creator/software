/** WebCrypto helpers (Workers runtime). */

const enc = new TextEncoder();

export function randomBytes(n: number): Uint8Array {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
}

export function toHex(buf: ArrayBuffer | Uint8Array): string {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, "0");
  return s;
}

export function toB64(buf: ArrayBuffer | Uint8Array): string {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromB64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomToken(bytes = 32): string {
  return toB64(randomBytes(bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Short sortable random id with a type prefix, e.g. pat_lx2k9a7f3q1z8w. */
export function newId(prefix: string): string {
  const t = Date.now().toString(36);
  const r = toHex(randomBytes(8));
  return `${prefix}_${t}${r}`;
}

export async function sha256Hex(data: string | ArrayBuffer | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? enc.encode(data) : data;
  return toHex(await crypto.subtle.digest("SHA-256", bytes));
}

export function timingSafeEqual(a: string, b: string): boolean {
  const x = enc.encode(a), y = enc.encode(b);
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

// ─────────────── Password hashing ───────────────
// Argon2id is not available natively in Workers (runtime WASM compilation is blocked and pure-JS Argon2
// exceeds CPU limits), so we use PBKDF2-HMAC-SHA256 at the platform maximum of 100,000 iterations with a
// per-user 16-byte salt and a server-side pepper (secret) applied with HMAC first. The stored format carries
// the algorithm and parameters so hashes can be upgraded transparently on next login.
const PBKDF2_ITERATIONS = 100_000;

async function pepperedKey(password: string, pepper: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", enc.encode(pepper), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(password.normalize("NFKC"))));
}

async function pbkdf2(input: Uint8Array, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", input, "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return new Uint8Array(bits);
}

export async function hashPassword(password: string, pepper: string): Promise<string> {
  if (!pepper || pepper.length < 16) throw new Error("PASSWORD_PEPPER secret is missing or too short");
  const salt = randomBytes(16);
  const hash = await pbkdf2(await pepperedKey(password, pepper), salt, PBKDF2_ITERATIONS);
  return `pbkdf2-sha256$${PBKDF2_ITERATIONS}$${toB64(salt)}$${toB64(hash)}`;
}

export async function verifyPassword(password: string, stored: string, pepper: string): Promise<boolean> {
  const [alg, iter, saltB64, hashB64] = stored.split("$");
  if (alg !== "pbkdf2-sha256" || !iter || !saltB64 || !hashB64) return false;
  const hash = await pbkdf2(await pepperedKey(password, pepper), fromB64(saltB64), Number(iter));
  return timingSafeEqual(toB64(hash), hashB64);
}

/** Validates password strength. Returns an error message or null. */
export function passwordProblem(password: string, username: string): string | null {
  if (password.length < 10) return "Password must be at least 10 characters.";
  if (password.length > 128) return "Password is too long.";
  if (username && password.toLowerCase().includes(username.toLowerCase())) return "Password must not contain the username.";
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(password)).length;
  if (classes < 3) return "Use at least three of: lowercase, uppercase, number, symbol.";
  return null;
}

// ─────────────── Backup encryption (AES-256-GCM) ───────────────
const MAGIC = enc.encode("MDCB1"); // file header: MAGIC(5) | IV(12) | ciphertext+tag

async function backupKey(b64: string): Promise<CryptoKey> {
  const raw = fromB64(b64 || "");
  if (raw.length !== 32) throw new Error("BACKUP_ENCRYPTION_KEY must be 32 bytes, base64-encoded");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptBackup(plain: Uint8Array, keyB64: string, aad: string): Promise<Uint8Array> {
  const iv = randomBytes(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(aad) }, await backupKey(keyB64), plain));
  const out = new Uint8Array(MAGIC.length + iv.length + ct.length);
  out.set(MAGIC, 0);
  out.set(iv, MAGIC.length);
  out.set(ct, MAGIC.length + iv.length);
  return out;
}

export async function decryptBackup(data: Uint8Array, keyB64: string, aad: string): Promise<Uint8Array> {
  for (let i = 0; i < MAGIC.length; i++) if (data[i] !== MAGIC[i]) throw new Error("Not a Marudhamani backup file");
  const iv = data.subarray(MAGIC.length, MAGIC.length + 12);
  const ct = data.subarray(MAGIC.length + 12);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: enc.encode(aad) }, await backupKey(keyB64), ct));
}
