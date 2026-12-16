import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadGeodata } from '../src/geodata.js';
import { buildCatalog } from '../src/catalog.js';
import { createGeoIndex } from '../src/geoindex.js';
import { applyPublicContacts, cleanEmail, fromOverpass, fromWikidata, matchContacts } from '../src/publiccontacts.js';

const read = (f) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url)));
const { data, polygons } = loadGeodata();
const fresh = () => buildCatalog(data, polygons);
const cat = fresh();
const geo = createGeoIndex({ jurisdictions: cat.jurisdictions, polygons });
const records = [...fromOverpass(read('osm-police.sample.json')), ...fromWikidata(read('wikidata-police.sample.json'))];
const { contacts, report } = matchContacts(records, cat, geo);
const find = (place, office) => contacts.find((c) => c.place === place && c.office === office);

test('email cleanup', () => {
  assert.equal(cleanEmail('mailto:Info@Agency.example.test'), 'info@agency.example.test');
  assert.equal(cleanEmail('a@x.example.test; b@x.example.test'), 'a@x.example.test');
  assert.equal(cleanEmail('noreply@x.example.test'), null);
  assert.equal(cleanEmail('not-an-email'), null);
});

test('city police: matched by location and name, headquarters preferred, agency-level record preferred', () => {
  const boise = find('Boise', 'police');
  assert.ok(boise);
  assert.equal(boise.source, 'wikidata', 'Wikidata agency record wins over the OSM station at the same spot');
  assert.equal(boise.email, 'chief@boise-pd.example.test');
  assert.ok(!contacts.some((c) => c.email.startsWith('west@')), 'district station not chosen');
});

test('sheriff: matched to the named county', () => {
  assert.equal(find('Ada County', 'sheriff')?.email, 'info@adasheriff.example.test');
  assert.equal(find('Presidio County', 'sheriff')?.email, 'sheriff@presidio.example.test');
});

test('small-town police get matched too', () => {
  const marfa = find('Marfa', 'police');
  assert.equal(marfa?.email, 'pd@marfa.example.test');
  assert.equal(marfa.county, 'Presidio County');
});

test('state police, campus police, unnamed stations, no-reply, bad emails, wrong names and foreign records are skipped', () => {
  const emails = contacts.map((c) => c.email);
  for (const bad of ['d3@isp.example.test', 'dps@bsu.example.test', 'station@example.test', 'noreply@boise-pd.example.test', 'info@tps.example.test', 'pd@meridian.example.test']) {
    assert.ok(!emails.includes(bad), bad);
  }
  assert.equal(report.input, 13);
  assert.equal(report.matched, 4);
  assert.ok(report.not_local >= 2 && report.name_mismatch >= 2 && report.outside_us >= 1 && report.no_email >= 2, JSON.stringify(report));
});

test('applying contacts sets public addresses and creates a police office for a small town', () => {
  const c = fresh();
  const r = applyPublicContacts(c, contacts);
  assert.equal(r.applied, 4);
  assert.equal(r.created, 1);
  const marfa = c.places.find((p) => p.state === 'TX' && p.name === 'Marfa');
  const dept = c.departments.find((d) => d.jurisdiction_id === marfa.id && d.categories.includes('theft'));
  assert.equal(dept.email, 'pd@marfa.example.test');
  assert.equal(dept.public_email_source, 'OpenStreetMap');
  assert.equal(dept.verified, 0, 'public addresses are never marked confirmed');
});
