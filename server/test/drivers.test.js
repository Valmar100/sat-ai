// Drivers report end to end over HTTP: form -> routing to the police for that road -> evidence file -> tracker.
// Every agency address is a .test placeholder and no SMTP server is set, so nothing is ever sent anywhere.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.RATE_LIMIT = 'off';
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sat-drive-'));
delete process.env.ANTHROPIC_API_KEY;
delete process.env.SMTP_URL;

const { openDb } = await import('../src/db.js');
const { seed, ensureTrafficAgencies } = await import('../src/seed.js');
const { createApp } = await import('../src/app.js');

let server, base, ctx, db;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const CITY_HALL = [39.9526, -75.1652];
const I95_PHILLY = [39.98, -75.115];
const TURNPIKE_KOP = [40.087, -75.39];
const BEN_FRANKLIN_BRIDGE = [39.9531, -75.134];
const AUSTIN = [30.2672, -97.7431];
const BAR_HARBOR = [44.3876, -68.2039];

before(async () => {
  db = openDb(':memory:');
  seed(db);
  const made = createApp(db);
  ctx = made.ctx;
  await new Promise((r) => { server = made.app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function call(method, url, { token, json, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  if (form) body = form;
  const res = await fetch(base + url, { method, headers, body });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const DRIVE = {
  kind: 'driving', happening_now: 'no', reporter_place: 'passenger', driving_type: 'aggressive_driving', road_type: 'local', road: 'Market St',
  occurred_at: new Date(Date.now() - 15 * 60000).toISOString(), description: 'A silver sedan ran two red lights and swerved through the crosswalk at high speed.',
  vehicle: 'Silver sedan, dented rear bumper', plate: 'abc 1234', plate_state: 'PA', direction: 'eastbound',
  report_type: 'formal', name: 'Sam Rivera', phone: '555-0100', email: 'sam@example.test', relationship: 'witness', signature: 'Sam Rivera', attest: 'yes',
};
async function drive(over = {}, at = CITY_HALL, photo = true) {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ ...DRIVE, ...over })) if (v != null) fd.append(k, v);
  if (at) { fd.append('lat', String(at[0])); fd.append('lng', String(at[1])); }
  if (photo) fd.append('media', new Blob([PNG], { type: 'image/png' }), 'dashcam.png');
  const r = await call('POST', '/api/incidents', { form: fd });
  await ctx.jobs.idle();
  return r;
}
const tracker = async (code) => (await call('GET', `/api/incidents/${code}`)).data;
const lastPacketMail = () => db.prepare("SELECT * FROM outbox WHERE kind='police_packet' ORDER BY id DESC LIMIT 1").get();

test('meta lists driving types and road types for the form', async () => {
  const { data } = await call('GET', '/api/meta');
  assert.deepEqual(data.drivingTypes.map((t) => t.key), ['aggressive_driving', 'impaired_driving', 'wrong_way', 'unsafe_driving', 'crash']);
  assert.deepEqual(data.roadTypes.map((t) => t.key), ['local', 'highway', 'toll', 'bridge']);
  assert.ok(data.categories.some((c) => c.key === 'crash'));
});

test('city street in Philadelphia: city police get the evidence file (demo address only)', async () => {
  const r = await drive();
  assert.equal(r.status, 201);
  assert.ok(r.data.packet_token);
  const t = await tracker(r.data.code);
  assert.equal(t.driving, true);
  assert.equal(t.category, 'aggressive_driving');
  assert.equal(t.department, 'Police (non-emergency)');
  assert.equal(t.jurisdiction, 'Philadelphia, PA');
  assert.deepEqual(t.steps.map((s) => `${s.key}:${s.state}`), ['received:done', 'routed:done', 'delivered:done', 'resolved:current']);
  assert.equal(t.media.length, 0, 'dashcam files stay off the public tracker');
  const mail = lastPacketMail();
  assert.equal(mail.status, 'logged', 'recorded, not sent: no SMTP server is set');
  assert.match(mail.to_email, /\.sat-ai-demo\.test$/);
  assert.match(mail.subject, /^Drivers report, Formal resident report with evidence: Aggressive or reckless driving/);
  assert.match(mail.body, /License plate: ABC 1234 \(PA\)/);
  assert.match(mail.body, /Road: Market St, City or town street, eastbound/);
  const p = (await call('GET', `/api/incidents/${r.data.code}/packet?t=${r.data.packet_token}`)).data;
  assert.equal(p.driving, true);
  assert.equal(p.road.reporter_place, 'I am a passenger');
  const pdf = await fetch(`${base}/api/incidents/${r.data.code}/packet.pdf?t=${r.data.packet_token}`);
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
});

test('highways, the Turnpike, DRPA bridges and SEPTA go to their own police, saved with their phone number', async () => {
  const cases = [
    [{ road_type: 'highway', road: 'I-95 northbound' }, I95_PHILLY, 'Pennsylvania State Police, Troop K (Philadelphia station)', '215-452-5216'],
    [{ road_type: 'toll', road: 'PA Turnpike eastbound' }, TURNPIKE_KOP, 'Pennsylvania State Police, Troop T (Pennsylvania Turnpike)', '*11'],
    [{ road_type: 'bridge', road: '' }, BEN_FRANKLIN_BRIDGE, 'Delaware River Port Authority Police', '(856) 968-3301'],
    [{ road_type: 'local', road: 'Broad St', transit_vehicle: 'yes' }, CITY_HALL, 'SEPTA Transit Police', '215-580-8111'],
    [{ road_type: 'highway', road: 'I-35' }, AUSTIN, 'Texas Department of Public Safety (Highway Patrol)', null],
  ];
  for (const [over, at, dept, phone] of cases) {
    const t = await tracker((await drive({ ...over, driving_type: 'impaired_driving', report_type: 'anonymous' }, at)).data.code);
    assert.equal(t.department, dept, over.road || dept);
    assert.equal(t.held, true, `${dept}: no confirmed address, so saved, never emailed`);
    if (phone) assert.ok(t.department_phone.includes(phone), `${dept} phone`);
    assert.equal(lastPacketMail().status, 'held_unverified');
  }
});

test('small towns: Pennsylvania State Police where a town has no police; elsewhere the county sheriff', async () => {
  const town = db.prepare(`SELECT j.lat, j.lng, j.name FROM jurisdictions j WHERE j.state='PA' AND j.kind='town' AND j.population IS NULL
    AND NOT EXISTS (SELECT 1 FROM departments d WHERE d.jurisdiction_id=j.id AND d.categories LIKE '%theft%') ORDER BY j.id LIMIT 1 OFFSET 40`).get();
  const pa = await tracker((await drive({ report_type: 'anonymous' }, [town.lat, town.lng])).data.code);
  assert.equal(pa.department, 'Pennsylvania State Police', town.name);
  const me = await tracker((await drive({ report_type: 'anonymous' }, BAR_HARBOR)).data.code);
  assert.match(me.department, /Sheriff/);
});

test('safety stops: call 911, pull over, and crashes with injuries or a tow', async () => {
  assert.equal((await drive({ happening_now: 'yes' })).data.code, 'call_911');
  assert.equal((await drive({ reporter_place: 'driving' })).data.code, 'pull_over');
  const crash = await drive({ driving_type: 'crash', injuries: 'yes', towing: 'no' });
  assert.equal(crash.status, 422);
  assert.equal(crash.data.code, 'call_911');
  assert.equal((await drive({ driving_type: 'crash', injuries: 'no', towing: 'no' })).status, 201);
  assert.equal((await drive({ road_type: null })).status, 400);
});

test('anonymous: no identity in the evidence file; never on the public maps', async () => {
  const r = await drive({ report_type: 'anonymous', confirm_email: 'me@example.test' });
  const p = (await call('GET', `/api/incidents/${r.data.code}/packet?t=${r.data.packet_token}`)).data;
  assert.equal(p.contact, null);
  assert.ok(!lastPacketMail().body.includes('me@example.test'));
  const issues = (await call('GET', '/api/map/issues?bbox=39.8,-75.4,40.2,-74.9')).data;
  assert.ok(!JSON.stringify(issues).includes('driving'), 'no driving categories on the problems map');
  const crimes = (await call('GET', '/api/map/crime?period=1d&bbox=39.8,-75.4,40.2,-74.9')).data;
  assert.ok(!JSON.stringify(crimes).match(/aggressive_driving|impaired_driving/));
});

test('Philadelphia staff see the Drivers report details; admin can connect the State Police by name', async () => {
  const staff = (await call('POST', '/api/auth/login', { json: { email: 'staff.philadelphia@demo.test', password: 'demo1234' } })).data.token;
  const list = (await call('GET', '/api/agency/incidents?bucket=forwarded', { token: staff })).data.incidents;
  const inc = list.find((i) => i.category === 'aggressive_driving');
  const d = (await call('GET', `/api/agency/incidents/${inc.id}`, { token: staff })).data;
  assert.equal(d.crime.form, 'driving');
  assert.equal(d.crime.plate, 'ABC 1234');
  const admin = (await call('POST', '/api/auth/login', { json: { email: 'admin@demo.test', password: 'demo1234' } })).data.token;
  const csv = 'state,place,office,email\nPA,Pennsylvania,"Pennsylvania State Police, Troop K (Philadelphia station)",troopk@agency.example.test\n';
  const res = await fetch(`${base}/api/admin/agency-contacts`, { method: 'POST', headers: { Authorization: `Bearer ${admin}`, 'Content-Type': 'text/csv' }, body: csv }).then((x) => x.json());
  assert.equal(res.updated, 1, JSON.stringify(res));
  const t = await tracker((await drive({ road_type: 'highway', road: 'I-76' }, I95_PHILLY)).data.code);
  assert.equal(t.held, false);
  assert.equal(lastPacketMail().to_email, 'troopk@agency.example.test');
  assert.equal(lastPacketMail().status, 'logged', 'recorded only: no SMTP server in tests');
});

test('a database seeded before Drivers report gets the traffic police added once', () => {
  const n = db.prepare('SELECT COUNT(*) c FROM departments').get().c;
  assert.equal(ensureTrafficAgencies(db), 0, 'already there');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM departments').get().c, n);
  const old = openDb(':memory:');
  seed(old);
  old.prepare('DELETE FROM departments WHERE traffic_key IS NOT NULL').run();
  assert.equal(seed(old), false);
  assert.equal(old.prepare('SELECT COUNT(*) c FROM departments WHERE traffic_key IS NOT NULL').get().c, 53);
});
