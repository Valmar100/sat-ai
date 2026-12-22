// Point this at your server:
//   iOS simulator:       http://localhost:3000
//   Android emulator:    http://10.0.2.2:3000
//   Physical phone:      http://<your computer's LAN IP>:3000   (or your deployed HTTPS URL)
// Set it with EXPO_PUBLIC_API_URL in a .env file at the project root.
import AsyncStorage from '@react-native-async-storage/async-storage';

export const API = process.env.EXPO_PUBLIC_API_URL || 'http://10.0.2.2:3000';

// Report codes saved on this phone. Codes saved before the rename to SAT.ai (key cf_codes) move over once.
export async function savedCodes() {
  const old = await AsyncStorage.getItem('cf_codes');
  if (old !== null) {
    const now = JSON.parse((await AsyncStorage.getItem('sat_codes')) || '[]');
    await AsyncStorage.setItem('sat_codes', JSON.stringify([...now, ...JSON.parse(old).filter((c) => !now.includes(c))].slice(0, 12)));
    await AsyncStorage.removeItem('cf_codes');
  }
  return JSON.parse((await AsyncStorage.getItem('sat_codes')) || '[]');
}

async function json(res, fallback) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || fallback);
  return data;
}

export const getMeta = () => fetch(`${API}/api/meta`).then((r) => json(r, 'Could not reach the server'));
export const searchPlaces = (q) => fetch(`${API}/api/places/search?q=${encodeURIComponent(q)}`).then((r) => json(r, 'Could not search places'));
export const getIncident = (code) => fetch(`${API}/api/incidents/${encodeURIComponent(code.trim().toUpperCase())}`).then((r) => json(r, 'Could not load that report'));
export const mediaUrl = (u) => (u.startsWith('http') ? u : `${API}${u}`);

// media: [{ uri, mimeType?, type?, fileName? }] straight from expo-image-picker
export async function submitReport({ description, address, email, coords, jurisdictionId, media }) {
  const fd = new FormData();
  fd.append('description', description);
  if (address) fd.append('address', address);
  if (email) fd.append('email', email);
  if (coords) { fd.append('lat', String(coords.latitude)); fd.append('lng', String(coords.longitude)); }
  else fd.append('jurisdiction_id', String(jurisdictionId));
  media.forEach((m, i) => {
    const isVideo = (m.type || '').startsWith('video') || (m.mimeType || '').startsWith('video');
    const type = m.mimeType || (isVideo ? 'video/mp4' : 'image/jpeg');
    fd.append('media', { uri: m.uri, name: m.fileName || `upload-${i}.${isVideo ? 'mp4' : 'jpg'}`, type });
  });
  // Do not set Content-Type yourself: fetch adds the multipart boundary.
  return json(await fetch(`${API}/api/incidents`, { method: 'POST', body: fd }), 'Could not send the report');
}

// Drivers report: fields is a flat object of form values (see server/src/drivingform.js); media as above.
export async function submitDrivingReport({ fields, coords, jurisdictionId, media }) {
  const fd = new FormData();
  fd.append('kind', 'driving');
  for (const [k, v] of Object.entries(fields)) if (v != null && v !== '') fd.append(k, String(v));
  if (coords) { fd.append('lat', String(coords.latitude)); fd.append('lng', String(coords.longitude)); }
  else fd.append('jurisdiction_id', String(jurisdictionId));
  media.forEach((m, i) => {
    const isVideo = (m.type || '').startsWith('video') || (m.mimeType || '').startsWith('video');
    fd.append('media', { uri: m.uri, name: m.fileName || `upload-${i}.${isVideo ? 'mp4' : 'jpg'}`, type: m.mimeType || (isVideo ? 'video/mp4' : 'image/jpeg') });
  });
  return json(await fetch(`${API}/api/incidents`, { method: 'POST', body: fd }), 'Could not send the report');
}
