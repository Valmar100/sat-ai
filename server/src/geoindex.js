import { haversineKm } from './geo.js';

// Resolves a point to its state (by border), the city or town it sits in, and its county.
// Pure and in-memory: a few hundred microseconds per lookup for ~30k places.
const CELL = 0.5;
const key = (lat, lng) => `${Math.floor(lat / CELL)}|${Math.floor(lng / CELL)}`;

function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]; const [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function createGeoIndex({ jurisdictions, polygons }) {
  const states = new Map();
  const grid = new Map();
  for (const j of jurisdictions) {
    if (j.kind === 'state') {
      const parts = polygons[j.state] || [];
      const boxes = parts.map((poly) => {
        let minX = 180; let minY = 90; let maxX = -180; let maxY = -90;
        for (const [x, y] of poly[0]) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
        return [minX, minY, maxX, maxY];
      });
      states.set(j.state, { j, parts, boxes });
    } else if (j.kind === 'city' || j.kind === 'town') {
      const k = key(j.lat, j.lng);
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(j);
    }
  }

  const nearbyPlaces = (lat, lng, rings = 1) => {
    const ci = Math.floor(lat / CELL); const cj = Math.floor(lng / CELL);
    const out = [];
    for (let i = ci - rings; i <= ci + rings; i++) for (let k = cj - rings; k <= cj + rings; k++) { const b = grid.get(`${i}|${k}`); if (b) out.push(...b); }
    return out;
  };

  function stateAt(lat, lng) {
    for (const s of states.values()) {
      for (let p = 0; p < s.parts.length; p++) {
        const [minX, minY, maxX, maxY] = s.boxes[p];
        if (lng < minX || lng > maxX || lat < minY || lat > maxY) continue;
        const [outer, ...holes] = s.parts[p];
        if (inRing(lng, lat, outer) && !holes.some((h) => inRing(lng, lat, h))) return s.j;
      }
    }
    // Simplified borders clip coastlines and islands: fall back to the nearest place within 20 km.
    let best = null; let bestD = 20;
    for (const p of nearbyPlaces(lat, lng)) { const d = haversineKm(lat, lng, p.lat, p.lng); if (d < bestD) { bestD = d; best = p; } }
    return best ? states.get(best.state).j : null;
  }

  // The place whose circle contains the point most centrally, within the given state.
  function placeAt(lat, lng, stateCode) {
    let best = null; let bestScore = 1;
    for (const p of nearbyPlaces(lat, lng)) {
      if (p.state !== stateCode) continue;
      const score = haversineKm(lat, lng, p.lat, p.lng) / p.radius_km;
      if (score <= bestScore) { bestScore = score; best = p; }
    }
    return best;
  }

  // County of the nearest known place in the same state.
  function countyIdAt(lat, lng, stateCode) {
    for (const rings of [1, 3]) {
      let best = null; let bestD = Infinity;
      for (const p of nearbyPlaces(lat, lng, rings)) {
        if (p.state !== stateCode) continue;
        const d = haversineKm(lat, lng, p.lat, p.lng);
        if (d < bestD) { bestD = d; best = p; }
      }
      if (best) return best.county_id;
    }
    return null;
  }

  function resolve(lat, lng) {
    const state = stateAt(lat, lng);
    if (!state) return null;
    return { state, place: placeAt(lat, lng, state.state), countyId: countyIdAt(lat, lng, state.state) };
  }

  return { resolve, stateAt, count: grid.size };
}
