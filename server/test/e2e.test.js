import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.RATE_LIMIT = 'off';
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sat-uploads-'));
delete process.env.ANTHROPIC_API_KEY;

const { config } = await import('../src/config.js');
const { openDb } = await import('../src/db.js');
const { seed } = await import('../src/seed.js');
const { createApp } = await import('../src/app.js');
const { route } = await import('../src/routing.js');

let server, base, ctx, db;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

// Real places (lat, lng).
const PHILADELPHIA = [39.9526, -75.1652]; // City Hall
const BOISE = [43.615, -116.2023];
const BAR_HARBOR = [44.3876, -68.2039];
const RURAL_PRESIDIO_TX = [30.0, -104.3];
const I10_WEST_TEXAS = [30.89, -102.88];

before(async () => {
  db = openDb(':memory:');
  seed(db);
  const made = createApp(db);
  ctx = made.ctx;
  await new Promise((r) => { server = made.app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function call(method, url, { token, json, form, text } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  if (form) body = form;
  if (text) { headers['Content-Type'] = 'text/csv'; body = text; }
  const res = await fetch(base + url, { method, headers, body });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}
const login = async (email) => (await call('POST', '/api/auth/login', { json: { email, password: 'demo1234' } })).data.token;
const jid = (state, name, kind) => db.prepare(`SELECT id FROM jurisdictions WHERE state=? AND name=? ${kind ? 'AND kind=?' : ''}`).get(...[state, name, kind].filter(Boolean)).id;

async function report({ description, at, photo = true, address = '', jurisdiction_id }) {
  const fd = new FormData();
  fd.append('description', description);
  if (at) { fd.append('lat', String(at[0])); fd.append('lng', String(at[1])); }
  if (jurisdiction_id) fd.append('jurisdiction_id', String(jurisdiction_id));
  if (address) fd.append('address', address);
  if (photo) fd.append('media', new Blob([PNG], { type: 'image/png' }), 'pothole.png');
  const r = await call('POST', '/api/incidents', { form: fd });
  await ctx.jobs.idle();
  return r;
}
const tracker = async (code) => (await call('GET', `/api/incidents/${code}`)).data;
const queue = async (token, bucket) => (await call('GET', `/api/agency/incidents?bucket=${bucket}`, { token })).data.incidents;

const GOOD = 'Large pothole on Main Street with cracked asphalt, deep enough that it damaged my tire. It is in the right lane near the bus stop and is getting worse.';
const S = {};

test('all 50 states and DC are covered, each with places of several sizes', async () => {
  const { data } = await call('GET', '/api/meta');
  assert.equal(data.states.length, 51);
  assert.ok(data.states.some((s) => s.code === 'DC'));
  for (const s of data.states.filter((x) => x.code !== 'DC')) {
    assert.ok(s.counts.town > 0 && s.counts.county > 0, `${s.code} has towns and counties`);
    assert.ok(s.counts.metro + s.counts.large + s.counts.mid > 0, `${s.code} has at least one city with population`);
  }
  assert.deepEqual(Object.keys(data.totals), ['metro', 'large', 'mid', 'town', 'county']);
  assert.ok(data.totals.metro >= 30 && data.totals.large >= 200 && data.totals.town > 20000 && data.totals.county > 3000, JSON.stringify(data.totals));
});

test('every state can route a pothole and a theft report from its largest city', () => {
  for (const s of db.prepare("SELECT state FROM jurisdictions WHERE kind='state'").all()) {
    const city = db.prepare("SELECT * FROM jurisdictions WHERE state=? AND kind IN('city','town') ORDER BY population DESC LIMIT 1").get(s.state);
    for (const category of ['pothole', 'theft']) {
      const r = route(ctx, { lat: city.lat, lng: city.lng, category, text: '' });
      assert.ok(r, `${s.state} ${category}`);
      assert.equal(r.state.state, s.state, `${city.name} resolves to its own state`);
    }
  }
});

test('place lists and search', async () => {
  const vt = (await call('GET', '/api/places?state=VT')).data.places;
  const order = ['metro', 'large', 'mid', 'town', 'county'];
  assert.ok(vt.every((p, i) => i === 0 || order.indexOf(p.size) >= order.indexOf(vt[i - 1].size)), 'sorted biggest first');
  assert.equal(vt[0].name, 'Burlington');
  assert.ok(vt.some((p) => p.kind === 'county'));
  assert.equal((await call('GET', '/api/places?state=ZZ')).status, 400);
  assert.equal((await call('GET', '/api/places/search?q=boise')).data.places[0].state, 'ID');
  const sp = (await call('GET', '/api/places/search?q=springfield, il')).data.places;
  assert.ok(sp.length && sp.every((p) => p.state === 'IL'));
  assert.equal((await call('GET', '/api/places/search?q=%25%25')).data.places.length, 0, 'LIKE wildcards are escaped');
});

test('major city: confident Philadelphia report is routed and opened for bids automatically', async () => {
  const r = await report({ description: GOOD, at: PHILADELPHIA, address: '1400 John F Kennedy Blvd' });
  assert.equal(r.status, 201);
  S.code = r.data.code;
  const t = await tracker(S.code);
  assert.equal(t.category, 'pothole');
  assert.equal(t.department, 'Public Works');
  assert.equal(t.jurisdiction, 'Philadelphia, PA');
  assert.equal(t.status, 'bidding');
  const row = db.prepare('SELECT * FROM incidents WHERE code=?').get(S.code);
  assert.ok(row.verify_score >= 0.9, `score ${row.verify_score}`);
  assert.equal(db.prepare('SELECT created_by FROM bid_requests WHERE incident_id=?').get(row.id).created_by, 'ai');
  assert.ok(db.prepare(`SELECT COUNT(*) c FROM outbox WHERE kind='opportunity'`).get().c >= 2, 'paving contractors were emailed');
});

test('a second report at the same spot is linked as a duplicate', async () => {
  const r = await report({ description: GOOD, at: [PHILADELPHIA[0] + 0.00001, PHILADELPHIA[1] + 0.00001] });
  assert.equal((await tracker(r.data.code)).status, 'duplicate');
  assert.equal((await tracker(r.data.code)).status_label, 'Linked to an earlier report', 'every status has a plain label');
});

test('vendor matching stays instant with ~13,500 contractors indexed', () => {
  assert.ok(ctx.vendorIndex.count > 10000);
  const { matches, ms } = ctx.vendorIndex.match({ trade: 'paving', lat: PHILADELPHIA[0], lng: PHILADELPHIA[1], limit: 10 });
  assert.ok(matches.length >= 2);
  assert.ok(ms < 5, `match took ${ms}ms`);
});

test('full money flow: cheaper bid wins, agency pays the contractor directly, SAT.ai bills and records the 1% once', async () => {
  const p1 = await login('paving1.philadelphia@demo.test');
  const p2 = await login('paving2.philadelphia@demo.test');
  const opp = (await call('GET', '/api/vendor/opportunities', { token: p1 })).data.opportunities.find((o) => o.jurisdiction === 'Philadelphia, PA');
  assert.ok(opp, 'Philadelphia job visible to Philadelphia paving contractor');
  assert.equal((await call('POST', `/api/bid-requests/${opp.id}/bids`, { token: p1, json: { amount_cents: 42000, days: 3 } })).status, 201);
  assert.equal((await call('POST', `/api/bid-requests/${opp.id}/bids`, { token: p2, json: { amount_cents: 38050, days: 5 } })).status, 201);
  const electric = await login('electric.philadelphia@demo.test');
  assert.ok(!(await call('GET', '/api/vendor/opportunities', { token: electric })).data.opportunities.some((o) => o.id === opp.id), 'electrician does not see paving work');

  const staff = await login('staff.philadelphia@demo.test');
  const incId = (await queue(staff, 'active')).find((i) => i.code === S.code).id;
  const detail = (await call('GET', `/api/agency/incidents/${incId}`, { token: staff })).data;
  assert.equal(detail.bids.length, 2);
  assert.equal(detail.analysis.triage.summary, GOOD.split('. ')[0] + '.', 'summary is the first sentence, without the address');
  assert.equal((await call('POST', `/api/bids/${detail.bids[0].id}/accept`, { token: p1, json: {} })).status, 403);
  const accepted = await call('POST', `/api/bids/${detail.bids[0].id}/accept`, { token: staff, json: {} });
  assert.equal(accepted.data.feeCents, 381);
  const cid = accepted.data.contractId;
  assert.equal((await call('POST', `/api/contracts/${cid}/fund`, { token: staff })).status, 404, 'agencies no longer pay through SAT.ai');
  assert.equal((await call('POST', `/api/contracts/${cid}/complete`, { token: p1, json: {} })).status, 403);
  assert.equal((await call('POST', `/api/contracts/${cid}/city-payment`, { token: staff, json: { payment_ref: 'too early' } })).status, 409, 'work must be approved first');
  assert.equal((await call('POST', `/api/contracts/${cid}/complete`, { token: p2, json: { note: 'Patched' } })).status, 200);
  const both = await Promise.all([call('POST', `/api/contracts/${cid}/approve`, { token: staff }), call('POST', `/api/contracts/${cid}/approve`, { token: staff })]);
  assert.deepEqual(both.map((a) => a.status).sort(), [200, 409]);
  assert.equal((await tracker(S.code)).status, 'approved');
  assert.equal((await call('POST', `/api/contracts/${cid}/city-payment`, { token: p2, json: { payment_ref: 'x' } })).status, 403, 'only the agency records its payment');
  assert.equal((await call('POST', `/api/contracts/${cid}/city-payment`, { token: staff, json: { payment_ref: ' ' } })).status, 400, 'a payment reference is required');
  const paid = await Promise.all([1, 2].map(() => call('POST', `/api/contracts/${cid}/city-payment`, { token: staff, json: { payment_ref: 'CHK-004512' } })));
  assert.deepEqual(paid.map((a) => a.status).sort(), [200, 409], 'recorded and billed exactly once');
  assert.equal(paid.find((a) => a.status === 200).data.status, 'fee_billed');
  const t = await tracker(S.code);
  assert.equal(t.status, 'paid');
  assert.ok(t.steps.every((s) => s.state === 'done'));
  assert.equal(t.contract.status, 'fee_billed');
  const sum = (k) => db.prepare('SELECT COALESCE(SUM(amount_cents),0) s FROM ledger WHERE kind=?').get(k).s;
  assert.equal(sum('platform_fee'), 0, 'nothing in the ledger until the contractor pays the fee');
  assert.equal(sum('funding') + sum('vendor_payout'), 0, 'SAT.ai never holds or pays out the contract money');
  const bill = db.prepare('SELECT * FROM outbox WHERE subject=?').get(`SAT.ai platform fee for ${S.code}`);
  assert.match(bill.body, /fee on that contract is \$3\.81/);
  assert.equal((await call('POST', `/api/contracts/${cid}/pay-fee`, { token: p1 })).status, 403);
  const pays = await Promise.all([1, 2].map(() => call('POST', `/api/contracts/${cid}/pay-fee`, { token: p2 })));
  assert.deepEqual(pays.map((a) => a.status).sort(), [200, 409]);
  assert.equal(sum('platform_fee'), 381, 'the fee is counted once, when paid');
  const led = (await call('GET', '/api/admin/ledger', { token: await login('admin@demo.test') })).data;
  assert.equal(led.fees_earned_cents, 381);
  assert.equal(led.city_paid_cents, 38050);
  assert.equal(led.fees_outstanding_cents, 0);
  assert.ok(led.coverage.town > 20000);
});

test('large city: vague Boise report waits for Boise staff, invisible to other cities', async () => {
  const r = await report({ description: 'Something seems wrong with the road near the park, please look at it soon.', at: BOISE, photo: false });
  assert.equal((await tracker(r.data.code)).status, 'under_review');
  const boise = await login('staff.boise@demo.test');
  const inc = (await queue(boise, 'review')).find((i) => i.code === r.data.code);
  assert.ok(inc && inc.verify_score < 0.9);
  assert.equal((await call('GET', `/api/agency/incidents/${inc.id}`, { token: await login('staff.philadelphia@demo.test') })).status, 404);
  assert.equal((await call('POST', `/api/agency/incidents/${inc.id}/approve`, { token: boise, json: { budget_cap_cents: 90000 } })).status, 200);
  assert.equal((await tracker(r.data.code)).status, 'bidding');
});

test('city: Burlington, VT gets its own Public Works', async () => {
  const r = await report({ description: GOOD, jurisdiction_id: jid('VT', 'Burlington') });
  const t = await tracker(r.data.code);
  assert.equal(t.jurisdiction, 'Burlington, VT');
  assert.equal(t.department, 'Public Works');
  const staff = await login('staff.burlington@demo.test');
  assert.ok([...await queue(staff, 'review'), ...await queue(staff, 'active')].some((i) => i.code === r.data.code));
});

test('small town: Bar Harbor handles its streets; theft falls through to the county sheriff', async () => {
  const pothole = await tracker((await report({ description: GOOD, at: BAR_HARBOR })).data.code);
  assert.equal(pothole.jurisdiction, 'Bar Harbor, ME');
  assert.equal(pothole.department, 'Town Office and Public Works');
  assert.equal(pothole.status, 'bidding', 'regional contractors exist for small towns');
  const theft = await tracker((await report({ description: 'Someone stole my bike from the rack outside the library last night, police should know.', at: BAR_HARBOR, photo: false })).data.code);
  assert.match(theft.department, /Sheriff/);
  assert.match(theft.jurisdiction, /County, ME$/);
  assert.equal(theft.status, 'forwarded');
  assert.deepEqual(theft.steps.map((s) => s.key), ['received', 'triaged', 'routed', 'resolved']);
  assert.ok(!(await queue(await login('staff.barharbor@demo.test'), 'forwarded')).some((i) => i.code === theft.code), 'town staff do not see the sheriff report');
});

test('county: a rural spot outside any town goes to the county, which can resolve it', async () => {
  const r = await report({ description: 'Someone stole my bike from the rack outside the library last night, police should know.', at: RURAL_PRESIDIO_TX, photo: false });
  const t = await tracker(r.data.code);
  assert.equal(t.jurisdiction, 'Presidio County, TX');
  assert.equal(t.department, 'County Sheriff (non-emergency)');
  const staff = await login('staff.presidio@demo.test');
  const inc = (await queue(staff, 'forwarded')).find((i) => i.code === r.data.code);
  assert.equal((await call('POST', `/api/agency/incidents/${inc.id}/resolve`, { token: staff, json: { note: 'Report filed' } })).status, 200);
  assert.equal((await tracker(r.data.code)).status, 'resolved');
  const road = await tracker((await report({ description: GOOD, at: RURAL_PRESIDIO_TX })).data.code);
  assert.equal(road.department, 'County Public Works');
  assert.equal(road.status, 'bidding');
});

test('state: a report naming an interstate goes to the Texas DOT', async () => {
  const r = await report({ description: 'Huge pothole on Interstate 10 near the rest area, cracked asphalt, lane partly blocked and tires are getting damaged.', at: I10_WEST_TEXAS });
  const t = await tracker(r.data.code);
  assert.equal(t.department, 'Texas Department of Transportation');
  assert.equal(t.jurisdiction, 'State of Texas');
  const dot = await login('staff.txdot@demo.test');
  assert.ok([...await queue(dot, 'active'), ...await queue(dot, 'review')].some((i) => i.code === r.data.code));
});

test('emergencies are never opened for bids automatically', async () => {
  const t = await tracker((await report({ description: 'There is a live wire down across the street light pole on Oak Avenue and it is sparking, children walk here.', at: PHILADELPHIA.map((x) => x + 0.02) })).data.code);
  assert.equal(t.emergency, true);
  assert.equal(t.status, 'under_review');
  assert.equal(t.bidding, null);
});

test('locations outside the 50 states and DC are declined', async () => {
  assert.equal((await report({ description: 'Pothole on a road far outside any covered area, please fix it.', at: [43.65, -79.38] })).status, 422, 'Toronto');
  assert.equal((await report({ description: 'Pothole on a road far outside any covered area, please fix it.', at: [27, -90] })).status, 422, 'Gulf of Mexico');
  assert.equal((await report({ description: 'Pothole on a road far outside any covered area, please fix it.', jurisdiction_id: jid('TX', 'State of Texas') })).status, 400, 'a whole state is not a location');
});

test('town purchasing threshold requires a procurement reference', async () => {
  const reg = await call('POST', '/api/auth/register-vendor', { json: { name: 'Downeast Paving', email: 'new@downeast.test', password: 'longenough1', trades: ['paving'], jurisdiction_id: jid('ME', 'Bar Harbor'), service_radius_km: 20 } });
  // Contractors answer "How far will you travel" in miles; it's stored in km and kept to 3-100 miles.
  const { serviceRadiusKm } = await import('../src/app.js');
  assert.equal(serviceRadiusKm({ service_radius_miles: '15' }), 24.14);
  assert.equal(serviceRadiusKm({ service_radius_miles: 500 }), 160.93);
  assert.equal(serviceRadiusKm({ service_radius_miles: 1 }), 4.83);
  assert.equal(serviceRadiusKm({ service_radius_km: 20 }), 20, 'kilometres still accepted from older clients');
  const regMi = await call('POST', '/api/auth/register-vendor', { json: { name: 'Mile Paving', email: 'miles@downeast.test', password: 'longenough1', trades: ['paving'], jurisdiction_id: jid('ME', 'Bar Harbor'), service_radius_miles: 25 } });
  assert.equal(regMi.status, 201);
  assert.equal(db.prepare('SELECT service_radius_km FROM vendors WHERE email=?').get('miles@downeast.test').service_radius_km, 40.23);
  assert.equal(reg.status, 201);
  const opp = (await call('GET', '/api/vendor/opportunities', { token: reg.data.token })).data.opportunities.find((o) => o.jurisdiction === 'Bar Harbor, ME');
  await call('POST', `/api/bid-requests/${opp.id}/bids`, { token: reg.data.token, json: { amount_cents: 600000, days: 10 } });
  const staff = await login('staff.barharbor@demo.test');
  const inc = (await queue(staff, 'active'))[0];
  const bid = (await call('GET', `/api/agency/incidents/${inc.id}`, { token: staff })).data.bids.find((b) => b.amount_cents === 600000);
  const blocked = await call('POST', `/api/bids/${bid.id}/accept`, { token: staff, json: {} });
  assert.equal(blocked.data.code, 'formal_procurement_required');
  assert.equal((await call('POST', `/api/bids/${bid.id}/accept`, { token: staff, json: { procurement_ref: 'PO-2026-0042' } })).status, 200);
});

test("Philadelphia's own $34,000 limit: bigger jobs go to the city's formal bidding, and awards need a reference", async () => {
  const r = await report({ description: GOOD, at: [39.9700, -75.1800], photo: false });
  assert.equal((await tracker(r.data.code)).status, 'under_review', 'no photo, so staff decide');
  const staff = await login('staff.philadelphia@demo.test');
  const inc = (await queue(staff, 'review')).find((i) => i.code === r.data.code);
  const detail = (await call('GET', `/api/agency/incidents/${inc.id}`, { token: staff })).data;
  assert.equal(detail.purchasing.limit_cents, 3400000);
  assert.equal(detail.purchasing.placeholder, false);
  assert.equal(detail.purchasing.formal_off_platform, true);
  const tooBig = await call('POST', `/api/agency/incidents/${inc.id}/approve`, { token: staff, json: { budget_cap_cents: 3400000 } });
  assert.equal(tooBig.status, 409);
  assert.equal(tooBig.data.code, 'formal_bid_required');
  assert.equal((await tracker(r.data.code)).status, 'under_review', 'nothing was opened');
  assert.equal((await call('POST', `/api/agency/incidents/${inc.id}/approve`, { token: staff, json: { budget_cap_cents: 3399900 } })).status, 200, 'just under the limit is a small order purchase');

  // A bid at the limit can still arrive; awarding it needs the formal bid reference.
  const p1 = await login('paving1.philadelphia@demo.test');
  const opp = (await call('GET', '/api/vendor/opportunities', { token: p1 })).data.opportunities.find((o) => o.budget_cap_cents === 3399900);
  assert.equal((await call('POST', `/api/bid-requests/${opp.id}/bids`, { token: p1, json: { amount_cents: 3500000, days: 20 } })).status, 201);
  const bid = (await call('GET', `/api/agency/incidents/${inc.id}`, { token: staff })).data.bids[0];
  const blocked = await call('POST', `/api/bids/${bid.id}/accept`, { token: staff, json: {} });
  assert.equal(blocked.data.code, 'formal_procurement_required');
  assert.match(blocked.data.error, /\$34,000/);
  const ok = await call('POST', `/api/bids/${bid.id}/accept`, { token: staff, json: { procurement_ref: 'PHL-2026-0099' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.feeCents, 35000, '1% of the whole contract');
  S.phillyBig = { code: r.data.code, incId: inc.id, contractId: ok.data.contractId };
});

test('subcontractors: the prime lists them and pays them itself; the 1% is billed to the prime on the whole contract', async () => {
  const { contractId: cid, incId, code } = S.phillyBig;
  const p1 = await login('paving1.philadelphia@demo.test');
  const p2 = await login('paving2.philadelphia@demo.test');
  const staff = await login('staff.philadelphia@demo.test');
  const add = (token, json) => call('POST', `/api/contracts/${cid}/subcontracts`, { token, json });
  assert.equal((await add(p2, { name: 'Not my job', amount_cents: 1000 })).status, 403, 'only the prime contractor lists subcontractors');
  assert.equal((await add(p1, { name: '', amount_cents: 1000 })).status, 400);
  assert.equal((await add(p1, { name: 'Ridge Ave Concrete', amount_cents: 1000000 })).status, 201);
  const second = await add(p1, { name: 'Line Striping LLC', amount_cents: 500000 });
  assert.equal(second.status, 201);
  assert.equal(second.data.split.prime_keeps_cents, 3500000 - 35000 - 1500000);
  assert.equal((await add(p1, { name: 'Too Big Co', amount_cents: 2000000 })).status, 400, 'subcontractors can never add up to more than the prime has left');
  assert.equal((await call('DELETE', `/api/contracts/${cid}/subcontracts/${second.data.id}`, { token: p1 })).status, 200);

  const mine = (await call('GET', '/api/vendor/contracts', { token: p1 })).data.contracts.find((c) => c.id === cid);
  assert.deepEqual(mine.subcontracts.map((x) => [x.name, x.amount_cents]), [['Ridge Ave Concrete', 1000000]]);
  assert.equal(mine.split.prime_keeps_cents, 2465000);

  assert.equal((await call('POST', `/api/contracts/${cid}/complete`, { token: p1, json: { note: 'Repaved' } })).status, 200);
  assert.equal((await add(p1, { name: 'Late Co', amount_cents: 1000 })).status, 409, 'list is fixed once work is submitted');
  assert.equal((await call('GET', `/api/agency/incidents/${incId}`, { token: staff })).data.contract.subcontracts.length, 1, 'the agency sees who did the work');
  assert.equal((await call('POST', `/api/contracts/${cid}/approve`, { token: staff })).status, 200);
  assert.equal((await call('POST', `/api/contracts/${cid}/city-payment`, { token: staff, json: { payment_ref: 'ACH-7781' } })).status, 200);

  const c = db.prepare('SELECT * FROM contracts WHERE id=?').get(cid);
  assert.equal(c.status, 'fee_billed');
  assert.equal(c.city_paid_ref, 'ACH-7781');
  assert.equal(c.fee_cents, 35000, 'the fee is on the whole $35,000, not on the prime\'s share');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM ledger WHERE contract_id=? AND kind='vendor_payout'").get(cid).n, 0, 'SAT.ai pays no one');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM outbox WHERE subject LIKE ?').get(`Subcontract payment%${code}%`).n, 0);
  assert.equal((await call('POST', `/api/contracts/${cid}/pay-fee`, { token: p1 })).status, 200);
  assert.equal(db.prepare("SELECT SUM(amount_cents) s FROM ledger WHERE contract_id=?").get(cid).s, 35000, 'only the fee is in the ledger');
  assert.equal((await tracker(code)).status, 'paid');
});

test('fee billing that fails leaves the agency payment recorded, and the admin can bill again', async () => {
  const r = await report({ description: GOOD, at: [39.9800, -75.1500], address: '2000 N Broad St' });
  const p1 = await login('paving1.philadelphia@demo.test');
  const staff = await login('staff.philadelphia@demo.test');
  const opp = (await call('GET', '/api/vendor/opportunities', { token: p1 })).data.opportunities.find((o) => o.address === '2000 N Broad St');
  await call('POST', `/api/bid-requests/${opp.id}/bids`, { token: p1, json: { amount_cents: 60000, days: 2 } });
  const inc = (await queue(staff, 'active')).find((i) => i.code === r.data.code);
  const bid = (await call('GET', `/api/agency/incidents/${inc.id}`, { token: staff })).data.bids[0];
  const { contractId } = (await call('POST', `/api/bids/${bid.id}/accept`, { token: staff, json: {} })).data;
  await call('POST', `/api/contracts/${contractId}/complete`, { token: p1, json: {} });
  await call('POST', `/api/contracts/${contractId}/approve`, { token: staff });
  const { provider } = await import('../src/payments.js');
  const real = provider().billFee;
  provider().billFee = async () => { throw new Error('Stripe is down'); };
  try {
    const paid = await call('POST', `/api/contracts/${contractId}/city-payment`, { token: staff, json: { payment_ref: 'CHK-1' } });
    assert.equal(paid.status, 200);
    assert.equal(paid.data.status, 'city_paid');
    assert.match(paid.data.billing_error, /Stripe is down/);
  } finally { provider().billFee = real; }
  const admin = await login('admin@demo.test');
  assert.ok((await call('GET', '/api/admin/ledger', { token: admin })).data.unbilled.some((u) => u.id === contractId));
  assert.equal((await call('POST', `/api/contracts/${contractId}/city-payment`, { token: staff, json: { payment_ref: 'CHK-2' } })).status, 409, 'the payment is not recorded twice');
  assert.equal((await call('POST', `/api/admin/contracts/${contractId}/bill-fee`, { token: admin })).data.status, 'fee_billed');
  assert.equal((await call('POST', `/api/admin/contracts/${contractId}/bill-fee`, { token: admin })).status, 409);
  assert.equal(db.prepare('SELECT city_paid_ref FROM contracts WHERE id=?').get(contractId).city_paid_ref, 'CHK-1');
  S.unpaidFee = { code: r.data.code };
});

test('admin ledger estimates what Stripe charges to collect the fee', async () => {
  const led = (await call('GET', '/api/admin/ledger', { token: await login('admin@demo.test') })).data;
  const sc = led.stripe_costs;
  assert.equal(sc.paid.contracts, 2, 'the two fees paid so far');
  assert.equal(sc.paid.fee_cents, led.fees_earned_cents, 'fees in the estimate match the ledger');
  assert.equal(sc.paid.net_cents, sc.paid.fee_cents - sc.paid.stripe_cents);
  assert.equal(led.fees_outstanding_cents, 600, 'the $600 job is billed and not paid yet');
  const big = sc.contracts.find((c) => c.code === S.phillyBig.code);
  // A $350 fee: Stripe Invoicing 0.4% = $1.40, bank transfer 0.8% = $2.80.
  assert.equal(big.invoice_cents, 140);
  assert.equal(big.payment_cents, 280);
  assert.equal(big.net_cents, 35000 - 420);
  assert.equal(sc.prices.readOn, '2026-12-24');
});

test('directory filters by state, hides emails, and labels sample listings', async () => {
  const dir = (await call('GET', '/api/vendors?state=WY&trade=paving')).data;
  assert.ok(dir.total > 0 && dir.vendors.every((v) => v.state === 'WY'));
  assert.equal(dir.vendors[0].email, undefined);
  assert.equal(dir.vendors[0].sample, true);
});

test('unsubscribed vendors stop receiving job emails; daily cap throttles the rest', async () => {
  const v = db.prepare(`SELECT * FROM vendors WHERE source='demo' AND claimed=0 LIMIT 1`).get();
  const { sendMail } = await import('../src/notify.js');
  assert.equal((await fetch(`${base}/api/vendors/unsubscribe/${v.unsub_token}`)).status, 200);
  assert.equal(await sendMail(db, { to: v.email, vendor: db.prepare('SELECT * FROM vendors WHERE id=?').get(v.id), kind: 'opportunity', subject: 's', body: 'b' }), 'skipped_unsubscribed');
  const other = db.prepare('SELECT * FROM vendors WHERE unsubscribed=0 AND id<>? LIMIT 1').get(v.id);
  const results = [];
  for (let i = 0; i < config.maxVendorEmailsPerDay + 2; i++) results.push(await sendMail(db, { to: other.email, vendor: other, kind: 'opportunity', subject: 's', body: 'b' }));
  assert.ok(results.includes('throttled'));
});

test('admin CSV import adds contractors to the live index', async () => {
  const admin = await login('admin@demo.test');
  const before = ctx.vendorIndex.count;
  const csv = 'name,email,phone,trades,lat,lng,city,state,service_radius_km,license_no\n"Lopez, Sons & Co",lopez@example.test,555-0199,paving;cleanup,39.95,-75.16,Philadelphia,PA,30,L-77\nBad Row,,,,,,,,,\n';
  assert.deepEqual((await call('POST', '/api/admin/vendors/import', { token: admin, text: csv })).data, { added: 1, skipped: 1 });
  assert.equal(ctx.vendorIndex.count, before + 1);
});

test('input validation and upload limits', async () => {
  assert.equal((await report({ description: 'short', at: PHILADELPHIA })).status, 400);
  const fd = new FormData();
  fd.append('description', 'A long enough description of a problem in the road.');
  fd.append('lat', '41.88'); fd.append('lng', '-87.63');
  fd.append('media', new Blob(['MZ'], { type: 'application/x-msdownload' }), 'evil.exe');
  assert.equal((await call('POST', '/api/incidents', { form: fd })).status, 415);
  assert.equal((await call('GET', '/api/agency/incidents')).status, 401);
});

// ---------- Report a crime ----------
const CRIME = {
  kind: 'crime', happening_now: 'no', crime_type: 'vehicle_crime', occurred_at: '2026-12-14T23:30:00Z',
  description: 'Someone smashed the rear window of my car and took a backpack with a laptop. Parked on Madison overnight.',
  address: '1400 John F Kennedy Blvd', property: 'Backpack, laptop', value: '$1,200', suspect: 'Grey hoodie, dark sedan, partial plate 7K2',
  report_type: 'formal', relationship: 'victim', signature: 'Sam Rivera', name: 'Sam Rivera', phone: '555-0100', email: 'sam@example.test', attest: 'yes',
};
async function crime(over = {}, at = PHILADELPHIA, photo = true) {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ ...CRIME, ...over })) if (v != null) fd.append(k, v);
  if (at) { fd.append('lat', String(at[0])); fd.append('lng', String(at[1])); }
  if (photo === 'gps') fd.append('media', new Blob([fs.readFileSync(new URL('./fixtures/photo-with-gps.jpg', import.meta.url))], { type: 'image/jpeg' }), 'IMG_0412.jpg');
  else if (photo) fd.append('media', new Blob([PNG], { type: 'image/png' }), 'car.png');
  const r = await call('POST', '/api/incidents', { form: fd });
  await ctx.jobs.idle();
  return r;
}

test('crime: connected police department gets the evidence file by email, with the photo', async () => {
  const r = await crime();
  assert.equal(r.status, 201);
  assert.ok(r.data.packet_token);
  const t = await tracker(r.data.code);
  assert.equal(t.category, 'vehicle_crime');
  assert.equal(t.department, 'Police (non-emergency)');
  assert.equal(t.jurisdiction, 'Philadelphia, PA');
  assert.deepEqual(t.steps.map((s) => `${s.key}:${s.state}`), ['received:done', 'routed:done', 'delivered:done', 'resolved:current']);
  assert.equal(t.media.length, 0, 'evidence is not on the public tracker');
  assert.equal(t.evidence_count, 1);
  const mail = db.prepare("SELECT * FROM outbox WHERE kind='police_packet' ORDER BY id DESC LIMIT 1").get();
  assert.equal(mail.status, 'logged');
  assert.match(mail.subject, /Not an official police report/);
  assert.match(mail.body, /Sam Rivera/);
  assert.deepEqual(JSON.parse(mail.attachments), [`sat-ai-evidence-${r.data.code}.pdf`]);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM outbox WHERE kind='reporter' AND to_email='sam@example.test'").get().c, 1, 'reporter gets a copy');
  const p = await call('GET', `/api/incidents/${r.data.code}/packet?t=${r.data.packet_token}`);
  assert.equal(p.status, 200);
  assert.match(p.data.media[0].sha256, /^[0-9a-f]{64}$/);
  assert.equal(p.data.contact.name, 'Sam Rivera');
  assert.equal((await call('GET', `/api/incidents/${r.data.code}/packet?t=wrongtoken00000000000000`)).status, 404);
  const pdf = await fetch(`${base}/api/incidents/${r.data.code}/packet.pdf?t=${r.data.packet_token}`);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
  S.crimeCode = r.data.code;
});

test('crime: department that has not confirmed an address is never emailed; report is saved', async () => {
  const r = await crime({ crime_type: 'theft', report_type: 'anonymous' }, BAR_HARBOR);
  const t = await tracker(r.data.code);
  assert.match(t.department, /Sheriff/);
  assert.equal(t.held, true);
  assert.equal(t.steps.find((s) => s.key === 'delivered').state, 'held');
  assert.equal(db.prepare("SELECT status FROM outbox WHERE kind='police_packet' ORDER BY id DESC LIMIT 1").get().status, 'held_unverified');
});

test('crime: happening now or someone in danger is stopped with "call 911"', async () => {
  const r = await crime({ happening_now: 'yes' });
  assert.equal(r.status, 422);
  assert.equal(r.data.code, 'call_911');
  assert.equal((await crime({ happening_now: null })).status, 422);
});

test('crime: form validation', async () => {
  assert.equal((await crime({ attest: null })).status, 400, 'must confirm it is true');
  assert.equal((await crime({ crime_type: 'pothole' })).status, 400, 'must be a crime type');
  assert.equal((await crime({ occurred_at: '2099-01-01T00:00:00Z' })).status, 400, 'not in the future');
  assert.equal((await crime({ phone: null, email: null })).status, 400, 'contact needs a phone or email');
  const anon = await crime({ report_type: 'anonymous', name: 'ignored', confirm_email: 'me@example.test' });
  assert.equal(anon.status, 201);
  const p = (await call('GET', `/api/incidents/${anon.data.code}/packet?t=${anon.data.packet_token}`)).data;
  assert.equal(p.contact, null, 'anonymous: no contact details go to police');
  assert.ok(!db.prepare("SELECT body FROM outbox WHERE kind='police_packet' ORDER BY id DESC LIMIT 1").get().body.includes('me@example.test'));
});

test('crime from the general form is routed to police but not emailed', async () => {
  const before = db.prepare("SELECT COUNT(*) c FROM outbox WHERE kind='police_packet'").get().c;
  const t = await tracker((await report({ description: 'Someone stole my bike from the rack outside the library last night.', at: PHILADELPHIA, photo: false })).data.code);
  assert.equal(t.status, 'forwarded');
  assert.equal(t.department, 'Police (non-emergency)');
  assert.equal(db.prepare("SELECT COUNT(*) c FROM outbox WHERE kind='police_packet'").get().c, before);
});

test('police staff see the reporter details and evidence link, and can mark it reviewed', async () => {
  const staff = await login('staff.philadelphia@demo.test');
  const inc = (await queue(staff, 'forwarded')).find((i) => i.code === S.crimeCode);
  const d = (await call('GET', `/api/agency/incidents/${inc.id}`, { token: staff })).data;
  assert.equal(d.crime.contact.phone, '555-0100');
  assert.equal(d.crime.delivered, true);
  assert.ok(d.crime.packet_token);
  assert.equal((await call('POST', `/api/agency/incidents/${inc.id}/resolve`, { token: staff, json: { note: 'Case 26-001234' } })).status, 200);
  const t = await tracker(S.crimeCode);
  assert.equal(t.steps.at(-1).state, 'done');
  assert.ok(t.events.some((e) => /Case 26-001234/.test(e.message)));
});

test('admin connects a sheriff office; its next report is emailed', async () => {
  const admin = await login('admin@demo.test');
  const res = await call('POST', '/api/admin/agency-contacts', { token: admin, text: 'state,place,email,phone,report_url\nME,Hancock County,reports@sheriff.example.test,207-555-0100,https://example.test/report\nZZ,Nowhere,x@example.test,,\n' });
  assert.equal(res.data.updated, 1);
  assert.equal(res.data.unmatched.length, 1);
  const t = await tracker((await crime({ crime_type: 'burglary' }, BAR_HARBOR)).data.code);
  assert.equal(t.held, false);
  assert.ok(t.events.some((e) => e.type === 'delivered'));
  assert.equal(db.prepare("SELECT to_email FROM outbox WHERE kind='police_packet' ORDER BY id DESC LIMIT 1").get().to_email, 'reports@sheriff.example.test');
  assert.equal((await call('POST', '/api/admin/agency-contacts', { token: await login('staff.philadelphia@demo.test'), text: 'a' })).status, 403);
});

test('meta lists crime types', async () => {
  const { data } = await call('GET', '/api/meta');
  assert.deepEqual(data.crimeTypes.map((c) => c.key), ['theft', 'burglary', 'vehicle_crime', 'vandalism', 'fraud', 'other_crime']);
});

test('formal report: named and signed, signature must match the name, relationship required', async () => {
  assert.equal((await crime({ signature: 'Someone Else' })).status, 400);
  assert.equal((await crime({ relationship: null })).status, 400);
  const r = await crime({ relationship: 'witness' }, PHILADELPHIA, 'gps');
  assert.equal(r.status, 201);
  const p = (await call('GET', `/api/incidents/${r.data.code}/packet?t=${r.data.packet_token}`)).data;
  assert.equal(p.report_type, 'formal');
  assert.equal(p.relationship, 'witness');
  assert.equal(p.signature, 'Sam Rivera');
  assert.equal(p.media[0].metadata, 'kept', 'formal reports keep original files, which can be evidence');
  assert.match(db.prepare("SELECT subject FROM outbox WHERE kind='police_packet' ORDER BY id DESC LIMIT 1").get().subject, /^Formal resident report with evidence/);
});

test('anonymous tip: no identity sent, and hidden GPS/camera data is removed from photos', async () => {
  const r = await crime({ report_type: 'anonymous', name: 'Sam Rivera', phone: '555-0100', email: 'sam@example.test', signature: 'Sam Rivera', confirm_email: 'copy@example.test' }, PHILADELPHIA, 'gps');
  assert.equal(r.status, 201);
  const p = (await call('GET', `/api/incidents/${r.data.code}/packet?t=${r.data.packet_token}`)).data;
  assert.equal(p.report_type, 'anonymous');
  assert.equal(p.contact, null);
  assert.equal(p.signature, null);
  assert.equal(p.media[0].metadata, 'removed');
  const stored = fs.readFileSync(path.join(process.env.UPLOAD_DIR, p.media[0].url.split('/').pop()));
  for (const t of ['Exif', 'PhoneModel X', 'taken by Sam']) assert.ok(!stored.includes(Buffer.from(t)), `${t} removed from the stored photo`);
  const mail = db.prepare("SELECT * FROM outbox WHERE kind='police_packet' ORDER BY id DESC LIMIT 1").get();
  assert.match(mail.subject, /^Anonymous tip with evidence/);
  for (const t of ['Sam Rivera', '555-0100', 'sam@example.test', 'copy@example.test']) assert.ok(!mail.body.includes(t), `${t} not sent to police`);
  assert.match(mail.body, /location, time and camera data removed/);
  assert.equal((await tracker(r.data.code)).report_type, 'anonymous');
});

// ---------- Live maps ----------
test('problems map: public problems as points, without descriptions, addresses, codes or private categories', async () => {
  const r = await call('GET', `/api/map/issues?bbox=${PHILADELPHIA[0] - 0.2},${PHILADELPHIA[1] - 0.2},${PHILADELPHIA[0] + 0.2},${PHILADELPHIA[1] + 0.2}`);
  assert.equal(r.status, 200);
  assert.ok(r.data.features.length >= 1);
  const f = r.data.features.find((x) => x.category === 'pothole');
  assert.ok(f && f.place === 'Philadelphia, PA' && f.status_label);
  const json = JSON.stringify(r.data);
  for (const t of ['Main Street', '100 W Madison', 'SAT-', 'reporter', 'description', 'Sam Rivera']) assert.ok(!json.includes(t), `${t} not exposed`);
  assert.ok(r.data.features.every((x) => !['theft', 'burglary', 'vehicle_crime', 'housing_code'].includes(x.category)), 'no crimes or housing complaints');
  const far = await call('GET', '/api/map/issues?bbox=60,-150,61,-149');
  assert.equal(far.data.features.length, 0, 'bounding box filters');
  const done = await call('GET', '/api/map/issues?status=done&bbox=39.7,-75.5,40.3,-74.8');
  assert.ok(done.data.features.every((x) => x.done), 'status filter');
});

test('crime map: counts by area only, never exact spots, times or details', async () => {
  const r = await call('GET', '/api/map/crime?period=30d&bbox=39.7,-75.5,40.3,-74.8');
  assert.ok(r.data.total >= 3, JSON.stringify(r.data));
  for (const c of r.data.cells) {
    assert.deepEqual(Object.keys(c).sort(), ['count', 'lat', 'lng', 'types']);
    assert.ok(Math.abs(c.lat - PHILADELPHIA[0]) < 0.05);
  }
  const json = JSON.stringify(r.data);
  for (const t of ['2026-12', 'Kennedy', 'Sam', 'anonymous', 'formal', 'SAT-']) assert.ok(!json.includes(t), `${t} not exposed`);
  // Two reports a few metres apart land in the same area.
  const cell = r.data.cells.find((c) => c.count >= 2);
  assert.ok(cell, 'nearby reports are grouped');
  const theft = await call('GET', '/api/map/crime?period=30d&type=theft&bbox=39.7,-75.5,40.3,-74.8');
  assert.ok(theft.data.cells.every((c) => Object.keys(c.types).every((k) => k === 'theft')));
});

test('map stream pushes new problems live and crime reports by place only', async () => {
  const read = async (layer, act) => {
    const ac = new AbortController();
    const res = await fetch(`${base}/api/map/stream?layer=${layer}`, { signal: ac.signal });
    const reader = res.body.getReader(); let text = '';
    const pump = (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) break; text += new TextDecoder().decode(value); } } catch { /* aborted */ } })();
    await new Promise((r) => setTimeout(r, 100));
    await act();
    await new Promise((r) => setTimeout(r, 200));
    ac.abort(); await pump;
    return text;
  };
  const issues = await read('issues', () => report({ description: GOOD, at: [PHILADELPHIA[0] + 0.03, PHILADELPHIA[1] - 0.03] }));
  assert.match(issues, /event: ready/);
  const pushed = issues.split('\n').filter((l) => l.startsWith('data: {"id"')).map((l) => JSON.parse(l.slice(6)));
  assert.ok(pushed.length >= 1 && pushed.every((f) => f.place === 'Philadelphia, PA'));
  assert.equal(new Set(pushed.map((f) => f.status)).size, pushed.length, 'one push per status change');
  const crimes = await read('crime', () => crime({ report_type: 'anonymous' }));
  const items = crimes.split('\n').filter((l) => l.startsWith('data: {"label"')).map((l) => JSON.parse(l.slice(6)));
  assert.deepEqual(items, [{ label: 'Vehicle break-in or theft', place: 'Philadelphia, PA' }]);
});

test('map base layer: state outlines and place names by zoom', async () => {
  const states = await call('GET', '/api/map/states');
  assert.equal(states.data.features.length, 51);
  const z4 = (await call('GET', '/api/map/places?zoom=4&bbox=24,-125,50,-66')).data.places;
  assert.ok(z4.length > 20 && z4.every((p) => p.size === 'metro'));
  const z11 = (await call('GET', '/api/map/places?zoom=11&bbox=41.8,-87.8,41.95,-87.55')).data.places;
  assert.ok(z11.some((p) => p.name === 'Oak Park'));
});

test('drawn map: national data and street tiles are served, cached and well formed', async () => {
  const nat = await fetch(`${base}/basemap/national.json`);
  assert.equal(nat.status, 200);
  assert.match(nat.headers.get('cache-control'), /max-age=604800/);
  const n = await nat.json();
  assert.ok(n.scale > 0 && n.land.length && n.water.length && n.roads.length);
  const index = await (await fetch(`${base}/basemap/streets/index.json`)).json();
  assert.equal(index.z, 12);
  assert.ok(index.coverage8.length && index.tiles > 0);
  // Chicago's Loop is zoom-12 tile 1050/1522; its streets come with names and classes.
  const t = await (await fetch(`${base}/basemap/streets/12/1050/1522.json`)).json();
  const names = new Set(t.names);
  for (const street of ['N State St', 'W Congress Pkwy']) assert.ok(names.has(street), street);
  assert.ok(t.roads.every(([cls, i, e]) => cls >= 1 && cls <= 5 && i < t.names.length && e.length % 2 === 0));
  let x = 0; let y = 0;
  for (const [, , e] of t.roads.slice(0, 50)) { x = 0; y = 0; for (let i = 0; i < e.length; i += 2) { x += e[i]; y += e[i + 1]; assert.ok(x / 1e5 > -87.75 && x / 1e5 < -87.5 && y / 1e5 > 41.8 && y / 1e5 < 41.95); } }
  assert.equal((await call('GET', '/api/meta')).data.map.streetsUrl, 'https://valmar100.github.io/sat-ai/streets', 'nationwide tiles on GitHub Pages by default');
  const csp = (await fetch(`${base}/`)).headers.get('content-security-policy');
  assert.match(csp, /connect-src[^;]*https:\/\/valmar100\.github\.io/, 'the tile host is allowed by the security policy');
  const { securityPolicy } = await import('../src/mapproviders.js');
  assert.match(securityPolicy('drawn', 'n', ['https://tiles.example.org']), /connect-src 'self' https:\/\/tiles\.example\.org;/, 'a CDN for street tiles is allowed');
});

test('street tiles from Census TIGER/Line: the builder reads TIGER files into tiles', async (t) => {
  const { spawnSync } = await import('node:child_process');
  if (spawnSync('python3', ['-c', 'import shapely, shapefile']).status !== 0) return t.skip('needs python3 with shapely and pyshp');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sat-tiles-'));
  const r = spawnSync('python3', ['tools/build_streets.py', '--states', 'IL', '--raw', 'test/fixtures/tiger', '--no-download', '--out', out], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const tile = JSON.parse(fs.readFileSync(path.join(out, '12', '1051', '1522.json'), 'utf8'));
  const classes = new Set(tile.roads.map(([c]) => c));
  for (const c of [1, 2, 3, 4, 5]) assert.ok(classes.has(c), `class ${c} (expressway, state route, county route, local, ramp)`);
  assert.ok(!tile.names.includes('Lakefront Trail'), 'walkways are left out');
  assert.deepEqual(tile.parks.map(([k]) => k), ['park'], 'parks kept, hospitals left out');
  assert.ok(tile.water.length && tile.land.length);
  assert.deepEqual(tile.credits, ['US Census Bureau TIGER/Line']);
  const index = JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8'));
  assert.deepEqual(index.coverage8, ['65:95']);
  const bit = (m, x, y) => { const i = (y & 15) * 16 + (x & 15); return (parseInt(m[i >> 2], 16) >> (i & 3)) & 1; };
  assert.equal(bit(index.tiles8['65:95'], 1051, 1522), 1, 'index lists the tile that exists');
  assert.equal(index.tiles, Object.values(index.tiles8).reduce((n, m) => n + [...m].reduce((k, h) => k + parseInt(h, 16).toString(2).replace(/0/g, '').length, 0), 0), 'mask bits match the tile count');
  const roads = tile.roads.length;
  const named = (n) => tile.roads.filter(([, i]) => tile.names[i] === n).length;
  assert.equal(named('County Line Rd'), 1, 'a road listed in both counties is drawn once');
  assert.equal(named('Test Neighbor St'), 1, "the neighbouring county's own roads are read too");

  // Packing for a CDN: two state builds that share a tile merge into one gzip tile.
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'sat-site-'));
  const p = spawnSync('python3', ['tools/pack_streets.py', '--gzip', '--out', site, out, out], { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  const zlib = await import('node:zlib');
  const packed = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(site, '12', '1051', '1522.json.gz'))).toString());
  assert.equal(packed.roads.length, roads * 2, 'roads from both builds');
  assert.equal(packed.land.length, tile.land.length, 'shoreline outline kept once');
  assert.ok(packed.roads.every(([, i]) => typeof packed.names[i] === 'string'), 'name indexes still point at names');
  const pidx = JSON.parse(fs.readFileSync(path.join(site, 'index.json'), 'utf8'));
  assert.equal(pidx.gzip, true);
  assert.equal(pidx.tiles, index.tiles);
});

test('map providers: choosing one, Apple tokens, and each security policy', async () => {
  const { resolveProvider, securityPolicy, appleToken, mapMeta } = await import('../src/mapproviders.js');
  const crypto = await import('node:crypto');
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const apple = { appleMapsTeamId: 'TEAM123456', appleMapsKeyId: 'KEY1234567', appleMapsPrivateKey: pem.replace(/\n/g, '\\n'), publicUrl: 'https://sat-ai.example.gov/some/path' };
  const warnings = [];
  const pick = (c) => resolveProvider({ ...c }, (w) => warnings.push(w));
  assert.equal(pick({}), 'drawn');
  assert.equal(pick({ googleMapsKey: 'g', azureMapsKey: 'a' }), 'google', 'Google first when several are set');
  assert.equal(pick({ ...apple, azureMapsKey: 'a' }), 'apple');
  assert.equal(pick({ azureMapsKey: 'a' }), 'azure');
  assert.equal(pick({ mapProvider: 'Microsoft', googleMapsKey: 'g', azureMapsKey: 'a' }), 'azure', 'MAP_PROVIDER wins; microsoft means Azure Maps');
  assert.equal(pick({ mapProvider: 'apple', googleMapsKey: 'g' }), 'drawn', 'named service without credentials');
  assert.equal(pick({ mapProvider: 'yandex', googleMapsKey: 'g' }), 'drawn');
  assert.equal(pick({ mapProvider: 'off', googleMapsKey: 'g' }), 'drawn');
  assert.equal(warnings.length, 2);

  // Apple token: ES256, signed with the key, limited to this site's origin, short-lived.
  const now = Date.UTC(2026, 11, 16, 12);
  const token = appleToken(apple, now);
  const [h64, p64, sig] = token.split('.');
  const header = JSON.parse(Buffer.from(h64, 'base64url'));
  const claims = JSON.parse(Buffer.from(p64, 'base64url'));
  assert.deepEqual(header, { alg: 'ES256', kid: 'KEY1234567', typ: 'JWT' });
  assert.equal(claims.iss, 'TEAM123456');
  assert.equal(claims.origin, 'https://sat-ai.example.gov');
  assert.equal(claims.exp - claims.iat, 1800);
  assert.equal(claims.iat, now / 1000);
  assert.ok(crypto.verify('sha256', Buffer.from(`${h64}.${p64}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')), 'signature checks out');
  assert.equal(appleToken({ appleMapsToken: 'made-in-account' }), 'made-in-account');
  assert.deepEqual(mapMeta('apple', apple), { provider: 'apple', google: null, apple: { tokenUrl: '/api/map/apple-token' }, azure: null });
  assert.ok(!JSON.stringify(mapMeta('apple', apple)).includes('PRIVATE'), 'the signing key never goes to the browser');

  const policy = (p) => Object.fromEntries(securityPolicy(p, 'N0NCE').split('; ').map((d) => [d.split(' ')[0], d]));
  const drawn = policy('drawn');
  assert.equal(drawn['script-src'], "script-src 'self'");
  assert.ok(!drawn['worker-src'] && !/unsafe/.test(Object.values(drawn).join()));
  const ap = policy('apple');
  assert.match(ap['script-src'], /'nonce-N0NCE' 'strict-dynamic'/);
  assert.doesNotMatch(ap['script-src'], /unsafe-eval/);
  assert.match(ap['img-src'], /https:\/\/\*\.apple-mapkit\.com https:\/\/\*\.ls\.apple\.com/);
  assert.match(ap['connect-src'], /\*\.apple-mapkit\.com/);
  assert.equal(ap['worker-src'], 'worker-src blob:');
  const az = policy('azure');
  assert.match(az['style-src'], /'unsafe-inline' https:\/\/atlas\.microsoft\.com/);
  assert.match(az['connect-src'], /https:\/\/atlas\.microsoft\.com/);
  assert.ok(!az['frame-src']);
  assert.match(policy('google')['script-src'], /unsafe-eval/);
  for (const p of ['drawn', 'google', 'apple', 'azure']) assert.equal(policy(p)['frame-ancestors'], "frame-ancestors 'none'");

  // A server set up for Apple hands out tokens; one that isn't, doesn't.
  assert.equal((await fetch(`${base}/api/map/apple-token`)).status, 404);
  Object.assign(config, { appleMapsTeamId: apple.appleMapsTeamId, appleMapsKeyId: apple.appleMapsKeyId, appleMapsPrivateKey: apple.appleMapsPrivateKey });
  try {
    const db2 = openDb(':memory:'); seed(db2);
    const srv = await new Promise((r) => { const s2 = createApp(db2).app.listen(0, () => r(s2)); });
    const b2 = `http://127.0.0.1:${srv.address().port}`;
    try {
      const m2 = await (await fetch(`${b2}/api/meta`)).json();
      assert.equal(m2.map.provider, 'apple');
      const t = await fetch(`${b2}/api/map/apple-token`);
      assert.equal(t.headers.get('cache-control'), 'no-store');
      const [th, tp, ts] = (await t.text()).split('.');
      assert.ok(crypto.verify('sha256', Buffer.from(`${th}.${tp}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(ts, 'base64url')));
      assert.match((await fetch(`${b2}/`)).headers.get('content-security-policy'), /apple-mapkit/);
    } finally { srv.close(); }
  } finally { Object.assign(config, { appleMapsTeamId: '', appleMapsKeyId: '', appleMapsPrivateKey: '' }); }
});

test('Google Maps: off without a key, on with one, with a matching security policy', async () => {
  const meta = (await call('GET', '/api/meta')).data;
  assert.equal(meta.map.google, null);
  const plain = await fetch(`${base}/`);
  assert.match(plain.headers.get('content-security-policy'), /script-src 'self'/);
  assert.doesNotMatch(plain.headers.get('content-security-policy'), /\*\.googleapis|google\.com|unsafe/);

  config.googleMapsKey = 'test-browser-key';
  try {
    const db2 = openDb(':memory:'); seed(db2);
    const made = createApp(db2);
    const srv = await new Promise((r) => { const s2 = made.app.listen(0, () => r(s2)); });
    const b2 = `http://127.0.0.1:${srv.address().port}`;
    try {
      const m2 = await (await fetch(`${b2}/api/meta`)).json();
      assert.deepEqual(m2.map.google, { key: 'test-browser-key', mapId: 'DEMO_MAP_ID' });
      assert.equal(m2.map.provider, 'google');
      const page = await fetch(`${b2}/`);
      const csp = page.headers.get('content-security-policy');
      const nonce = csp.match(/'nonce-([^']+)'/)[1];
      assert.match(csp, /'strict-dynamic'/);
      assert.match(csp, /img-src[^;]*https:\/\/\*\.googleapis\.com/);
      assert.match(csp, /connect-src[^;]*https:\/\/\*\.googleapis\.com/);
      assert.match(csp, /frame-ancestors 'none'/);
      assert.equal(page.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
      const html = await page.text();
      const scripts = html.match(/<script[^>]*>/g);
      assert.ok(scripts.length >= 2 && scripts.every((t) => t.includes(`nonce="${nonce}"`)));
      const again = (await fetch(`${b2}/`)).headers.get('content-security-policy');
      assert.notEqual(again.match(/'nonce-([^']+)'/)[1], nonce, 'nonce changes per request');
    } finally { srv.close(); }
  } finally { config.googleMapsKey = ''; }
});
