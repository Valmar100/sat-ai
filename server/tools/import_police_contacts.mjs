// Builds geodata/police-contacts.json from public, openly licensed sources:
//   OpenStreetMap via the Overpass API (ODbL)  and  Wikidata via its SPARQL endpoint (CC0).
//
//   node tools/import_police_contacts.mjs                 # download both, then match
//   node tools/import_police_contacts.mjs --osm a.json --wikidata b.json   # use files you saved
//
// Needs network access to overpass-api.de and query.wikidata.org. Re-run regularly: addresses change.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGeodata } from '../src/geodata.js';
import { buildCatalog } from '../src/catalog.js';
import { createGeoIndex } from '../src/geoindex.js';
import { SOURCES, fromOverpass, fromWikidata, matchContacts } from '../src/publiccontacts.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, '..', 'geodata', 'police-contacts.json');
const RAW = path.join(here, '..', 'geodata', 'raw');
const UA = 'SAT.ai police-contact importer (https://github.com/your-org/sat-ai; contact: set CONTACT_EMAIL)';

export const OVERPASS_QUERY = `[out:json][timeout:600];
area["ISO3166-1"="US"][admin_level=2]->.us;
(
  nwr["amenity"="police"]["email"](area.us);
  nwr["amenity"="police"]["contact:email"](area.us);
);
out center tags;`;

// Law enforcement agencies (Q732717) and police (Q35535), and their subclasses, in the US, with an email.
export const WIKIDATA_QUERY = `SELECT ?item ?itemLabel ?email ?coord ?website WHERE {
  VALUES ?cls { wd:Q732717 wd:Q35535 }
  ?item wdt:P31/wdt:P279* ?cls; wdt:P17 wd:Q30; wdt:P968 ?email; wdt:P625 ?coord.
  OPTIONAL { ?item wdt:P856 ?website. }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}`;

const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : null; };
const ua = process.env.CONTACT_EMAIL ? UA.replace('set CONTACT_EMAIL', process.env.CONTACT_EMAIL) : UA;

async function download(url, init, file) {
  const res = await fetch(url, { ...init, headers: { 'User-Agent': ua, Accept: 'application/json', ...(init.headers || {}) }, signal: AbortSignal.timeout(900000) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  const text = await res.text();
  fs.mkdirSync(RAW, { recursive: true });
  fs.writeFileSync(file, text);
  return JSON.parse(text);
}

async function main() {
  const osmFile = arg('osm'); const wdFile = arg('wikidata');
  const osm = osmFile ? JSON.parse(fs.readFileSync(osmFile, 'utf8'))
    : await download('https://overpass-api.de/api/interpreter', { method: 'POST', body: new URLSearchParams({ data: OVERPASS_QUERY }) }, path.join(RAW, 'osm-police.json'));
  const wd = wdFile ? JSON.parse(fs.readFileSync(wdFile, 'utf8'))
    : await download(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(WIKIDATA_QUERY)}`, {}, path.join(RAW, 'wikidata-police.json'));
  const { data, polygons } = loadGeodata();
  const cat = buildCatalog(data, polygons);
  const geo = createGeoIndex({ jurisdictions: cat.jurisdictions, polygons });
  const records = [...fromOverpass(osm), ...fromWikidata(wd)];
  const { contacts, report } = matchContacts(records, cat, geo);
  const out = {
    generated_at: new Date().toISOString(),
    sources: Object.values(SOURCES),
    note: 'Publicly listed addresses. Offices have not confirmed them with SAT.ai. Re-run tools/import_police_contacts.mjs to refresh.',
    report, contacts,
  };
  fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
  console.log(`Records: ${report.input}. Matched offices: ${report.matched} (police ${contacts.filter((c) => c.office === 'police').length}, sheriff ${contacts.filter((c) => c.office === 'sheriff').length}).`);
  console.log(`Skipped: ${report.no_email} without a usable email, ${report.not_local} not local police or sheriff, ${report.name_mismatch} whose name did not match the place, ${report.outside_us} outside the 50 states and DC. ${report.duplicates} duplicates collapsed.`);
  console.log(`Wrote ${path.relative(process.cwd(), OUT)}. Restart the server with a fresh database (or run the admin import) to apply.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e.message); process.exit(1); });
