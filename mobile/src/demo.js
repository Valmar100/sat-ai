// Demo mode: a pretend SAT.ai server inside the app, used when app.json has no live server address yet.
// Reports stay on this phone and reach no office. Each one moves forward a step about every 15 seconds,
// so the whole flow can be tried on a phone before the real server is online.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { CATS, PLACES, demoTracker } from './demoTracker';

const KEY = 'sat_demo_reports';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const load = async () => { try { return JSON.parse((await AsyncStorage.getItem(KEY)) || '{}'); } catch { return {}; } };
const save = (r) => AsyncStorage.setItem(KEY, JSON.stringify(r));
function newCode() {
  const a = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let s = 'SAT-';
  for (let i = 0; i < 8; i += 1) { s += a[Math.floor(Math.random() * a.length)]; if (i === 3) s += '-'; }
  return s;
}

export async function demoSearchPlaces(q) {
  await wait(250);
  const s = q.trim().toLowerCase();
  return PLACES.map(([name, state], i) => ({ id: i + 1, name, state, kind: 'city', size: 'metro' }))
    .filter((p) => `${p.name}, ${p.state}`.toLowerCase().includes(s));
}
export async function demoGetReport(code) {
  await wait(250);
  const c = code.trim().toUpperCase();
  const r = (await load())[c];
  if (!r) throw new Error('No report found with that code');
  return demoTracker(c, r);
}
async function add(rec) {
  await wait(600);
  const all = await load();
  const code = newCode();
  all[code] = { ...rec, at: Date.now() };
  await save(all);
  return { code };
}
const placeName = (placeId) => { const p = PLACES[Number(placeId) - 1]; return p ? `${p[0]}, ${p[1]}` : null; };
export function demoSendIssue({ description, placeId, media }) {
  const cat = CATS.findIndex((c) => c[1].test(description));
  return add({ kind: 'issue', cat, files: media.length, place: placeName(placeId) });
}
export function demoSendDriving({ fields, placeId, media }) {
  return add({ kind: 'driving', type: fields.driving_type, files: media.length, place: fields.road || placeName(placeId) });
}
