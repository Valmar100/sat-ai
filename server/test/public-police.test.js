// End to end with public police addresses loaded (from the OSM and Wikidata fixtures).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sat-public-'));
process.env.RATE_LIMIT = 'off';
process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
process.env.PUBLIC_AGENCY_DAILY_CAP = '2';
delete process.env.ANTHROPIC_API_KEY;

// Build a police-contacts.json from the raw fixtures, exactly as the import tool would.
const { loadGeodata } = await import('../src/geodata.js');
{
  const { buildCatalog } = await import('../src/catalog.js');
  const { createGeoIndex } = await import('../src/geoindex.js');
  const P = await import('../src/publiccontacts.js');
  const fixture = (f) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url)));
  const placesData = JSON.parse(fs.readFileSync(new URL('../geodata/places.json', import.meta.url)));
  const polygons = JSON.parse(fs.readFileSync(new URL('../geodata/us-states.json', import.meta.url)));
  const cat = buildCatalog(placesData, polygons);
  const { contacts } = P.matchContacts([...P.fromOverpass(fixture('osm-police.sample.json')), ...P.fromWikidata(fixture('wikidata-police.sample.json'))], cat, createGeoIndex({ jurisdictions: cat.jurisdictions, polygons }));
  process.env.POLICE_CONTACTS = path.join(tmp, 'police-contacts.json');
  fs.writeFileSync(process.env.POLICE_CONTACTS, JSON.stringify({ generated_at: 'fixture', sources: Object.values(P.SOURCES), contacts }));
}
assert.equal(loadGeodata().police.contacts.length, 4);

const { openDb } = await import('../src/db.js');
const { seed } = await import('../src/seed.js');
const { createApp } = await import('../src/app.js');
let server, base, ctx, db;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

before(async () => {
  db = openDb(':memory:'); seed(db);
  const made = createApp(db); ctx = made.ctx;
  await new Promise((r) => { server = made.app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const at = (state, name) => { const j = db.prepare("SELECT lat, lng FROM jurisdictions WHERE state=? AND name=? AND kind<>'state' ORDER BY population DESC").get(state, name); return [j.lat, j.lng]; };
async function crime(where, over = {}) {
  const fd = new FormData();
  const fields = { kind: 'crime', happening_now: 'no', crime_type: 'theft', occurred_at: '2026-12-14T23:30:00Z', description: 'Someone took a package from my porch yesterday afternoon.', contact: 'no', attest: 'yes', ...over };
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  fd.append('lat', String(where[0])); fd.append('lng', String(where[1]));
  fd.append('media', new Blob([PNG], { type: 'image/png' }), 'porch.png');
  const r = await (await fetch(`${base}/api/incidents`, { method: 'POST', body: fd })).json();
  await ctx.jobs.idle();
  return (await fetch(`${base}/api/incidents/${r.code}`)).json();
}
const lastPacket = () => db.prepare("SELECT * FROM outbox WHERE kind='police_packet' ORDER BY id DESC LIMIT 1").get();

test('evidence file goes to the publicly listed address, labeled as unconfirmed, with an opt-out link', async () => {
  const t = await crime(at('ID', 'Boise'));
  assert.equal(t.jurisdiction, 'Boise, ID');
  assert.equal(t.held, false);
  assert.match(t.events.at(-1).message, /at the address it lists publicly on Wikidata\. The office has not confirmed this address/);
  const m = lastPacket();
  assert.equal(m.to_email, 'chief@boise-pd.example.test');
  assert.equal(m.status, 'logged');
  assert.match(m.body, /listed for your office on Wikidata \(http:\/\/www\.wikidata\.org\/entity\/Q999002\)/);
  assert.match(m.body, /\/api\/agencies\/optout\/[0-9a-f]{24}/);
});

test('a small town with a public police address gets its own police office', async () => {
  const t = await crime(at('TX', 'Marfa'));
  assert.equal(t.department, 'Police (non-emergency)');
  assert.equal(t.jurisdiction, 'Marfa, TX');
  assert.equal(lastPacket().to_email, 'pd@marfa.example.test');
});

test('daily limit for an unconfirmed address', async () => {
  await crime(at('ID', 'Boise'));
  const third = await crime(at('ID', 'Boise'));
  assert.equal(third.held, true);
  assert.match(third.events.at(-1).message, /today's limit was reached/);
  assert.equal(lastPacket().status, 'throttled');
});

test('an office that opts out is never emailed again', async () => {
  const kuna = at('ID', 'Kuna');
  const first = await crime(kuna);
  assert.match(first.department, /Sheriff/);
  assert.equal(lastPacket().to_email, 'info@adasheriff.example.test');
  const token = db.prepare("SELECT optout_token FROM departments WHERE email='info@adasheriff.example.test'").get().optout_token;
  const res = await fetch(`${base}/api/agencies/optout/${token}`);
  assert.equal(res.status, 200);
  const next = await crime(kuna);
  assert.equal(next.held, true);
  assert.match(next.events.at(-1).message, /asked SAT.ai not to email it/);
  assert.equal(lastPacket().status, 'held_opted_out');
});

test('offices with no public or confirmed address are still never emailed', async () => {
  const t = await crime(at('ME', 'Bar Harbor'));
  assert.equal(t.held, true);
  assert.equal(lastPacket().status, 'held_unverified');
});

test('admin can import a state open-data list as public addresses', async () => {
  const token = (await (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'admin@demo.test', password: 'demo1234' }) })).json()).token;
  const csv = 'state,place,email,status,source,source_url\nME,Hancock County,dispatch@hancock.example.test,public,Maine open data,https://example.test/me-agencies\n';
  const r = await (await fetch(`${base}/api/admin/agency-contacts`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/csv' }, body: csv })).json();
  assert.equal(r.updated, 1);
  const t = await crime(at('ME', 'Bar Harbor'));
  assert.equal(t.held, false);
  assert.match(t.events.at(-1).message, /lists publicly on Maine open data/);
  const led = await (await fetch(`${base}/api/admin/ledger`, { headers: { Authorization: `Bearer ${token}` } })).json();
  assert.equal(led.public_police, 4, 'Boise, Marfa, Presidio County, Hancock County (Ada County opted out)');
  assert.equal(led.opted_out_police, 1);
});
