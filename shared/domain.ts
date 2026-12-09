/** Domain constants shared by the Worker API and the React app. */

export const ROLES = ["admin", "receptionist", "dentist", "assistant", "accountant"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  admin: "Owner / Administrator",
  receptionist: "Receptionist",
  dentist: "Dentist",
  assistant: "Dental Assistant",
  accountant: "Accountant",
};

/**
 * Permission matrix. The server is the source of truth (every route checks a permission);
 * the client uses the same table only to hide navigation the user cannot use.
 */
export const PERMISSIONS = {
  "dashboard.view": ["admin", "receptionist", "dentist", "assistant", "accountant"],
  "patients.view": ["admin", "receptionist", "dentist", "assistant", "accountant"],
  "patients.write": ["admin", "receptionist", "dentist"],
  "clinical.view": ["admin", "dentist", "assistant"],
  "clinical.write": ["admin", "dentist", "assistant"],
  "clinical.approve": ["admin", "dentist"], // also requires a linked doctor profile (enforced server-side)
  "prescriptions.approve": ["admin", "dentist"], // also requires being the prescribing doctor
  "attachments.upload": ["admin", "dentist", "assistant", "receptionist"],
  "appointments.view": ["admin", "receptionist", "dentist", "assistant"],
  "appointments.write": ["admin", "receptionist", "dentist"],
  "billing.view": ["admin", "receptionist", "accountant"],
  "billing.write": ["admin", "receptionist"],
  "billing.discount_override": ["admin"],
  "billing.refund": ["admin"],
  "billing.credit_note": ["admin", "accountant"],
  "billing.void": ["admin"],
  "expenses.view": ["admin", "accountant"],
  "expenses.write": ["admin", "accountant"],
  "reports.view": ["admin", "accountant"],
  "reports.daily": ["admin", "accountant", "receptionist"],
  "catalogue.write": ["admin"],
  "doctors.write": ["admin"],
  "staff.view": ["admin"],
  "staff.write": ["admin"],
  "users.manage": ["admin"],
  "settings.manage": ["admin"],
  "backup.manage": ["admin"],
  "storage.view": ["admin"],
  "audit.view": ["admin"],
  "print.use": ["admin", "receptionist", "dentist", "assistant", "accountant"],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: Role | undefined | null, perm: Permission): boolean {
  if (!role) return false;
  return (PERMISSIONS[perm] as readonly Role[]).includes(role);
}

export const PAYMENT_METHODS = ["cash", "upi", "debit_card", "credit_card", "bank_transfer", "other"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod | "advance", string> = {
  cash: "Cash",
  upi: "UPI",
  debit_card: "Debit Card",
  credit_card: "Credit Card",
  bank_transfer: "Bank Transfer",
  other: "Other",
  advance: "Advance adjusted",
};

export const APPOINTMENT_STATUSES = ["pending", "confirmed", "checked_in", "in_consultation", "completed", "cancelled", "no_show"] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];
export const APPOINTMENT_STATUS_LABELS: Record<AppointmentStatus, string> = {
  pending: "Pending",
  confirmed: "Confirmed",
  checked_in: "Checked In",
  in_consultation: "In Consultation",
  completed: "Completed",
  cancelled: "Cancelled",
  no_show: "No Show",
};
/** Allowed status transitions. Terminal states can only be re-opened by rescheduling (which creates a new booking). */
export const APPOINTMENT_TRANSITIONS: Record<AppointmentStatus, AppointmentStatus[]> = {
  pending: ["confirmed", "checked_in", "cancelled", "no_show"],
  confirmed: ["checked_in", "cancelled", "no_show", "pending"],
  checked_in: ["in_consultation", "completed", "cancelled"],
  in_consultation: ["completed"],
  completed: [],
  cancelled: [],
  no_show: [],
};

export const ATTACHMENT_KINDS = ["xray", "photo", "consent", "report", "referral", "other"] as const;
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number];
export const ATTACHMENT_KIND_LABELS: Record<AttachmentKind, string> = {
  xray: "X-ray",
  photo: "Clinical photograph",
  consent: "Consent form",
  report: "Lab / medical report",
  referral: "Referral document",
  other: "Other document",
};
export const ALLOWED_UPLOAD_MIME = ["image/jpeg", "image/png", "image/webp", "application/pdf"] as const;

export const EXPENSE_CATEGORIES = ["Dental supplies", "Lab charges", "Rent", "Salaries", "Utilities", "Equipment", "Maintenance", "Marketing", "Sterilisation", "Other"] as const;

export const TREATMENT_CATEGORIES = ["Consultation", "Scaling", "Filling", "Root canal", "Extraction", "Crown", "Bridge", "Implant", "Dentures", "Braces", "Aligners", "Whitening", "Pediatric dentistry", "Other"] as const;

// ─────────────── Odontogram (FDI two-digit notation) ───────────────
/** Permanent teeth, in chart order (patient's right → left), upper then lower. */
export const PERMANENT_UPPER = [18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28];
export const PERMANENT_LOWER = [48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38];
export const PRIMARY_UPPER = [55, 54, 53, 52, 51, 61, 62, 63, 64, 65];
export const PRIMARY_LOWER = [85, 84, 83, 82, 81, 71, 72, 73, 74, 75];
export const ALL_PERMANENT = [...PERMANENT_UPPER, ...PERMANENT_LOWER];
export const ALL_PRIMARY = [...PRIMARY_UPPER, ...PRIMARY_LOWER];

export function isValidFdi(n: number): boolean {
  return ALL_PERMANENT.includes(n) || ALL_PRIMARY.includes(n);
}

export function toothName(fdi: number): string {
  const q = Math.floor(fdi / 10), t = fdi % 10;
  const primary = q >= 5;
  const quadrant = { 1: "Upper right", 2: "Upper left", 3: "Lower left", 4: "Lower right", 5: "Upper right", 6: "Upper left", 7: "Lower left", 8: "Lower right" }[q] ?? "";
  const permNames = ["", "central incisor", "lateral incisor", "canine", "first premolar", "second premolar", "first molar", "second molar", "third molar"];
  const primNames = ["", "central incisor", "lateral incisor", "canine", "first molar", "second molar"];
  return `${quadrant} ${(primary ? primNames : permNames)[t] ?? ""}${primary ? " (primary)" : ""}`.trim();
}

/** Anterior teeth have an incisal edge instead of an occlusal surface. */
export function isAnterior(fdi: number): boolean {
  return fdi % 10 <= 3;
}

export const TOOTH_SURFACES = ["M", "D", "O", "B", "L"] as const; // Mesial, Distal, Occlusal/Incisal, Buccal/Labial, Lingual/Palatal
export type ToothSurface = (typeof TOOTH_SURFACES)[number];
export const SURFACE_LABELS: Record<ToothSurface, string> = { M: "Mesial", D: "Distal", O: "Occlusal / Incisal", B: "Buccal / Labial", L: "Lingual / Palatal" };

export const TOOTH_CONDITIONS = ["healthy", "caries", "missing", "extracted", "filled", "crown", "rct", "fractured", "impacted", "implant"] as const;
export type ToothCondition = (typeof TOOTH_CONDITIONS)[number];
export const TOOTH_CONDITION_META: Record<ToothCondition, { label: string; color: string; short: string }> = {
  healthy: { label: "Healthy", color: "#FFFFFF", short: "" },
  caries: { label: "Caries", color: "#C0583F", short: "C" },
  missing: { label: "Missing", color: "#B8BEC3", short: "M" },
  extracted: { label: "Extracted", color: "#5E6870", short: "X" },
  filled: { label: "Filled", color: "#3C7DB5", short: "F" },
  crown: { label: "Crown", color: "#C8AE86", short: "Cr" },
  rct: { label: "Root canal treated", color: "#7B5EA7", short: "RCT" },
  fractured: { label: "Fractured", color: "#D98B2B", short: "Fr" },
  impacted: { label: "Impacted", color: "#8A6E45", short: "Im" },
  implant: { label: "Implant", color: "#4F7C76", short: "Imp" },
};

export interface ToothRecord {
  condition: ToothCondition;
  surfaces: ToothSurface[];
  diagnosis: string;
  planned: string;
  completed: string;
  notes: string;
}

export type ChartTeeth = Record<string, ToothRecord>;

export function sanitizeChartTeeth(input: unknown): ChartTeeth {
  if (!input || typeof input !== "object") throw new Error("Chart data must be an object");
  const out: ChartTeeth = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    const n = Number(k);
    if (!isValidFdi(n)) throw new Error(`Invalid FDI tooth number: ${k}`);
    const r = v as Partial<ToothRecord>;
    if (!r || !TOOTH_CONDITIONS.includes(r.condition as ToothCondition)) throw new Error(`Tooth ${k}: invalid condition`);
    const surfaces = Array.isArray(r.surfaces) ? r.surfaces.filter((s): s is ToothSurface => TOOTH_SURFACES.includes(s as ToothSurface)) : [];
    const str = (x: unknown) => (typeof x === "string" ? x.slice(0, 1000) : "");
    out[String(n)] = { condition: r.condition as ToothCondition, surfaces: [...new Set(surfaces)], diagnosis: str(r.diagnosis), planned: str(r.planned), completed: str(r.completed), notes: str(r.notes) };
  }
  return out;
}

// ─────────────── Case sheet sections ───────────────
export interface CaseSheetData {
  complaint: { main: string; location: string; duration: string; symptoms: string; patientReport: string };
  medical: { conditions: string; allergies: string; medications: string; surgeries: string; relevant: string };
  dental: { procedures: string; extractions: string; rootCanals: string; appliances: string };
  exam: { extraoral: string; intraoral: string; gums: string; teeth: string; observations: string };
  diagnosis: string;
  treatmentPlan: string;
  doctorNotes: string;
  followUp: { date: string; instructions: string };
}

export function emptyCaseSheet(): CaseSheetData {
  return {
    complaint: { main: "", location: "", duration: "", symptoms: "", patientReport: "" },
    medical: { conditions: "", allergies: "", medications: "", surgeries: "", relevant: "" },
    dental: { procedures: "", extractions: "", rootCanals: "", appliances: "" },
    exam: { extraoral: "", intraoral: "", gums: "", teeth: "", observations: "" },
    diagnosis: "",
    treatmentPlan: "",
    doctorNotes: "",
    followUp: { date: "", instructions: "" },
  };
}

/** Coerce arbitrary JSON into a CaseSheetData, truncating long strings. */
export function sanitizeCaseSheet(input: unknown): CaseSheetData {
  const base = emptyCaseSheet() as unknown as Record<string, unknown>;
  const src = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const str = (x: unknown) => (typeof x === "string" ? x.slice(0, 5000) : "");
  for (const [k, v] of Object.entries(base)) {
    if (typeof v === "string") base[k] = str(src[k]);
    else {
      const sub = (src[k] && typeof src[k] === "object" ? src[k] : {}) as Record<string, unknown>;
      const obj = v as Record<string, string>;
      for (const f of Object.keys(obj)) obj[f] = str(sub[f]);
    }
  }
  const d = base as unknown as CaseSheetData;
  if (d.followUp.date && !/^\d{4}-\d{2}-\d{2}$/.test(d.followUp.date)) d.followUp.date = "";
  return d;
}

export const CASE_SECTION_LABELS = {
  complaint: "B. Chief Complaint",
  medical: "C. Medical History",
  dental: "D. Dental History",
  exam: "E. Clinical Examination",
  chart: "F. Dental Chart",
  diagnosis: "G. Diagnosis",
  treatmentPlan: "H. Treatment Plan",
  doctorNotes: "I. Doctor Notes",
  followUp: "J. Follow-up",
} as const;

// ─────────────── Backup naming ───────────────
export const BACKUP_ROOT = "MARUDHAMANI_DENTAL_BACKUPS";

export function backupPeriod(d: Date): string {
  return `${d.getUTCFullYear()}_${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Folder for a monthly backup, e.g. MARUDHAMANI_DENTAL_BACKUPS/2026/2026_10/ */
export function backupPrefix(period: string): string {
  if (!/^\d{4}_\d{2}$/.test(period)) throw new Error("period must be YYYY_MM");
  return `${BACKUP_ROOT}/${period.slice(0, 4)}/${period}/`;
}

/** Display name used in emails and the UI: MARUDHAMANI_DENTAL_BACKUP_2026_12 */
export function backupName(period: string): string {
  return `MARUDHAMANI_DENTAL_BACKUP_${period}`;
}

export const BACKUP_FILES = {
  database: "DATABASE/database_backup.sql",
  patients: "PATIENT_RECORDS/patient_records.csv",
  caseSheets: "CASE_SHEETS/case_sheets.pdf",
  invoices: "FINANCIAL/invoices.csv",
  payments: "FINANCIAL/payments.csv",
  documents: "DOCUMENTS/archived_documents.zip",
  summary: "REPORTS/monthly_summary.pdf",
  manifest: "MANIFEST/backup_manifest.json",
} as const;

export interface RetentionCandidate {
  id: string;
  period: string;
  status: string;
  verified: boolean;
}

/**
 * Decide which full backups may be deleted. Only verified successful backups count towards the
 * "keep N" rule, and nothing is deleted unless at least `keep` newer verified backups exist.
 * Failed/incomplete attempts are returned separately so an admin can investigate before cleanup.
 */
export function planRetention(backups: RetentionCandidate[], keep: number): { deletable: string[]; kept: string[] } {
  if (keep < 1) keep = 1;
  const good = backups.filter((b) => b.status === "success" && b.verified).sort((a, b) => b.period.localeCompare(a.period));
  const kept = good.slice(0, keep).map((b) => b.id);
  const deletable = good.length > keep ? good.slice(keep).map((b) => b.id) : [];
  return { deletable, kept };
}
