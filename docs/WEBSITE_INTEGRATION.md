# Website booking integration

The clinic website can send appointment requests straight into the system. Requests arrive as **Pending** appointments (Appointments → filter "Pending", and a banner on the dashboard); the front desk confirms or declines them. The website can never read patient data.

Base URL: `https://cms.drmarudhamanidental.com`

## Endpoints

### `GET /api/public/slots?date=YYYY-MM-DD&doctor=<doctor>`

Returns which times are taken so the form can grey them out.

```json
{ "ok": true, "closed": false, "unavailable": ["10:00", "10:30"] }
```

### `POST /api/public/appointment-requests`

```json
{
  "name": "Patient Name",
  "mobile": "9876543210",
  "email": "",
  "date": "2026-12-15",
  "time": "10:30",
  "doctor": "dr-c-marudhamani",
  "category": "Root canal",
  "message": "Pain in lower left tooth",
  "consent": true,
  "website": "",
  "reference": ""
}
```

| Field | Rules |
|---|---|
| `name` | 2–100 characters |
| `mobile` | Indian mobile, 10 digits (a `+91` prefix is accepted) |
| `email` | optional |
| `date` | today to 90 days ahead |
| `time` | `HH:MM`, must be a free slot |
| `doctor` | `dr-c-marudhamani`, `dr-m-sri-arun-karthik`, or empty for "any doctor" |
| `consent` | must be `true` (patient agreed to be contacted) |
| `website` | honeypot — keep it as a hidden empty input; bots that fill it are silently dropped |
| `reference` | optional, e.g. the website's own booking ID |

Responses:

| Status | Meaning | Show the visitor |
|---|---|---|
| `201 { ok: true, id: "APT-000123" }` | Received | "Request received. The clinic will call to confirm." |
| `409` | Slot just taken, or clinic closed that day | the `error` text, and reload the slots |
| `422 { fieldErrors }` | Invalid field | the per-field messages |
| `403` | Origin not allowed | (configuration problem — see below) |
| `429` | More than 5 requests per hour from one IP | "Please call the clinic." |

## Browser form (CORS)

Only origins listed in `WEBSITE_ORIGINS` (`wrangler.jsonc` → `env.production.vars`) may call these endpoints from a browser. Add the website's exact origin (scheme + host, no trailing slash) there and redeploy.

```html
<form id="appt">
  <input name="name" required>
  <input name="mobile" required inputmode="numeric">
  <input name="email" type="email">
  <input name="date" type="date" required>
  <select name="time" required></select>
  <select name="doctor">
    <option value="">Any doctor</option>
    <option value="dr-c-marudhamani">Dr. C. Marudhamani</option>
    <option value="dr-m-sri-arun-karthik">Dr. M. Sri Arun Karthik</option>
  </select>
  <input name="category">
  <textarea name="message"></textarea>
  <input name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px" aria-hidden="true">
  <label><input name="consent" type="checkbox" required> I agree to be contacted about this appointment</label>
  <button>Request appointment</button>
  <p id="appt-msg" role="status"></p>
</form>
<script>
  const API = "https://cms.drmarudhamanidental.com";
  const form = document.getElementById("appt");
  const msg = document.getElementById("appt-msg");
  async function loadSlots() {
    const date = form.date.value; if (!date) return;
    const r = await fetch(`${API}/api/public/slots?date=${date}&doctor=${form.doctor.value}`);
    const s = await r.json();
    const taken = new Set(s.unavailable || []);
    form.time.innerHTML = "";
    if (s.closed) { form.time.add(new Option("Closed on this day", "")); return; }
    for (let m = 10 * 60; m < 21 * 60 + 30; m += 30) {     // 10:00–21:30, match Settings → Appointments
      const t = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
      const o = new Option(t, t); o.disabled = taken.has(t); form.time.add(o);
    }
  }
  form.date.addEventListener("change", loadSlots);
  form.doctor.addEventListener("change", loadSlots);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = form.querySelector("button"); btn.disabled = true; msg.textContent = "Sending…";
    const f = Object.fromEntries(new FormData(form));
    try {
      const r = await fetch(`${API}/api/public/appointment-requests`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...f, consent: form.consent.checked }),
      });
      const b = await r.json();
      if (r.status === 201) { msg.textContent = "Request received. The clinic will call you to confirm."; form.reset(); }
      else if (b.fieldErrors) msg.textContent = Object.values(b.fieldErrors).join(" ");
      else { msg.textContent = b.error || "Could not send. Please call the clinic."; if (r.status === 409) loadSlots(); }
    } catch { msg.textContent = "Could not send. Please call the clinic."; }
    btn.disabled = false;
  });
</script>
```

Adjust the opening hours in the slot loop to match **Settings → Appointments**.

## Server-to-server (e.g. Google Apps Script)

A backend can call `POST /api/public/appointment-requests` with the header `X-API-Key: <WEBSITE_API_KEY>` instead of relying on the browser origin. Keep this key only on the server — never put it in website JavaScript.

```js
// Google Apps Script; store the key in Script Properties, not in the code.
function sendToClinic(data) {
  const key = PropertiesService.getScriptProperties().getProperty("CLINIC_API_KEY");
  const res = UrlFetchApp.fetch("https://cms.drmarudhamanidental.com/api/public/appointment-requests", {
    method: "post", contentType: "application/json", muteHttpExceptions: true,
    headers: { "X-API-Key": key },
    payload: JSON.stringify({ ...data, consent: true, website: "" }),
  });
  return { status: res.getResponseCode(), body: JSON.parse(res.getContentText()) };
}
```

## Monitoring

**System → Synchronization status** shows the time of the last website request and how many are pending. Every request is also in the audit log (`web_appointment_request`).
