// What the two public maps may show. Pure functions shared by the server and the in-browser preview,
// so the privacy rules are the same everywhere.
//
// Problems map: one point per report, at its exact spot, because the problem is in a public place.
//   Never shows the description, address, photos, reporter or report code.
//   Leaves out crimes, driving reports, housing complaints (often a private home), and reports without an exact location.
// Crime map: never one point per report. Reports are counted in cells about 650 m across and shown
//   only as counts by type for a period, with no times, addresses, descriptions or report types,
//   so a single report cannot be traced to a home or to the person who sent it.
import { CATEGORIES } from './ai.js';

export const ISSUE_HIDDEN = new Set(['housing_code', 'other']);
const ISSUE_SKIP_STATUS = new Set(['duplicate', 'rejected', 'unrouted']);
export const ISSUE_DONE = new Set(['paid', 'resolved']);
export const CRIME_CELL_DEG = 0.006; // about 650 m north-south
export const PERIODS = { '1d': 1, '7d': 7, '30d': 30 };

export const isCrimeCat = (c) => Boolean(CATEGORIES[c]?.crime);

// Driving reports (plates, vehicles, people's movements) never appear on either public map.
export const isDrivingCat = (c) => Boolean(CATEGORIES[c]?.driving);

export function issueVisible(inc) {
  return inc.kind !== 'crime' && inc.kind !== 'driving' && inc.category && !isCrimeCat(inc.category) && !isDrivingCat(inc.category) && !ISSUE_HIDDEN.has(inc.category)
    && !ISSUE_SKIP_STATUS.has(inc.status) && inc.location_precision === 'gps' && Number.isFinite(inc.lat);
}

// extra: { place, department, bids, statusLabel }
export function issueFeature(inc, extra) {
  return {
    id: inc.id, lat: Math.round(inc.lat * 1e5) / 1e5, lng: Math.round(inc.lng * 1e5) / 1e5,
    category: inc.category, label: CATEGORIES[inc.category]?.label || 'Report',
    status: inc.status, status_label: extra.statusLabel, done: ISSUE_DONE.has(inc.status),
    place: extra.place || null, department: extra.department || null, bids: extra.bids || 0,
    reported: inc.created_at, updated: inc.updated_at, emergency: !!inc.emergency,
  };
}

export const inBox = (lat, lng, b) => !b || (lat >= b.s && lat <= b.n && lng >= b.w && lng <= b.e);

export function parseBbox(q) {
  const v = String(q || '').split(',').map(Number);
  if (v.length !== 4 || v.some((x) => !Number.isFinite(x))) return null;
  const [s, w, n, e] = v;
  return { s: Math.max(-90, s), w: Math.max(-180, w), n: Math.min(90, n), e: Math.min(180, e) };
}

export function crimeVisible(inc) {
  return inc.category && isCrimeCat(inc.category) && !['duplicate', 'unrouted'].includes(inc.status) && Number.isFinite(inc.lat);
}

const cellOf = (lat, lng) => {
  const i = Math.floor(lat / CRIME_CELL_DEG);
  const w = CRIME_CELL_DEG / Math.max(0.2, Math.cos(((i + 0.5) * CRIME_CELL_DEG * Math.PI) / 180));
  const j = Math.floor(lng / w);
  return { key: `${i}|${j}`, lat: (i + 0.5) * CRIME_CELL_DEG, lng: (j + 0.5) * w };
};

// rows: crime incidents (lat, lng, category, created_at). Returns cells with counts by type.
export function crimeCells(rows, { period = '7d', type = '', bbox = null, nowMs = Date.now() } = {}) {
  const days = PERIODS[period] || 7;
  const since = nowMs - days * 864e5;
  const cells = new Map();
  let total = 0;
  for (const r of rows) {
    if (!crimeVisible(r) || Date.parse(r.created_at) < since || (type && r.category !== type)) continue;
    const c = cellOf(r.lat, r.lng);
    if (!inBox(c.lat, c.lng, bbox)) continue;
    if (!cells.has(c.key)) cells.set(c.key, { lat: Math.round(c.lat * 1e4) / 1e4, lng: Math.round(c.lng * 1e4) / 1e4, count: 0, types: {} });
    const cell = cells.get(c.key);
    cell.count++; cell.types[r.category] = (cell.types[r.category] || 0) + 1;
    total++;
  }
  return { cells: [...cells.values()].sort((a, b) => b.count - a.count).slice(0, 3000), total, period, cell_m: 650 };
}

// Live feed line for a crime report: the crime type and the city or county only, and no exact time.
export const crimeFeedItem = (inc, place) => ({ label: CATEGORIES[inc.category]?.label || 'Crime', place: place || null });

// Labels for the drawn base map when street tiles are not available. Pass places sorted biggest first.
const MIN_ZOOM = { metro: 4, large: 6, mid: 8, town: 10 };
export function placesForView(places, bbox, zoom) {
  const out = [];
  for (const p of places) {
    if (zoom < (MIN_ZOOM[p.size] ?? 99) || !inBox(p.lat, p.lng, bbox)) continue;
    out.push({ name: p.name, lat: p.lat, lng: p.lng, size: p.size });
    if (out.length >= 400) break;
  }
  return out;
}
