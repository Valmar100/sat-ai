// Police and sheriff email addresses from public, openly licensed sources.
//   OpenStreetMap (ODbL 1.0): amenity=police features tagged email or contact:email
//   Wikidata (CC0): items with an email address (P968) and coordinates (P625)
// Pure functions, shared by the import tool, the server seed and the in-browser preview.
//
// A wrong match would send someone's crime report to the wrong office, so matching is strict:
// the record must sit in the right state and its name must contain the city, town or county name.
// Anything else is left unmatched rather than guessed.
import { CRIME_CATEGORIES } from './ai.js';

export const SOURCES = {
  osm: { label: 'OpenStreetMap', license: 'ODbL 1.0', attribution: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' },
  wikidata: { label: 'Wikidata', license: 'CC0 1.0', attribution: 'Wikidata', url: 'https://www.wikidata.org/wiki/Wikidata:Licensing' },
};

const EMAIL = /^[^\s@,;<>()]+@[^\s@,;<>()]+\.[a-z]{2,}$/i;
const NO_REPLY = /^(no-?reply|do-?not-?reply|donotreply|mailer-daemon|postmaster)@/i;
// Not local city police or county sheriffs.
const SKIP = /state (police|patrol|trooper)|highway patrol|department of public safety\b(?!.*(city|town|village))|university|college|campus|school|transit|airport|port authority|\bfederal\b|\bfbi\b|\bdea\b|\batf\b|u\.?s\.? marshal|border patrol|customs|park ranger|national park|military|army|navy|air force|coast guard|game warden|fish and wildlife|railroad|hospital|capitol police|housing authority/i;
const SHERIFF = /sheriff/i;
const POLICEISH = /police|sheriff|public safety|constable|marshal/i;
const BRANCH = /district|precinct|substation|sub-station|station \d|division|bureau|unit\b|beat\b|zone \d|area \d|annex|storefront|mini|satellite|\b\d+(st|nd|rd|th)\b/i;

export const cleanEmail = (raw) => {
  const e = String(raw || '').trim().replace(/^mailto:/i, '').split(/[;,\s]+/)[0].toLowerCase();
  return EMAIL.test(e) && !NO_REPLY.test(e) ? e : null;
};

export const norm = (s) => String(s || '').toLowerCase()
  .replace(/[’']/g, '').replace(/\bst\.?\s/g, 'saint ').replace(/\bft\.?\s/g, 'fort ').replace(/\bmt\.?\s/g, 'mount ')
  .replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const hasWords = (hay, needle) => ` ${norm(hay)} `.includes(` ${norm(needle)} `);
const countyBase = (name) => norm(name).replace(/ (county|parish|borough|census area|municipality|city and borough)$/, '');

// Overpass API JSON -> records
export function fromOverpass(json) {
  return (json.elements || []).map((el) => {
    const t = el.tags || {};
    const lat = el.lat ?? el.center?.lat; const lng = el.lon ?? el.center?.lon;
    return {
      source: 'osm', source_id: `${el.type}/${el.id}`, source_url: `https://www.openstreetmap.org/${el.type}/${el.id}`,
      name: t.name || t.official_name || '', operator: t.operator || '', city: t['addr:city'] || '', state: (t['addr:state'] || '').toUpperCase(),
      email: cleanEmail(t.email || t['contact:email']), phone: t.phone || t['contact:phone'] || null, website: t.website || t['contact:website'] || null, lat, lng,
    };
  });
}

// Wikidata SPARQL JSON -> records
export function fromWikidata(json) {
  return (json.results?.bindings || []).map((b) => {
    const m = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(b.coord?.value || '');
    const id = (b.item?.value || '').split('/').pop();
    return {
      source: 'wikidata', source_id: id, source_url: b.item?.value || '',
      name: b.itemLabel?.value || '', operator: '', city: '', state: '',
      email: cleanEmail(b.email?.value), phone: null, website: b.website?.value || null,
      lat: m ? Number(m[2]) : NaN, lng: m ? Number(m[1]) : NaN,
    };
  });
}

// records + catalog (from buildCatalog) + geo (createGeoIndex) -> { contacts, report }
export function matchContacts(records, cat, geo) {
  const report = { input: records.length, no_email: 0, not_local: 0, outside_us: 0, name_mismatch: 0, matched: 0, duplicates: 0 };
  const best = new Map();
  const counties = new Map(cat.counties.map((c) => [c.id, c]));
  for (const r of records) {
    if (!r.email) { report.no_email++; continue; }
    const text = `${r.name} ${r.operator}`;
    if (!POLICEISH.test(text) || SKIP.test(text)) { report.not_local++; continue; }
    if (!Number.isFinite(r.lat) || !Number.isFinite(r.lng)) { report.outside_us++; continue; }
    const hit = geo.resolve(r.lat, r.lng);
    if (!hit) { report.outside_us++; continue; }
    let target = null;
    if (SHERIFF.test(text)) {
      // Sheriff: the county it sits in, and the record must name that county.
      const county = counties.get(hit.countyId);
      if (county && hasWords(text, countyBase(county.name))) target = { j: county, office: 'sheriff' };
      else {
        const named = cat.counties.find((c) => c.state === hit.state.state && hasWords(text, countyBase(c.name)) && /county|parish/i.test(text));
        if (named) target = { j: named, office: 'sheriff' };
      }
    } else {
      // City or town police: the place it sits in (or near), and the record's own name must include that place.
      const candidates = [hit.place, ...cat.places.filter((p) => p.state === hit.state.state && hasWords(text, p.name))]
        .filter(Boolean)
        .filter((p) => hasWords(text, p.name))
        .map((p) => ({ p, d: Math.hypot(p.lat - r.lat, (p.lng - r.lng) * Math.cos((r.lat * Math.PI) / 180)) * 111 }))
        .filter((x) => x.d <= Math.max(5, x.p.radius_km * 1.5))
        .sort((a, b) => a.d - b.d);
      if (candidates[0]) target = { j: candidates[0].p, office: 'police' };
    }
    if (!target) { report.name_mismatch++; continue; }
    // Prefer headquarters over district stations, Wikidata (agency-level) over OSM, then the closest.
    const score = (BRANCH.test(r.name) ? 10 : 0) + (r.source === 'osm' ? 1 : 0) + Math.min(5, Math.hypot(target.j.lat - r.lat, target.j.lng - r.lng) * 20);
    const key = `${target.j.id}|${target.office}`;
    const prev = best.get(key);
    if (prev) report.duplicates++;
    if (!prev || score < prev.score) best.set(key, { score, target, r });
  }
  const contacts = [...best.values()].map(({ target: { j, office }, r }) => ({
    state: j.state, place: j.name, kind: j.kind === 'county' ? 'county' : 'place', county: j.kind === 'county' ? null : j.county_name, office,
    name: r.name, email: r.email, phone: r.phone, website: r.website, source: r.source, source_id: r.source_id, source_url: r.source_url,
  })).sort((a, b) => a.state.localeCompare(b.state) || a.place.localeCompare(b.place));
  report.matched = contacts.length;
  return { contacts, report };
}

// Puts matched contacts onto the catalog's departments. Small towns get their own police office
// when a public address exists for one; otherwise their crime reports go to the county sheriff.
export function applyPublicContacts(cat, contacts) {
  let applied = 0; let created = 0;
  let maxId = cat.departments.reduce((m, d) => Math.max(m, d.id), 0);
  for (const c of contacts || []) {
    const j = c.kind === 'county'
      ? cat.counties.find((x) => x.state === c.state && x.name === c.place)
      : cat.places.find((x) => x.state === c.state && x.name === c.place && (!c.county || x.county_name === c.county));
    if (!j) continue;
    let dept = cat.departments.find((d) => d.jurisdiction_id === j.id && d.categories.includes('theft'));
    if (!dept && c.office === 'police' && j.kind !== 'county') {
      dept = { id: ++maxId, jurisdiction_id: j.id, name: 'Police (non-emergency)', email: null, categories: CRIME_CATEGORIES, procurement_threshold_cents: 500000, verified: 0, phone: null, report_url: null };
      cat.departments.push(dept); created++;
    }
    if (!dept) continue;
    Object.assign(dept, {
      email: c.email, phone: dept.phone || c.phone || null, public_email_source: SOURCES[c.source]?.label || c.source, public_email_url: c.source_url,
    });
    applied++;
  }
  return { applied, created };
}
