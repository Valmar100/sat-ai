// The pretend server's answers for demo mode (see demo.js). Pure, so the tests run it in plain Node.
export const STEP_MS = 15000;

export const CATS = [
  ['pothole', /pothole/i, 'Pothole or road damage', 'Streets Department'],
  ['streetlight', /streetlight/i, 'Streetlight or signal out', 'Street Lighting'],
  ['litter', /litter|trash/i, 'Litter buildup', 'Sanitation'],
  ['illegal_dumping', /dumping/i, 'Illegal dumping', 'Sanitation'],
  ['graffiti', /graffiti/i, 'Graffiti', 'Graffiti removal'],
  ['water_leak', /water leak|hydrant/i, 'Water leak or main break', 'Water Department'],
  ['damaged_signage', /sign/i, 'Damaged or missing sign', 'Traffic Engineering'],
];
const DRIVE = { aggressive_driving: 'Aggressive or reckless driving', impaired_driving: 'Possible drunk or drugged driving', wrong_way: 'Wrong-way driving', unsafe_driving: 'Other unsafe or illegal driving', crash: 'Crash' };
const ISSUE_STEPS = [['received', 'Report received'], ['triaged', 'AI triage'], ['routed', 'Sent to the right office'], ['bidding', 'Open for contractor bids'], ['awarded', 'Contractor selected'], ['completed', 'Work completed'], ['resolved', 'Resolved']];
const DRIVE_STEPS = [['received', 'Report received'], ['routed', 'Matched to the police for that road'], ['delivered', 'Evidence file sent to police'], ['resolved', 'Reviewed by police']];
const ISSUE_STATUS = ['Received', 'Received', 'With the responsible office', 'Open for bids', 'Contractor selected', 'Work done, awaiting approval', 'Resolved'];
const DRIVE_STATUS = ['Received', 'With the responsible office', 'With the responsible office', 'Resolved'];
export const PLACES = [['Philadelphia', 'PA'], ['Pittsburgh', 'PA'], ['New York', 'NY'], ['Boise', 'ID'], ['Burlington', 'VT'], ['Springfield', 'IL'], ['Springfield', 'MA'], ['Portland', 'OR'], ['Portland', 'ME']];

// Pure, so the tests can check it: what the pretend server shows for a saved report at a given time.
export function demoTracker(code, r, now = Date.now()) {
  const drive = r.kind === 'driving';
  const steps = drive ? DRIVE_STEPS : ISSUE_STEPS;
  const n = Math.min(steps.length - 1, Math.max(0, Math.floor((now - r.at) / STEP_MS)));
  const cat = drive ? null : CATS[r.cat];
  const label = drive ? DRIVE[r.type] || 'Driving report' : cat ? cat[2] : 'Other problem';
  const office = drive ? 'Local police (demo)' : `${cat ? cat[3] : 'City services'} (demo)`;
  const shown = n >= (drive ? 1 : 2);
  const msg = {
    received: `Report received${r.files ? ` with ${r.files} photo${r.files > 1 ? 's' : ''}` : ''}`, triaged: `AI triage: ${label}`,
    routed: `Sent to ${office}`, bidding: 'Open for bids from local contractors', awarded: 'A local contractor was selected',
    completed: 'The contractor marked the work done', delivered: 'Evidence file saved for the police', resolved: drive ? 'Reviewed by police' : 'The office marked it fixed',
  };
  return {
    code, status_label: (drive ? DRIVE_STATUS : ISSUE_STATUS)[n], category_label: label, address: r.place || null,
    department: shown ? office : null, jurisdiction: shown ? r.place || 'your city' : null, emergency: false, terminal: null,
    steps: steps.map(([key, l], i) => ({ key, label: l, state: i < n || (i === n && i === steps.length - 1) ? 'done' : i === n ? 'current' : 'todo' })),
    media: [], events: steps.slice(0, n + 1).map(([key], i) => ({ at: new Date(r.at + i * STEP_MS).toISOString(), message: msg[key] })),
  };
}

