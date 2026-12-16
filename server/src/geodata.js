import fs from 'node:fs';

const read = (name) => JSON.parse(fs.readFileSync(new URL(`../geodata/${name}`, import.meta.url), 'utf8'));
let cache = null;
// Parsed places.json + us-states.json (see geodata/SOURCES.md), plus public police contacts
// (geodata/police-contacts.json, built by tools/import_police_contacts.mjs; POLICE_CONTACTS overrides the path).
export function loadGeodata() {
  if (!cache) {
    const file = process.env.POLICE_CONTACTS || new URL('../geodata/police-contacts.json', import.meta.url);
    const police = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { contacts: [] };
    cache = { data: read('places.json'), polygons: read('us-states.json'), police };
  }
  return cache;
}
