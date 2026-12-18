-- GST on bills: remember on each bill whether prices included GST, and the clinic GSTIN / SAC code at the time it was issued,
-- so reprints of old bills never change when settings change later. Additive only.
ALTER TABLE invoices ADD COLUMN tax_inclusive INTEGER NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN seller_gstin TEXT NOT NULL DEFAULT '';
ALTER TABLE invoices ADD COLUMN sac_code TEXT NOT NULL DEFAULT '';
-- New settings: treatment fees include GST (the patient pays the listed fee); SAC 999312 = medical and dental services.
UPDATE settings SET value = json_set(value, '$.taxInclusive', json('true'), '$.sacCode', '999312')
  WHERE key = 'billing' AND json_extract(value, '$.taxInclusive') IS NULL;
