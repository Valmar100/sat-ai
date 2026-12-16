import { CATEGORIES } from './ai.js';

const STATE_ROAD = /\b(interstate|I-\d+|US[- ]?\d+|state (route|highway|road)|SR[- ]?\d+|K-\d+|hwy\.? \d+|highway \d+|turnpike)\b/i;
const STATE_ROAD_CATS = ['pothole', 'damaged_signage', 'streetlight', 'litter', 'illegal_dumping'];

export const mentionsStateRoad = (text) => STATE_ROAD.test(text || '');

export const placeLabel = (j) => (j.kind === 'state' ? j.name : `${j.name}, ${j.state}`);

function departmentFor(db, jurisdictionId, category) {
  return db.prepare('SELECT * FROM departments WHERE jurisdiction_id=?').all(jurisdictionId)
    .find((d) => JSON.parse(d.categories).includes(category)) || null;
}

// City or town first, then county, then state, unless the report names a state highway.
export function route(ctx, { lat, lng, category, text }) {
  const { db, geo } = ctx;
  const hit = geo.resolve(lat, lng);
  if (!hit) return null;
  const byId = (id) => db.prepare('SELECT * FROM jurisdictions WHERE id=?').get(id);
  const place = hit.place ? byId(hit.place.id) : null;
  const county = hit.countyId ? byId(hit.countyId) : null;
  const state = byId(hit.state.id);
  const stateRoad = mentionsStateRoad(text) && STATE_ROAD_CATS.includes(category);
  const local = [place, county].filter(Boolean);
  const order = stateRoad ? [state, ...local] : [...local, state];
  const label = CATEGORIES[category]?.label || category;

  const why = (j, department) => {
    if (j.kind === 'state') return stateRoad ? `Report mentions a state highway, so it goes to ${department.name}` : `No local office handles this here, so it goes to ${department.name}`;
    if (j === place) return `${label} reports in ${placeLabel(place)} are handled by ${department.name}`;
    return place ? `${place.name} has no office for this, so it goes to ${department.name}, ${county.name}` : `This spot is outside city and town limits, so it goes to ${department.name}, ${county.name}`;
  };
  for (const cat of [category, 'other']) {
    for (const j of order) {
      const department = departmentFor(db, j.id, cat);
      if (department) return { jurisdiction: j, department, place, county, state, reason: why(j, department) };
    }
  }
  return null;
}
