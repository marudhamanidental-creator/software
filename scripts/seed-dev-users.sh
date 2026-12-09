#!/usr/bin/env bash
# LOCAL DEVELOPMENT ONLY — creates one test user per role in the local D1 database.
# These passwords are test values for the local dev database and are used by tests/api.e2e.mjs.
# Never run this against production (the script only targets --local).
set -euo pipefail
cd "$(dirname "$0")/.."
node scripts/seed-admin.mjs --local --username owner     --name "Dr. C. Marudhamani"      --role admin        --doctor doc_marudhamani --password 'Owner#Pass2026'
node scripts/seed-admin.mjs --local --username reception --name "Front Desk"              --role receptionist --password 'Desk#Pass2026'
node scripts/seed-admin.mjs --local --username arun      --name "Dr. M. Sri Arun Karthik" --role dentist      --doctor doc_arunkarthik --password 'Arun#Pass2026'
node scripts/seed-admin.mjs --local --username accounts  --name "Accounts"                --role accountant   --password 'Acct#Pass2026'
node scripts/seed-admin.mjs --local --username assistant --name "Dental Assistant"        --role assistant    --password 'Asst#Pass2026'
