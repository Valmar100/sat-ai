// Pure, deterministic catalog: turns the place dataset into jurisdictions, departments and
// sample contractors. Used by the server seed and by the in-browser preview (single source of truth).

export const SIZE_LABELS = {
  metro: 'Major city', large: 'Large city', mid: 'City', town: 'Small city or town', county: 'County', state: 'State',
};
export const SIZE_ORDER = ['metro', 'large', 'mid', 'town', 'county'];

import { CRIME_CATEGORIES } from './ai.js';

const PUBLIC_WORKS = ['pothole', 'streetlight', 'graffiti', 'litter', 'illegal_dumping', 'damaged_signage', 'water_leak', 'equipment_breakdown'];

// Placeholder thresholds (cents) above which a formal procurement reference is required.
const THRESHOLD = { metro: 2500000, large: 2500000, mid: 1000000, town: 500000, county: 1000000, state: 5000000 };

// Department structure by size. Real governments differ; agencies edit these after onboarding.
const DEPARTMENTS = {
  metro: [
    ['Public Works', 'publicworks', ['pothole', 'damaged_signage']],
    ['Street Lighting', 'lighting', ['streetlight']],
    ['Sanitation and Graffiti Abatement', 'sanitation', ['litter', 'illegal_dumping', 'graffiti']],
    ['Water Utility', 'water', ['water_leak']],
    ['Facilities and Fleet', 'facilities', ['equipment_breakdown']],
    ['Police (non-emergency)', 'police', CRIME_CATEGORIES],
    ['Housing and Code Enforcement', 'codes', ['housing_code', 'other']],
  ],
  large: [
    ['Public Works', 'publicworks', ['pothole', 'damaged_signage', 'streetlight']],
    ['Sanitation', 'sanitation', ['litter', 'illegal_dumping', 'graffiti']],
    ['Water Utility', 'water', ['water_leak']],
    ['Facilities', 'facilities', ['equipment_breakdown']],
    ['Police (non-emergency)', 'police', CRIME_CATEGORIES],
    ['Code Enforcement', 'codes', ['housing_code', 'other']],
  ],
  mid: [
    ['Public Works', 'publicworks', PUBLIC_WORKS],
    ['Police (non-emergency)', 'police', CRIME_CATEGORIES],
    ['Community Development', 'development', ['housing_code', 'other']],
  ],
  // Small places: one town office; crime reports fall through to the county sheriff.
  town: [['Town Office and Public Works', 'townhall', [...PUBLIC_WORKS, 'housing_code', 'other']]],
  county: [
    ['County Public Works', 'publicworks', PUBLIC_WORKS],
    ['County Sheriff (non-emergency)', 'sheriff', CRIME_CATEGORIES],
    ['County Planning and Code Enforcement', 'planning', ['housing_code', 'other']],
  ],
  state: [['Department of Transportation', 'dot', ['pothole', 'damaged_signage', 'streetlight', 'litter', 'illegal_dumping']]],
};

const TRADE_NAMES = {
  paving: 'Paving & Asphalt', electrical: 'Electric', graffiti_removal: 'Surface Restoration', cleanup: 'Site Cleanup',
  plumbing: 'Plumbing & Drain', signage: 'Sign & Traffic', equipment_repair: 'Equipment Service',
};
const PREFIX = ['Apex', 'Cornerstone', 'Ironbridge', 'Prairie', 'Summit', 'Keystone', 'Harbor', 'Northline', 'Redwood', 'Bluegrass', 'Granite', 'Lakeshore'];

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function rng(seed) {
  let a = seed;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// data = parsed places.json, polygons = parsed us-states.json
export function buildCatalog(data, polygons) {
  const jurisdictions = [];
  const departments = [];
  let jid = 0; let did = 0;

  const addDepts = (j, tier, domain) => {
    for (const [name, local, cats] of DEPARTMENTS[tier]) {
      departments.push({ id: ++did, jurisdiction_id: j.id, name, email: `${local}@${domain}.sat-ai-demo.test`, categories: cats, procurement_threshold_cents: THRESHOLD[tier], verified: 0, phone: null, report_url: null });
    }
  };

  const stateRows = data.states.map(([code, name]) => {
    let minX = 180; let minY = 90; let maxX = -180; let maxY = -90;
    for (const poly of polygons[code]) for (const [x, y] of poly[0]) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
    const j = { id: ++jid, name: code === 'DC' ? 'District of Columbia' : `State of ${name}`, state: code, kind: 'state', size: 'state', lat: (minY + maxY) / 2, lng: (minX + maxX) / 2, radius_km: 0, population: null, county_id: null, county_name: null };
    jurisdictions.push(j);
    const dot = code === 'DC' ? 'District Department of Transportation' : `${name} Department of Transportation`;
    departments.push({ id: ++did, jurisdiction_id: j.id, name: dot, email: `dot@${slug(name)}.sat-ai-demo.test`, categories: DEPARTMENTS.state[0][2], procurement_threshold_cents: THRESHOLD.state, verified: 0, phone: null, report_url: null });
    return j;
  });

  const countyRows = data.counties.map(([si, name, lat, lng, r]) => {
    const st = data.states[si][0];
    const isDC = st === 'DC';
    const label = isDC ? 'District of Columbia' : /city$/i.test(name) || /(county|parish|borough|census area|municipality)$/i.test(name) ? name
      : st === 'LA' ? `${name} Parish` : st === 'AK' ? `${name} Borough` : `${name} County`;
    const j = { id: ++jid, name: label, state: st, kind: 'county', size: 'county', lat, lng, radius_km: r, population: null, county_id: null, county_name: null };
    jurisdictions.push(j);
    if (!isDC) addDepts(j, 'county', `${slug(label)}-${st.toLowerCase()}`);
    return j;
  });

  const placeRows = data.places.map(([si, ci, name, lat, lng, pop]) => {
    const st = data.states[si][0];
    const size = !pop ? 'town' : pop >= 500000 ? 'metro' : pop >= 100000 ? 'large' : 'mid';
    const density = 600 * ((pop || 0) / 50000) ** 0.45;
    const r = pop ? Math.max(2.5, Math.min(25, Math.sqrt(pop / (Math.PI * density)))) : 5;
    const county = countyRows[ci];
    const j = { id: ++jid, name, state: st, kind: size === 'town' ? 'town' : 'city', size, lat, lng, radius_km: Math.round(r * 100) / 100, population: pop || null, county_id: county.id, county_name: county.name };
    jurisdictions.push(j);
    addDepts(j, size, `${slug(name)}-${st.toLowerCase()}${size === 'town' ? `-${county.id}` : ''}`);
    return j;
  });

  // Sample contractors: city-based firms plus two regional firms per county so rural towns get matches.
  const rand = rng(42);
  const vendors = [];
  let vid = 0; let n = 0;
  const addVendor = (place, trades, label, radius) => {
    const prefix = PREFIX[n++ % PREFIX.length];
    const name = `${prefix} ${label} (${place.name}, ${place.state})`;
    vendors.push({
      id: ++vid, name, email: `bids@${slug(`${prefix}-${label}-${place.name}-${place.state}`)}-${vid}.sat-ai-demo.test`, phone: null, website: null,
      trades, lat: place.lat + (rand() - 0.5) * 0.06, lng: place.lng + (rand() - 0.5) * 0.06, city: place.name, state: place.state,
      service_radius_km: radius, license_no: `DEMO-${100000 + vid}`, license_verified: rand() > 0.3 ? 1 : 0, source: 'demo', claimed: 0,
      unsubscribed: 0, unsub_token: `demo${vid.toString(36)}${Math.floor(rand() * 1e9).toString(36)}`,
      rating: Math.round((3.6 + rand() * 1.4) * 10) / 10, completed_jobs: Math.floor(rand() * 80), stripe_account_id: null,
    });
    return vid;
  };
  const byKey = {};
  for (const p of placeRows) {
    if (p.size === 'town') continue;
    const copies = p.size === 'metro' ? 2 : 1;
    const radius = p.size === 'metro' ? 45 : p.size === 'large' ? 35 : 30;
    for (const trade of Object.keys(TRADE_NAMES)) {
      for (let k = 1; k <= copies; k++) byKey[`${p.state}|${p.name}|${trade}|${k}`] = addVendor(p, [trade], TRADE_NAMES[trade], radius);
    }
  }
  for (const c of countyRows) {
    if (c.state === 'DC') continue;
    const base = { name: c.name, state: c.state, lat: c.lat, lng: c.lng };
    const radius = Math.max(60, Math.min(150, c.radius_km + 20));
    addVendor(base, ['paving', 'cleanup', 'signage', 'graffiti_removal', 'equipment_repair'], 'General Contracting', radius);
    addVendor(base, ['electrical', 'plumbing'], 'Electric & Plumbing', radius);
  }

  return { jurisdictions, departments, vendors, byKey, states: stateRows, counties: countyRows, places: placeRows };
}
