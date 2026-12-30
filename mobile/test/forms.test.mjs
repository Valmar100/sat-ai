// What the app sends must pass the server's own checks. Runs in plain Node (22+), no install needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROBLEMS, DRIVING, PLACES, ROADS, issueReport, drivingReport, suggestRoadType } from '../src/forms.js';
import { validateDrivingForm, suggestRoadType as serverSuggest } from '../../server/src/drivingform.js';
import { DRIVING_CATEGORIES, CATEGORIES } from '../../server/src/ai.js';

test('every quick pick is a real server category and makes a long enough description', () => {
  for (const p of PROBLEMS) {
    if (p.key === 'other') continue;
    assert.ok(CATEGORIES[p.key], p.key);
    const r = issueReport({ problem: p.key });
    assert.ok(r.description.length >= 10 && r.description.length <= 2000, p.key);
  }
});

test('problem report: nothing picked, or "something else" with too few words, is refused in plain words', () => {
  assert.match(issueReport({}).error, /Tap what the problem is/);
  assert.match(issueReport({ problem: 'other', details: 'bad' }).error, /few words/);
  assert.equal(issueReport({ problem: 'other', details: 'Fallen tree blocking the sidewalk' }).description, 'Fallen tree blocking the sidewalk');
  assert.equal(issueReport({ problem: 'pothole', details: '  near   the bus stop ' }).description, 'Pothole in the road. near the bus stop');
});

test('driving choices match the server lists', () => {
  assert.deepEqual(DRIVING.map((d) => d.key).sort(), [...DRIVING_CATEGORIES].sort());
  for (const p of PLACES) assert.ok(['stopped', 'passenger', 'not_in_vehicle'].includes(p.key));
  for (const r of ROADS) assert.ok(['local', 'highway', 'toll', 'bridge'].includes(r.key));
  for (const road of ['I-95 north', 'Pennsylvania Turnpike', 'Ben Franklin Bridge', 'Market St', 'Schuylkill Expressway', '']) assert.equal(suggestRoadType(road), serverSuggest(road), road);
});

test('every driving report the app sends passes the server form check as an anonymous tip', () => {
  for (const d of DRIVING) for (const p of PLACES) for (const r of ROADS) {
    const out = drivingReport({ type: d.key, danger: 'no', place: p.key, roadType: r.key, road: 'I-95', details: 'Silver sedan weaving', truthful: true });
    assert.ok(out.fields, `${d.key}/${p.key}/${r.key}`);
    const v = validateDrivingForm(out.fields);
    assert.ok(v.value, `${d.key}/${p.key}/${r.key}: ${v.error?.message}`);
    assert.equal(v.value.crime.report_type, 'anonymous');
    assert.equal(v.value.contact, null);
    assert.ok(out.fields.description.length >= 10);
  }
});

test('driving report: danger or a crash with someone hurt stops at 911, and nothing is sent', () => {
  assert.deepEqual(drivingReport({ type: 'wrong_way', danger: 'yes' }), { call911: true });
  assert.deepEqual(drivingReport({ type: 'crash', danger: 'yes' }), { call911: true });
  assert.match(drivingReport({ type: 'crash' }).error, /hurt/);
  assert.match(drivingReport({ type: 'wrong_way', danger: 'no', place: 'stopped', roadType: 'local' }).error, /Tick the box/);
  assert.match(drivingReport({ type: 'wrong_way', danger: 'no', place: 'stopped' }).error, /kind of road/);
  // The road name alone picks the road type when they don't tap one.
  assert.equal(drivingReport({ type: 'wrong_way', danger: 'no', place: 'stopped', road: 'I-76', truthful: true }).fields.road_type, 'highway');
});

test('a spot marked while moving keeps its own time', () => {
  const at = '2026-12-20T15:04:00.000Z';
  const out = drivingReport({ type: 'aggressive_driving', danger: 'no', place: 'stopped', roadType: 'local', truthful: true, at });
  assert.equal(out.fields.occurred_at, at);
  assert.equal(validateDrivingForm(out.fields, Date.parse(at) + 3600e3).value.crime.occurred_at, at);
});

test('demo mode: a report walks through its steps over time and ends resolved', async () => {
  const { demoTracker } = await import('../src/demoTracker.js');
  const at = Date.parse('2026-12-30T12:00:00Z');
  const r = { kind: 'issue', cat: 0, at, files: 1, place: 'Philadelphia, PA' };
  const t0 = demoTracker('SAT-AAAA-BBBB', r, at);
  assert.equal(t0.category_label, 'Pothole or road damage');
  assert.equal(t0.steps[0].state, 'current');
  assert.equal(t0.department, null);
  const t2 = demoTracker('SAT-AAAA-BBBB', r, at + 31000);
  assert.equal(t2.steps[2].state, 'current');
  assert.match(t2.department, /demo/);
  const end = demoTracker('SAT-AAAA-BBBB', r, at + 3600e3);
  assert.ok(end.steps.every((s) => s.state === 'done'));
  assert.equal(end.status_label, 'Resolved');
  const d = demoTracker('SAT-CCCC-DDDD', { kind: 'driving', type: 'wrong_way', at }, at + 20000);
  assert.equal(d.category_label, 'Wrong-way driving');
  assert.equal(d.steps.length, 4);
});
