import { hashPassword } from './auth.js';
import { now } from './events.js';
import { buildCatalog } from './catalog.js';
import crypto from 'node:crypto';
import { loadGeodata } from './geodata.js';
import { applyPublicContacts } from './publiccontacts.js';
import { trafficDepartments } from './trafficagencies.js';

// Demo accounts span every size of government. Password for all: demo1234.
export const DEMO_ACCOUNTS = [
  { role: 'Philadelphia, PA staff (major city, pilot)', email: 'staff.philadelphia@demo.test', kind: 'agency', place: ['PA', 'Philadelphia'] },
  { role: 'Contractor: paving, Philadelphia', email: 'paving1.philadelphia@demo.test', kind: 'vendor', vendor: 'PA|Philadelphia|paving|1' },
  { role: 'Second paving contractor, Philadelphia', email: 'paving2.philadelphia@demo.test', kind: 'vendor', vendor: 'PA|Philadelphia|paving|2' },
  { role: 'Boise, ID staff (large city)', email: 'staff.boise@demo.test', kind: 'agency', place: ['ID', 'Boise'] },
  { role: 'Burlington, VT staff (city)', email: 'staff.burlington@demo.test', kind: 'agency', place: ['VT', 'Burlington'] },
  { role: 'Bar Harbor, ME staff (small town)', email: 'staff.barharbor@demo.test', kind: 'agency', place: ['ME', 'Bar Harbor'] },
  { role: 'Presidio County, TX staff (county)', email: 'staff.presidio@demo.test', kind: 'agency', county: ['TX', 'Presidio County'] },
  { role: 'Texas DOT staff (state)', email: 'staff.txdot@demo.test', kind: 'agency', state: 'TX' },
  { role: 'Contractor: electrical, Philadelphia', email: 'electric.philadelphia@demo.test', kind: 'vendor', vendor: 'PA|Philadelphia|electrical|1' },
  { role: 'Platform admin', email: 'admin@demo.test', kind: 'admin' },
];
export const DEMO_LOGINS = DEMO_ACCOUNTS.filter((a) => !a.role.startsWith('Contractor: electrical')).map(({ role, email }) => ({ role, email, password: 'demo1234' }));

export function resolveDemoAccounts(cat) {
  return DEMO_ACCOUNTS.map((a) => {
    let jurisdiction_id = null; let vendor_id = null;
    if (a.place) jurisdiction_id = cat.places.find((p) => p.state === a.place[0] && p.name === a.place[1]).id;
    if (a.county) jurisdiction_id = cat.counties.find((c) => c.state === a.county[0] && c.name === a.county[1]).id;
    if (a.state) jurisdiction_id = cat.states.find((s) => s.state === a.state).id;
    if (a.vendor) vendor_id = cat.byKey[a.vendor];
    return { email: a.email, name: a.role.replace(/ \(.*\)$/, ''), role: a.kind, jurisdiction_id, vendor_id };
  });
}

// Police departments that have confirmed an intake email address with SAT.ai. Only these receive
// evidence files; reports for every other department are saved and held. The demo pretends Philadelphia
// police signed up (its address is still a .test placeholder, so nothing real is ever sent).
export const DEMO_CONNECTED_POLICE = [['PA', 'Philadelphia']];

export function connectDemoPolice(cat) {
  for (const [st, name] of DEMO_CONNECTED_POLICE) {
    const place = cat.places.find((p) => p.state === st && p.name === name);
    const dept = cat.departments.find((d) => d.jurisdiction_id === place.id && d.categories.includes('theft'));
    // The demo connection uses a placeholder address, so drop any public listing for it.
    Object.assign(dept, { verified: 1, email: `police@${st.toLowerCase()}-${name.toLowerCase()}.sat-ai-demo.test`, phone: '(000) 000-0000 (demo)', report_url: null, public_email_source: null, public_email_url: null });
  }
}

// State police, toll road, bridge and transit police for Drivers report. Added after everything else, and also to
// databases seeded before Drivers report existed, so existing department ids never change.
export function ensureTrafficAgencies(db) {
  if (db.prepare('SELECT 1 FROM departments WHERE traffic_key IS NOT NULL LIMIT 1').get()) return 0;
  const states = db.prepare("SELECT id, state FROM jurisdictions WHERE kind='state'").all();
  if (!states.length) return 0;
  const rows = trafficDepartments({ states, departments: [{ id: db.prepare('SELECT MAX(id) m FROM departments').get().m || 0 }] });
  const ins = db.prepare('INSERT INTO departments(id,jurisdiction_id,name,email,categories,procurement_threshold_cents,verified,phone,report_url,traffic_key) VALUES(?,?,?,?,?,?,?,?,?,?)');
  db.transaction(() => { for (const d of rows) ins.run(d.id, d.jurisdiction_id, d.name, d.email, JSON.stringify(d.categories), d.procurement_threshold_cents, d.verified, d.phone, d.report_url, d.traffic_key); })();
  return rows.length;
}

export function seed(db) {
  if (db.prepare('SELECT COUNT(*) c FROM jurisdictions').get().c) { ensureTrafficAgencies(db); return false; }
  const { data, polygons, police } = loadGeodata();
  const cat = buildCatalog(data, polygons);
  applyPublicContacts(cat, police.contacts);
  connectDemoPolice(cat);
  const insJ = db.prepare(`INSERT INTO jurisdictions(id,name,state,kind,size,lat,lng,radius_km,population,county_id)
    VALUES(@id,@name,@state,@kind,@size,@lat,@lng,@radius_km,@population,@county_id)`);
  const insD = db.prepare('INSERT INTO departments(id,jurisdiction_id,name,email,categories,procurement_threshold_cents,verified,phone,report_url,public_email_source,public_email_url,optout_token) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)');
  const insV = db.prepare(`INSERT INTO vendors(id,name,email,phone,website,trades,lat,lng,city,state,service_radius_km,license_no,license_verified,source,claimed,unsubscribed,unsub_token,rating,completed_jobs,created_at)
    VALUES(@id,@name,@email,@phone,@website,@trades,@lat,@lng,@city,@state,@service_radius_km,@license_no,@license_verified,@source,@claimed,@unsubscribed,@unsub_token,@rating,@completed_jobs,@created_at)`);
  const insU = db.prepare('INSERT INTO users(email,name,role,pw_hash,jurisdiction_id,vendor_id) VALUES(?,?,?,?,?,?)');
  db.transaction(() => {
    for (const j of cat.jurisdictions) insJ.run(j);
    for (const d of cat.departments) {
      insD.run(d.id, d.jurisdiction_id, d.name, d.email, JSON.stringify(d.categories), d.procurement_threshold_cents, d.verified, d.phone, d.report_url,
        d.public_email_source || null, d.public_email_url || null, d.public_email_source ? crypto.randomBytes(12).toString('hex') : null);
    }
    const at = now();
    for (const v of cat.vendors) insV.run({ ...v, trades: JSON.stringify(v.trades), created_at: at });
    const hash = hashPassword('demo1234');
    for (const u of resolveDemoAccounts(cat)) {
      insU.run(u.email, u.name, u.role, hash, u.jurisdiction_id, u.vendor_id);
      if (u.vendor_id) db.prepare('UPDATE vendors SET claimed=1 WHERE id=?').run(u.vendor_id);
    }
  })();
  ensureTrafficAgencies(db);
  return true;
}
