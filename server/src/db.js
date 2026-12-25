import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

// Schema is deliberately portable SQL. Moving to Postgres/PostGIS means swapping this driver,
// converting lat/lng pairs to geography columns, and replacing the in-memory vendor index with
// a PostGIS or Redis GEO query. See README "Scaling path".
const SCHEMA = `
CREATE TABLE IF NOT EXISTS jurisdictions(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, state TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN('town','city','county','state')),
  size TEXT NOT NULL CHECK(size IN('metro','large','mid','town','county','state')),
  lat REAL NOT NULL, lng REAL NOT NULL, radius_km REAL NOT NULL, population INTEGER,
  county_id INTEGER REFERENCES jurisdictions(id)
);
CREATE INDEX IF NOT EXISTS idx_jur_state ON jurisdictions(state, kind);
CREATE INDEX IF NOT EXISTS idx_jur_name ON jurisdictions(name COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS departments(
  id INTEGER PRIMARY KEY, jurisdiction_id INTEGER NOT NULL REFERENCES jurisdictions(id),
  name TEXT NOT NULL, email TEXT, categories TEXT NOT NULL,
  procurement_threshold_cents INTEGER NOT NULL DEFAULT 1000000,
  verified INTEGER NOT NULL DEFAULT 0, phone TEXT, report_url TEXT,
  public_email_source TEXT, public_email_url TEXT, opted_out INTEGER NOT NULL DEFAULT 0, optout_token TEXT
);
CREATE INDEX IF NOT EXISTS idx_dept_jur ON departments(jurisdiction_id);
CREATE TABLE IF NOT EXISTS vendors(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT, phone TEXT, website TEXT,
  trades TEXT NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL, city TEXT, state TEXT,
  service_radius_km REAL NOT NULL DEFAULT 25, license_no TEXT, license_verified INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'import', claimed INTEGER NOT NULL DEFAULT 0,
  unsubscribed INTEGER NOT NULL DEFAULT 0, unsub_token TEXT,
  rating REAL NOT NULL DEFAULT 4.0, completed_jobs INTEGER NOT NULL DEFAULT 0,
  stripe_account_id TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT,
  role TEXT NOT NULL CHECK(role IN('agency','vendor','admin')), pw_hash TEXT NOT NULL,
  jurisdiction_id INTEGER REFERENCES jurisdictions(id), vendor_id INTEGER REFERENCES vendors(id)
);
CREATE TABLE IF NOT EXISTS incidents(
  id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, reporter_email TEXT,
  description TEXT NOT NULL, address TEXT, lat REAL, lng REAL, location_precision TEXT NOT NULL DEFAULT 'gps',
  category TEXT, severity INTEGER, ai_confidence REAL, verify_score REAL, decision TEXT,
  status TEXT NOT NULL DEFAULT 'received', jurisdiction_id INTEGER REFERENCES jurisdictions(id),
  department_id INTEGER REFERENCES departments(id), duplicate_of INTEGER, emergency INTEGER NOT NULL DEFAULT 0,
  triage_json TEXT, kind TEXT NOT NULL DEFAULT 'issue', crime_json TEXT, contact_json TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_incidents_scope ON incidents(jurisdiction_id, status);
CREATE TABLE IF NOT EXISTS media(
  id INTEGER PRIMARY KEY, incident_id INTEGER NOT NULL REFERENCES incidents(id),
  kind TEXT NOT NULL, filename TEXT NOT NULL, mime TEXT NOT NULL, bytes INTEGER NOT NULL, sha256 TEXT, metadata TEXT
);
CREATE TABLE IF NOT EXISTS incident_events(
  id INTEGER PRIMARY KEY, incident_id INTEGER NOT NULL REFERENCES incidents(id),
  type TEXT NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_incident ON incident_events(incident_id, id);
CREATE TABLE IF NOT EXISTS bid_requests(
  id INTEGER PRIMARY KEY, incident_id INTEGER UNIQUE NOT NULL REFERENCES incidents(id),
  trade TEXT NOT NULL, scope TEXT, budget_cap_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open', created_by TEXT NOT NULL, confidence REAL,
  awarded_bid_id INTEGER, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS bids(
  id INTEGER PRIMARY KEY, bid_request_id INTEGER NOT NULL REFERENCES bid_requests(id),
  vendor_id INTEGER NOT NULL REFERENCES vendors(id), amount_cents INTEGER NOT NULL, days INTEGER,
  note TEXT, over_cap INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'submitted',
  created_at TEXT NOT NULL, UNIQUE(bid_request_id, vendor_id)
);
CREATE TABLE IF NOT EXISTS contracts(
  id INTEGER PRIMARY KEY, bid_id INTEGER UNIQUE NOT NULL REFERENCES bids(id),
  incident_id INTEGER NOT NULL REFERENCES incidents(id), vendor_id INTEGER NOT NULL REFERENCES vendors(id),
  department_id INTEGER NOT NULL REFERENCES departments(id),
  amount_cents INTEGER NOT NULL, fee_cents INTEGER NOT NULL, vendor_net_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'awarded', procurement_ref TEXT,
  funding_ref TEXT, payout_ref TEXT, work_note TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
-- Money SAT.ai itself receives. Since the agency pays contractors directly, new entries are only
-- platform_fee (when a contractor pays its fee); funding and vendor_payout are from the earlier flow.
CREATE TABLE IF NOT EXISTS ledger(
  id INTEGER PRIMARY KEY, contract_id INTEGER NOT NULL REFERENCES contracts(id),
  kind TEXT NOT NULL CHECK(kind IN('funding','platform_fee','vendor_payout')),
  amount_cents INTEGER NOT NULL, ref TEXT, created_at TEXT NOT NULL
);
-- Subcontractors on a contract, listed by the prime contractor, which pays them itself. They pay no
-- fee: the 1% comes only from the prime, on the whole contract. (email, vendor_id and payout_ref are
-- unused since SAT.ai stopped paying subcontractors; kept so older databases still open.)
CREATE TABLE IF NOT EXISTS subcontracts(
  id INTEGER PRIMARY KEY, contract_id INTEGER NOT NULL REFERENCES contracts(id),
  name TEXT NOT NULL, email TEXT, vendor_id INTEGER REFERENCES vendors(id), amount_cents INTEGER NOT NULL,
  payout_ref TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_subcontracts_contract ON subcontracts(contract_id);
CREATE TABLE IF NOT EXISTS outbox(
  id INTEGER PRIMARY KEY, to_email TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
  kind TEXT NOT NULL, vendor_id INTEGER, department_id INTEGER, attachments TEXT, status TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_outbox_vendor ON outbox(vendor_id, kind, created_at);
`;

export function openDb(file = ':memory:') {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  const old = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='jurisdictions'").get();
  if (old && !db.prepare('PRAGMA table_info(jurisdictions)').all().some((c) => c.name === 'size')) {
    throw new Error(`${file} was created by the earlier 4-town demo. Delete it (and the uploads folder) so the nationwide data can be seeded.`);
  }
  db.exec(SCHEMA);
  // Columns added after the first nationwide release.
  const add = (table, col, def) => { if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`); };
  add('departments', 'verified', 'INTEGER NOT NULL DEFAULT 0'); add('departments', 'phone', 'TEXT'); add('departments', 'report_url', 'TEXT');
  add('incidents', 'kind', "TEXT NOT NULL DEFAULT 'issue'"); add('incidents', 'crime_json', 'TEXT'); add('incidents', 'contact_json', 'TEXT');
  add('departments', 'public_email_source', 'TEXT'); add('departments', 'public_email_url', 'TEXT');
  add('departments', 'opted_out', 'INTEGER NOT NULL DEFAULT 0'); add('departments', 'optout_token', 'TEXT');
  add('ledger', 'subcontract_id', 'INTEGER');
  // The agency pays the contractor directly; SAT.ai records that payment and bills its fee.
  for (const col of ['city_paid_ref', 'city_paid_at', 'fee_invoice_ref', 'fee_invoice_url', 'fee_billed_at', 'fee_paid_at', 'fee_paid_ref']) add('contracts', col, 'TEXT');
  add('vendors', 'stripe_customer_id', 'TEXT');
  add('media', 'sha256', 'TEXT'); add('media', 'metadata', 'TEXT'); add('outbox', 'department_id', 'INTEGER'); add('outbox', 'attachments', 'TEXT');
  return db;
}
