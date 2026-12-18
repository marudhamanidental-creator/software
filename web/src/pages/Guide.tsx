/**
 * One-page user guide for clinic staff: the daily workflow and every screen, in plain steps.
 * Static content only (no API calls), so it opens instantly and works for every role.
 */
import { BookOpen } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Alert, Badge, PageHeader } from "../components/ui";

interface Section { id: string; title: string; who?: string; body: ReactNode }

const Steps = ({ items }: { items: ReactNode[] }) => <ol className="guide-steps">{items.map((x, i) => <li key={i}>{x}</li>)}</ol>;
const Go = ({ to, children }: { to: string; children: ReactNode }) => <Link to={to} className="guide-go">{children}</Link>;

const SECTIONS: Section[] = [
  {
    id: "daily", title: "The daily routine",
    body: (
      <>
        <p>Every patient visit follows the same order, matching the menu from top to bottom:</p>
        <div className="guide-flow">
          {["New Patient", "Prescription", "Case Sheet", "Billing", "Bills & Payments", "Reports"].map((s, i) => <span key={s}><b>{i + 1}</b>{s}</span>)}
        </div>
        <p className="small muted">Returning patients skip step 1: type their name, OPD number or mobile in the search bar at the top of any screen.</p>
      </>
    ),
  },
  {
    id: "keys", title: "Fast typing: the Enter key", who: "Everyone",
    body: (
      <>
        <p>You can do a whole bill without the mouse. <b>Enter</b> moves to the next box; in the last box, <b>Enter</b> saves or prints.</p>
        <div className="table-wrap">
          <table className="table guide-roles">
            <thead><tr><th>Screen</th><th>Keys</th></tr></thead>
            <tbody>
              <tr><td><b>Billing</b></td><td>Type the patient's name or number → <b>Enter</b> · type a treatment (<i>cons</i>, <i>rct</i>, <i>scal</i>, <i>xray</i>…) → <b>Enter</b> (repeat for more; the same one again adds quantity) · <b>Enter</b> on the empty box → Doctor → <b>Enter</b> = Save &amp; print. Then <b>Enter</b> starts the next bill.</td></tr>
              <tr><td><b>Prescription</b></td><td>Patient → <b>Enter</b> → Doctor → <b>Enter</b> → Date → <b>Enter</b> = Print.</td></tr>
              <tr><td><b>Case Sheet</b></td><td>Patient → <b>Enter</b> → <b>Enter</b> = Print.</td></tr>
              <tr><td><b>New Patient</b></td><td><b>Enter</b> after each box; <b>Enter</b> in the last box saves. If something is missing, the cursor goes to that box.</td></tr>
              <tr><td><b>Pop-up windows</b></td><td><b>Enter</b> moves on and finally presses the main button; <b>Esc</b> closes without saving.</td></tr>
            </tbody>
          </table>
        </div>
        <p className="small muted">Need a new line inside an address or notes box? Press <b>Shift + Enter</b>. <b>Tab</b> also moves between boxes, and <b>↑ / ↓</b> choose from a search list.</p>
      </>
    ),
  },
  {
    id: "install", title: "Install the app on a phone, tablet or computer", who: "Everyone",
    body: (
      <>
        <Steps items={[
          <><b>Android phone/tablet (Chrome):</b> open the clinic app, tap <b>⋮</b> → <b>Install app</b> (or <b>Add to Home screen</b>). Or use your name at the top right → <b>Install app on this device</b>.</>,
          <><b>iPhone/iPad (Safari):</b> tap <b>Share</b> → <b>Add to Home Screen</b> → <b>Add</b>.</>,
          <><b>Windows/Mac computer (Chrome or Edge):</b> click the install icon at the right end of the address bar, or your name → <b>Install app on this device</b>.</>,
          "Open it from the home screen or desktop icon: it opens full screen like a normal app, and updates itself after each new version.",
        ]} />
        <Alert tone="info">The app needs the internet to save and print: patient records are kept only on the clinic's secure server, never stored on the phone. A red bar shows when the connection is lost.</Alert>
      </>
    ),
  },
  {
    id: "patient", title: "Register a new patient", who: "Reception, Doctor, Owner",
    body: <Steps items={[
      <>Open <Go to="/patients/new">New Patient</Go>.</>,
      "Fill in name, mobile, gender and age (or date of birth). Address and other details are optional.",
      <>Click <b>Save</b>. The patient gets an OPD number (for example MDC-P000012), which is printed on every form.</>,
      <>To change details later, open the patient from <Go to="/patients">All Patients</Go> and click <b>Edit</b>.</>,
    ]} />,
  },
  {
    id: "rx", title: "Print a prescription", who: "Everyone",
    body: <Steps items={[
      <>Open <Go to="/prescriptions">Prescription</Go> and choose the patient and the doctor.</>,
      <>Click <b>Print</b>. The pad prints with the patient's details filled in and blank lines for the doctor to write the medicines.</>,
      "Paper: A4.",
    ]} />,
  },
  {
    id: "case", title: "Print the case sheet", who: "Everyone",
    body: <Steps items={[
      <>Open <Go to="/case-sheet">Case Sheet</Go> and choose the patient.</>,
      "Tick the pages you need (all 10 pages, or only some, for example Treatment plan & consent).",
      <>Click <b>Print</b>. Patient details are filled in; the doctor writes the rest by hand.</>,
    ]} />,
  },
  {
    id: "bill", title: "Make a bill", who: "Reception, Owner",
    body: (
      <>
        <Steps items={[
          <>Open <Go to="/billing">Billing</Go> and choose the patient.</>,
          <>Pick each treatment from <b>+ Add treatment</b>. Use <b>−</b> / <b>+</b> for quantity; you can type a different fee if needed. For something not in the list, click <b>Treatment not in the list</b>.</>,
          "Choose the doctor.",
          <>Choose how the patient paid: <b>Cash</b>, <b>UPI / GPay</b>, <b>Debit card</b>, <b>Credit card</b> or <b>Bank transfer</b>.</>,
          <>Check the <b>Total to collect</b> box, then click <b>Save &amp; print bill</b>. The bill is saved as fully paid.</>,
        ]} />
        <Alert tone="info" title="GST on bills">Each treatment shows its GST rate (for example <b>GST 18%</b>) or <b>Exempt</b>. With "fees include GST" on, the patient pays the listed fee and the bill shows the taxable value, CGST and SGST inside it. If a treatment says Exempt but should be taxed, the owner changes its rate in the Treatment Price List.</Alert>
        <p className="small muted">A saved bill cannot be edited, so check the treatments and amount before saving. If a bill is wrong, the owner can cancel it from the bill's page in Bills &amp; Payments, and you make a new one.</p>
      </>
    ),
  },
  {
    id: "bills", title: "Find, reprint or check bills", who: "Reception, Accountant, Owner",
    body: <Steps items={[
      <>Open <Go to="/bills">Bills &amp; Payments</Go>. It shows today's bills and money collected, split by payment method.</>,
      <>Change <b>Period</b> (today, last 7 days, this month, or choose dates) or search by patient name, OPD number or bill number.</>,
      <>Click a bill to open it, then <b>Print</b> to reprint. A reprint always matches the original bill.</>,
    ]} />,
  },
  {
    id: "print", title: "Printing tips", who: "Everyone",
    body: (
      <>
        <Steps items={[
          <>On the print screen choose the paper: <b>A4</b>, <b>A5</b> or <b>80 mm receipt</b>. The app remembers your choice.</>,
          <>In the print dialog set the same paper size, margins <b>None</b>, scale <b>100%</b>, and turn off headers and footers.</>,
          "Long bills continue onto a second page automatically, with the column headings repeated and the totals kept together on the last page.",
          <>To check a printer, use <Go to="/print-centre">Print Centre</Go> → test print.</>,
        ]} />
      </>
    ),
  },
  {
    id: "reports", title: "Reports and the monthly GST report", who: "Accountant, Owner (Reception: daily collections only)",
    body: (
      <>
        <Steps items={[
          <>Open <Go to="/reports">Reports</Go> and choose a report: daily collections, monthly collections, doctor-wise, treatment-wise, financial summary or new registrations.</>,
          <>Pick the date or month, then download with <b>Excel</b>, <b>PDF</b> or <b>CSV</b> at the top.</>,
        ]} />
        <Alert tone="ok" title="GST report for the auditor (every month)">
          Choose <b>GST monthly report (for auditor)</b>, click <b>Last month</b>, and download <b>Excel</b> (one sheet per table) or <b>PDF</b>. Send that file to the auditor. It gives the taxable value, exempt value, CGST, SGST and total GST, laid out for GSTR-3B and GSTR-1 (rate-wise, SAC summary and bill numbers), plus every bill. Cancelled bills are listed but not counted. The auditor checks it and files the return; the app does not file or pay GST.
        </Alert>
      </>
    ),
  },
  {
    id: "setup", title: "Owner setup: clinic details, prices and GST", who: "Owner",
    body: <Steps items={[
      <><Go to="/settings">Settings</Go> → <b>Clinic</b>: name, address, phone, email and GSTIN. These print on every bill.</>,
      <><Go to="/settings">Settings</Go> → <b>Billing</b>: <b>Show GST on bills</b>, <b>Treatment fees already include GST</b>, default GST rate (18%) and SAC code (999312). Click <b>Save billing settings</b>.</>,
      <><Go to="/catalogue">Treatment Price List</Go>: add or edit treatments, fees and GST rate. To set one rate on every treatment, choose it under <b>GST for all treatments</b> and click <b>Apply to all</b>. Price changes apply to new bills only.</>,
      <><Go to="/doctors">Doctors</Go>: names and qualifications printed on prescriptions and bills.</>,
      "Confirm with your CA which treatments carry GST: clinical dental treatment is usually exempt, while cosmetic work often is not.",
    ]} />,
  },
  {
    id: "users", title: "Staff logins and who can do what", who: "Owner",
    body: (
      <>
        <p>Add staff in <Go to="/users">Users</Go>. Each person gets their own login; never share one. Every action is recorded with the person's name in <Go to="/audit">Audit Logs</Go>.</p>
        <div className="table-wrap">
          <table className="table guide-roles">
            <thead><tr><th>Role</th><th>Can do</th></tr></thead>
            <tbody>
              <tr><td><b>Owner / Administrator</b></td><td>Everything, including settings, prices, users, backups, cancelling bills.</td></tr>
              <tr><td><b>Receptionist</b></td><td>Register patients, print prescription and case sheet, make and reprint bills, daily collections report.</td></tr>
              <tr><td><b>Dentist</b></td><td>Patients, prescriptions and case sheets.</td></tr>
              <tr><td><b>Dental Assistant</b></td><td>View patients, print forms.</td></tr>
              <tr><td><b>Accountant</b></td><td>View bills and payments, all reports including the GST report.</td></tr>
            </tbody>
          </table>
        </div>
      </>
    ),
  },
  {
    id: "backup", title: "Backups", who: "Owner",
    body: <Steps items={[
      "A full encrypted backup is made automatically once a month, and the owner gets an email when it is done.",
      <>Before big changes, open <Go to="/backups">Cloud Backup</Go> and click <b>Back up now</b>; wait for <b>Verified</b>.</>,
      <>Once in a while click <b>Test restore</b> to prove the backup can be restored.</>,
      "Keep the backup encryption key printed in the clinic safe. Without it no backup can be opened.",
    ]} />,
  },
  {
    id: "safety", title: "Passwords and safety", who: "Everyone",
    body: <Steps items={[
      <>Change your password any time from your name at the top right → <b>Change password</b>.</>,
      "The app signs you out after 30 minutes without use. Always sign out on a shared computer.",
      "After 5 wrong passwords the login is locked for 15 minutes. Forgot your password? Ask the owner to reset it in Users.",
    ]} />,
  },
  {
    id: "help", title: "Common problems", who: "Everyone",
    body: (
      <dl className="guide-faq">
        <dt>The bill shows no GST, or a treatment says "Exempt"</dt>
        <dd>That treatment's GST rate is 0% in the Treatment Price List, or GST is off in Settings → Billing. Change it, reload the Billing screen and make the bill again. Bills already saved keep the GST they were made with.</dd>
        <dt>The GST report shows ₹0.00</dt>
        <dd>No bills were made in the chosen month. Click <b>This month</b> or <b>Last month</b>, or pick the month again.</dd>
        <dt>The print is cut off or too small</dt>
        <dd>In the print dialog use the same paper size as on screen, margins None and scale 100%.</dd>
        <dt>A screen is blank or looks old after an update</dt>
        <dd>Reload the page (⌘R on Mac, Ctrl+R on Windows).</dd>
        <dt>"Session expired" or you were signed out</dt>
        <dd>Sign in again. This happens after 30 minutes without use, for safety.</dd>
      </dl>
    ),
  },
];

export function GuidePage() {
  return (
    <>
      <PageHeader eyebrow="Help" title="User Guide" subtitle="How to use the clinic app, step by step. Links open the screen being described." />
      <nav className="guide-toc card" aria-label="Contents">
        <BookOpen />
        {SECTIONS.map((s, i) => <a key={s.id} href={`#g-${s.id}`}>{i + 1}. {s.title}</a>)}
      </nav>
      <div className="guide">
        {SECTIONS.map((s, i) => (
          <section key={s.id} id={`g-${s.id}`} className="card guide-sec">
            <div className="card-head"><h2><span className="guide-n">{i + 1}</span>{s.title}</h2>{s.who && <Badge tone="info">{s.who}</Badge>}</div>
            <div className="card-body">{s.body}</div>
          </section>
        ))}
      </div>
    </>
  );
}
