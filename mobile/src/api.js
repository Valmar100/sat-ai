// Talks to the SAT.ai server, the same one that runs the website.
// The address comes from EXPO_PUBLIC_API_URL (for testing) or "extra.apiUrl" in app.json (for store builds).
//   iOS simulator: http://localhost:3000   Android emulator: http://10.0.2.2:3000
//   Store builds must use the live HTTPS address of the SAT.ai website.
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import { demoGetReport, demoSearchPlaces, demoSendDriving, demoSendIssue } from './demo';

export const API = (process.env.EXPO_PUBLIC_API_URL || Constants.expoConfig?.extra?.apiUrl || 'http://10.0.2.2:3000').replace(/\/$/, '');
// Demo mode until app.json gets the live server's address: a pretend server on the phone, nothing is sent.
export const DEMO = Constants.expoConfig?.extra?.demo === true || /REPLACE/i.test(API);

const CODES = 'sat_codes';
const MARKS = 'sat_drive_marks';

// Report codes saved on this phone, newest first. Codes from the old app (key cf_codes) move over once.
export async function savedCodes() {
  const old = await AsyncStorage.getItem('cf_codes');
  const now = JSON.parse((await AsyncStorage.getItem(CODES)) || '[]');
  if (old !== null) {
    const merged = [...now, ...JSON.parse(old).filter((c) => !now.includes(c))].slice(0, 12);
    await AsyncStorage.setItem(CODES, JSON.stringify(merged));
    await AsyncStorage.removeItem('cf_codes');
    return merged;
  }
  return now;
}
export async function saveCode(code) {
  const list = await savedCodes();
  await AsyncStorage.setItem(CODES, JSON.stringify([code, ...list.filter((c) => c !== code)].slice(0, 12)));
}
export async function forgetCode(code) {
  const list = await savedCodes();
  await AsyncStorage.setItem(CODES, JSON.stringify(list.filter((c) => c !== code)));
}

// Spots marked while moving (place and time only), to report once stopped.
export const savedMarks = async () => JSON.parse((await AsyncStorage.getItem(MARKS)) || '[]');
export const setMarks = (list) => AsyncStorage.setItem(MARKS, JSON.stringify(list.slice(0, 5)));

async function json(res, fallback) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || fallback), { code: data.code });
  return data;
}
// A short time limit, so a weak signal shows a clear message instead of a spinner that never stops.
async function call(path, opts = {}, ms = 20000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(`${API}${path}`, { ...opts, signal: ctl.signal }); }
  catch { throw new Error('No connection. Check your signal and try again.'); }
  finally { clearTimeout(t); }
}

export const searchPlaces = async (q) => DEMO ? demoSearchPlaces(q) : (await json(await call(`/api/places/search?q=${encodeURIComponent(q)}`), 'Could not search places')).places;
export const getReport = async (code) => DEMO ? demoGetReport(code) : json(await call(`/api/incidents/${encodeURIComponent(code.trim().toUpperCase())}`), 'Could not load that report');
export const mediaUrl = (u) => (u.startsWith('http') ? u : `${API}${u}`);

// media: [{ uri, mimeType?, type?, fileName? }] straight from expo-image-picker.
function addMedia(fd, media) {
  media.forEach((m, i) => {
    const isVideo = (m.type || '').startsWith('video') || (m.mimeType || '').startsWith('video');
    fd.append('media', { uri: m.uri, name: m.fileName || `photo-${i}.${isVideo ? 'mp4' : 'jpg'}`, type: m.mimeType || (isVideo ? 'video/mp4' : 'image/jpeg') });
  });
}
function addPlace(fd, coords, placeId) {
  if (coords) { fd.append('lat', String(coords.latitude)); fd.append('lng', String(coords.longitude)); }
  else fd.append('jurisdiction_id', String(placeId));
}

// Do not set Content-Type: fetch adds the multipart boundary. Uploads get a longer time limit.
export async function sendIssue({ description, email, coords, placeId, media }) {
  if (DEMO) return demoSendIssue({ description, placeId, media });
  const fd = new FormData();
  fd.append('description', description);
  if (email) fd.append('email', email);
  addPlace(fd, coords, placeId);
  addMedia(fd, media);
  return json(await call('/api/incidents', { method: 'POST', body: fd }, 90000), 'Could not send the report');
}
export async function sendDriving({ fields, coords, placeId, media }) {
  if (DEMO) return demoSendDriving({ fields, placeId, media });
  const fd = new FormData();
  fd.append('kind', 'driving');
  for (const [k, v] of Object.entries(fields)) fd.append(k, String(v));
  addPlace(fd, coords, placeId);
  addMedia(fd, media);
  return json(await call('/api/incidents', { method: 'POST', body: fd }, 90000), 'Could not send the report');
}
