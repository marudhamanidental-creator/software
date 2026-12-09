-- Marudhamani Dental Clinic Management System: initial schema (Cloudflare D1 / SQLite)
-- All money is stored as INTEGER paise. All timestamps are ISO-8601 UTC strings.
-- Clinical and financial records are never hard-deleted; triggers enforce immutability where required.

PRAGMA foreign_keys = ON;

-- ───────────────────────────── System ─────────────────────────────
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE counters (
  name TEXT PRIMARY KEY,
  value INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE doctors (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  qualification TEXT NOT NULL DEFAULT '',
  specialization TEXT NOT NULL DEFAULT '',
  registration_no TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  signature_line TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#4F7C76',
  -- JSON: {"mon":["10:00","21:30"], ... } empty array = not available
  availability TEXT NOT NULL DEFAULT '{}',
  available_today INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('admin','receptionist','dentist','assistant','accountant')),
  doctor_id TEXT REFERENCES doctors(id),
  password_hash TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  csrf_token TEXT NOT NULL,
  ip TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);

CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);

CREATE TABLE staff (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  designation TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  user_id TEXT REFERENCES users(id),
  joined_on TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE idempotency_keys (
  key TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  route TEXT NOT NULL,
  response TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Append-only audit log
CREATE TABLE audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  user_id TEXT,
  username TEXT,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT,
  before_json TEXT,
  after_json TEXT,
  ip TEXT
);
CREATE INDEX idx_audit_at ON audit_logs(at);
CREATE INDEX idx_audit_entity ON audit_logs(entity, entity_id);
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit logs are append-only'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit logs are append-only'); END;

-- ───────────────────────────── Patients ─────────────────────────────
CREATE TABLE patients (
  id TEXT PRIMARY KEY,
  patient_no TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  name_norm TEXT NOT NULL,
  dob TEXT,
  age_years INTEGER,
  gender TEXT NOT NULL CHECK (gender IN ('male','female','other')),
  mobile TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  emergency_name TEXT NOT NULL DEFAULT '',
  emergency_phone TEXT NOT NULL DEFAULT '',
  blood_group TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  registered_at TEXT NOT NULL,
  created_by TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_patients_mobile ON patients(mobile);
CREATE INDEX idx_patients_name ON patients(name_norm);
CREATE INDEX idx_patients_registered ON patients(registered_at);
CREATE TRIGGER patients_no_delete BEFORE DELETE ON patients BEGIN SELECT RAISE(ABORT, 'patients cannot be deleted'); END;

-- Versioned (append-only) histories. The latest row is current.
CREATE TABLE medical_histories (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id),
  conditions TEXT NOT NULL DEFAULT '[]',
  allergies TEXT NOT NULL DEFAULT '',
  medications TEXT NOT NULL DEFAULT '',
  surgeries TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  recorded_by TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);
CREATE INDEX idx_medhist_patient ON medical_histories(patient_id, recorded_at);
CREATE TRIGGER medhist_no_update BEFORE UPDATE ON medical_histories BEGIN SELECT RAISE(ABORT, 'history entries are append-only'); END;
CREATE TRIGGER medhist_no_delete BEFORE DELETE ON medical_histories BEGIN SELECT RAISE(ABORT, 'history entries are append-only'); END;

CREATE TABLE dental_histories (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id),
  previous_procedures TEXT NOT NULL DEFAULT '',
  extractions TEXT NOT NULL DEFAULT '',
  root_canals TEXT NOT NULL DEFAULT '',
  appliances TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  recorded_by TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);
CREATE INDEX idx_denthist_patient ON dental_histories(patient_id, recorded_at);
CREATE TRIGGER denthist_no_update BEFORE UPDATE ON dental_histories BEGIN SELECT RAISE(ABORT, 'history entries are append-only'); END;
CREATE TRIGGER denthist_no_delete BEFORE DELETE ON dental_histories BEGIN SELECT RAISE(ABORT, 'history entries are append-only'); END;

-- ───────────────────────────── Appointments & visits ─────────────────────────────
CREATE TABLE appointments (
  id TEXT PRIMARY KEY,
  appt_no TEXT NOT NULL UNIQUE,
  patient_id TEXT REFERENCES patients(id),
  request_name TEXT NOT NULL DEFAULT '',
  request_mobile TEXT NOT NULL DEFAULT '',
  request_email TEXT NOT NULL DEFAULT '',
  doctor_id TEXT REFERENCES doctors(id),
  date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  duration_min INTEGER NOT NULL DEFAULT 30,
  kind TEXT NOT NULL DEFAULT 'scheduled' CHECK (kind IN ('scheduled','walk_in','follow_up','web_request')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','checked_in','in_consultation','completed','cancelled','no_show')),
  reason TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'desk' CHECK (source IN ('desk','website')),
  cancel_reason TEXT NOT NULL DEFAULT '',
  reminder_sent_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_appt_date ON appointments(date, start_time);
CREATE INDEX idx_appt_patient ON appointments(patient_id);
CREATE INDEX idx_appt_doctor_date ON appointments(doctor_id, date);

CREATE TABLE visits (
  id TEXT PRIMARY KEY,
  visit_no TEXT NOT NULL UNIQUE,
  patient_id TEXT NOT NULL REFERENCES patients(id),
  doctor_id TEXT REFERENCES doctors(id),
  appointment_id TEXT REFERENCES appointments(id),
  visit_date TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_visits_patient ON visits(patient_id, visit_date);

-- ───────────────────────────── Clinical ─────────────────────────────
CREATE TABLE case_sheets (
  id TEXT PRIMARY KEY,
  case_no TEXT NOT NULL UNIQUE,
  patient_id TEXT NOT NULL REFERENCES patients(id),
  visit_id TEXT REFERENCES visits(id),
  doctor_id TEXT REFERENCES doctors(id),
  sheet_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','final')),
  data TEXT NOT NULL DEFAULT '{}',
  chart_id TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  finalized_by TEXT,
  finalized_at TEXT
);
CREATE INDEX idx_case_patient ON case_sheets(patient_id, sheet_date);
CREATE TRIGGER case_final_immutable BEFORE UPDATE ON case_sheets
  WHEN OLD.status = 'final'
BEGIN SELECT RAISE(ABORT, 'finalized case sheets are immutable; add an addendum'); END;
CREATE TRIGGER case_no_delete BEFORE DELETE ON case_sheets
  WHEN OLD.status = 'final'
BEGIN SELECT RAISE(ABORT, 'finalized case sheets cannot be deleted'); END;

CREATE TABLE case_sheet_addenda (
  id TEXT PRIMARY KEY,
  case_sheet_id TEXT NOT NULL REFERENCES case_sheets(id),
  kind TEXT NOT NULL CHECK (kind IN ('addendum','correction')),
  section TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TRIGGER addenda_no_update BEFORE UPDATE ON case_sheet_addenda BEGIN SELECT RAISE(ABORT, 'addenda are append-only'); END;
CREATE TRIGGER addenda_no_delete BEFORE DELETE ON case_sheet_addenda BEGIN SELECT RAISE(ABORT, 'addenda are append-only'); END;

CREATE TABLE dental_charts (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id),
  visit_id TEXT REFERENCES visits(id),
  case_sheet_id TEXT REFERENCES case_sheets(id),
  dentition TEXT NOT NULL CHECK (dentition IN ('permanent','primary','mixed')),
  teeth TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  approved_by TEXT,
  approved_at TEXT
);
CREATE INDEX idx_chart_patient ON dental_charts(patient_id, created_at);
CREATE TRIGGER chart_approved_immutable BEFORE UPDATE ON dental_charts
  WHEN OLD.status = 'approved'
BEGIN SELECT RAISE(ABORT, 'approved dental charts are immutable; start a new chart'); END;
CREATE TRIGGER chart_no_delete BEFORE DELETE ON dental_charts
  WHEN OLD.status = 'approved'
BEGIN SELECT RAISE(ABORT, 'approved dental charts cannot be deleted'); END;

CREATE TABLE consultations (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id),
  visit_id TEXT REFERENCES visits(id),
  doctor_id TEXT NOT NULL REFERENCES doctors(id),
  consult_date TEXT NOT NULL,
  complaint TEXT NOT NULL DEFAULT '',
  findings TEXT NOT NULL DEFAULT '',
  diagnosis TEXT NOT NULL DEFAULT '',
  recommendations TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  follow_up_date TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','completed')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_consult_patient ON consultations(patient_id, consult_date);
CREATE INDEX idx_consult_date ON consultations(consult_date);
CREATE INDEX idx_consult_followup ON consultations(follow_up_date);
CREATE TRIGGER consult_completed_immutable BEFORE UPDATE ON consultations
  WHEN OLD.status = 'completed'
BEGIN SELECT RAISE(ABORT, 'completed consultations are immutable'); END;

CREATE TABLE treatment_catalogue (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  price_paise INTEGER NOT NULL CHECK (price_paise >= 0),
  tax_bp INTEGER NOT NULL DEFAULT 0 CHECK (tax_bp >= 0 AND tax_bp <= 5000),
  active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE treatment_plans (
  id TEXT PRIMARY KEY,
  plan_no TEXT NOT NULL UNIQUE,
  patient_id TEXT NOT NULL REFERENCES patients(id),
  doctor_id TEXT NOT NULL REFERENCES doctors(id),
  case_sheet_id TEXT REFERENCES case_sheets(id),
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','accepted','in_progress','completed','cancelled')),
  notes TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_plan_patient ON treatment_plans(patient_id);

CREATE TABLE treatment_plan_items (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES treatment_plans(id),
  catalogue_id TEXT REFERENCES treatment_catalogue(id),
  tooth TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL,
  est_price_paise INTEGER NOT NULL DEFAULT 0 CHECK (est_price_paise >= 0),
  sessions_planned INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','in_progress','completed','cancelled')),
  completed_at TEXT,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_planitem_plan ON treatment_plan_items(plan_id);

CREATE TABLE treatment_sessions (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id),
  plan_item_id TEXT REFERENCES treatment_plan_items(id),
  visit_id TEXT REFERENCES visits(id),
  doctor_id TEXT NOT NULL REFERENCES doctors(id),
  session_date TEXT NOT NULL,
  procedure_done TEXT NOT NULL,
  tooth TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  progress TEXT NOT NULL DEFAULT 'in_progress' CHECK (progress IN ('in_progress','completed')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_tsession_patient ON treatment_sessions(patient_id, session_date);
CREATE TRIGGER tsession_no_update BEFORE UPDATE ON treatment_sessions BEGIN SELECT RAISE(ABORT, 'treatment sessions are append-only'); END;
CREATE TRIGGER tsession_no_delete BEFORE DELETE ON treatment_sessions BEGIN SELECT RAISE(ABORT, 'treatment sessions are append-only'); END;

CREATE TABLE prescriptions (
  id TEXT PRIMARY KEY,
  rx_no TEXT NOT NULL UNIQUE,
  patient_id TEXT NOT NULL REFERENCES patients(id),
  doctor_id TEXT NOT NULL REFERENCES doctors(id),
  visit_id TEXT REFERENCES visits(id),
  rx_date TEXT NOT NULL,
  items TEXT NOT NULL DEFAULT '[]',
  advice TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','void')),
  void_reason TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  approved_by TEXT,
  approved_at TEXT
);
CREATE INDEX idx_rx_patient ON prescriptions(patient_id, rx_date);
-- An approved prescription may only move to 'void' (with a reason); its content is frozen.
CREATE TRIGGER rx_approved_immutable BEFORE UPDATE ON prescriptions
  WHEN OLD.status = 'approved' AND (NEW.status <> 'void' OR NEW.items <> OLD.items OR NEW.advice <> OLD.advice OR NEW.rx_date <> OLD.rx_date OR NEW.doctor_id <> OLD.doctor_id)
BEGIN SELECT RAISE(ABORT, 'approved prescriptions are immutable'); END;
CREATE TRIGGER rx_void_immutable BEFORE UPDATE ON prescriptions WHEN OLD.status = 'void'
BEGIN SELECT RAISE(ABORT, 'void prescriptions are immutable'); END;

CREATE TABLE referrals (
  id TEXT PRIMARY KEY,
  ref_no TEXT NOT NULL UNIQUE,
  patient_id TEXT NOT NULL REFERENCES patients(id),
  referring_doctor_id TEXT NOT NULL REFERENCES doctors(id),
  specialist_name TEXT NOT NULL,
  specialty TEXT NOT NULL DEFAULT '',
  facility TEXT NOT NULL DEFAULT '',
  specialist_contact TEXT NOT NULL DEFAULT '',
  ref_date TEXT NOT NULL,
  reason TEXT NOT NULL,
  findings TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','signed')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  signed_by TEXT,
  signed_at TEXT
);
CREATE INDEX idx_ref_patient ON referrals(patient_id);
CREATE TRIGGER ref_signed_immutable BEFORE UPDATE ON referrals WHEN OLD.status = 'signed'
BEGIN SELECT RAISE(ABORT, 'signed referrals are immutable'); END;

CREATE TABLE attachments (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id),
  kind TEXT NOT NULL CHECK (kind IN ('xray','photo','consent','report','referral','other')),
  entity_type TEXT NOT NULL DEFAULT '',
  entity_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  r2_key TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  uploaded_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_attach_patient ON attachments(patient_id, created_at);
CREATE INDEX idx_attach_sha ON attachments(sha256);
CREATE TRIGGER attach_no_delete BEFORE DELETE ON attachments BEGIN SELECT RAISE(ABORT, 'attachments cannot be deleted'); END;

-- ───────────────────────────── Finance ─────────────────────────────
CREATE TABLE invoices (
  id TEXT PRIMARY KEY,
  invoice_no TEXT NOT NULL UNIQUE,
  patient_id TEXT NOT NULL REFERENCES patients(id),
  doctor_id TEXT REFERENCES doctors(id),
  visit_id TEXT REFERENCES visits(id),
  invoice_date TEXT NOT NULL,
  subtotal_paise INTEGER NOT NULL CHECK (subtotal_paise >= 0),
  discount_paise INTEGER NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
  discount_reason TEXT NOT NULL DEFAULT '',
  discount_approved_by TEXT,
  tax_paise INTEGER NOT NULL DEFAULT 0 CHECK (tax_paise >= 0),
  total_paise INTEGER NOT NULL CHECK (total_paise >= 0),
  status TEXT NOT NULL DEFAULT 'final' CHECK (status IN ('final','void')),
  void_reason TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_inv_patient ON invoices(patient_id);
CREATE INDEX idx_inv_date ON invoices(invoice_date);
CREATE INDEX idx_inv_doctor ON invoices(doctor_id, invoice_date);
-- Finalized invoice amounts can never change. Only status -> void (with reason) is allowed, and only once.
CREATE TRIGGER invoice_immutable BEFORE UPDATE ON invoices
  WHEN NEW.subtotal_paise <> OLD.subtotal_paise OR NEW.discount_paise <> OLD.discount_paise
    OR NEW.tax_paise <> OLD.tax_paise OR NEW.total_paise <> OLD.total_paise
    OR NEW.patient_id <> OLD.patient_id OR NEW.invoice_no <> OLD.invoice_no OR OLD.status = 'void'
BEGIN SELECT RAISE(ABORT, 'finalized invoices are immutable; use a credit note'); END;
CREATE TRIGGER invoice_no_delete BEFORE DELETE ON invoices BEGIN SELECT RAISE(ABORT, 'invoices cannot be deleted'); END;

CREATE TABLE invoice_items (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoices(id),
  catalogue_id TEXT REFERENCES treatment_catalogue(id),
  category TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL,
  tooth TEXT NOT NULL DEFAULT '',
  qty INTEGER NOT NULL CHECK (qty > 0),
  unit_price_paise INTEGER NOT NULL CHECK (unit_price_paise >= 0),
  line_total_paise INTEGER NOT NULL CHECK (line_total_paise >= 0),
  tax_bp INTEGER NOT NULL DEFAULT 0,
  tax_paise INTEGER NOT NULL DEFAULT 0,
  discount_share_paise INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_invitem_invoice ON invoice_items(invoice_id);
CREATE TRIGGER invitem_no_update BEFORE UPDATE ON invoice_items BEGIN SELECT RAISE(ABORT, 'invoice items are immutable'); END;
CREATE TRIGGER invitem_no_delete BEFORE DELETE ON invoice_items BEGIN SELECT RAISE(ABORT, 'invoice items are immutable'); END;

-- A payment is one receipt. It may be split across several methods (payment_lines).
-- invoice_id NULL = advance payment held on the patient's account.
CREATE TABLE payments (
  id TEXT PRIMARY KEY,
  receipt_no TEXT NOT NULL UNIQUE,
  patient_id TEXT NOT NULL REFERENCES patients(id),
  invoice_id TEXT REFERENCES invoices(id),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  received_at TEXT NOT NULL,
  received_by TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_pay_patient ON payments(patient_id);
CREATE INDEX idx_pay_invoice ON payments(invoice_id);
CREATE INDEX idx_pay_date ON payments(received_at);
CREATE TRIGGER pay_no_update BEFORE UPDATE ON payments BEGIN SELECT RAISE(ABORT, 'payments are immutable; record a refund'); END;
CREATE TRIGGER pay_no_delete BEFORE DELETE ON payments BEGIN SELECT RAISE(ABORT, 'payments are immutable; record a refund'); END;

CREATE TABLE payment_lines (
  id TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL REFERENCES payments(id),
  method TEXT NOT NULL CHECK (method IN ('cash','upi','debit_card','credit_card','bank_transfer','other','advance')),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0)
);
CREATE INDEX idx_payline_payment ON payment_lines(payment_id);
CREATE INDEX idx_payline_method ON payment_lines(method);
CREATE TRIGGER payline_no_update BEFORE UPDATE ON payment_lines BEGIN SELECT RAISE(ABORT, 'payment lines are immutable'); END;
CREATE TRIGGER payline_no_delete BEFORE DELETE ON payment_lines BEGIN SELECT RAISE(ABORT, 'payment lines are immutable'); END;

CREATE TABLE refunds (
  id TEXT PRIMARY KEY,
  refund_no TEXT NOT NULL UNIQUE,
  patient_id TEXT NOT NULL REFERENCES patients(id),
  invoice_id TEXT REFERENCES invoices(id),
  payment_id TEXT REFERENCES payments(id),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  method TEXT NOT NULL CHECK (method IN ('cash','upi','debit_card','credit_card','bank_transfer','other')),
  reason TEXT NOT NULL,
  refunded_at TEXT NOT NULL,
  refunded_by TEXT NOT NULL,
  approved_by TEXT NOT NULL
);
CREATE INDEX idx_refund_patient ON refunds(patient_id);
CREATE INDEX idx_refund_date ON refunds(refunded_at);
CREATE TRIGGER refund_no_update BEFORE UPDATE ON refunds BEGIN SELECT RAISE(ABORT, 'refunds are immutable'); END;
CREATE TRIGGER refund_no_delete BEFORE DELETE ON refunds BEGIN SELECT RAISE(ABORT, 'refunds are immutable'); END;

CREATE TABLE credit_notes (
  id TEXT PRIMARY KEY,
  cn_no TEXT NOT NULL UNIQUE,
  invoice_id TEXT NOT NULL REFERENCES invoices(id),
  patient_id TEXT NOT NULL REFERENCES patients(id),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  reason TEXT NOT NULL,
  created_by TEXT NOT NULL,
  approved_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_cn_invoice ON credit_notes(invoice_id);
CREATE TRIGGER cn_no_update BEFORE UPDATE ON credit_notes BEGIN SELECT RAISE(ABORT, 'credit notes are immutable'); END;
CREATE TRIGGER cn_no_delete BEFORE DELETE ON credit_notes BEGIN SELECT RAISE(ABORT, 'credit notes are immutable'); END;

CREATE TABLE expenses (
  id TEXT PRIMARY KEY,
  expense_no TEXT NOT NULL UNIQUE,
  expense_date TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  vendor TEXT NOT NULL DEFAULT '',
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  method TEXT NOT NULL CHECK (method IN ('cash','upi','debit_card','credit_card','bank_transfer','other')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','void')),
  void_reason TEXT NOT NULL DEFAULT '',
  recorded_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_expense_date ON expenses(expense_date);
CREATE TRIGGER expense_immutable BEFORE UPDATE ON expenses
  WHEN OLD.status = 'void' OR NEW.amount_paise <> OLD.amount_paise OR NEW.expense_date <> OLD.expense_date
BEGIN SELECT RAISE(ABORT, 'expenses are immutable; void and re-enter'); END;
CREATE TRIGGER expense_no_delete BEFORE DELETE ON expenses BEGIN SELECT RAISE(ABORT, 'expenses cannot be deleted'); END;

-- ───────────────────────────── Operations ─────────────────────────────
CREATE TABLE print_jobs (
  id TEXT PRIMARY KEY,
  doc_type TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  doc_label TEXT NOT NULL DEFAULT '',
  paper TEXT NOT NULL,
  printer TEXT NOT NULL DEFAULT '',
  copies INTEGER NOT NULL DEFAULT 1,
  is_reprint INTEGER NOT NULL DEFAULT 0,
  printed_by TEXT NOT NULL,
  printed_at TEXT NOT NULL
);
CREATE INDEX idx_print_at ON print_jobs(printed_at);
CREATE INDEX idx_print_doc ON print_jobs(doc_type, doc_id);

CREATE TABLE email_outbox (
  id TEXT PRIMARY KEY,
  to_addr TEXT NOT NULL,
  subject TEXT NOT NULL,
  html TEXT NOT NULL,
  text_body TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'general',
  ref_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed','logged')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  next_attempt_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  sent_at TEXT
);
CREATE INDEX idx_outbox_status ON email_outbox(status, next_attempt_at);

-- ───────────────────────────── Backups & storage ─────────────────────────────
CREATE TABLE backups (
  id TEXT PRIMARY KEY,
  period TEXT NOT NULL,              -- YYYY_MM
  trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('scheduled','manual')),
  status TEXT NOT NULL CHECK (status IN ('running','verifying','success','failed','deleted')),
  prefix TEXT NOT NULL,
  started_at TEXT NOT NULL,
  completed_at TEXT,
  db_bytes INTEGER NOT NULL DEFAULT 0,
  docs_bytes INTEGER NOT NULL DEFAULT 0,
  total_bytes INTEGER NOT NULL DEFAULT 0,
  manifest TEXT,
  verified INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '',
  email_status TEXT NOT NULL DEFAULT 'pending',
  restore_tested_at TEXT,
  restore_result TEXT,
  created_by TEXT,
  deleted_at TEXT,
  deleted_reason TEXT
);
CREATE INDEX idx_backups_period ON backups(period, status);

CREATE TABLE backup_download_tokens (
  token_hash TEXT PRIMARY KEY,
  backup_id TEXT NOT NULL REFERENCES backups(id),
  user_id TEXT,
  purpose TEXT NOT NULL DEFAULT 'download',
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  used_count INTEGER NOT NULL DEFAULT 0
);

-- Content-addressed encrypted document copies kept in the backup bucket (deduplicated by sha256).
CREATE TABLE backup_document_store (
  sha256 TEXT PRIMARY KEY,
  backup_key TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  first_backup_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE storage_snapshots (
  day TEXT PRIMARY KEY,
  db_bytes INTEGER NOT NULL,
  docs_bytes INTEGER NOT NULL,
  backup_bytes INTEGER NOT NULL,
  alert_level INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE sync_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  status TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_sync_at ON sync_events(at);

-- ───────────────────────────── Seed configuration ─────────────────────────────
INSERT INTO counters(name, value) VALUES
 ('patient',0),('appointment',0),('visit',0),('case_sheet',0),('plan',0),('prescription',0),('referral',0),
 ('invoice',0),('receipt',0),('refund',0),('credit_note',0),('expense',0);

INSERT INTO settings(key, value) VALUES
 ('clinic', '{"name":"Dr. C. Marudhamani Dental Clinic","shortName":"Marudhamani Dental","address":"Erode, Tamil Nadu","phone":"+91 95979 93355","email":"care@drmarudhamanidental.com","gstin":"","website":"https://marudhamanidental.nexverrtech.com/","hours":"Open all days, 10:00 AM – 9:30 PM"}'),
 ('billing', '{"receptionistMaxDiscountPct":10,"taxEnabled":false,"invoicePrefix":"INV","receiptPrefix":"RCP","autoPrintReceipt":false,"receiptFooter":"Thank you. Wishing you healthy smiles!"}'),
 ('appointments', '{"slotMinutes":30,"open":"10:00","close":"21:30","closedSundays":[2,4]}'),
 ('backup', '{"dayOfMonth":1,"hourUtc":2,"keepFullBackups":3,"keepSummaries":12,"adminEmails":[],"linkTtlHours":24,"enabled":true}'),
 ('storage', '{"budgetBytes":524288000,"warnPct":[70,85,95],"maxUploadBytes":10485760}'),
 ('printing', '{"receiptPrinter":"","a4Printer":"","receiptPaper":"80mm","defaultCopies":1,"autoPrintReceipt":false,"rxPaper":"A5"}'),
 ('security', '{"sessionIdleMinutes":30,"sessionMaxHours":12,"lockoutThreshold":5,"lockoutMinutes":15}');

INSERT INTO doctors(id, name, qualification, specialization, registration_no, signature_line, color, availability) VALUES
 ('doc_marudhamani','Dr. C. Marudhamani','MDS','Oral & Maxillofacial Surgeon','','Dr. C. Marudhamani, MDS','#183448','{"mon":["10:00","21:30"],"tue":["10:00","21:30"],"wed":["10:00","21:30"],"thu":["10:00","21:30"],"fri":["10:00","21:30"],"sat":["10:00","21:30"],"sun":["10:00","21:30"]}'),
 ('doc_arunkarthik','Dr. M. Sri Arun Karthik','BDS','General & Family Dentistry','','Dr. M. Sri Arun Karthik, BDS','#4F7C76','{"mon":["10:00","21:30"],"tue":["10:00","21:30"],"wed":["10:00","21:30"],"thu":["10:00","21:30"],"fri":["10:00","21:30"],"sat":["10:00","21:30"],"sun":["10:00","21:30"]}');

-- Starter catalogue. Prices are placeholders the clinic must review (Operations → Treatment Catalogue).
INSERT INTO treatment_catalogue(id, code, name, category, price_paise, tax_bp, updated_at) VALUES
 ('tc_consult','CONS','Consultation','Consultation',30000,0,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('tc_scaling','SCAL','Scaling & polishing','Scaling',100000,0,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('tc_fill_comp','FILC','Composite filling','Filling',120000,0,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('tc_fill_gic','FILG','GIC filling','Filling',80000,0,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('tc_rct','RCT','Root canal treatment','Root canal',450000,0,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('tc_ext','EXT','Simple extraction','Extraction',80000,0,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('tc_ext_surg','EXTS','Surgical extraction / impaction','Extraction',350000,0,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('tc_crown_pfm','CRPF','Crown – PFM','Crown',500000,0,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('tc_crown_zir','CRZR','Crown – Zirconia','Crown',1000000,0,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('tc_bridge','BRDG','Bridge (per unit)','Bridge',500000,0,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('tc_implant','IMPL','Dental implant','Implant',2500000,0,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('tc_denture_c','DENC','Complete denture','Dentures',2000000,0,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('tc_denture_p','DENP','Partial denture','Dentures',800000,0,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('tc_braces','BRAC','Braces – metal','Braces',3500000,0,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('tc_aligners','ALGN','Clear aligners','Aligners',12000000,0,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('tc_whitening','WHIT','Teeth whitening','Whitening',800000,0,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('tc_pedo_fill','PEDF','Pediatric filling','Pediatric dentistry',60000,0,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('tc_pulpotomy','PULP','Pulpotomy','Pediatric dentistry',150000,0,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('tc_xray','IOPA','IOPA X-ray','Consultation',20000,0,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
