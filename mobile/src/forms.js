// Pure helpers for the two report forms: what the app sends to the SAT.ai server.
// No React or Expo imports, so the tests run them in plain Node against the server's own checks.

// One tap picks the problem. The words match what the server's sorter looks for, so the report
// lands in the right category even with no extra detail.
export const PROBLEMS = [
  { key: 'pothole', label: 'Pothole', text: 'Pothole in the road' },
  { key: 'streetlight', label: 'Light out', text: 'Streetlight is out' },
  { key: 'litter', label: 'Trash', text: 'Trash or litter piling up' },
  { key: 'illegal_dumping', label: 'Dumping', text: 'Illegal dumping of junk or furniture' },
  { key: 'graffiti', label: 'Graffiti', text: 'Graffiti on a wall or building' },
  { key: 'water_leak', label: 'Water leak', text: 'Water leak or broken hydrant' },
  { key: 'damaged_signage', label: 'Broken sign', text: 'Street sign is damaged or missing' },
  { key: 'other', label: 'Something else', text: '' },
];

export const DRIVING = [
  { key: 'aggressive_driving', label: 'Reckless driving' },
  { key: 'impaired_driving', label: 'Possible drunk driver' },
  { key: 'wrong_way', label: 'Wrong-way driver' },
  { key: 'unsafe_driving', label: 'Other unsafe driving' },
  { key: 'crash', label: 'Crash' },
];
export const PLACES = [
  { key: 'stopped', label: 'I pulled over' },
  { key: 'passenger', label: "I'm a passenger" },
  { key: 'not_in_vehicle', label: "I wasn't in a car" },
];
export const ROADS = [
  { key: 'local', label: 'Street' },
  { key: 'highway', label: 'Highway' },
  { key: 'toll', label: 'Toll road' },
  { key: 'bridge', label: 'Bridge or tunnel' },
];

// Same rules as the server's suggestRoadType, so typing "I-95" picks Highway for them.
export function suggestRoadType(road) {
  const r = String(road || '');
  if (!r.trim()) return '';
  if (/\b(turnpike|tpke?|toll ?(road|way)|I-276|northeast extension)\b/i.test(r)) return 'toll';
  if (/\b(bridge|tunnel)\b/i.test(r)) return 'bridge';
  if (/\b(interstate|I-?\s?\d+|expressway|expy|freeway|fwy|parkway|pkwy|beltway|bypass|highway \d+|state route \d+|SR[- ]?\d+)\b/i.test(r)) return 'highway';
  return 'local';
}

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

// Problem report. Returns { description } or { error } in plain words.
export function issueReport({ problem, details }) {
  const p = PROBLEMS.find((x) => x.key === problem);
  if (!p) return { error: 'Tap what the problem is.' };
  const extra = clean(details);
  if (p.key === 'other' && extra.length < 10) return { error: 'Tell us what the problem is in a few words.' };
  const description = [p.text, extra].filter(Boolean).join('. ').slice(0, 2000);
  return { description };
}

// Driving report, always sent as an anonymous tip: nothing that names the person goes to police.
// Returns { fields } for the multipart form, or { error }, or { call911: true } when the app must stop
// and point to 911 (the server refuses those too).
export function drivingReport({ type, danger, place, road, roadType, details, truthful, at }) {
  const t = DRIVING.find((x) => x.key === type);
  if (!t) return { error: 'Tap what you saw.' };
  if (danger === 'yes') return { call911: true };
  if (danger !== 'no') return { error: type === 'crash' ? 'Tell us if anyone is hurt or a car can’t be driven.' : 'Tell us if the driver is still near you.' };
  if (!PLACES.some((x) => x.key === place)) return { error: 'Tell us where you are now.' };
  const kind = roadType || suggestRoadType(road);
  if (!ROADS.some((x) => x.key === kind)) return { error: 'Tap what kind of road it was.' };
  if (!truthful) return { error: 'Tick the box to confirm this is true.' };
  const extra = clean(details);
  const roadText = clean(road);
  const description = [`${t.label} seen${roadText ? ` on ${roadText}` : ''}`, extra].filter(Boolean).join('. ').slice(0, 2000);
  const fields = {
    happening_now: 'no', reporter_place: place, driving_type: type,
    occurred_at: at || new Date().toISOString(), road_type: kind, description, report_type: 'anonymous', attest: 'yes',
  };
  if (roadText) fields.road = roadText.slice(0, 120);
  if (type === 'crash') { fields.injuries = 'no'; fields.towing = 'no'; }
  return { fields };
}

// Plain words for a report's status, short enough for one line on the home screen.
export function shortStatus(t) {
  if (!t) return 'Checking…';
  return t.status_label || 'Received';
}
