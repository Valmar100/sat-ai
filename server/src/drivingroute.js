import { haversineKm } from './geo.js';
import { placeLabel } from './routing.js';
import { SPECIAL_AGENCIES, STATE_POLICE_COVERS_TOWNS, statePoliceKey } from './trafficagencies.js';

// Which police get a Drivers report. Pure logic over the database's departments, so the preview shares it.
//   1. An agency with its own roads or vehicles: transit police (a public bus or train), bridge police,
//      toll road police, then a state police troop for highways in a county (Philadelphia: Troop K).
//   2. Highways, interstates, toll roads, bridges: the state police or highway patrol.
//   3. City and town streets: the city or town police, then (Pennsylvania) the State Police, which patrol
//      towns with no police of their own, or (elsewhere) the county sheriff, then the state police.
export function matchSpecialAgency({ state, place, county, lat, lng, roadType, roadText, transit }) {
  const countyName = String(county?.name || '').replace(/ (County|Parish|Borough)$/i, '');
  for (const a of SPECIAL_AGENCIES) {
    if (!a.states.includes(state)) continue;
    // A county, or a city with the same name and limits (Philadelphia). The place dataset's county for a big
    // city can be a neighbor's, so the city's own name counts too.
    const inCounty = !a.counties || a.counties.includes(countyName) || (place?.kind === 'city' && a.counties.includes(place.name));
    if (a.transit) { if (transit && inCounty) return a; continue; }
    if (a.road && a.road.test(roadText)) return a;
    if (a.near && (!a.roadTypes || a.roadTypes.includes(roadType)) && a.near.some((c) => haversineKm(lat, lng, c.lat, c.lng) <= c.km)) return a;
    if (a.roadTypeAlone && a.roadTypes.includes(roadType)) return a;
    if (a.counties && !a.road && !a.near && a.roadTypes?.includes(roadType) && inCounty) return a;
  }
  return null;
}

export function routeDriving(ctx, { lat, lng, roadType, road, address, transit }) {
  const { db, geo } = ctx;
  const hit = geo.resolve(lat, lng);
  if (!hit) return null;
  const byId = (id) => db.prepare('SELECT * FROM jurisdictions WHERE id=?').get(id);
  const place = hit.place ? byId(hit.place.id) : null;
  const county = hit.countyId ? byId(hit.countyId) : null;
  const state = byId(hit.state.id);
  const byKey = (k) => db.prepare('SELECT * FROM departments WHERE traffic_key=?').get(k) || null;
  const policeIn = (j) => (j ? db.prepare('SELECT * FROM departments WHERE jurisdiction_id=? AND traffic_key IS NULL').all(j.id)
    .find((d) => JSON.parse(d.categories).includes('theft')) || null : null);
  const out = (department, jurisdiction, reason) => ({ department, jurisdiction, place, county, state, reason });
  const roadText = `${road || ''} ${address || ''}`;

  const special = matchSpecialAgency({ state: state.state, place, county, lat, lng, roadType, roadText, transit });
  const sd = special && byKey(special.key);
  if (sd) return out(sd, state, special.why);

  const statePolice = byKey(statePoliceKey(state.state));
  if (['highway', 'toll', 'bridge'].includes(roadType) && statePolice) {
    return out(statePolice, state, `Highways, toll roads and bridges in ${state.name.replace(/^State of /, '')} are patrolled by the ${statePolice.name}`);
  }
  const local = policeIn(place);
  if (local) return out(local, place, `Streets in ${placeLabel(place)} are patrolled by ${local.name}`);
  if (statePolice && STATE_POLICE_COVERS_TOWNS.has(state.state)) {
    return out(statePolice, state, `${place ? placeLabel(place) : 'This spot'} has no police department of its own, so the ${statePolice.name} patrol it`);
  }
  const sheriff = policeIn(county);
  if (sheriff) return out(sheriff, county, `${place ? `${place.name} has no police department of its own` : 'This spot is outside city and town limits'}, so it goes to ${sheriff.name}, ${county.name}`);
  if (statePolice) return out(statePolice, state, `No local police were found here, so it goes to the ${statePolice.name}`);
  return null;
}
