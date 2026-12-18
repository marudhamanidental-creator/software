import type { Env } from "../env";
import { newId } from "./crypto";
import { nowIso } from "./db";

export const htmlEsc = (s: string) => String(s ?? "").replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Queue an email. Delivery happens via deliverOutbox() (immediately when possible, retried hourly by cron). */
export async function queueEmail(env: Env, to: string, subject: string, html: string, text: string, kind = "general", refId = ""): Promise<string> {
  const id = newId("eml");
  await env.DB.prepare(
    "INSERT INTO email_outbox(id, to_addr, subject, html, text_body, kind, ref_id, status, next_attempt_at, created_at) VALUES (?,?,?,?,?,?,?, 'pending', ?, ?)",
  ).bind(id, to, subject, html, text, kind, refId, nowIso(), nowIso()).run();
  return id;
}

/** Sends one email through Resend's HTTPS API. Returns null on success or an error string. */
export async function sendNow(env: Env, to: string, subject: string, html: string, text: string): Promise<string | null> {
  if (!env.RESEND_API_KEY) return "Email provider not configured (RESEND_API_KEY secret is missing)";
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: env.EMAIL_FROM, to: [to], subject, html, text }),
    });
    if (res.ok) return null;
    return `Provider HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`;
  } catch (e) {
    return `Network error: ${(e as Error).message}`;
  }
}

/** Delivers due outbox messages with exponential back-off (max 8 attempts). */
export async function deliverOutbox(env: Env, onlyId?: string): Promise<{ sent: number; failed: number }> {
  const rows = onlyId
    ? await env.DB.prepare("SELECT * FROM email_outbox WHERE id = ? AND status = 'pending'").bind(onlyId).all<Record<string, string | number>>()
    : await env.DB.prepare("SELECT * FROM email_outbox WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY created_at LIMIT 20").bind(nowIso()).all<Record<string, string | number>>();
  let sent = 0, failed = 0;
  for (const r of rows.results ?? []) {
    // In development without a provider, record the message as "logged" (visible in Sync Status) instead of pretending it was sent.
    if (!env.RESEND_API_KEY && env.APP_ENV !== "production") {
      await env.DB.prepare("UPDATE email_outbox SET status='logged', attempts=attempts+1, last_error='Development: no email provider; message logged only' WHERE id=?").bind(r.id).run();
      continue;
    }
    const err = await sendNow(env, String(r.to_addr), String(r.subject), String(r.html), String(r.text_body));
    const attempts = Number(r.attempts) + 1;
    if (!err) {
      await env.DB.prepare("UPDATE email_outbox SET status='sent', attempts=?, sent_at=?, last_error='' WHERE id=?").bind(attempts, nowIso(), r.id).run();
      // A backup email that got through on a later retry: show it as sent on the backup too.
      if (r.kind === "backup_success" && r.ref_id) await env.DB.prepare("UPDATE backups SET email_status='sent' WHERE id=?").bind(r.ref_id).run();
      sent++;
    } else {
      const giveUp = attempts >= 8;
      const next = new Date(Date.now() + Math.min(24, 2 ** attempts) * 3600_000 / 4).toISOString();
      await env.DB.prepare("UPDATE email_outbox SET status=?, attempts=?, last_error=?, next_attempt_at=? WHERE id=?").bind(giveUp ? "failed" : "pending", attempts, err, next, r.id).run();
      if (giveUp && r.kind === "backup_success" && r.ref_id) await env.DB.prepare("UPDATE backups SET email_status='failed' WHERE id=? AND email_status <> 'sent'").bind(r.ref_id).run();
      failed++;
    }
  }
  return { sent, failed };
}

export function emailLayout(title: string, bodyHtml: string, clinicName: string): string {
  return `<!doctype html><html><body style="margin:0;background:#F7F5F0;font-family:Arial,Helvetica,sans-serif;color:#183448">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border:1px solid #E4DFD4;border-radius:12px">
<tr><td style="padding:20px 24px;border-bottom:1px solid #E4DFD4"><strong style="font-size:16px">${htmlEsc(clinicName)}</strong><div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#4F7C76">Clinic Management System</div></td></tr>
<tr><td style="padding:24px"><h1 style="font-size:18px;margin:0 0 16px">${htmlEsc(title)}</h1>${bodyHtml}</td></tr>
<tr><td style="padding:16px 24px;border-top:1px solid #E4DFD4;font-size:11px;color:#777F85">This is an automated message. Do not forward it: it may contain confidential clinic information.</td></tr>
</table></td></tr></table></body></html>`;
}
