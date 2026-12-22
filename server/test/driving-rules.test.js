// Drivers report rules that need no database or server: the form's safety stops and which agency a road goes to.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { validateDrivingForm, suggestRoadType } = await import('../src/drivingform.js');
const { matchSpecialAgency } = await import('../src/drivingroute.js');
const { STATE_POLICE, trafficDepartments } = await import('../src/trafficagencies.js');
const { CATEGORIES, DRIVING_CATEGORIES } = await import('../src/ai.js');
const { issueVisible, crimeVisible } = await import('../src/maplayers.js');

const OK = {
  happening_now: 'no', reporter_place: 'stopped', driving_type: 'aggressive_driving', road_type: 'highway', road: 'I-95 northbound',
  occurred_at: new Date(Date.now() - 600000).toISOString(), report_type: 'anonymous', attest: 'yes',
};
const v = (over) => validateDrivingForm({ ...OK, ...over });

test('drivers form: the five kinds of report exist and are never sent to contractors', () => {
  assert.deepEqual(DRIVING_CATEGORIES, ['aggressive_driving', 'impaired_driving', 'wrong_way', 'unsafe_driving', 'crash']);
  for (const k of DRIVING_CATEGORIES) assert.equal(CATEGORIES[k].trade, null);
});

test('drivers form: driver still near you or anyone in danger means call 911', () => {
  assert.equal(v({ happening_now: 'yes' }).error.code, 'call_911');
  assert.equal(v({ happening_now: undefined }).error.code, 'call_911');
});

test('drivers form: never while driving; stopped, passenger or on foot only', () => {
  assert.equal(v({ reporter_place: 'driving' }).error.code, 'pull_over');
  assert.equal(v({ reporter_place: undefined }).error.code, 'pull_over');
  for (const p of ['stopped', 'passenger', 'not_in_vehicle']) assert.ok(v({ reporter_place: p }).value, p);
});

test('drivers form: a crash with anyone hurt or a vehicle needing a tow means call 911', () => {
  assert.equal(v({ driving_type: 'crash' }).error.code, 'call_911', 'both crash questions must be answered no');
  assert.equal(v({ driving_type: 'crash', injuries: 'yes', towing: 'no' }).error.code, 'call_911');
  assert.equal(v({ driving_type: 'crash', injuries: 'no', towing: 'yes' }).error.code, 'call_911');
  assert.ok(v({ driving_type: 'crash', injuries: 'no', towing: 'no' }).value);
});

test('drivers form: validation and clean-up of plate, state and direction', () => {
  assert.equal(v({ driving_type: 'theft' }).error.status, 400);
  assert.equal(v({ road_type: 'dirt' }).error.status, 400);
  assert.equal(v({ occurred_at: '2099-01-01T00:00:00Z' }).error.status, 400);
  assert.equal(v({ attest: null }).error.status, 400);
  assert.equal(v({ report_type: 'formal', name: 'Sam Rivera', phone: '555-0100', relationship: 'witness', signature: 'Someone Else' }).error.status, 400);
  const ok = v({ plate: 'abc-1234<script>', plate_state: 'pa', direction: 'sideways', transit_vehicle: 'yes' }).value.crime;
  assert.equal(ok.plate, 'ABC-1234SCRI', 'plate keeps letters, digits, spaces and dashes, 12 characters at most');
  assert.equal(ok.plate_state, 'PA');
  assert.equal(ok.direction, null);
  assert.equal(ok.transit_vehicle, true);
  assert.equal(ok.form, 'driving');
  assert.equal(v({ plate_state: 'Pennsylvania' }).value.crime.plate_state, null);
});

test('road names suggest a kind of road', () => {
  assert.equal(suggestRoadType('I-95 near exit 22'), 'highway');
  assert.equal(suggestRoadType('Schuylkill Expressway (I-76)'), 'highway');
  assert.equal(suggestRoadType('PA Turnpike eastbound'), 'toll');
  assert.equal(suggestRoadType('Walt Whitman Bridge'), 'bridge');
  assert.equal(suggestRoadType('Broad St at Girard Ave'), 'local');
  assert.equal(suggestRoadType(''), '');
});

test('special agencies: SEPTA, DRPA bridges, the Turnpike and Troop K in Philadelphia', () => {
  const philly = { name: 'Philadelphia', kind: 'city' };
  const m = (o) => matchSpecialAgency({ state: 'PA', place: philly, county: { name: 'Philadelphia County' }, lat: 39.9526, lng: -75.1652, roadType: 'local', roadText: '', transit: false, ...o })?.key || null;
  assert.equal(m({ transit: true }), 'pa_septa_police');
  assert.equal(m({ transit: true, place: { name: 'Pittsburgh', kind: 'city' }, county: { name: 'Allegheny County' } }), null, 'SEPTA only in its five counties');
  assert.equal(m({ roadText: 'Ben Franklin Bridge westbound' }), 'drpa_police');
  assert.equal(m({ lat: 39.9059, lng: -75.129, roadType: 'bridge' }), 'drpa_police', 'on the Walt Whitman Bridge by location');
  assert.equal(m({ state: 'NJ', roadText: 'Betsy Ross Bridge' }), 'drpa_police', 'DRPA bridges from the New Jersey side too');
  assert.equal(m({ roadText: 'PA Turnpike near King of Prussia' }), 'pa_turnpike_troop_t');
  assert.equal(m({ roadType: 'toll' }), 'pa_turnpike_troop_t', 'other toll roads in Pennsylvania are the Turnpike');
  assert.equal(m({ roadType: 'highway' }), 'pa_troop_k_philadelphia');
  assert.equal(m({ roadType: 'highway', place: { name: 'Harrisburg', kind: 'city' }, county: { name: 'Dauphin County' } }), null, 'elsewhere: the statewide State Police');
  assert.equal(m({ roadType: 'local' }), null, 'city streets: city police');
  assert.equal(m({ state: 'TX', roadType: 'toll' }), null);
});

test('every state but Hawaii has a state police or highway patrol, added after all other departments', () => {
  const codes = ['AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY'];
  assert.deepEqual(codes.filter((c) => !STATE_POLICE[c]), ['HI']);
  const cat = { states: [...codes, 'DC'].map((state, i) => ({ id: i + 1, state })), departments: [{ id: 900 }] };
  const added = trafficDepartments(cat);
  assert.equal(added.length, 49 + 4);
  assert.ok(added.every((d) => d.id > 900 && d.verified === 0 && /\.test$/.test(d.email)), 'placeholders only, never emailed until confirmed');
});

test('driving reports stay off both public maps', () => {
  const row = { kind: 'driving', category: 'impaired_driving', status: 'forwarded', location_precision: 'gps', lat: 39.95, lng: -75.16 };
  assert.equal(issueVisible(row), false);
  assert.equal(crimeVisible(row), false);
  assert.equal(issueVisible({ ...row, kind: 'issue' }), false, 'even if the kind were lost');
});
