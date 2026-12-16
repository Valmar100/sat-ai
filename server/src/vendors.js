import crypto from 'node:crypto';
import { haversineKm, validPoint } from './geo.js';
import { now } from './events.js';

const CELL = 0.25; // degrees, roughly 28 km of latitude
const cellKey = (trade, lat, lng) => `${trade}|${Math.floor(lat / CELL)}|${Math.floor(lng / CELL)}`;

// Local Vendor Database, served from memory.
// All vendors are loaded at boot into a per-trade spatial grid, so a match is a handful of hash
// lookups plus a small distance filter: no network or disk I/O on the hot path (typically well under
// a millisecond for tens of thousands of vendors). "Zero latency" in practice means sub-millisecond;
// at multi-million-vendor scale swap this class for Redis GEO or PostGIS behind the same interface.
export class VendorIndex {
  constructor(db) { this.db = db; this.rebuild(); }

  rebuild() {
    this.grid = new Map();
    this.count = 0;
    this.maxRadius = 25; // grows to the largest service radius loaded
    for (const v of this.db.prepare('SELECT * FROM vendors').all()) {
      v.trades = JSON.parse(v.trades);
      this.maxRadius = Math.max(this.maxRadius, v.service_radius_km);
      for (const t of v.trades) {
        const k = cellKey(t, v.lat, v.lng);
        if (!this.grid.has(k)) this.grid.set(k, []);
        this.grid.get(k).push(v);
      }
      this.count++;
    }
  }

  match({ trade, lat, lng, limit = 10 }) {
    const started = performance.now();
    const ci = Math.floor(lat / CELL);
    const cj = Math.floor(lng / CELL);
    const spanLat = Math.ceil(this.maxRadius / (111 * CELL));
    const spanLng = Math.ceil(this.maxRadius / (111 * CELL * Math.max(Math.cos((lat * Math.PI) / 180), 0.2)));
    const out = [];
    for (let i = ci - spanLat; i <= ci + spanLat; i++) {
      for (let j = cj - spanLng; j <= cj + spanLng; j++) {
        const bucket = this.grid.get(`${trade}|${i}|${j}`);
        if (!bucket) continue;
        for (const v of bucket) {
          const d = haversineKm(lat, lng, v.lat, v.lng);
          if (d > v.service_radius_km) continue;
          // Lower is better: proximity relative to service area, then rating.
          out.push({ vendor: v, distanceKm: d, score: (d / v.service_radius_km) * 0.6 + (1 - v.rating / 5) * 0.4 });
        }
      }
    }
    out.sort((a, b) => a.score - b.score);
    return { matches: out.slice(0, limit), ms: performance.now() - started };
  }
}

// Fields safe to show in the public directory (no email, no unsubscribe token).
export const publicVendor = (v) => ({
  id: v.id, name: v.name, phone: v.phone, website: v.website, trades: typeof v.trades === 'string' ? JSON.parse(v.trades) : v.trades,
  city: v.city, state: v.state, service_radius_km: v.service_radius_km, rating: v.rating,
  completed_jobs: v.completed_jobs, license_verified: !!v.license_verified, claimed: !!v.claimed, sample: v.source === 'demo',
});

// Minimal RFC-4180-ish CSV parser (quoted fields, escaped quotes, CRLF).
export function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}

// Import vendors from a CSV you are licensed to use: a state contractor-licensing board export,
// a city business-license registry from an open-data portal, a purchased dataset, or your own
// outreach list. Columns: name,email,phone,website,trades(;-separated),lat,lng,city,state,service_radius_miles (or service_radius_km),license_no
export function importVendorsCsv(db, text, source = 'csv') {
  const [header, ...rows] = parseCsv(text);
  const col = Object.fromEntries(header.map((h, i) => [h.trim().toLowerCase(), i]));
  for (const need of ['name', 'trades', 'lat', 'lng']) if (!(need in col)) throw new Error(`CSV is missing column "${need}"`);
  const ins = db.prepare(`INSERT INTO vendors(name,email,phone,website,trades,lat,lng,city,state,service_radius_km,license_no,source,unsub_token,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  let added = 0; let skipped = 0;
  db.transaction(() => {
    for (const r of rows) {
      const get = (k) => (k in col ? (r[col[k]] || '').trim() : '');
      const lat = Number(get('lat')); const lng = Number(get('lng'));
      const trades = get('trades').split(';').map((t) => t.trim()).filter(Boolean);
      if (!get('name') || !trades.length || !validPoint(lat, lng)) { skipped++; continue; }
      ins.run(get('name'), get('email') || null, get('phone') || null, get('website') || null, JSON.stringify(trades), lat, lng,
        get('city') || null, get('state') || null, Number(get('service_radius_miles')) > 0 ? Math.round(Number(get('service_radius_miles')) * 1.609344 * 100) / 100 : Number(get('service_radius_km')) || 24.14, get('license_no') || null, source,
        crypto.randomBytes(12).toString('hex'), now());
      added++;
    }
  })();
  return { added, skipped };
}
