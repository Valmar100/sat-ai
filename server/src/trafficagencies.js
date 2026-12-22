// Police who take Drivers reports: state police or highway patrol for each state, plus a few agencies with
// their own roads (toll roads, bridges, transit). Pure, shared by the server seed and the in-browser preview.
//
// None of these agencies publishes an email address for driving reports, so every address here is a .test
// placeholder and SAT.ai holds (saves) reports for them instead of emailing. Reporters see the agency's own phone
// number or web page. An agency that confirms an intake address is connected the same way as police for crime
// reports: platform admin -> Connect police and sheriff offices (CSV with an "office" column), which marks it verified.
import { DRIVING_CATEGORIES } from './ai.js';

// Names are general knowledge, not checked one by one; agencies confirm their details at onboarding.
export const STATE_POLICE = {
  AL: 'Alabama State Troopers (ALEA)', AK: 'Alaska State Troopers', AZ: 'Arizona Department of Public Safety (Highway Patrol)',
  AR: 'Arkansas State Police', CA: 'California Highway Patrol', CO: 'Colorado State Patrol', CT: 'Connecticut State Police',
  DE: 'Delaware State Police', FL: 'Florida Highway Patrol', GA: 'Georgia State Patrol', ID: 'Idaho State Police',
  IL: 'Illinois State Police', IN: 'Indiana State Police', IA: 'Iowa State Patrol', KS: 'Kansas Highway Patrol',
  KY: 'Kentucky State Police', LA: 'Louisiana State Police', ME: 'Maine State Police', MD: 'Maryland State Police',
  MA: 'Massachusetts State Police', MI: 'Michigan State Police', MN: 'Minnesota State Patrol', MS: 'Mississippi Highway Patrol',
  MO: 'Missouri State Highway Patrol', MT: 'Montana Highway Patrol', NE: 'Nebraska State Patrol', NV: 'Nevada State Police (Highway Patrol)',
  NH: 'New Hampshire State Police', NJ: 'New Jersey State Police', NM: 'New Mexico State Police', NY: 'New York State Police',
  NC: 'North Carolina State Highway Patrol', ND: 'North Dakota Highway Patrol', OH: 'Ohio State Highway Patrol',
  OK: 'Oklahoma Highway Patrol', OR: 'Oregon State Police', PA: 'Pennsylvania State Police', RI: 'Rhode Island State Police',
  SC: 'South Carolina Highway Patrol', SD: 'South Dakota Highway Patrol', TN: 'Tennessee Highway Patrol',
  TX: 'Texas Department of Public Safety (Highway Patrol)', UT: 'Utah Highway Patrol', VT: 'Vermont State Police',
  VA: 'Virginia State Police', WA: 'Washington State Patrol', WV: 'West Virginia State Police', WI: 'Wisconsin State Patrol',
  WY: 'Wyoming Highway Patrol',
};
// Contact details read on the agency's own site (December 2026). Others are left empty until they onboard.
export const STATE_POLICE_CONTACTS = {
  PA: { phone: null, report_url: 'https://www.pa.gov/agencies/psp/contact-psp/psp-troop-directory' },
};
// Hawaii has no state highway patrol and DC is policed by its own Metropolitan Police: highway reports there go local.

// In Pennsylvania, the State Police patrol municipalities that have no police department of their own
// (county sheriffs there mostly serve the courts). Elsewhere such places fall back to the county sheriff.
export const STATE_POLICE_COVERS_TOWNS = new Set(['PA']);

const near = (lat, lng, km) => ({ lat, lng, km });

// Checked in this order. A rule matches on any of: road (name pattern), near (circles, for bridges),
// roadTypeAlone (the road type by itself), counties (with roadTypes), transit (the reporter says it was a public bus, trolley or train).
// Phones and pages were read on each agency's own site in December 2026 (see README "Drivers report").
export const SPECIAL_AGENCIES = [
  {
    key: 'pa_septa_police', states: ['PA'], name: 'SEPTA Transit Police',
    transit: true, counties: ['Philadelphia', 'Bucks', 'Chester', 'Delaware', 'Montgomery'],
    phone: '215-580-8111 (emergencies on SEPTA); text a tip to 215-234-1911', report_url: 'https://go.elerts.com/septa',
    why: 'The report is about a SEPTA vehicle, so it goes to SEPTA Transit Police',
  },
  {
    key: 'drpa_police', states: ['PA', 'NJ'], name: 'Delaware River Port Authority Police',
    road: /\b(ben(jamin)? franklin|walt whitman|betsy ross|commodore barry) bridge\b/i,
    near: [near(39.9531, -75.1340, 1.6), near(39.9059, -75.1290, 1.6), near(39.9873, -75.0574, 1.4), near(39.8281, -75.3762, 1.6)],
    roadTypes: ['bridge'],
    phone: 'Ben Franklin Bridge (856) 968-3301, Walt Whitman Bridge (215) 218-3701, Betsy Ross Bridge (856) 317-5901, Commodore Barry Bridge (856) 241-4801',
    report_url: 'https://www.drpa.org/police/',
    why: 'This is on a Delaware River Port Authority bridge, so it goes to DRPA Police',
  },
  {
    key: 'pa_turnpike_troop_t', states: ['PA'], name: 'Pennsylvania State Police, Troop T (Pennsylvania Turnpike)',
    // Nearly every toll road in Pennsylvania is the Turnpike (DRPA's toll bridges are matched above).
    road: /\b(turnpike|tpke?|I-276|northeast extension)\b/i, roadTypes: ['toll'], roadTypeAlone: true,
    phone: '*11 from a phone on the Turnpike', report_url: 'https://www.pa.gov/agencies/psp/contact-psp/psp-troop-directory/troop-t',
    why: 'The Pennsylvania Turnpike is patrolled by State Police Troop T',
  },
  {
    key: 'pa_troop_k_philadelphia', states: ['PA'], name: 'Pennsylvania State Police, Troop K (Philadelphia station)',
    counties: ['Philadelphia'], roadTypes: ['highway'],
    phone: '215-452-5216', report_url: 'https://www.pa.gov/agencies/psp/contact-psp/psp-troop-directory/troop-k',
    why: 'Interstates and expressways in Philadelphia are patrolled by State Police Troop K',
  },
];

export const statePoliceKey = (code) => `state_police_${code.toLowerCase()}`;

// Adds the traffic police departments to a catalog (from buildCatalog). They go after every other department,
// so the ids of existing departments never change. Each sits under its state's jurisdiction.
export function trafficDepartments(cat) {
  let did = cat.departments.reduce((m, d) => Math.max(m, d.id), 0);
  const out = [];
  const stateRow = (code) => cat.states.find((s) => s.state === code);
  for (const s of cat.states) {
    if (!STATE_POLICE[s.state]) continue;
    out.push({ id: ++did, jurisdiction_id: s.id, name: STATE_POLICE[s.state], email: `statepolice@${s.state.toLowerCase()}.sat-ai-demo.test`, categories: DRIVING_CATEGORIES, procurement_threshold_cents: 0, verified: 0, phone: STATE_POLICE_CONTACTS[s.state]?.phone || null, report_url: STATE_POLICE_CONTACTS[s.state]?.report_url || null, traffic_key: statePoliceKey(s.state) });
  }
  for (const a of SPECIAL_AGENCIES) {
    const s = stateRow(a.states[0]);
    if (!s) continue;
    out.push({ id: ++did, jurisdiction_id: s.id, name: a.name, email: `${a.key.replace(/_/g, '-')}@sat-ai-demo.test`, categories: DRIVING_CATEGORIES, procurement_threshold_cents: 0, verified: 0, phone: a.phone, report_url: a.report_url, traffic_key: a.key });
  }
  cat.departments.push(...out);
  return out;
}
