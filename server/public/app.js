// SAT.ai web client. No framework, no build step. All user content goes through text nodes (never innerHTML).
const app = document.getElementById('app');
const topEl = document.getElementById('top');
// Keys from before the rename to SAT.ai (cf_*) move over once, so saved codes and sign-ins are kept.
for (const [area, keys] of [['localStorage', ['codes', 'packets']], ['sessionStorage', ['token']]]) {
  try { const st = window[area]; for (const k of keys) { const old = st.getItem(`cf_${k}`); if (old !== null && st.getItem(`sat_${k}`) === null) st.setItem(`sat_${k}`, old); st.removeItem(`cf_${k}`); } } catch { /* storage unavailable */ }
}
const store = { meta: null, user: null, token: session('sat_token') };
let cleanup = null;

// ---------- helpers ----------
function session(k, v) {
  try { if (v === undefined) return sessionStorage.getItem(k); if (v === null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, v); } catch { /* storage blocked */ }
  return null;
}
function recent(code) {
  try {
    const list = JSON.parse(localStorage.getItem('sat_codes') || '[]');
    if (code) { localStorage.setItem('sat_codes', JSON.stringify([code, ...list.filter((c) => c !== code)].slice(0, 8))); return null; }
    return list;
  } catch { return []; }
}
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
const usd = (c) => (c / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const when = (iso) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const pct = (n) => `${Math.round(n * 100)}%`;
let uid = 0;
function field(label, control, hint) {
  if (!control.id) control.id = `f${++uid}`;
  return h('div', { class: 'field' }, h('label', { for: control.id }, label), control, hint && h('p', { class: 'hint' }, hint));
}
function select(options, value, attrs = {}) {
  const s = h('select', attrs, options.map(([v, l]) => h('option', { value: v }, l)));
  if (value !== undefined) s.value = value;
  return s;
}

// State, then every city, town and county in it, grouped by size (largest first).
const placeCache = new Map();
async function placesIn(state) {
  if (!placeCache.has(state)) placeCache.set(state, api(`/api/places?state=${state}`).then((r) => r.places));
  return placeCache.get(state);
}
const placeText = (p, dupes) => `${p.name}${dupes.has(p.name) && p.county && p.kind !== 'county' ? ` (${p.county})` : ''}`;
function placePicker(prefix, { anyLabel = null, onChange = () => {} } = {}) {
  const stateSel = select([['', anyLabel || 'Choose a state'], ...store.meta.states.map((s) => [s.code, s.label])], '', { id: `${prefix}-state` });
  const placeSel = h('select', { id: `${prefix}-place`, disabled: true }, h('option', { value: '' }, 'Choose a state first'));
  stateSel.addEventListener('change', async () => {
    placeSel.disabled = true;
    placeSel.replaceChildren(h('option', { value: '' }, stateSel.value ? 'Loading…' : 'Choose a state first'));
    onChange();
    if (!stateSel.value) return;
    const code = stateSel.value;
    const places = await placesIn(code);
    if (stateSel.value !== code) return;
    const seen = new Set(); const dupes = new Set();
    for (const p of places) { if (seen.has(p.name)) dupes.add(p.name); seen.add(p.name); }
    const groups = ['metro', 'large', 'mid', 'town', 'county'].map((size) => {
      const items = places.filter((p) => p.size === size);
      if (!items.length) return null;
      const label = { metro: 'Major cities', large: 'Large cities', mid: 'Cities', town: 'Smaller cities and towns', county: 'Counties (outside city or town limits)' }[size];
      return h('optgroup', { label: `${label} (${items.length.toLocaleString()})` }, items.map((p) => h('option', { value: p.id }, placeText(p, dupes))));
    }).filter(Boolean);
    placeSel.replaceChildren(h('option', { value: '' }, anyLabel ? 'Anywhere in this state' : 'Choose a city, town or county'), ...groups);
    placeSel.disabled = false;
  });
  placeSel.addEventListener('change', onChange);
  return { stateSel, placeSel, get state() { return stateSel.value; }, get place() { return placeSel.value; } };
}
function coverageLine() {
  const t = store.meta.totals;
  return `Covers all 50 states and DC: ${t.metro} major cities, ${t.large} large cities, ${t.mid.toLocaleString()} cities, ${t.town.toLocaleString()} smaller cities and towns, and ${t.county.toLocaleString()} counties.`;
}

async function api(path, { method = 'GET', json, form, text } = {}) {
  const headers = {};
  if (store.token) headers.Authorization = `Bearer ${store.token}`;
  let body;
  if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  if (form) body = form;
  if (text) { headers['Content-Type'] = 'text/csv'; body = text; }
  const res = await fetch(path, { method, headers, body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error || 'Request failed'); e.status = res.status; e.code = data.code; throw e; }
  return data;
}

const CAT_COLOR = { pothole: '#e5488b', streetlight: '#d93a32', graffiti: '#7b4fb5', litter: '#2e9b4f', illegal_dumping: '#2e9b4f', water_leak: '#1f6fd1', damaged_signage: '#f28a00', equipment_breakdown: '#e0b000', theft: '#59636b', housing_code: '#59636b', other: '#59636b' };
function chip(category, label) {
  const sw = h('i', { class: 'swatch' });
  sw.style.background = CAT_COLOR[category] || '#59636b';
  return h('span', { class: 'chip' }, sw, label);
}
const statusClass = (s) => (['paid', 'resolved'].includes(s) ? 'ok' : ['under_review', 'unrouted'].includes(s) ? 'warn' : ['rejected'].includes(s) ? 'bad' : '');
const CONTRACT_LABELS = {
  pending_funding: 'Waiting for the agency to fund', funding: 'Processing payment', funding_pending: 'Waiting for payment confirmation',
  funded: 'Funded, start work', work_submitted: 'Submitted, waiting for approval', releasing: 'Releasing payment', paid_out: 'Paid',
};
const notice = (msg, kind = '') => h('div', { class: `notice ${kind}`, role: kind === 'error' ? 'alert' : 'status' }, msg);

// replaceChildren() would print false/null as text; drop them first.
const fill = (el, ...kids) => el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false));

function mount(...nodes) {
  if (cleanup) { cleanup(); cleanup = null; }
  app.replaceChildren(...nodes);
}
function setBusy(btn, busy, label) { btn.disabled = busy; if (label) btn.textContent = label; }

// ---------- live maps ----------
// Distances are stored in kilometres; contractors see miles.
const KM_PER_MILE = 1.609344;
const milesOf = (km, digits = 0) => { const f = 10 ** digits; return Math.round((Number(km) / KM_PER_MILE) * f) / f; };
const ago = (iso) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const hrs = Math.round(m / 60);
  return hrs < 24 ? `${hrs} h ago` : `${Math.round(hrs / 24)} d ago`;
};
const heat = (n) => (n >= 10 ? '#b3261e' : n >= 5 ? '#e0662b' : n >= 2 ? '#f2a33a' : '#f6cf55');
const cellSize = (n) => Math.round(Math.min(52, 14 + 10 * Math.sqrt(n)));
const isDark = () => { const t = document.documentElement.dataset.theme; return t ? t === 'dark' : !!window.matchMedia?.('(prefers-color-scheme: dark)').matches; };
const PIN = { fill: '#ffc72c', ring: '#0b5b3c' };

// Loads the Google Maps JavaScript API once per page. Rejects if the script can't load; a rejected
// key (bad key, billing off, wrong website restriction) is reported later through onMapsAuthFailure.
let gmapsLoading = null;
const authFailureHandlers = new Set();
const onMapsAuthFailure = (fn) => { authFailureHandlers.add(fn); return () => authFailureHandlers.delete(fn); };
function loadGoogleMaps(key) {
  if (window.google?.maps?.importLibrary) return Promise.resolve(window.google.maps);
  if (gmapsLoading) return gmapsLoading;
  gmapsLoading = new Promise((resolve, reject) => {
    window.gm_authFailure = () => { for (const fn of [...authFailureHandlers]) fn(); };
    window.__satMapsReady = () => resolve(window.google.maps);
    const s = document.createElement('script');
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&loading=async&region=US&callback=__satMapsReady`;
    s.async = true;
    s.onerror = () => reject(new Error('Google Maps did not load'));
    setTimeout(() => reject(new Error('Google Maps took too long to load')), 15000);
    document.head.append(s);
  }).catch((e) => { gmapsLoading = null; throw e; });
  return gmapsLoading;
}

// Every engine has the same surface, so the live map logic doesn't care which one is drawing:
// bbox(), zoom(), inView(lat, lng), setDot(f, flash, popupEl), dotIds(), removeDot(id), clearDots(),
// setCells(cells, popupFor), setPin(lat, lng), destroy().
async function googleEngine(canvas, [lat, lng, zoom], cfg, { moved, clicked }) {
  const maps = await loadGoogleMaps(cfg.key);
  const { Map: GMap, InfoWindow } = await maps.importLibrary('maps');
  const { AdvancedMarkerElement, PinElement } = await maps.importLibrary('marker');
  const scheme = maps.ColorScheme ? { colorScheme: isDark() ? maps.ColorScheme.DARK : maps.ColorScheme.LIGHT } : {};
  canvas.replaceChildren();
  canvas.classList.add('google');
  const map = new GMap(canvas, {
    center: { lat, lng }, zoom, minZoom: 3, mapId: cfg.mapId, ...scheme,
    // Two fingers or Ctrl+scroll to move the map, so the page itself still scrolls past it.
    gestureHandling: 'cooperative', clickableIcons: false, streetViewControl: false, mapTypeControl: false, fullscreenControl: true,
  });
  const info = new InfoWindow();
  const dots = new Map(); let cells = []; let pin = null;
  const listeners = [map.addListener('idle', moved), map.addListener('click', (e) => { if (e.latLng) clicked(e.latLng.lat(), e.latLng.lng()); })];
  const open = (marker, el) => { info.setContent(el); info.open({ anchor: marker, map }); };
  const marker = (position, content, title, popupEl, zIndex = 1) => {
    const m = new AdvancedMarkerElement({ map, position, content, title, zIndex, gmpClickable: !!popupEl });
    m.popupEl = popupEl;
    if (popupEl) m.addListener('click', () => open(m, m.popupEl));
    return m;
  };
  return {
    kind: 'google',
    bbox() { const b = map.getBounds(); if (!b) return null; const sw = b.getSouthWest(); const ne = b.getNorthEast(); return [sw.lat(), sw.lng(), ne.lat(), ne.lng()].map((x) => x.toFixed(4)).join(','); },
    zoom: () => map.getZoom(),
    inView: (la, ln) => !!map.getBounds()?.contains({ lat: la, lng: ln }),
    setDot(f, flash, popupEl) {
      let m = dots.get(f.id);
      const el = pinEl(m?.content, f, flash);
      if (m) { m.position = { lat: f.lat, lng: f.lng }; m.title = `${f.label}: ${f.status_label}`; m.popupEl = popupEl; }
      else dots.set(f.id, marker({ lat: f.lat, lng: f.lng }, el, `${f.label}: ${f.status_label}`, popupEl, f.done ? 1 : 2));
    },
    dotIds: () => [...dots.keys()],
    removeDot(id) { const m = dots.get(id); if (m) { m.map = null; dots.delete(id); } },
    clearDots() { for (const m of dots.values()) m.map = null; dots.clear(); },
    setCells(list, popupFor) {
      for (const m of cells) m.map = null;
      cells = list.map((c) => {
        const el = h('div', { class: 'gcell', role: 'img' }, String(c.count));
        const px = cellSize(c.count);
        el.style.setProperty('--s', `${px}px`); el.style.setProperty('--c', heat(c.count));
        return marker({ lat: c.lat, lng: c.lng }, el, `${c.count} report${c.count === 1 ? '' : 's'} in this area`, popupFor(c));
      });
    },
    setPin(la, ln) {
      if (!pin) { const p = new PinElement({ background: PIN.fill, borderColor: PIN.ring, glyphColor: PIN.ring }); pin = new AdvancedMarkerElement({ map, content: p.element || p, title: 'Your report', zIndex: 1000 }); }
      pin.position = { lat: la, lng: ln };
    },
    destroy() { for (const l of listeners) l.remove(); info.close(); this.clearDots(); for (const m of cells) m.map = null; if (pin) pin.map = null; canvas.replaceChildren(); canvas.classList.remove('google'); },
  };
}

const loadScript = (src, attrs = {}) => new Promise((resolve, reject) => {
  const s = document.createElement('script');
  Object.assign(s, { src, async: true, onload: resolve, onerror: () => reject(new Error(`${src} did not load`)) }, attrs);
  setTimeout(() => reject(new Error(`${src} took too long`)), 15000);
  document.head.append(s);
});
const loadCss = (href) => new Promise((resolve) => {
  if (document.querySelector(`link[href="${href}"]`)) return resolve();
  const l = h('link', { rel: 'stylesheet', href });
  l.onload = l.onerror = resolve;
  document.head.append(l);
});
// Map services zoom on 256 px tiles here (like Google). Width in degrees for a zoom level, and back.
const lngSpan = (zoom, px) => (360 * px) / (256 * 2 ** zoom);
const zoomFor = (span, px) => Math.log2((360 * px) / (256 * span));

// Apple Maps (MapKit JS). The token comes from this server, which signs it; MapKit asks again when
// it runs out. A refused token is reported through onMapsAuthFailure.
let mapkitLoading = null;
function loadMapKit(tokenUrl) {
  if (mapkitLoading) return mapkitLoading;
  mapkitLoading = (async () => {
    if (!window.mapkit?.Map) await loadScript('https://cdn.apple-mapkit.com/mk/5.x.x/mapkit.js');
    const mk = window.mapkit;
    await new Promise((resolve, reject) => {
      mk.addEventListener('configuration-change', (e) => { if (e.status === 'Initialized' || e.status === 'Refreshed') resolve(); });
      mk.addEventListener('error', (e) => { reject(new Error(e.status)); for (const fn of [...authFailureHandlers]) fn(); });
      mk.init({ language: 'en', authorizationCallback: (done) => { fetch(tokenUrl).then((r) => (r.ok ? r.text() : Promise.reject(new Error('no token')))).then(done).catch(() => reject(new Error('no token'))); } });
      setTimeout(() => reject(new Error('Apple Maps took too long to start')), 15000);
    });
    return mk;
  })().catch((e) => { mapkitLoading = null; throw e; });
  return mapkitLoading;
}

async function appleEngine(canvas, [lat, lng, zoom], cfg, { moved, clicked }) {
  const mk = await loadMapKit(cfg.tokenUrl);
  canvas.replaceChildren();
  canvas.classList.add('apple');
  const map = new mk.Map(canvas, {
    colorScheme: isDark() ? mk.Map.ColorSchemes.Dark : mk.Map.ColorSchemes.Light,
    showsMapTypeControl: false, isRotationEnabled: false, showsPointsOfInterest: false,
  });
  const size = () => [canvas.clientWidth || 600, canvas.clientHeight || 400];
  const setView = (la, ln, z) => { const [w, hh] = size(); const dx = lngSpan(z, w); map.region = new mk.CoordinateRegion(new mk.Coordinate(la, ln), new mk.CoordinateSpan(dx * (hh / w) * Math.cos((la * Math.PI) / 180), dx)); };
  setView(lat, lng, zoom);
  const dots = new Map(); let cells = []; let pin = null;
  const onMoved = () => moved();
  const onTap = (e) => { const c = map.convertPointOnPageToCoordinate(e.pointOnPage); clicked(c.latitude, c.longitude); };
  map.addEventListener('region-change-end', onMoved);
  map.addEventListener('single-tap', onTap);
  const callout = { calloutContentForAnnotation: (a) => a.popupEl };
  const annotation = (la, ln, el, title, popupEl) => {
    const a = new mk.Annotation(new mk.Coordinate(la, ln), () => el, { title, callout, calloutEnabled: !!popupEl, accessibilityLabel: title });
    a.popupEl = popupEl;
    map.addAnnotation(a);
    return a;
  };
  const bounds = () => map.region.toBoundingRegion();
  setTimeout(moved, 0);
  return {
    kind: 'apple',
    bbox() { const b = bounds(); return [b.southLatitude, b.westLongitude, b.northLatitude, b.eastLongitude].map((x) => x.toFixed(4)).join(','); },
    zoom: () => Math.round(zoomFor(map.region.span.longitudeDelta, size()[0])),
    inView: (la, ln) => { const b = bounds(); return la >= b.southLatitude && la <= b.northLatitude && ln >= b.westLongitude && ln <= b.eastLongitude; },
    setDot(f, flash, popupEl) {
      const a = dots.get(f.id);
      const el = pinEl(a?.dotEl, f, flash);
      const title = `${f.label}: ${f.status_label}`;
      if (a) { a.coordinate = new mk.Coordinate(f.lat, f.lng); a.popupEl = popupEl; a.title = title; }
      else { const n = annotation(f.lat, f.lng, el, title, popupEl); n.dotEl = el; dots.set(f.id, n); }
    },
    dotIds: () => [...dots.keys()],
    removeDot(id) { const a = dots.get(id); if (a) { map.removeAnnotation(a); dots.delete(id); } },
    clearDots() { if (dots.size) map.removeAnnotations([...dots.values()]); dots.clear(); },
    setCells(list, popupFor) {
      if (cells.length) map.removeAnnotations(cells);
      cells = list.map((c) => {
        const el = h('div', { class: 'gcell', role: 'img' }, String(c.count));
        el.style.setProperty('--s', `${cellSize(c.count)}px`); el.style.setProperty('--c', heat(c.count));
        return annotation(c.lat, c.lng, el, `${c.count} report${c.count === 1 ? '' : 's'} in this area`, popupFor(c));
      });
    },
    setPin(la, ln) {
      const at = new mk.Coordinate(la, ln);
      if (pin) pin.coordinate = at;
      else { pin = new mk.MarkerAnnotation(at, { color: PIN.fill, glyphColor: PIN.ring, title: 'Your report', calloutEnabled: false }); map.addAnnotation(pin); }
    },
    destroy() { map.removeEventListener('region-change-end', onMoved); map.removeEventListener('single-tap', onTap); map.destroy(); canvas.replaceChildren(); canvas.classList.remove('apple'); },
  };
}

// Microsoft: Azure Maps Web SDK v3 (Bing Maps for Enterprise is being retired in favor of it).
// Azure zooms on 512 px tiles, one level below the 256 px levels used elsewhere here.
const AZURE = 'https://atlas.microsoft.com/sdk/javascript/mapcontrol/3/atlas.min';
async function azureEngine(canvas, [lat, lng, zoom], cfg, { moved, clicked }) {
  await loadCss(`${AZURE}.css`);
  if (!window.atlas?.Map) await loadScript(`${AZURE}.js`);
  const atlas = window.atlas;
  canvas.replaceChildren();
  canvas.classList.add('azure');
  const map = new atlas.Map(canvas, {
    center: [lng, lat], zoom: zoom - 1, style: isDark() ? 'night' : 'road', language: 'en-US', view: 'Auto',
    authOptions: { authType: 'subscriptionKey', subscriptionKey: cfg.key },
    showFeedbackLink: false, cooperativeGestures: true,
  });
  let ready = false;
  await new Promise((resolve, reject) => {
    map.events.add('ready', () => { ready = true; resolve(); });
    map.events.add('error', (e) => {
      const msg = String(e?.error?.message || e?.error || '');
      if (!ready) reject(new Error(msg || 'Azure Maps error'));
      else if (/\b(401|403)\b|unauthori[sz]ed|forbidden/i.test(msg)) for (const fn of [...authFailureHandlers]) fn();
    });
    setTimeout(() => reject(new Error('Azure Maps took too long to start')), 15000);
  }).catch((e) => { map.dispose(); throw e; });
  map.controls.add(new atlas.control.ZoomControl(), { position: 'top-right' });
  const popup = new atlas.Popup({ pixelOffset: [0, -14], closeButton: true });
  const dots = new Map(); let cells = []; let pin = null; let markerClickAt = 0;
  const marker = (la, ln, el, popupEl) => {
    const m = new atlas.HtmlMarker({ htmlContent: el, position: [ln, la], anchor: 'bottom' });
    m.popupEl = popupEl;
    map.markers.add(m);
    if (popupEl) map.events.add('click', m, () => { markerClickAt = Date.now(); popup.setOptions({ content: m.popupEl, position: m.getOptions().position }); popup.open(map); });
    return m;
  };
  const onMoved = () => moved();
  const onClick = (e) => { if (Date.now() - markerClickAt < 300 || !e.position) return; clicked(e.position[1], e.position[0]); };
  map.events.add('moveend', onMoved);
  map.events.add('click', onClick);
  setTimeout(moved, 0);
  const cam = () => map.getCamera();
  return {
    kind: 'azure',
    bbox() { const [w, s, e, n] = cam().bounds; return [s, w, n, e].map((x) => x.toFixed(4)).join(','); },
    zoom: () => Math.round(cam().zoom + 1),
    inView: (la, ln) => { const [w, s, e, n] = cam().bounds; return la >= s && la <= n && ln >= w && ln <= e; },
    setDot(f, flash, popupEl) {
      const m = dots.get(f.id);
      const el = pinEl(m?.dotEl, f, flash);
      if (m) { m.setOptions({ position: [f.lng, f.lat] }); m.popupEl = popupEl; }
      else { const n = marker(f.lat, f.lng, el, popupEl); n.dotEl = el; dots.set(f.id, n); }
    },
    dotIds: () => [...dots.keys()],
    removeDot(id) { const m = dots.get(id); if (m) { map.markers.remove(m); dots.delete(id); } },
    clearDots() { for (const m of dots.values()) map.markers.remove(m); dots.clear(); },
    setCells(list, popupFor) {
      for (const m of cells) map.markers.remove(m);
      cells = list.map((c) => {
        const el = h('div', { class: 'gcell', role: 'img', title: `${c.count} report${c.count === 1 ? '' : 's'} in this area` }, String(c.count));
        el.style.setProperty('--s', `${cellSize(c.count)}px`); el.style.setProperty('--c', heat(c.count));
        return marker(c.lat, c.lng, el, popupFor(c));
      });
    },
    setPin(la, ln) {
      if (pin) pin.setOptions({ position: [ln, la] });
      else { pin = new atlas.HtmlMarker({ color: PIN.fill, secondaryColor: PIN.ring, position: [ln, la], text: '' }); map.markers.add(pin); }
    },
    destroy() { popup.close(); map.dispose(); canvas.replaceChildren(); canvas.classList.remove('azure'); },
  };
}

const MAP_ENGINES = { google: googleEngine, apple: appleEngine, azure: azureEngine };
const MAP_NAMES = { google: 'Google Maps', apple: 'Apple Maps', azure: 'Azure Maps' };

// A Google-style map pin in the problem type's color. Fixed reports get a smaller grey pin with a
// check. The pin's tip is its anchor on every engine.
const PIN_SVG = '<svg viewBox="0 0 26 36" width="26" height="36" aria-hidden="true"><path class="body" d="M13 35s11-11.6 11-21.2A11 11 0 0 0 2 13.8C2 23.4 13 35 13 35z"/><circle class="eye" cx="13" cy="13.6" r="4.4"/><path class="tick" d="M8.9 13.7l2.8 2.8 5.3-5.4"/></svg>';
function pinEl(el, f, flash) {
  if (!el) { el = h('div', { class: 'gpin', role: 'img' }); el.innerHTML = PIN_SVG; }
  el.className = `gpin${f.done ? ' done' : ''}`;
  el.style.setProperty('--c', CAT_COLOR[f.category] || '#59636b');
  el.setAttribute('aria-label', `${f.label}: ${f.status_label}`);
  if (flash) { void el.offsetWidth; el.classList.add('pulse'); }
  return el;
}

// ---------- The drawn map: a Google-style basemap rendered in the browser from open data ----------
// Country and region zoom: public/basemap/national.json (land, lakes, rivers, built-up areas, highways,
// state lines; tools/build_basemap.py). Street zoom: street tiles, one file per zoom-12 tile with streets,
// water, parks and the shoreline, built for any US county from Census TIGER/Line by
// tools/build_streets.py and loaded only for the area in view. Drawn on canvas, so the map works with
// no map service at all.
const BASEMAP_STYLES = {
  light: {
    water: '#aadaff', land: '#f5f3ef', urban: '#ebe7e0', river: '#aadaff', state: '#a3a8ad', park: '#c8e6c0', cemetery: '#d4e7cf', airport: '#e3e5ea',
    hwy: ['#fde293', '#f0b34a'], art: ['#ffffff', '#dcd7cf'], col: ['#ffffff', '#e2ddd5'], loc: ['#ffffff', '#e6e2db'], ramp: ['#fde293', '#f0b34a'], sec: ['#ffffff', '#d6d1c8'],
    roadText: '#5f6368', hwyText: '#7a5a14', halo: '#ffffff',
  },
  // Google's "night" colors
  dark: {
    water: '#17263c', land: '#242f3e', urban: '#2a3646', river: '#17263c', state: '#4b5a6b', park: '#263c3f', cemetery: '#28393d', airport: '#2c3644',
    hwy: ['#746855', '#1f2835'], art: ['#38414e', '#212a37'], col: ['#38414e', '#212a37'], loc: ['#323a46', '#212a37'], ramp: ['#746855', '#1f2835'], sec: ['#38414e', '#212a37'],
    roadText: '#9ca5b3', hwyText: '#f3d19c', halo: '#242f3e',
  },
};
// Road width in px by zoom, for street classes 1 expressway, 2 main road, 3 secondary road, 4 local, 5 ramp,
// and national roads n1 (major highway) and n2 (secondary).
const ROAD_W = {
  1: [[9, 1], [10, 1.4], [11, 2], [12, 2.8], [13, 3.6], [14, 4.8], [15, 7], [16, 10], [17, 14], [18, 19]],
  2: [[11, 0.9], [12, 1.5], [13, 2.6], [14, 4.5], [15, 7.5], [16, 11], [17, 15], [18, 20]],
  3: [[12, 0.9], [13, 1.7], [14, 3.4], [15, 6], [16, 9], [17, 12], [18, 16]],
  4: [[13, 0.7], [14, 1.8], [15, 3.6], [16, 6.5], [17, 10], [18, 14]],
  5: [[12, 0.8], [13, 1.4], [14, 2.4], [15, 3.6], [16, 5], [17, 7], [18, 9]],
  n1: [[4, 0.5], [5, 0.7], [6, 1], [7, 1.3], [8, 1.7], [9, 2.2], [10, 2.8], [12, 3.6], [14, 5]],
  n2: [[6, 0.4], [7, 0.6], [8, 0.9], [9, 1.2], [10, 1.6], [12, 2.2], [14, 3]],
};
function roadWidth(cls, z) {
  const t = ROAD_W[cls];
  if (z < t[0][0]) return 0;
  for (let i = 1; i < t.length; i++) if (z <= t[i][0]) return t[i - 1][1] + ((t[i][1] - t[i - 1][1]) * (z - t[i - 1][0])) / (t[i][0] - t[i - 1][0]);
  return t[t.length - 1][1];
}
const mercX = (lng) => (lng + 180) / 360;
const mercY = (lat) => { const s = Math.sin((lat * Math.PI) / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };

class GridIndex {
  constructor(cell) { this.cell = cell; this.m = new Map(); }
  add(f) {
    const c = this.cell;
    for (let i = Math.floor(f.minx / c); i <= Math.floor(f.maxx / c); i++) {
      for (let j = Math.floor(f.miny / c); j <= Math.floor(f.maxy / c); j++) {
        const k = i * 1e6 + j; let a = this.m.get(k);
        if (!a) this.m.set(k, (a = []));
        a.push(f);
      }
    }
  }
  query(minx, miny, maxx, maxy) {
    const c = this.cell; const out = new Set();
    for (let i = Math.floor(minx / c); i <= Math.floor(maxx / c); i++) {
      for (let j = Math.floor(miny / c); j <= Math.floor(maxy / c); j++) {
        for (const f of this.m.get(i * 1e6 + j) || []) if (f.maxx >= minx && f.minx <= maxx && f.maxy >= miny && f.miny <= maxy) out.add(f);
      }
    }
    return out;
  }
}
function decodePath(arr, scale) {
  const n = arr.length / 2; const xs = new Float64Array(n); const ys = new Float64Array(n);
  let x = 0; let y = 0;
  for (let i = 0; i < n; i++) { x += arr[2 * i]; y += arr[2 * i + 1]; xs[i] = mercX(x / scale); ys[i] = mercY(y / scale); }
  return { xs, ys };
}
function withBox(f, paths) {
  let minx = 1; let miny = 1; let maxx = 0; let maxy = 0;
  for (const p of paths) for (let i = 0; i < p.xs.length; i++) { minx = Math.min(minx, p.xs[i]); maxx = Math.max(maxx, p.xs[i]); miny = Math.min(miny, p.ys[i]); maxy = Math.max(maxy, p.ys[i]); }
  return Object.assign(f, { paths, minx, miny, maxx, maxy });
}
function prepareBasemap(nat, index) {
  const bm = { nat: null, streets: index || null };
  if (nat) {
    const s = nat.scale; const idx = new GridIndex(1 / 512);
    const area = (kind) => (rings) => idx.add(withBox({ kind }, rings.map((r) => decodePath(r, s))));
    (nat.land || []).forEach(area('land')); nat.water.forEach(area('water')); nat.urban.forEach(area('urban'));
    nat.roads.forEach(([c, a]) => idx.add(withBox({ kind: 'road', cls: `n${c}` }, [decodePath(a, s)])));
    nat.rivers.forEach(([rank, a]) => idx.add(withBox({ kind: 'river', rank }, [decodePath(a, s)])));
    nat.states.forEach((a) => idx.add(withBox({ kind: 'state' }, [decodePath(a, s)])));
    bm.nat = idx;
  }
  if (index) { bm.coverage = new Set(index.coverage8); bm.tiles8 = index.tiles8 || null; bm.gzip = !!index.gzip; }
  return bm;
}
let basemapLoading = null;
const STREETS_URL = () => store.meta?.map?.streetsUrl || '/basemap/streets';
function loadBasemap() {
  basemapLoading ||= Promise.all([fetch('/basemap/national.json'), fetch(`${STREETS_URL()}/index.json`)].map((p) => p.then((r) => (r.ok ? r.json() : null)).catch(() => null)))
    .then(([nat, index]) => prepareBasemap(nat, index));
  return basemapLoading;
}

// Street tiles (zoom 12). Cached in memory; the oldest are dropped past 400.
const STREET_Z = 12;
const streetCache = new Map();
function streetTile(bm, x, y) {
  const key = `${x}/${y}`;
  if (streetCache.has(key)) { const v = streetCache.get(key); streetCache.delete(key); streetCache.set(key, v); return v; }
  if (!hasStreetTile(bm, x, y)) return null;
  const p = fetch(`${STREETS_URL()}/${STREET_Z}/${x}/${y}.json${bm.gzip ? '.gz' : ''}`).then((r) => (r.ok ? readTileJson(r) : null)).catch(() => null)
    .then((d) => { const t = d && decodeStreetTile(d, x, y); streetCache.set(key, t); return t; });
  streetCache.set(key, p);
  while (streetCache.size > 400) streetCache.delete(streetCache.keys().next().value);
  return p;
}
// index.json lists the tiles that exist: a 256-bit mask (64 hex digits) per zoom-8 area.
function hasStreetTile(bm, x, y) {
  const cell = `${x >> (STREET_Z - 8)}:${y >> (STREET_Z - 8)}`;
  if (!bm.coverage?.has(cell)) return false;
  const m = bm.tiles8?.[cell];
  if (!m) return true;
  const i = (y & 15) * 16 + (x & 15);
  return ((parseInt(m[i >> 2], 16) >> (i & 3)) & 1) === 1;
}
// Hosted tiles are stored gzip-compressed (*.json.gz). Hosts that already decoded them send plain JSON.
async function readTileJson(r) {
  const buf = new Uint8Array(await r.arrayBuffer());
  if (buf[0] === 0x1f && buf[1] === 0x8b) {
    const plain = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(plain).json();
  }
  return JSON.parse(new TextDecoder().decode(buf));
}
function decodeStreetTile(d, x, y) {
  const s = d.scale; const n = 2 ** STREET_Z;
  const area = (rings) => withBox({}, rings.map((r) => decodePath(r, s)));
  return {
    minx: x / n, maxx: (x + 1) / n, miny: y / n, maxy: (y + 1) / n,
    roads: d.roads.map(([cls, i, a]) => withBox({ cls, name: d.names[i] }, [decodePath(a, s)])),
    water: d.water.map(area),
    parks: (d.parks || []).map(([kind, rings]) => Object.assign(area(rings), { kind })),
    land: d.land ? d.land.map(area) : null,
    rivers: (d.rivers || []).map((a) => withBox({}, [decodePath(a, s)])),
    credits: d.credits || [],
  };
}
// The street tiles a map tile needs (zoom 11 and closer), and whether they're all loaded.
function streetTilesFor({ x, y, z }, bm) {
  if (z < 11 || !bm.streets) return { ready: [], pending: [] };
  const keys = [];
  if (z >= STREET_Z) keys.push([x >> (z - STREET_Z), y >> (z - STREET_Z)]);
  else { const k = 2 ** (STREET_Z - z); for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) keys.push([x * k + i, y * k + j]); }
  const ready = []; const pending = [];
  for (const [a, b] of keys) { const t = streetTile(bm, a, b); if (t instanceof Promise) pending.push(t); else if (t) ready.push(t); }
  return { ready, pending };
}

// Draws one 256 px tile. Order: water background, land, built-up areas, lakes, rivers, state lines,
// then street-tile shoreline, parks and water, road casings then fills (minor to major), road names.
function drawBasemapTile(ctx, { x: tx, y: ty, z }, bm, pal, det = []) {
  const S = 256 * 2 ** z; const ox = tx * 256; const oy = ty * 256; const pad = 24 / S;
  const box = [ox / S - pad, oy / S - pad, (ox + 256) / S + pad, (oy + 256) / S + pad];
  ctx.fillStyle = bm.nat ? pal.water : pal.land;
  ctx.fillRect(0, 0, 256, 256);
  const N = bm.nat ? [...bm.nat.query(...box)] : [];
  const of = (list, kind) => list.filter((f) => f.kind === kind);
  const trace = (p, closed) => {
    let lx = Infinity; let ly = Infinity; const n = p.xs.length;
    for (let i = 0; i < n; i++) {
      const x = p.xs[i] * S - ox; const y = p.ys[i] * S - oy;
      if (i === 0) ctx.moveTo(x, y);
      else if (i === n - 1 || Math.abs(x - lx) > 0.5 || Math.abs(y - ly) > 0.5) ctx.lineTo(x, y); else continue;
      lx = x; ly = y;
    }
    if (closed) ctx.closePath();
  };
  const fill = (list, color) => { if (!list.length) return; ctx.beginPath(); for (const f of list) for (const p of f.paths) trace(p, true); ctx.fillStyle = color; ctx.fill('evenodd'); };
  const stroke = (list, color, w, dash) => { if (!list.length || w <= 0) return; ctx.beginPath(); for (const f of list) for (const p of f.paths) trace(p, false); ctx.strokeStyle = color; ctx.lineWidth = w; ctx.setLineDash(dash || []); ctx.stroke(); ctx.setLineDash([]); };
  const rect = (t) => [t.minx * S - ox, t.miny * S - oy, (t.maxx - t.minx) * S, (t.maxy - t.miny) * S];
  const all = (k) => det.flatMap((t) => t[k]);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';

  fill(of(N, 'land'), pal.land);
  if (z >= 5 && z <= 10) fill(of(N, 'urban'), pal.urban);
  // National lakes, except where street tiles carry their own (more exact) water.
  const own = det.filter((t) => t.water.length || t.land);
  if (own.length) {
    ctx.save(); ctx.beginPath(); ctx.rect(-8, -8, 272, 272); for (const t of own) ctx.rect(...rect(t));
    ctx.clip('evenodd'); fill(of(N, 'water'), pal.water); ctx.restore();
  } else fill(of(N, 'water'), pal.water);
  // Street tiles with a shoreline-accurate land outline replace the coarse national coast.
  for (const t of det) {
    if (!t.land) continue;
    ctx.save(); ctx.beginPath(); ctx.rect(...rect(t)); ctx.clip();
    ctx.fillStyle = pal.water; ctx.fillRect(...rect(t)); fill(t.land, pal.land); ctx.restore();
  }
  if (z >= 13 || det.length) for (const k of ['airport', 'cemetery', 'park']) fill(all('parks').filter((p) => p.kind === k), pal[k]);
  fill(all('water'), pal.water);

  if (z >= 4 && !det.length) for (const r of of(N, 'river')) if (r.rank <= z + 1) stroke([r], pal.river, Math.min(2.2, 0.5 + (z - 4) * 0.25));
  if (det.length) {
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * ((ty + 0.5) / 2 ** z)))) * 180) / Math.PI;
    const mpp = (40075016 * Math.cos((lat * Math.PI) / 180)) / S; // metres per px here
    stroke(all('rivers'), pal.river, Math.max(1.2, 55 / mpp));
  }
  if (z <= 10) stroke(of(N, 'state'), pal.state, z <= 5 ? 0.8 : 1.1, [4, 3]);

  // Roads: national highways until street tiles take over.
  const roads = det.length ? all('roads') : of(N, 'road');
  const ORDER = ['n2', 4, 5, 3, 'n1', 2, 1];
  const colors = { 1: pal.hwy, 2: pal.art, 3: pal.col, 4: pal.loc, 5: pal.ramp, n1: pal.hwy, n2: pal.sec };
  const groups = new Map(ORDER.map((c) => [c, []]));
  for (const f of roads) if (f.maxx >= box[0] && f.minx <= box[2] && f.maxy >= box[1] && f.miny <= box[3]) groups.get(f.cls)?.push(f);
  const casingExtra = (c) => (c === 4 ? (z >= 15 ? 1.6 : 0) : z >= 13 ? 2 : z >= 11 ? 1.2 : z >= 8 ? 0.8 : 0);
  for (const c of ORDER) { const w = roadWidth(c, z); const e = casingExtra(c); if (w && e) stroke(groups.get(c), colors[c][1], w + e); }
  for (const c of ORDER) stroke(groups.get(c), colors[c][0], roadWidth(c, z));

  if (z >= 13) drawRoadNames(ctx, groups, z, S, ox, oy, pal);
}

// Street names along the road, Google-style: grey with a halo, never upside down, each name once per
// tile, kept inside the tile so neighbouring tiles never cut a name in half.
function drawRoadNames(ctx, groups, z, S, ox, oy, pal) {
  const show = [[1, 13], [2, 14], [3, 15], [4, 16]].filter(([, mz]) => z >= mz).map(([c]) => c);
  const size = z >= 16 ? 12 : z >= 15 ? 11.5 : 11;
  ctx.font = `500 ${size}px Roboto, "Helvetica Neue", Arial, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  const placed = []; const done = new Set();
  for (const c of show) {
    for (const f of groups.get(c) || []) {
      if (!f.name || done.has(f.name)) continue;
      // Numbered routes get a small shield, like Google: interstates blue, US routes white, state and
      // county routes white ovals. Each shield once per tile, upright, on the road.
      const route = /^(I- ?|US Hwy |State (?:Rte|Hwy|Rd) |Co(?:unty)? (?:Rd|Hwy) )(\w+(?:-\w+)?)$/.exec(f.name);   // includes Hawaii's I-H-1
      if (route) {
        if (z < 13) continue;
        const run = longestRun(f.paths[0], S, ox, oy, 30);
        if (!run) continue;
        const cx = (run.x1 + run.x2) / 2; const cy = (run.y1 + run.y2) / 2;
        ctx.font = `700 ${size - 1}px Roboto, "Helvetica Neue", Arial, sans-serif`;
        const tw = ctx.measureText(route[2]).width; const bw = Math.max(18, tw + 10) / 2; const bh = 9;
        if (cx - bw < 1 || cx + bw > 255 || cy - bh < 1 || cy + bh > 255) { ctx.font = `500 ${size}px Roboto, "Helvetica Neue", Arial, sans-serif`; continue; }
        if (placed.some((b) => Math.abs(b.x - cx) < b.w + bw + 4 && Math.abs(b.y - cy) < b.h + bh + 4)) { ctx.font = `500 ${size}px Roboto, "Helvetica Neue", Arial, sans-serif`; continue; }
        placed.push({ x: cx, y: cy, w: bw, h: bh }); done.add(f.name);
        const kind = route[1].startsWith('I-') ? 'i' : route[1] === 'US Hwy ' ? 'us' : 'st';
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(cx - bw, cy - bh, bw * 2, bh * 2, kind === 'st' ? bh : kind === 'i' ? [3, 3, bh, bh] : 3); else ctx.rect(cx - bw, cy - bh, bw * 2, bh * 2);
        ctx.fillStyle = kind === 'i' ? '#1d4fa0' : '#ffffff'; ctx.fill();
        ctx.lineWidth = 1.2; ctx.strokeStyle = kind === 'i' ? '#ffffff' : '#5f6368'; ctx.stroke();
        ctx.fillStyle = kind === 'i' ? '#ffffff' : '#202124'; ctx.fillText(route[2], cx, cy + 0.5);
        ctx.font = `500 ${size}px Roboto, "Helvetica Neue", Arial, sans-serif`;
        continue;
      }
      const w = ctx.measureText(f.name).width;
      const run = longestRun(f.paths[0], S, ox, oy, w + 16);
      if (!run) continue;
      let a = Math.atan2(run.y2 - run.y1, run.x2 - run.x1);
      if (a > Math.PI / 2) a -= Math.PI; else if (a < -Math.PI / 2) a += Math.PI;
      const cx = (run.x1 + run.x2) / 2; const cy = (run.y1 + run.y2) / 2;
      const hw = w / 2 + 3; const hh = size / 2 + 2;
      const bw = hw * Math.abs(Math.cos(a)) + hh * Math.abs(Math.sin(a)); const bh = hw * Math.abs(Math.sin(a)) + hh * Math.abs(Math.cos(a));
      if (cx - bw < 1 || cx + bw > 255 || cy - bh < 1 || cy + bh > 255) continue;
      if (placed.some((b) => Math.abs(b.x - cx) < b.w + bw && Math.abs(b.y - cy) < b.h + bh)) continue;
      placed.push({ x: cx, y: cy, w: bw, h: bh }); done.add(f.name);
      ctx.save(); ctx.translate(cx, cy); ctx.rotate(a);
      ctx.strokeStyle = pal.halo; ctx.lineWidth = 3; ctx.strokeText(f.name, 0, 0);
      ctx.fillStyle = c === 1 ? pal.hwyText : pal.roadText; ctx.fillText(f.name, 0, 0);
      ctx.restore();
    }
  }
}
// The part of a segment inside the tile (with a small margin), Liang-Barsky clipping.
function clipToTile(x1, y1, x2, y2, lo = 3, hi = 253) {
  let t0 = 0; let t1 = 1; const dx = x2 - x1; const dy = y2 - y1;
  for (const [p, q] of [[-dx, x1 - lo], [dx, hi - x1], [-dy, y1 - lo], [dy, hi - y1]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; } else { if (r < t0) return null; if (r < t1) t1 = r; }
  }
  return { x1: x1 + t0 * dx, y1: y1 + t0 * dy, x2: x1 + t1 * dx, y2: y1 + t1 * dy };
}
// The longest nearly straight stretch of a line inside the tile (in px), if at least minLen long.
function longestRun(p, S, ox, oy, minLen) {
  let best = null; let bestLen = minLen; let start = 0;
  const pt = (i) => [p.xs[i] * S - ox, p.ys[i] * S - oy];
  const n = p.xs.length;
  for (let i = 1; i <= n; i++) {
    let breakHere = i === n;
    if (!breakHere && i - start >= 1) {
      const [ax, ay] = pt(start); const [bx, by] = pt(i - 1); const [cx, cy] = pt(i);
      const a1 = Math.atan2(by - ay, bx - ax); const a2 = Math.atan2(cy - by, cx - bx);
      let d = Math.abs(a1 - a2); if (d > Math.PI) d = 2 * Math.PI - d;
      if (i - 1 > start && d > 0.18) breakHere = true;
    }
    if (breakHere) {
      const seg = clipToTile(...pt(start), ...pt(i - 1));
      if (seg) { const len = Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1); if (len > bestLen) { bestLen = len; best = seg; } }
      start = i - 1;
    }
  }
  return best;
}

async function drawnEngine(canvas, [lat, lng, zoom], { moved, clicked }) {
  const L = window.L;
  if (!L) throw new Error('Leaflet missing');
  canvas.replaceChildren();
  canvas.classList.add('drawn');
  const pal = BASEMAP_STYLES[isDark() ? 'dark' : 'light'];
  const map = L.map(canvas, { minZoom: 3, maxZoom: 18, worldCopyJump: true, zoomControl: false, attributionControl: true }).setView([lat, lng], zoom);
  L.control.zoom({ position: 'bottomright' }).addTo(map);
  let bm = { nat: null, streets: null };
  const credits = new Set();
  const Base = L.GridLayer.extend({
    createTile(coords, done) {
      const t = document.createElement('canvas'); const r = window.devicePixelRatio > 1 ? 2 : 1;
      t.width = t.height = 256 * r;
      const ctx = t.getContext('2d'); ctx.scale(r, r);
      const draw = (det) => { drawBasemapTile(ctx, coords, bm, pal, det); for (const d of det) for (const c of d.credits) addCredit(c); };
      const { ready, pending } = streetTilesFor(coords, bm);
      if (!pending.length) { draw(ready); setTimeout(() => done(null, t), 0); return t; }
      // Draw what's known now, then again once the street tiles arrive.
      draw(ready);
      Promise.all(pending).then(() => { const again = streetTilesFor(coords, bm); draw(again.ready); done(null, t); });
      return t;
    },
  });
  const addCredit = (c) => { if (credits.has(c)) return; credits.add(c); map.attributionControl.addAttribution(c); };
  const base = new Base({ updateWhenZooming: false, keepBuffer: 3 }).addTo(map);
  map.attributionControl.setPrefix(false);
  loadBasemap().then((b) => {
    bm = b; base.redraw();
    map.attributionControl.addAttribution('Map data: Natural Earth, © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors');
  }).catch(() => {});

  const pinLayer = L.layerGroup().addTo(map); const cellLayer = L.layerGroup().addTo(map); const placeLayer = L.layerGroup().addTo(map);
  const dots = new Map(); let pin = null; let placeTimer = null;
  const WATER_LABELS = [{ name: 'Lake Michigan', at: [[5, 9, 43.6, -87.0], [10, 18, 41.93, -87.55]] }, { name: 'Delaware River', at: [[11, 18, 39.93, -75.137]] }, { name: 'Atlantic Ocean', at: [[5, 9, 36.5, -71.5]] }, { name: 'Gulf of Mexico', at: [[5, 9, 26.5, -89.5]] }, { name: 'Pacific Ocean', at: [[5, 9, 36, -127.5]] }];
  // Place and water names, Google-style. Like Google, two names never overlap: the server lists
  // bigger places first, and a name that would overlap one already placed is left out.
  const measure = document.createElement('canvas').getContext('2d');
  const FONTS = { metro: '500 15px', large: '400 13px', mid: '400 12px', town: '400 12px', minor: '400 11.5px', water: 'italic 500 13px' };
  const labels = async () => {
    const b = map.getBounds(); const z = map.getZoom();
    const pl = await api(`/api/map/places?zoom=${z}&bbox=${[b.getSouth(), b.getWest(), b.getNorth(), b.getEast()].map((x) => x.toFixed(4)).join(',')}`);
    if (map.getZoom() !== z) return;
    placeLayer.clearLayers();
    const icon = L.divIcon({ className: 'place-anchor', iconSize: [0, 0] });
    const items = pl.places.map((p) => ({ name: p.name, at: [p.lat, p.lng], cls: `place-label size-${p.size}${z >= 12 && p.size !== 'metro' ? ' minor' : ''}`, font: FONTS[z >= 12 && p.size !== 'metro' ? 'minor' : p.size] || FONTS.town }));
    for (const w of WATER_LABELS) for (const [z1, z2, la, ln] of w.at) if (z >= z1 && z <= z2) items.unshift({ name: w.name, at: [la, ln], cls: 'water-label', font: FONTS.water });
    const kept = [];
    for (const it of items) {
      measure.font = `${it.font} Roboto, "Helvetica Neue", Arial, sans-serif`;
      const w = measure.measureText(it.name).width; const pt = map.latLngToContainerPoint(it.at);
      const box = { l: pt.x - w / 2 - 5, r: pt.x + w / 2 + 5, t: pt.y - 10, b: pt.y + 10 };
      const size = map.getSize();
      if (box.l < 0 || box.r > size.x || box.t < 0 || box.b > size.y) continue;
      if (kept.some((k) => box.l < k.r && box.r > k.l && box.t < k.b && box.b > k.t)) continue;
      kept.push(box);
      L.marker(it.at, { icon, interactive: false, keyboard: false }).bindTooltip(it.name, { permanent: true, direction: 'center', className: it.cls }).addTo(placeLayer);
    }
  };
  map.on('moveend', () => { moved(); clearTimeout(placeTimer); placeTimer = setTimeout(() => labels().catch(() => {}), 150); });
  map.on('click', (e) => clicked(e.latlng.lat, e.latlng.lng));
  setTimeout(() => { moved(); labels().catch(() => {}); }, 0);
  const pinIcon = (el) => L.divIcon({ html: el, className: 'gpin-icon', iconSize: [26, 36], iconAnchor: [13, 35], popupAnchor: [0, -30] });
  // Zoomed out (below 12), nearby pins merge into numbered circles, like Google's marker clusters.
  const clusterLayer = L.layerGroup().addTo(map); let clusterTimer = null;
  const CLUSTER_BELOW = 11;
  const render = () => {
    clusterLayer.clearLayers();
    const z = map.getZoom();
    if (z >= CLUSTER_BELOW) { for (const m of dots.values()) if (!pinLayer.hasLayer(m)) pinLayer.addLayer(m); return; }
    const cells = new Map();
    for (const m of dots.values()) {
      const p = map.project(m.getLatLng(), z); const k = `${Math.floor(p.x / 60)}:${Math.floor(p.y / 60)}`;
      if (!cells.has(k)) cells.set(k, []);
      cells.get(k).push(m);
    }
    for (const group of cells.values()) {
      if (group.length === 1) { if (!pinLayer.hasLayer(group[0])) pinLayer.addLayer(group[0]); continue; }
      for (const m of group) pinLayer.removeLayer(m);
      const b = L.latLngBounds(group.map((m) => m.getLatLng()));
      const n = group.length; const size = n < 10 ? 34 : n < 100 ? 40 : 48;
      const el = h('div', { class: `gcluster${n >= 100 ? ' big' : n >= 10 ? ' mid' : ''}` }, String(n));
      L.marker(b.getCenter(), { icon: L.divIcon({ html: el, className: 'gcluster-icon', iconSize: [size, size] }), title: `${n} reports here: zoom in`, keyboard: true })
        .on('click', () => map.fitBounds(b.pad(0.3), { maxZoom: Math.max(map.getZoom() + 2, Math.min(CLUSTER_BELOW, 16)) }))
        .addTo(clusterLayer);
    }
  };
  const later = () => { clearTimeout(clusterTimer); clusterTimer = setTimeout(render, 60); };
  map.on('zoomend', render);
  return {
    kind: 'drawn',
    bbox() { const b = map.getBounds(); return [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()].map((x) => x.toFixed(4)).join(','); },
    zoom: () => map.getZoom(),
    inView: (la, ln) => map.getBounds().pad(0.2).contains([la, ln]),
    setDot(f, flash, popupEl) {
      let m = dots.get(f.id);
      if (m) { pinEl(m.pinEl, f, flash); m.setLatLng([f.lat, f.lng]); m.setPopupContent(popupEl); m.setZIndexOffset(f.done ? 0 : 500); return; }
      const el = pinEl(null, f, flash);
      m = L.marker([f.lat, f.lng], { icon: pinIcon(el), title: '', alt: `${f.label}: ${f.status_label}`, riseOnHover: true, zIndexOffset: f.done ? 0 : 500, bubblingMouseEvents: false })
        .bindPopup(popupEl, { className: 'gpopup', maxWidth: 260, autoPanPadding: [24, 24] });
      m.pinEl = el; dots.set(f.id, m);
      if (map.getZoom() >= CLUSTER_BELOW) pinLayer.addLayer(m); else later();
    },
    dotIds: () => [...dots.keys()],
    removeDot(id) { const m = dots.get(id); if (m) { pinLayer.removeLayer(m); dots.delete(id); later(); } },
    clearDots() { pinLayer.clearLayers(); clusterLayer.clearLayers(); dots.clear(); },
    setCells(list, popupFor) {
      cellLayer.clearLayers();
      for (const c of list) L.circleMarker([c.lat, c.lng], { radius: cellSize(c.count) / 2, color: '#ffffff', weight: 2, fillColor: heat(c.count), fillOpacity: 0.85, bubblingMouseEvents: false, className: 'gcell-circle' }).bindPopup(popupFor(c), { className: 'gpopup' }).addTo(cellLayer);
    },
    setPin(la, ln) {
      if (!pin) {
        const el = h('div', { class: 'gpin you', role: 'img', 'aria-label': 'Your report' }); el.innerHTML = PIN_SVG;
        pin = L.marker([la, ln], { icon: pinIcon(el), interactive: false, keyboard: false, zIndexOffset: 1000 }).addTo(map);
      }
      pin.setLatLng([la, ln]);
    },
    destroy() { clearTimeout(placeTimer); clearTimeout(clusterTimer); map.remove(); canvas.classList.remove('drawn'); },
  };
}

// One live map. layer 'issues': every public problem as a point. layer 'crime': crime reports
// counted in areas about 650 m across. onPick(lat, lng) is called when someone clicks the map.
// Uses the map service the server is set up for (Google, Apple or Azure), and the drawn map
// otherwise or if that service fails to load or refuses this site's credentials.
function liveMap(layer, onPick) {
  const crime = layer === 'crime';
  const canvas = h('div', { class: 'map-canvas', role: 'region', 'aria-label': crime ? 'Crime map' : 'Map of reported problems' });
  const feed = h('ol', { class: 'feed', 'aria-live': 'polite' });
  const live = h('span', { class: 'live' }, h('i'), 'Connecting');
  const note = h('p', { class: 'hint' });
  const engineNote = h('p', { class: 'hint', hidden: true });
  const pickHint = h('p', { class: 'hint' }, 'Click the map to set where your report is.');
  const f1 = crime
    ? select([['7d', 'Last 7 days'], ['1d', 'Last 24 hours'], ['30d', 'Last 30 days']], '7d', { id: `${layer}-period` })
    : select([['all', 'All reports'], ['open', 'Still open'], ['done', 'Fixed']], 'all', { id: `${layer}-status` });
  const f2 = select([['', crime ? 'All crimes' : 'All problems'], ...(crime ? store.meta.crimeTypes.map((t) => [t.key, t.label])
    : store.meta.categories.filter((c) => c.trade).map((c) => [c.key, c.label]))], '', { id: `${layer}-type` });
  const section = h('section', { class: 'livemap', id: crime ? 'crime-map' : 'problem-map', 'aria-labelledby': `${layer}-map-h` },
    h('div', { class: 'shell' },
      h('div', { class: 'row-head' }, h('h2', { id: `${layer}-map-h` }, crime ? 'Live crime map' : 'Live map of reported problems'), live),
      h('p', { class: 'muted' }, crime
        ? 'Crime reports sent through SAT.ai, counted by area. To protect victims and people who report, the map shows areas about 650 m across, never exact spots, times or details.'
        : 'Every problem reported in a public place, updating as reports come in and crews fix them. Click a dot for its status.'),
      store.meta.map?.sample && h('p', { class: 'hint' }, 'Preview: the real site shows this on Google Maps, Apple Maps or Azure Maps. This preview can\'t load those, so it draws its own Google-style map from open data, and it adds simulated sample reports every few seconds so you can watch the map update. Your own reports appear too.'),
      h('div', { class: 'map-filters' }, field(crime ? 'Period' : 'Show', f1), field(crime ? 'Crime' : 'Problem', f2)),
      h('div', { class: 'map-grid' },
        h('div', {}, canvas, pickHint, note, engineNote),
        h('div', { class: 'feed-box' }, h('h3', {}, crime ? 'Just reported' : 'Latest updates'), feed,
          crime && h('p', { class: 'hint' }, 'Shown by city or county only.')))));

  const empty = h('li', { class: 'empty' }, h('span', { class: 'muted' }, crime ? 'Nothing new since you opened this page. New reports show here as they come in.' : 'Waiting for the first update.'));
  feed.append(empty);
  const addFeed = (text, when, fresh) => {
    const li = h('li', { class: fresh ? 'fresh' : '' }, h('span', {}, text), when && h('small', {}, when));
    empty.remove();
    feed.prepend(li);
    while (feed.children.length > 8) feed.lastChild.remove();
  };
  let engine = null; let es = null; let timer = null; let gone = false; let picked = null;

  const popupFor = (f) => h('div', { class: 'map-pop' }, h('strong', {}, f.label), h('div', {}, f.status_label),
    f.place && h('div', { class: 'muted' }, `${f.department ? `${f.department}, ` : ''}${f.place}`),
    h('div', { class: 'muted' }, `Reported ${ago(f.reported)}${f.bids ? `, ${f.bids} bid${f.bids === 1 ? '' : 's'}` : ''}`));
  const cellPopup = (c) => h('div', { class: 'map-pop' }, h('strong', {}, `${c.count} report${c.count === 1 ? '' : 's'} in this area`),
    h('div', { class: 'muted' }, f1.options[f1.selectedIndex].text),
    ...Object.entries(c.types).sort((a, z) => z[1] - a[1]).map(([k, n]) => h('div', {}, `${(store.meta.crimeTypes.find((t) => t.key === k) || {}).label || k}: ${n}`)));
  const matches = (f) => (!f2.value || f.category === f2.value) && (f1.value === 'all' || (f1.value === 'done') === f.done);

  async function refresh() {
    const b = engine?.bbox();
    if (!b) return;
    if (crime) {
      const r = await api(`/api/map/crime?period=${f1.value}&type=${f2.value}&bbox=${b}`);
      engine.setCells(r.cells, cellPopup);
      note.textContent = `${r.total} report${r.total === 1 ? '' : 's'} in view. Larger, redder circles mean more reports.`;
    } else {
      const r = await api(`/api/map/issues?status=${f1.value}&category=${f2.value}&bbox=${b}`);
      const seen = new Set(r.features.map((f) => f.id));
      for (const id of engine.dotIds()) if (!seen.has(id)) engine.removeDot(id);
      r.features.forEach((f) => engine.setDot(f, false, popupFor(f)));
      note.textContent = `${r.features.length} report${r.features.length === 1 ? '' : 's'} in view.${r.features.length >= 2000 ? ' Zoom in to see all of them.' : ''}`;
      if (feed.firstChild === empty) [...r.features].filter((f) => f.place).sort((a, z) => Date.parse(a.updated) - Date.parse(z.updated)).slice(-8).forEach((f) => addFeed(`${f.label} in ${f.place}: ${f.status_label}`, ago(f.updated)));
    }
  }
  const soon = () => { clearTimeout(timer); timer = setTimeout(() => refresh().catch(() => {}), 250); };
  const hooks = {
    moved: soon,
    clicked: (la, ln) => { if (!onPick) return; picked = [la, ln]; engine?.setPin(la, ln); onPick(la, ln); },
  };
  if (!onPick) pickHint.hidden = true;

  async function useDrawn(reason) {
    engine?.destroy(); engine = null;
    if (reason) { engineNote.textContent = reason; engineNote.hidden = false; }
    try { engine = await drawnEngine(canvas, store.meta.map?.start || [39.5, -98.35, 4], hooks); }
    catch {
      canvas.replaceChildren(h('p', { class: 'map-fallback' }, 'The map could not load. Reports still work, and the list beside updates live.'));
      pickHint.hidden = true;
      return;
    }
    if (picked) engine.setPin(...picked);
  }
  const m = store.meta.map || {};
  const service = MAP_ENGINES[m.provider] && m[m.provider] ? m.provider : null;
  const offAuth = onMapsAuthFailure(() => { if (!gone && service && engine?.kind === service) useDrawn(`${MAP_NAMES[service]} turned down this site's map credentials, so this map is drawn from open data instead.`); });

  async function start() {
    const view = m.start || [39.5, -98.35, 4];
    if (service) {
      try {
        const e = await MAP_ENGINES[service](canvas, view, m[service], hooks);
        if (gone) { e.destroy(); return; }
        engine = e;
        if (picked) engine.setPin(...picked);
        return;
      } catch (err) {
        if (gone) return;
        const refused = /unauthori[sz]ed|forbidden|\b40[13]\b/i.test(err?.message || '');
        return useDrawn(`${MAP_NAMES[service]} ${refused ? 'turned down this site\'s map credentials' : 'could not load'}, so this map is drawn from open data instead.`);
      }
    }
    if (!gone) await useDrawn();
  }

  for (const el of [f1, f2]) el.addEventListener('change', () => { if (!crime) engine?.clearDots(); soon(); });
  es = new EventSource(`/api/map/stream?layer=${crime ? 'crime' : 'issues'}`);
  es.addEventListener('ready', () => { live.className = 'live on'; live.lastChild.textContent = 'Live'; });
  es.onerror = () => { live.className = 'live'; live.lastChild.textContent = 'Reconnecting'; };
  es.addEventListener('issue', (e) => {
    const f = JSON.parse(e.data);
    if (f.place) addFeed(`${f.label} in ${f.place}: ${f.status_label}`, 'just now', true);
    if (engine && matches(f) && engine.inView(f.lat, f.lng)) engine.setDot(f, true, popupFor(f));
  });
  es.addEventListener('crime', (e) => {
    const c = JSON.parse(e.data);
    addFeed(`${c.label} reported${c.place ? ` in ${c.place}` : ''}`, 'within the last hour', true);
    soon();
  });
  // Both map libraries need a laid-out container: start once the section is on the page.
  requestAnimationFrame(() => requestAnimationFrame(() => start().catch(() => {})));
  return { el: section, destroy: () => { gone = true; offAuth(); es?.close(); clearTimeout(timer); engine?.destroy(); } };
}

// ---------- header ----------
const NAV = [['#/report', 'Report a problem'], ['#/crime', 'Report a crime'], ['#/drivers', 'Drivers report'], ['#/track', 'Track a report'], ['#/directory', 'Contractor directory'], ['#/agency', 'For agencies'], ['#/vendor', 'For contractors']];
function renderHeader() {
  const here = location.hash.split('/').slice(0, 2).join('/') || '#/report';
  topEl.replaceChildren(h('div', { class: 'shell' },
    h('div', { class: 'brand' },
      h('a', { class: 'plaque', href: '#/report', 'aria-label': 'SAT.ai home' }, 'SAT.ai'),
      h('p', { class: 'slogan' }, 'If you see something wrong just ', h('strong', {}, 'S'), 'end ', h('strong', {}, 'A'), 'bout ', h('strong', {}, 'T'), 'hat')),
    h('nav', { 'aria-label': 'Main' }, NAV.map(([href, label]) => h('a', { href, 'aria-current': here === href ? 'page' : null }, label))),
    store.user && h('div', { class: 'who' }, h('span', {}, store.user.name),
      h('button', { class: 'linkbtn', onclick: signOut }, 'Sign out'))));
}
function signOut() { store.token = null; store.user = null; session('sat_token', null); renderHeader(); route(); }
function signedIn(res) { store.token = res.token; store.user = res.user; session('sat_token', res.token); renderHeader(); route(); }

// ---------- router ----------
async function route() {
  renderHeader();
  const [, page, arg, arg2] = location.hash.split('/');
  try {
    const view = { report: viewReport, crime: viewCrime, drivers: viewDrivers, evidence: viewEvidence, track: viewTrack, directory: viewDirectory, agency: viewAgency, vendor: viewVendor }[page || 'report'] || viewReport;
    await view(arg, arg2);
  } catch (e) {
    mount(h('div', { class: 'shell page' }, notice(e.message || 'Something went wrong', 'error')));
  }
  app.focus({ preventScroll: true });
}

// ---------- report ----------
function viewReport() {
  const loc = { lat: null, lng: null };
  const desc = h('textarea', { id: 'description', required: true, maxlength: 2000, placeholder: 'For example: Large pothole in the right lane on Main Street near the bus stop. It damaged my tire.' });
  const files = h('input', { type: 'file', id: 'media', accept: 'image/*,video/*', multiple: true });
  const fileNote = h('p', { class: 'hint' }, 'Photos help us verify faster and get contractors invited sooner. Up to 6 files.');
  files.addEventListener('change', () => { fileNote.textContent = files.files.length ? `${files.files.length} file${files.files.length > 1 ? 's' : ''} selected` : 'Photos help us verify faster and get contractors invited sooner. Up to 6 files.'; });
  const locStatus = h('span', { class: 'hint', role: 'status' }, 'Not shared yet');
  const picker = placePicker('loc');
  const locBtn = h('button', { type: 'button', class: 'btn quiet small', onclick: () => {
    if (!navigator.geolocation) { locStatus.textContent = 'Location is not available in this browser. Choose the place below instead.'; return; }
    locStatus.textContent = 'Finding you…';
    navigator.geolocation.getCurrentPosition(
      (p) => { loc.lat = p.coords.latitude; loc.lng = p.coords.longitude; locStatus.textContent = `Location captured (within about ${Math.round(p.coords.accuracy)} m)`; },
      () => { locStatus.textContent = 'Could not get your location. Choose the place below instead.'; },
      { enableHighAccuracy: true, timeout: 10000 });
  } }, 'Use my current location');
  const address = h('input', { id: 'address', type: 'text', maxlength: 200, placeholder: 'Street, cross street or landmark' });
  const email = h('input', { id: 'email', type: 'email', autocomplete: 'email' });
  const err = h('div', { 'aria-live': 'polite' });
  const send = h('button', { class: 'btn', type: 'submit' }, 'Send report');

  const form = h('form', { class: 'panel', novalidate: true, onsubmit: async (e) => {
    e.preventDefault(); err.replaceChildren();
    if (desc.value.trim().length < 10) { err.append(notice('Describe the problem in at least 10 characters.', 'error')); desc.focus(); return; }
    if (loc.lat == null && !picker.place) { err.append(notice('Share your location or choose your state and city, town or county so we can send this to the right office.', 'error')); return; }
    const fd = new FormData();
    fd.append('description', desc.value.trim()); fd.append('address', address.value); fd.append('email', email.value);
    if (loc.lat != null) { fd.append('lat', loc.lat); fd.append('lng', loc.lng); } else fd.append('jurisdiction_id', picker.place);
    for (const f of files.files) fd.append('media', f);
    setBusy(send, true, 'Sending…');
    try { const r = await api('/api/incidents', { method: 'POST', form: fd }); recent(r.code); location.hash = `#/track/${r.code}`; }
    catch (ex) { err.append(notice(ex.message, 'error')); setBusy(send, false, 'Send report'); }
  } },
    field('What is the problem?', desc),
    h('div', { class: 'field' }, h('label', { for: 'media' }, 'Photos or video'), files, fileNote),
    h('fieldset', {}, h('legend', {}, 'Where is it?'),
      h('div', { class: 'inline' }, locBtn, locStatus),
      h('p', { class: 'hint' }, 'No location sharing? Pick the place and add the address below.'),
      h('div', { class: 'two' }, field('State', picker.stateSel), field('City, town or county', picker.placeSel)),
      h('p', { class: 'hint' }, 'Or click the exact spot on the live map below.')),
    field('Address or landmark (optional)', address),
    field('Email for updates (optional)', email, 'Only used to send status updates. It is never shown publicly.'),
    err, h('div', { class: 'actions' }, send));

  const demo = h('section', { class: 'shell demo', id: 'how', 'aria-labelledby': 'how-h' },
    h('h2', { id: 'how-h' }, 'See how SAT.ai works'),
    h('p', { class: 'muted' }, 'A narrated walkthrough (1 minute 56 seconds) of one pothole in Philadelphia, from the first photo to the contractor being paid. Turn on captions in the player for the narration as text.'),
    h('video', { src: 'demo.mp4', poster: 'demo-poster.jpg', controls: true, preload: 'none', playsinline: true, width: 1280, height: 720, 'aria-describedby': 'demo-steps' },
      h('track', { kind: 'captions', src: 'demo-captions.vtt', srclang: 'en', label: 'English' })),
    h('details', {}, h('summary', {}, 'Read the steps instead'),
      h('ol', { id: 'demo-steps' },
        h('li', {}, 'Report it: describe the problem, add a photo or video, and share your location or pick the place.'),
        h('li', {}, 'Track it: you get a code right away. AI identifies the problem and sends it to the right city, county or state office.'),
        h('li', {}, 'Verify it: at a 90% verification score or higher, bidding opens and nearby contractors get an email. Below that, a staff member reviews it first.'),
        h('li', {}, 'Bid: contractors send a price from their portal.'),
        h('li', {}, 'Award: agency staff compare the bids and the AI’s reasoning, pick one, and fund the contract. The money is held until the work is approved.'),
        h('li', {}, 'Pay: the contractor marks the work done, the agency approves it, and the contractor is paid, less the 1% platform fee.'))));
  const problemMap = liveMap('issues', (lat, lng) => { loc.lat = lat; loc.lng = lng; locStatus.textContent = `Location set on the map (${lat.toFixed(5)}, ${lng.toFixed(5)}).`; });
  mount(demo, h('div', { class: 'shell page split' },
    h('section', { class: 'sign', 'aria-labelledby': 'h1' },
      h('h1', { id: 'h1' }, 'Report a problem. Watch it get fixed.'),
      h('p', {}, 'Potholes, dead streetlights, graffiti, dumping, broken equipment. Tell us what you see. For theft, a break-in or another crime, use ', h('a', { href: '#/crime', class: 'on-sign' }, 'Report a crime'), '. For dangerous driving or a crash, use ', h('a', { href: '#/drivers', class: 'on-sign' }, 'Drivers report'), '.'),
      h('ul', { class: 'route' },
        h('li', {}, 'You describe it and add a photo or video.'),
        h('li', {}, 'AI sorts it and sends it to the right city, county or state office.'),
        h('li', {}, 'Local contractors bid, the agency picks one, and you follow the repair until the contractor is paid.')),
      h('p', {}, coverageLine()),
      h('p', { class: 'alert' }, 'Danger to someone right now? Call 911 first.')),
    form), problemMap.el);
  cleanup = problemMap.destroy;
}

// ---------- tracker ----------
// ---------- crime report ----------
function packetToken(code, token) {
  try {
    const map = JSON.parse(localStorage.getItem('sat_packets') || '{}');
    if (token) { map[code] = token; localStorage.setItem('sat_packets', JSON.stringify(map)); }
    return map[code] || null;
  } catch { return null; }
}

// Anonymous tips: redraw photos in the browser before upload. This drops every hidden detail
// (location, time, camera) and keeps the photo upright. The server cleans JPEG and PNG again.
async function cleanPhoto(file) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || typeof createImageBitmap !== 'function') return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const canvas = document.createElement('canvas');
    canvas.width = bmp.width; canvas.height = bmp.height;
    canvas.getContext('2d').drawImage(bmp, 0, 0);
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.92));
    return blob ? new File([blob], `photo-${Math.random().toString(36).slice(2, 8)}.jpg`, { type: 'image/jpeg' }) : file;
  } catch { return file; }
}

function radios(name, options, onChange) {
  return h('div', { class: 'checks', role: 'radiogroup' }, options.map(([value, label]) => h('label', {}, h('input', { type: 'radio', name, value, onchange: onChange }), label)));
}
const radioValue = (root, name) => root.querySelector(`input[name="${name}"]:checked`)?.value || '';

function viewCrime() {
  const loc = { lat: null, lng: null };
  const stop = h('div', { 'aria-live': 'assertive' });
  const rest = h('div', { hidden: true });
  const now = h('fieldset', {}, h('legend', {}, 'Is it happening now, or is anyone hurt or in danger?'),
    radios('happening', [['yes', 'Yes'], ['no', 'No, it already happened and no one is in danger']], () => {
      const v = radioValue(now, 'happening');
      stop.replaceChildren(v === 'yes' ? h('div', { class: 'call911', role: 'alert' }, h('strong', {}, 'Call 911 now.'), h('p', {}, 'This site cannot send help, and reports here are not watched around the clock. When everyone is safe, you can come back and send photos and details.')) : '');
      rest.hidden = v !== 'no';
    }));
  const type = select([['', 'Choose one'], ...store.meta.crimeTypes.map((t) => [t.key, t.label])], '', { id: 'crime-type' });
  const fraudTip = h('div');
  type.addEventListener('change', () => fraudTip.replaceChildren(type.value === 'fraud' ? notice(h('span', {}, 'Online scams can also be reported to the FBI at ', h('a', { href: 'https://www.ic3.gov', target: '_blank', rel: 'noopener' }, 'ic3.gov'), ' and to the FTC at ', h('a', { href: 'https://reportfraud.ftc.gov', target: '_blank', rel: 'noopener' }, 'ReportFraud.ftc.gov'), '.')) : ''));
  const pad = (n) => String(n).padStart(2, '0');
  const d0 = new Date(); const nowLocal = `${d0.getFullYear()}-${pad(d0.getMonth() + 1)}-${pad(d0.getDate())}T${pad(d0.getHours())}:${pad(d0.getMinutes())}`;
  const occurred = h('input', { id: 'occurred', type: 'datetime-local', max: nowLocal });
  const desc = h('textarea', { id: 'crime-desc', maxlength: 2000, placeholder: 'For example: Someone broke the rear window of my car overnight and took a backpack with a laptop.' });
  const files = h('input', { type: 'file', id: 'crime-media', accept: 'image/*,video/*', multiple: true });
  const locStatus = h('span', { class: 'hint', role: 'status' }, 'Not shared yet');
  const picker = placePicker('cloc');
  const address = h('input', { id: 'crime-address', maxlength: 200, placeholder: 'Street, cross street or landmark' });
  const property = h('input', { id: 'property', maxlength: 300, placeholder: 'For example: black backpack, laptop' });
  const value = h('input', { id: 'value', maxlength: 40, placeholder: 'For example: $1,200' });
  const suspect = h('textarea', { id: 'suspect', maxlength: 600, class: 'short' });
  const typeBox = h('div');
  const name = h('input', { id: 'c-name', maxlength: 120, autocomplete: 'name' });
  const phone = h('input', { id: 'c-phone', maxlength: 40, type: 'tel', autocomplete: 'tel' });
  const email = h('input', { id: 'c-email', maxlength: 200, type: 'email', autocomplete: 'email' });
  const relationship = select([['', 'Choose one'], ['victim', 'I am the victim'], ['witness', 'I saw it happen'], ['other', 'I am reporting for someone else']], '', { id: 'c-rel' });
  const signature = h('input', { id: 'c-sign', maxlength: 120, autocomplete: 'off' });
  const confirmEmail = h('input', { id: 'c-confirm', maxlength: 200, type: 'email', autocomplete: 'off' });
  const anonWarn = h('div', { 'aria-live': 'polite' });
  const choice = (value, title, desc) => h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'rtype', value, onchange: () => showType() }), h('span', {}, h('strong', {}, title), h('small', {}, desc)));
  const rtype = h('fieldset', {}, h('legend', {}, 'How do you want to send it?'),
    h('div', { class: 'choices' },
      choice('formal', 'Formal report', 'With your name and contact details, signed by you. Police can follow up with you.'),
      choice('anonymous', 'Anonymous tip', 'No name or contact details. Police cannot reach you or tell you the outcome.')));
  const fileWarning = () => {
    if (radioValue(rtype, 'rtype') !== 'anonymous') { anonWarn.replaceChildren(); return; }
    const risky = [...files.files].filter((f) => !['image/jpeg', 'image/png', 'image/webp'].includes(f.type));
    anonWarn.replaceChildren(risky.length ? notice(`${risky.length} of your files (${risky.map((f) => f.name).join(', ')}) may still contain the location where they were taken. SAT.ai can only clean JPEG, PNG and WebP photos. Leave them out if that matters.`, 'error') : '');
  };
  files.addEventListener('change', fileWarning);
  function showType() {
    const t = radioValue(rtype, 'rtype');
    typeBox.replaceChildren(...(t === 'formal'
      ? [field('Your full name', name), h('div', { class: 'two' }, field('Phone', phone), field('Email', email)),
        h('p', { class: 'hint' }, 'Add a phone number, an email, or both. They go to police only, never on the public tracker.'),
        field('How are you involved?', relationship),
        field('Sign by typing your full name', signature, 'This signs your statement that the report is true.')]
      : t === 'anonymous'
        ? [notice(h('span', {}, h('strong', {}, 'Sent without your name. '), 'Police won\u2019t know who sent it and can\u2019t contact you, so keep your report code to follow it here. SAT.ai removes hidden location, time and camera details from photos. What you write, and what your photos or videos show, can still identify you.')),
          anonWarn,
          field('Email for your own copy (optional)', confirmEmail, 'Never sent to police, but SAT.ai keeps it with the report. Leave it empty to stay fully anonymous.')]
        : []));
    fileWarning();
  }
  const attest = h('input', { type: 'checkbox', id: 'attest' });
  const err = h('div', { 'aria-live': 'polite' });
  const send = h('button', { class: 'btn', type: 'submit' }, 'Send to police');
  const locBtn = h('button', { type: 'button', class: 'btn quiet small', onclick: () => {
    if (!navigator.geolocation) { locStatus.textContent = 'Location is not available in this browser. Choose the place below instead.'; return; }
    locStatus.textContent = 'Finding you…';
    navigator.geolocation.getCurrentPosition(
      (p) => { loc.lat = p.coords.latitude; loc.lng = p.coords.longitude; locStatus.textContent = `Location captured (within about ${Math.round(p.coords.accuracy)} m). Use this only if you are where it happened.`; },
      () => { locStatus.textContent = 'Could not get your location. Choose the place below instead.'; },
      { enableHighAccuracy: true, timeout: 10000 });
  } }, 'Use my current location');

  rest.append(
    field('What kind of crime was it?', type), fraudTip,
    field('When did it happen?', occurred, 'Your best estimate is fine.'),
    h('fieldset', {}, h('legend', {}, 'Where did it happen?'), h('div', { class: 'inline' }, locBtn, locStatus),
      h('div', { class: 'two' }, field('State', picker.stateSel), field('City, town or county', picker.placeSel)),
      h('p', { class: 'hint' }, 'Or click the spot on the crime map below. Only you see that exact spot; the public map shows a wider area.')),
    field('Address or landmark', address),
    field('What happened?', desc),
    h('div', { class: 'field' }, h('label', { for: 'crime-media' }, 'Photos or video'), files, h('p', { class: 'hint' }, 'Up to 6 files, such as photos of the damage or doorbell camera clips. They go into your evidence file and are not shown publicly.')),
    h('div', { class: 'two' }, field('What was taken or damaged? (optional)', property), field('Estimated value (optional)', value)),
    field('People or vehicles involved (optional)', suspect, 'Describe only what you saw: actions, clothing, vehicle, license plate. Do not guess at anyone\u2019s background.'),
    rtype, typeBox,
    h('div', { class: 'field attest' }, h('label', { for: 'attest' }, attest, ' This is true to the best of my knowledge. I understand this is not an official police report and does not create a case number, and that knowingly making a false report to police is a crime.')),
    err, h('div', { class: 'actions' }, send));

  const form = h('form', { class: 'panel', novalidate: true, onsubmit: async (e) => {
    e.preventDefault(); err.replaceChildren();
    const problem = (m, el) => { err.append(notice(m, 'error')); el?.focus(); };
    if (radioValue(now, 'happening') !== 'no') return problem('If it is happening now or anyone is hurt or in danger, call 911.');
    if (!type.value) return problem('Choose what kind of crime it was.', type);
    if (!occurred.value) return problem('Enter when it happened.', occurred);
    if (loc.lat == null && !picker.place) return problem('Share your location or choose the state and place where it happened.');
    if (desc.value.trim().length < 10) return problem('Describe what happened in at least 10 characters.', desc);
    const c = radioValue(rtype, 'rtype');
    if (!c) return problem('Choose a formal report or an anonymous tip.');
    if (c === 'formal') {
      if (!name.value.trim()) return problem('Add your full name, or send an anonymous tip instead.', name);
      if (!phone.value.trim() && !email.value.trim()) return problem('Add a phone number or email so police can reach you.', phone);
      if (!relationship.value) return problem('Say how you are involved.', relationship);
      const same = (x) => x.toLowerCase().replace(/\s+/g, ' ').trim();
      if (same(signature.value) !== same(name.value)) return problem('Sign by typing your full name exactly as above.', signature);
    }
    if (!attest.checked) return problem('Confirm the statement above the button before sending.', attest);
    const fd = new FormData();
    const add = (k, v) => fd.append(k, v);
    add('kind', 'crime'); add('happening_now', 'no'); add('crime_type', type.value); add('occurred_at', new Date(occurred.value).toISOString());
    add('description', desc.value.trim()); add('address', address.value); add('property', property.value); add('value', value.value); add('suspect', suspect.value);
    add('report_type', c); add('attest', 'yes');
    if (c === 'formal') { add('name', name.value); add('phone', phone.value); add('email', email.value); add('relationship', relationship.value); add('signature', signature.value); } else add('confirm_email', confirmEmail.value);
    if (loc.lat != null) { add('lat', loc.lat); add('lng', loc.lng); } else add('jurisdiction_id', picker.place);
    send.disabled = true; send.textContent = 'Sending…';
    for (const f of files.files) fd.append('media', c === 'anonymous' ? await cleanPhoto(f) : f);
    try {
      const r = await api('/api/incidents', { method: 'POST', form: fd });
      recent(r.code); packetToken(r.code, r.packet_token);
      location.hash = `#/track/${r.code}`;
    } catch (ex) { err.append(notice(ex.message, 'error')); send.disabled = false; send.textContent = 'Send to police'; }
  } }, now, stop, rest);

  const crimeMap = liveMap('crime', (lat, lng) => { loc.lat = lat; loc.lng = lng; locStatus.textContent = `Location set on the map (${lat.toFixed(5)}, ${lng.toFixed(5)}).`; });
  mount(h('div', { class: 'shell page split' },
    h('section', { class: 'sign', 'aria-labelledby': 'h1' },
      h('h1', { id: 'h1' }, 'Report a crime'),
      h('p', {}, 'For crimes that already happened: theft, a break-in, a car break-in, vandalism, a scam.'),
      h('ul', { class: 'route' },
        h('li', {}, 'You describe what happened, add photos or video, and choose: a formal report with your name, or an anonymous tip.'),
        h('li', {}, 'We find the police department or sheriff for that spot.'),
        h('li', {}, 'We send them an evidence file with your photos and details, and give you a copy.')),
      h('p', {}, 'This is not an official police report and does not create a case number. Some departments have not connected to SAT.ai yet: we save your report for them and tell you how to reach them.'),
      h('p', { class: 'alert' }, 'Happening now, or anyone hurt? Call 911.')),
    form), crimeMap.el);
  cleanup = crimeMap.destroy;
}

// ---------- drivers report ----------
// For bad, reckless, drunk or wrong-way driving and crashes, sent to the police for that road: city or town
// police, the state police or highway patrol, or a toll road, bridge or transit police force. Never while driving.
const MOVING_MPS = 4.5; // about 10 mph: faster than walking or cycling slowly
function viewDrivers() {
  const loc = { lat: null, lng: null, moving: false };
  const meta = store.meta;
  const stop = h('div', { 'aria-live': 'assertive' });
  const rest = h('div', { hidden: true });
  const call911 = (title, text) => h('div', { class: 'call911', role: 'alert' }, h('strong', {}, title), h('p', {}, text),
    h('p', {}, h('a', { class: 'btn', href: 'tel:911' }, 'Call 911')));
  const pullOver = () => h('div', { class: 'call911', role: 'alert' }, h('strong', {}, 'Please don\u2019t use your phone while driving.'),
    h('p', {}, 'Pull over somewhere safe and stop first, or hand the phone to a passenger. Holding a phone while driving is against the law in Pennsylvania and many other states.'),
    h('p', {}, 'If the driver is a danger to others right now, call 911 hands-free or once you have stopped.'));
  const gate = () => {
    const where = radioValue(placeQ, 'rplace'); const now = radioValue(nowQ, 'dnow');
    let block = null;
    if (where === 'driving') block = pullOver();
    else if (now === 'yes') block = call911('Call 911 now.', 'This site cannot send help, and reports here are not watched around the clock. Tell 911 where you are, which way the vehicle is going, and what it looks like. Do not follow it.');
    else if (type.value === 'crash' && (radioValue(crashQ, 'hurt') === 'yes' || radioValue(crashQ, 'tow') === 'yes')) block = call911('Call 911 now.', 'When anyone is hurt or a vehicle cannot be driven away, police must be told right away (in Pennsylvania this is the law), and an online report does not do that.');
    else if (loc.moving && where === 'stopped') block = pullOver();
    stop.replaceChildren(block || '');
    rest.hidden = !(where && where !== 'driving' && now === 'no');
    crashQ.hidden = type.value !== 'crash';
    send.disabled = Boolean(block);
  };
  const placeQ = h('fieldset', {}, h('legend', {}, 'Where are you right now?'),
    radios('rplace', [['driving', 'I am driving right now'], ...meta.reporterPlaces.map((p) => [p.key, p.label])], gate));
  const nowQ = h('fieldset', {}, h('legend', {}, 'Is the driver still on the road near you, or is anyone hurt or in danger?'),
    radios('dnow', [['yes', 'Yes'], ['no', 'No, it is over and no one is in danger']], gate));
  const type = select([['', 'Choose one'], ...meta.drivingTypes.map((t) => [t.key, t.label])], '', { id: 'd-type', onchange: gate });
  const crashQ = h('div', { hidden: true },
    h('fieldset', {}, h('legend', {}, 'Was anyone hurt?'), radios('hurt', [['yes', 'Yes, or I am not sure'], ['no', 'No']], gate)),
    h('fieldset', {}, h('legend', {}, 'Does any vehicle need to be towed?'), radios('tow', [['yes', 'Yes, or I am not sure'], ['no', 'No, every vehicle could be driven away']], gate)));
  const pad = (n) => String(n).padStart(2, '0');
  const d0 = new Date(); const nowLocal = `${d0.getFullYear()}-${pad(d0.getMonth() + 1)}-${pad(d0.getDate())}T${pad(d0.getHours())}:${pad(d0.getMinutes())}`;
  const occurred = h('input', { id: 'd-occurred', type: 'datetime-local', max: nowLocal, value: nowLocal });
  const road = h('input', { id: 'd-road', maxlength: 120, placeholder: 'For example: I-95 near exit 22, or Broad St at Girard Ave' });
  const roadType = select([['', 'Choose one'], ...meta.roadTypes.map((t) => [t.key, t.label])], '', { id: 'd-roadtype' });
  const roadHint = h('p', { class: 'hint', role: 'status' }, 'This decides which police get it: city or town police, the state police, or a toll road, bridge or transit police force.');
  road.addEventListener('input', () => {
    const g = suggestRoadType(road.value);
    if (g && !roadType.dataset.picked) roadType.value = g;
  });
  roadType.addEventListener('change', () => { roadType.dataset.picked = '1'; });
  const direction = select([['', 'Not sure'], ...meta.directions.map((d) => [d, d[0].toUpperCase() + d.slice(1)])], '', { id: 'd-dir' });
  const vehicle = h('input', { id: 'd-vehicle', maxlength: 300, placeholder: 'For example: silver Honda Civic with a dented rear bumper' });
  const plate = h('input', { id: 'd-plate', maxlength: 12, autocomplete: 'off', autocapitalize: 'characters' });
  const plateState = select([['', 'State'], ...meta.states.map((s) => [s.code, s.code])], '', { id: 'd-plate-state' });
  const transit = h('input', { type: 'checkbox', id: 'd-transit' });
  const desc = h('textarea', { id: 'd-desc', maxlength: 2000, placeholder: 'For example: A pickup truck weaved across all three lanes at high speed, tailgated cars and nearly hit a motorcycle.' });
  const files = h('input', { type: 'file', id: 'd-media', accept: 'image/*,video/*', multiple: true });
  const locStatus = h('span', { class: 'hint', role: 'status' }, 'Not shared yet');
  const picker = placePicker('dloc');
  const address = h('input', { id: 'd-address', maxlength: 200, placeholder: 'Nearest cross street, exit or landmark' });
  const typeBox = h('div');
  const name = h('input', { id: 'd-name', maxlength: 120, autocomplete: 'name' });
  const phone = h('input', { id: 'd-phone', maxlength: 40, type: 'tel', autocomplete: 'tel' });
  const email = h('input', { id: 'd-email', maxlength: 200, type: 'email', autocomplete: 'email' });
  const relationship = select([['', 'Choose one'], ['victim', 'It happened to me or my vehicle'], ['witness', 'I saw it happen'], ['other', 'I am reporting for someone else']], '', { id: 'd-rel' });
  const signature = h('input', { id: 'd-sign', maxlength: 120, autocomplete: 'off' });
  const confirmEmail = h('input', { id: 'd-confirm', maxlength: 200, type: 'email', autocomplete: 'off' });
  const choice = (value, title, text) => h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'drtype', value, onchange: () => showType() }), h('span', {}, h('strong', {}, title), h('small', {}, text)));
  const rtype = h('fieldset', {}, h('legend', {}, 'How do you want to send it?'),
    h('div', { class: 'choices' },
      choice('formal', 'Formal report', 'With your name and contact details, signed by you. Police can follow up with you.'),
      choice('anonymous', 'Anonymous tip', 'No name or contact details. Police cannot reach you or tell you the outcome.')));
  function showType() {
    const t = radioValue(rtype, 'drtype');
    typeBox.replaceChildren(...(t === 'formal'
      ? [field('Your full name', name), h('div', { class: 'two' }, field('Phone', phone), field('Email', email)),
        h('p', { class: 'hint' }, 'Add a phone number, an email, or both. They go to police only, never on the public tracker.'),
        field('How are you involved?', relationship),
        field('Sign by typing your full name', signature, 'This signs your statement that the report is true.')]
      : t === 'anonymous'
        ? [notice(h('span', {}, h('strong', {}, 'Sent without your name. '), 'Police won\u2019t know who sent it and can\u2019t contact you. SAT.ai removes hidden location, time and camera details from photos, but dashcam videos may still show where and when they were recorded.')),
          field('Email for your own copy (optional)', confirmEmail, 'Never sent to police, but SAT.ai keeps it with the report.')]
        : []));
  }
  const attest = h('input', { type: 'checkbox', id: 'd-attest' });
  const err = h('div', { 'aria-live': 'polite' });
  const send = h('button', { class: 'btn', type: 'submit' }, 'Send to police');
  const locBtn = h('button', { type: 'button', class: 'btn quiet small', onclick: () => {
    if (!navigator.geolocation) { locStatus.textContent = 'Location is not available in this browser. Choose the place below instead.'; return; }
    locStatus.textContent = 'Finding you…';
    navigator.geolocation.getCurrentPosition(
      (p) => {
        loc.lat = p.coords.latitude; loc.lng = p.coords.longitude;
        loc.moving = Number(p.coords.speed) > MOVING_MPS;
        locStatus.textContent = `Location captured (within about ${Math.round(p.coords.accuracy)} m). Use this only if you are near where it happened.`;
        gate();
      },
      () => { locStatus.textContent = 'Could not get your location. Choose the place below instead.'; },
      { enableHighAccuracy: true, timeout: 10000 });
  } }, 'Use my current location');

  rest.append(
    field('What did you see?', type), crashQ,
    field('When did it happen?', occurred),
    h('fieldset', {}, h('legend', {}, 'Where did it happen?'), h('div', { class: 'inline' }, locBtn, locStatus),
      h('div', { class: 'two' }, field('State', picker.stateSel), field('City, town or county', picker.placeSel))),
    h('div', { class: 'two' }, field('Road or highway', road), field('Kind of road', roadType)), roadHint,
    h('div', { class: 'two' }, field('Direction of travel', direction), field('Cross street, exit or landmark', address)),
    field('Vehicle (optional)', vehicle, 'Color, make, model, type, and anything that stands out.'),
    h('div', { class: 'two' }, field('License plate (optional)', plate), field('Plate state', plateState)),
    h('div', { class: 'field' }, h('label', { for: 'd-transit' }, transit, ' It was a public bus, trolley or other transit vehicle')),
    field('What happened?', desc),
    h('div', { class: 'field' }, h('label', { for: 'd-media' }, 'Photos or dashcam video'), files, h('p', { class: 'hint' }, 'Up to 6 files. Only from a camera that was already recording, or taken after you stopped. They go into your evidence file and are not shown publicly.')),
    rtype, typeBox,
    h('div', { class: 'field attest' }, h('label', { for: 'd-attest' }, attest, ' This is true to the best of my knowledge. I understand this is not an official police report and does not create a case number, and that knowingly making a false report to police is a crime.')),
    err, h('div', { class: 'actions' }, send));

  const form = h('form', { class: 'panel', novalidate: true, onsubmit: async (e) => {
    e.preventDefault(); err.replaceChildren();
    const problem = (m, el) => { err.append(notice(m, 'error')); el?.focus(); };
    const where = radioValue(placeQ, 'rplace');
    if (!where || where === 'driving') return problem('Pull over and stop before sending a report, or let a passenger send it.');
    if (radioValue(nowQ, 'dnow') !== 'no') return problem('If the driver is still near you or anyone is hurt or in danger, call 911.');
    if (!type.value) return problem('Choose what you saw.', type);
    if (type.value === 'crash' && (radioValue(crashQ, 'hurt') !== 'no' || radioValue(crashQ, 'tow') !== 'no')) return problem('Answer both crash questions. If anyone is hurt or a vehicle needs towing, call 911.');
    if (!occurred.value) return problem('Enter when it happened.', occurred);
    if (loc.lat == null && !picker.place) return problem('Share your location or choose the state and place where it happened.');
    if (!roadType.value) return problem('Choose what kind of road it was.', roadType);
    if (desc.value.trim().length < 10) return problem('Describe what happened in at least 10 characters.', desc);
    const c = radioValue(rtype, 'drtype');
    if (!c) return problem('Choose a formal report or an anonymous tip.');
    if (c === 'formal') {
      if (!name.value.trim()) return problem('Add your full name, or send an anonymous tip instead.', name);
      if (!phone.value.trim() && !email.value.trim()) return problem('Add a phone number or email so police can reach you.', phone);
      if (!relationship.value) return problem('Say how you are involved.', relationship);
      const same = (x) => x.toLowerCase().replace(/\s+/g, ' ').trim();
      if (same(signature.value) !== same(name.value)) return problem('Sign by typing your full name exactly as above.', signature);
    }
    if (!attest.checked) return problem('Confirm the statement above the button before sending.', attest);
    const fd = new FormData();
    const add = (k, v) => fd.append(k, v);
    add('kind', 'driving'); add('happening_now', 'no'); add('reporter_place', where); add('driving_type', type.value);
    if (type.value === 'crash') { add('injuries', 'no'); add('towing', 'no'); }
    add('occurred_at', new Date(occurred.value).toISOString()); add('road', road.value); add('road_type', roadType.value); add('direction', direction.value);
    add('vehicle', vehicle.value); add('plate', plate.value); add('plate_state', plateState.value); if (transit.checked) add('transit_vehicle', 'yes');
    add('description', desc.value.trim()); add('address', address.value); add('report_type', c); add('attest', 'yes');
    if (c === 'formal') { add('name', name.value); add('phone', phone.value); add('email', email.value); add('relationship', relationship.value); add('signature', signature.value); } else add('confirm_email', confirmEmail.value);
    if (loc.lat != null) { add('lat', loc.lat); add('lng', loc.lng); } else add('jurisdiction_id', picker.place);
    send.disabled = true; send.textContent = 'Sending…';
    for (const f of files.files) fd.append('media', c === 'anonymous' ? await cleanPhoto(f) : f);
    try {
      const r = await api('/api/incidents', { method: 'POST', form: fd });
      recent(r.code); packetToken(r.code, r.packet_token);
      location.hash = `#/track/${r.code}`;
    } catch (ex) { err.append(notice(ex.message, 'error')); send.disabled = false; send.textContent = 'Send to police'; }
  } }, placeQ, nowQ, stop, rest);

  mount(h('div', { class: 'shell page split' },
    h('section', { class: 'sign', 'aria-labelledby': 'h1' },
      h('h1', { id: 'h1' }, 'Drivers report'),
      h('p', {}, 'Saw reckless, aggressive or drunk driving, a wrong-way driver, or a crash on a city street or highway? Report it here once you are safely stopped.'),
      h('ul', { class: 'route' },
        h('li', {}, 'You say what you saw, where, and which way the vehicle was going, with a plate and dashcam video if you have them.'),
        h('li', {}, 'We find the police for that road: city or town police, the state police or highway patrol, or a toll road, bridge or transit police force.'),
        h('li', {}, 'We send them an evidence file and give you a copy. If they have not connected to SAT.ai yet, we save it and give you their phone number.')),
      h('p', {}, 'This is not an official police report and does not create a case number.'),
      h('p', { class: 'alert' }, 'Driver still on the road near you, wrong-way driver, or anyone hurt? Call 911. Never use your phone while driving.')),
    form));
}

// Suggests a kind of road from its name (same rule as the server's drivingform.js). The person's own choice wins.
function suggestRoadType(roadName) {
  const r = String(roadName || '');
  if (!r.trim()) return '';
  if (/\b(turnpike|tpke?|toll ?(road|way)|I-276|northeast extension|expressway authority)\b/i.test(r)) return 'toll';
  if (/\b(bridge|tunnel)\b/i.test(r)) return 'bridge';
  if (/\b(interstate|I-?\s?\d+|expressway|expy|freeway|fwy|parkway|pkwy|beltway|bypass|highway \d+|state route \d+|SR[- ]?\d+|US[- ]?\d+ (expressway|freeway))\b/i.test(r)) return 'highway';
  return 'local';
}

async function viewEvidence(code, token) {
  const p = await api(`/api/incidents/${encodeURIComponent(code)}/packet?t=${encodeURIComponent(token || '')}`);
  const row = (k, v) => (v ? [h('dt', {}, k), h('dd', {}, v)] : null);
  mount(h('div', { class: 'shell page stack evidence' },
    h('div', { class: 'row-head' }, h('h1', {}, `Evidence file ${p.code}`),
      h('div', { class: 'actions noprint' }, h('button', { class: 'btn quiet small', onclick: () => window.print() }, 'Print'),
        store.meta.pdf ? h('a', { class: 'btn quiet small', href: `/api/incidents/${p.code}/packet.pdf?t=${encodeURIComponent(token)}`, target: '_blank', rel: 'noopener' }, 'Download PDF') : null,
        h('a', { class: 'btn quiet small', href: `#/track/${p.code}` }, 'Back to tracking'))),
    h('p', { class: 'lede' }, p.report_label),
    notice(p.disclaimer),
    h('dl', { class: 'facts' },
      p.driving && row('Report', 'Drivers report'),
      row('Type', p.type), row('When it happened', when(p.occurred_at)),
      ...(p.road ? [row('Road', [p.road.name, p.road.type, p.road.direction].filter(Boolean).join(', ')), row('Vehicle', [p.road.vehicle, p.road.transit ? 'public transit vehicle' : null].filter(Boolean).join(', ')),
        row('License plate', p.road.plate), row('Where the reporter was', p.road.reporter_place)] : []),
      row('Where', `${[p.address, p.place].filter(Boolean).join(', ')}${p.precision === 'gps' ? ` (GPS ${p.lat.toFixed(5)}, ${p.lng.toFixed(5)})` : ' (city-level location only)'}`),
      row('What happened', p.description), row('Taken or damaged', p.property && `${p.property}${p.value ? ` (estimated ${p.value})` : ''}`),
      row('People or vehicles involved', p.suspect),
      row('Reporter', p.anonymous ? 'Anonymous. The reporter gave no name or contact details' : `${[p.contact.name, p.contact.phone, p.contact.email].filter(Boolean).join(', ')}${p.relationship ? `, ${{ victim: 'the victim', witness: 'a witness', other: 'reporting for someone else' }[p.relationship]}` : ''}`),
      row('Signed', p.signature),
      row('Sent to', p.department), row('Confirmed true', when(p.attested_at)), row('Submitted', when(p.submitted_at))),
    h('section', {}, h('h2', { class: 'section-title' }, `Photos and videos (${p.media.length})`),
      p.media.length ? h('ul', { class: 'rows' }, p.media.map((m, i) => h('li', {},
        m.kind === 'video' ? h('video', { src: m.url, controls: true, preload: 'metadata', class: 'evidence-media' }) : h('img', { src: m.url, alt: `Evidence photo ${i + 1}`, class: 'evidence-media' }),
        h('p', { class: 'hint' }, `${m.kind === 'video' ? 'Video' : 'Photo'} ${i + 1}, ${(m.bytes / 1024).toFixed(0)} KB${m.metadata === 'removed' ? ', location, time and camera data removed' : m.metadata === 'not_removed' ? ', hidden data could not be removed from this format' : ''}. SHA-256 ${m.sha256 || 'not recorded'}`)))) : h('p', { class: 'muted' }, 'No photos or videos were attached.'))));
}

function viewTrack(code) {
  if (!code) {
    const input = h('input', { id: 'code', placeholder: 'SAT-XXXX-XXXX', autocomplete: 'off', autocapitalize: 'characters' });
    const codes = recent();
    return mount(h('div', { class: 'shell page stack' },
      h('h1', {}, 'Track a report'),
      h('form', { class: 'panel', onsubmit: (e) => { e.preventDefault(); if (input.value.trim()) location.hash = `#/track/${input.value.trim().toUpperCase()}`; } },
        field('Report code', input, 'You got this code when you sent the report.'), h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'submit' }, 'Show progress'))),
      codes.length > 0 && h('section', {}, h('h2', { class: 'section-title' }, 'Your recent reports'),
        h('ul', { class: 'rows' }, codes.map((c) => h('li', {}, h('a', { href: `#/track/${c}` }, c)))))));
  }
  const body = h('div', { class: 'shell page' }, h('p', { class: 'muted' }, 'Loading…'));
  const liveDot = h('span', { class: 'live' }, h('i'), 'Connecting');
  mount(body);
  const draw = (t) => {
    const photos = t.media.length ? h('div', { class: 'media' }, t.media.map((m) => (m.kind === 'video' ? h('video', { src: m.url, controls: true, preload: 'metadata' }) : h('img', { src: m.url, alt: 'Photo attached to this report', loading: 'lazy' })))) : null;
    fill(body,
      h('div', { class: 'row-head' }, h('h1', {}, t.category_label || 'Report received'), liveDot),
      h('div', { class: 'meta' }, h('span', {}, `Report ${t.code}`), t.address && h('span', {}, t.address), t.department && h('span', {}, `Handled by ${t.department}, ${t.jurisdiction}`), h('span', {}, `Sent ${when(t.created_at)}`)),
      h('p', {}, t.category && chip(t.category, t.category_label), ' ', h('span', { class: `status ${statusClass(t.status)}` }, t.status_label)),
      t.emergency && notice('This looks urgent. Staff have been alerted. If anyone is in danger, call 911.', 'error'),
      t.terminal === 'duplicate' && notice('Someone already reported this spot, so your report was linked to theirs. Follow progress using the original report.'),
      t.terminal === 'unrouted' && notice('This location is not covered by a participating agency yet.'),
      t.crime && t.held && notice(h('span', {}, h('strong', {}, 'Saved, not emailed yet. '), `${([...t.events].reverse().find((e) => e.type === 'held') || {}).message || 'Your evidence file is saved for the department.'}`,
        t.department_phone ? ` Phone: ${t.department_phone}.` : '.', t.department_report_url ? h('span', {}, ' ', h('a', { href: t.department_report_url, target: '_blank', rel: 'noopener' }, t.driving ? 'Open their contact page' : 'Open their online report form')) : '')),
      t.crime && notice(h('span', {}, t.report_type === 'anonymous' ? 'Sent as an anonymous tip: police can\u2019t contact you, so keep your report code to follow it here. ' : t.report_type === 'formal' ? 'Sent as a formal report with your name, so police can contact you. ' : '',
        'This is not an official police report and does not create a case number. ',
        t.evidence_count ? `Your ${t.evidence_count} file${t.evidence_count === 1 ? ' is' : 's are'} in your evidence file and not shown on this page. ` : '',
        packetToken(t.code) ? h('a', { href: `#/evidence/${t.code}/${packetToken(t.code)}` }, 'Open your evidence file') : 'Your evidence file can be opened from the device you sent it from.')),
      h('div', { class: 'two' },
        h('section', {}, h('h2', { class: 'section-title' }, 'Progress'),
          h('ol', { class: 'steps' }, t.steps.map((s) => h('li', { class: s.state }, h('strong', {}, s.label),
            s.state === 'current' && h('small', {}, s.key === 'bidding' ? 'In progress' : 'Next'),
            s.state === 'held' && h('small', {}, 'Saved for the department, not emailed'),
            s.key === 'bidding' && t.bidding && h('small', {}, ` ${t.bidding.bids} proposal${t.bidding.bids === 1 ? '' : 's'} received`)))),
          t.contract && h('div', { class: 'stack' }, h('h2', { class: 'section-title' }, 'Repair contract'),
            h('p', {}, t.contract.vendor_name),
            h('dl', { class: 'money' },
              h('dt', {}, 'Contract amount'), h('dd', {}, usd(t.contract.amount_cents)),
              h('dt', {}, `Platform fee (${store.meta.feeBps / 100}%)`), h('dd', {}, usd(t.contract.fee_cents)),
              h('dt', {}, 'Contractor payout'), h('dd', {}, usd(t.contract.vendor_net_cents)),
              h('dt', {}, 'Payment'), h('dd', {}, CONTRACT_LABELS[t.contract.status] || t.contract.status)))),
        h('section', {}, h('h2', { class: 'section-title' }, 'What happened'),
          h('ul', { class: 'timeline' }, [...t.events].reverse().map((e) => h('li', {}, h('time', {}, when(e.at)), h('span', {}, e.message)))), photos)));
  };
  const es = new EventSource(`/api/incidents/${encodeURIComponent(code)}/stream`);
  es.addEventListener('update', (e) => { liveDot.className = 'live on'; liveDot.lastChild.textContent = 'Live'; draw(JSON.parse(e.data)); });
  es.onerror = () => { liveDot.className = 'live'; liveDot.lastChild.textContent = 'Reconnecting'; };
  // The stream replies 404 for unknown codes; fall back to a clear message.
  api(`/api/incidents/${encodeURIComponent(code)}`).catch((e) => { es.close(); body.replaceChildren(notice(e.message, 'error'), h('a', { href: '#/track' }, 'Try another code')); });
  cleanup = () => es.close();
}

// ---------- directory ----------
async function viewDirectory() {
  const trade = select([['', 'All trades'], ...store.meta.trades.map((t) => [t.key, t.label])], '', { id: 'trade' });
  const where = placePicker('dir', { anyLabel: 'All states', onChange: () => load() });
  const q = h('input', { id: 'q', type: 'search', placeholder: 'Company name' });
  const out = h('div', { 'aria-live': 'polite' });
  const tradeLabel = Object.fromEntries(store.meta.trades.map((t) => [t.key, t.label]));
  let t0;
  const load = async () => {
    const p = new URLSearchParams({ trade: trade.value, q: q.value, state: where.place ? '' : where.state, jurisdiction_id: where.place });
    for (const [k, v] of [...p]) if (!v) p.delete(k);
    const r = await api(`/api/vendors?${p}`);
    out.replaceChildren(h('p', { class: 'muted' }, `${r.total} contractor${r.total === 1 ? '' : 's'} found${r.total > 100 ? ', showing the top 100' : ''}`),
      r.vendors.length ? h('ul', { class: 'rows' }, r.vendors.map((v) => h('li', {},
        h('div', { class: 'row-head' }, h('h3', {}, v.name), h('span', {}, `${v.rating.toFixed(1)} of 5, ${v.completed_jobs} jobs`)),
        h('div', { class: 'meta' }, h('span', {}, v.trades.map((x) => tradeLabel[x] || x).join(', ')), h('span', {}, `${v.city}, ${v.state}`), h('span', {}, `Serves ${milesOf(v.service_radius_km)} miles around base`),
          v.license_verified && h('span', {}, 'License verified'), v.claimed && h('span', {}, 'Profile claimed'), v.sample && h('span', {}, 'Sample listing, not a real business'))))) : notice('No contractors match. Try a different trade or area.'));
  };
  trade.addEventListener('change', load);
  q.addEventListener('input', () => { clearTimeout(t0); t0 = setTimeout(load, 250); });
  mount(h('div', { class: 'shell page stack' }, h('h1', {}, 'Contractor directory'),
    h('p', {}, 'Local contractors by trade, nationwide. Agencies are matched to nearby contractors automatically when a job opens. Contractors can ', h('a', { href: '#/vendor' }, 'create a free profile'), ' to receive jobs and bid.'),
    field('Trade', trade), h('div', { class: 'two' }, field('State', where.stateSel), field('City, town or county', where.placeSel)), field('Search by name', q), out));
  await load();
}

// ---------- sign-in ----------
function loginPanel({ title, blurb, extra }) {
  const email = h('input', { id: 'email', type: 'email', autocomplete: 'username', required: true });
  const pw = h('input', { id: 'pw', type: 'password', autocomplete: 'current-password', required: true });
  const err = h('div', { 'aria-live': 'polite' });
  const go = async (e, creds) => {
    e?.preventDefault(); err.replaceChildren();
    try { signedIn(await api('/api/auth/login', { method: 'POST', json: creds || { email: email.value, password: pw.value } })); }
    catch (ex) { err.append(notice(ex.message, 'error')); }
  };
  const demo = store.meta.demoLogins;
  mount(h('div', { class: 'shell page two' },
    h('section', { class: 'stack' }, h('h1', {}, title), h('p', {}, blurb),
      h('form', { class: 'panel', onsubmit: go }, field('Email', email), field('Password', pw), err, h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'submit' }, 'Sign in'))),
      demo && h('section', {}, h('h2', { class: 'section-title' }, 'Demo accounts'), h('p', { class: 'hint' }, 'Shown only in demo mode. Password for all: demo1234'),
        h('ul', { class: 'rows' }, demo.map((d) => h('li', {}, h('button', { class: 'linkbtn', onclick: () => go(null, { email: d.email, password: d.password }) }, d.role), ` (${d.email})`))))),
    extra || h('div')));
}

// ---------- agency ----------
async function viewAgency() {
  if (!store.user || !['agency', 'admin'].includes(store.user.role)) return loginPanel({ title: 'Agency sign-in', blurb: 'For city, county and state staff. See reports for your area, review what the AI flagged, pick a contractor and release payment.' });
  if (store.user.role === 'admin') return viewAdmin();

  const BUCKETS = [['review', 'Needs review'], ['active', 'In progress'], ['forwarded', 'With an office'], ['closed', 'Closed']];
  let bucket = 'review'; let selected = null;
  const tabs = h('div', { class: 'tabs', role: 'group', 'aria-label': 'Report queues' });
  const queue = h('ul', { class: 'queue' });
  const detail = h('div', { class: 'stack' }, h('p', { class: 'muted' }, 'Choose a report from the list.'));

  async function loadList() {
    const r = await api(`/api/agency/incidents?bucket=${bucket}`);
    tabs.replaceChildren(...BUCKETS.map(([k, label]) => h('button', { 'aria-pressed': String(k === bucket), onclick: () => { bucket = k; selected = null; loadList(); detail.replaceChildren(h('p', { class: 'muted' }, 'Choose a report from the list.')); } }, `${label} (${r.counts[k]})`)));
    queue.replaceChildren(...(r.incidents.length ? r.incidents.map((i) => h('li', {}, h('button', { class: i.emergency ? 'urgent' : '', 'aria-current': String(i.id === selected), onclick: () => { selected = i.id; loadList(); loadDetail(); } },
      h('b', {}, i.category_label || 'Triage pending'), h('span', { class: 'muted' }, `${i.address || i.code}${i.verify_score != null ? `, score ${pct(i.verify_score)}` : ''}`), i.bid_count > 0 && h('span', { class: 'muted' }, ` , ${i.bid_count} bid${i.bid_count > 1 ? 's' : ''}`)))) : [h('li', { class: 'muted' }, 'Nothing here right now.')]));
  }

  async function loadDetail() {
    if (!selected) return;
    const d = await api(`/api/agency/incidents/${selected}`);
    const refresh = async () => { await loadList(); await loadDetail(); };
    const msg = h('div', { 'aria-live': 'polite' });
    const act = (fn) => async (e) => { msg.replaceChildren(); const b = e.currentTarget; b.disabled = true; try { await fn(); await refresh(); } catch (ex) { msg.replaceChildren(notice(ex.message, 'error')); b.disabled = false; } };
    const inc = d.incident; const an = d.analysis; const threshold = store.meta.confidenceThreshold;
    const parts = [
      h('div', { class: 'row-head' }, h('h2', {}, inc.category_label || 'Report'), h('span', { class: `status ${statusClass(inc.status)}` }, inc.status_label)),
      h('div', { class: 'meta' }, h('span', {}, inc.code), inc.severity && h('span', {}, `Severity ${inc.severity} of 5`), inc.address && h('span', {}, inc.address), h('span', {}, `Sent ${when(inc.created_at)}`), inc.location_precision !== 'gps' && h('span', {}, 'City-level location only')),
      inc.emergency ? notice('Possible emergency. Check this first.', 'error') : null,
      d.media.length ? h('div', { class: 'media' }, d.media.map((m) => (m.kind === 'video' ? h('video', { src: m.url, controls: true, preload: 'metadata' }) : h('img', { src: m.url, alt: 'Attached photo', loading: 'lazy' })))) : null,
      h('p', {}, inc.description),
    ];
    if (d.crime) {
      const c = d.crime; const ct = [...store.meta.crimeTypes, ...(store.meta.drivingTypes || [])].find((x) => x.key === c.type);
      const drive = c.form === 'driving';
      const roadLabel = drive ? (store.meta.roadTypes || []).find((x) => x.key === c.road_type)?.label : null;
      parts.push(h('section', {}, h('h3', { class: 'section-title' }, drive ? 'Drivers report' : 'Resident crime report'),
        notice(c.delivered ? 'The evidence file was emailed to your department.' : 'Not emailed: your department has not confirmed an email address with SAT.ai, so this report was saved here instead.', c.delivered ? 'ok' : ''),
        h('dl', { class: 'facts' },
          h('dt', {}, 'Report'), h('dd', {}, c.report_type === 'anonymous' ? 'Anonymous tip' : 'Formal report, named and signed'),
          h('dt', {}, 'Type'), h('dd', {}, ct ? ct.label : c.type),
          h('dt', {}, 'When it happened'), h('dd', {}, when(c.occurred_at)),
          drive && [h('dt', {}, 'Road'), h('dd', {}, [c.road, roadLabel, c.direction].filter(Boolean).join(', ') || 'Not given')],
          drive && [h('dt', {}, 'Vehicle'), h('dd', {}, [c.vehicle, c.transit_vehicle ? 'public transit vehicle' : null].filter(Boolean).join(', ') || 'Not given')],
          drive && c.plate && [h('dt', {}, 'License plate'), h('dd', {}, `${c.plate}${c.plate_state ? ` (${c.plate_state})` : ''}`)],
          c.property && [h('dt', {}, 'Property taken or damaged'), h('dd', {}, `${c.property}${c.value ? ` (estimated ${c.value})` : ''}`)],
          c.suspect && [h('dt', {}, 'People or vehicles involved'), h('dd', {}, c.suspect)],
          h('dt', {}, 'Reporter'), h('dd', {}, c.contact ? `${[c.contact.name, c.contact.phone, c.contact.email].filter(Boolean).join(', ')}${c.relationship ? `, ${{ victim: 'the victim', witness: 'a witness', other: 'reporting for someone else' }[c.relationship]}` : ''}. Signed: ${c.signature || c.contact.name}` : 'Anonymous. Police cannot follow up with the reporter'),
          h('dt', {}, 'Confirmed true'), h('dd', {}, when(c.attested_at))),
        h('p', {}, h('a', { href: `#/evidence/${inc.code}/${c.packet_token}` }, 'Open the evidence file'), store.meta.pdf ? [' or ', h('a', { href: `/api/incidents/${inc.code}/packet.pdf?t=${c.packet_token}`, target: '_blank', rel: 'noopener' }, 'download it as a PDF')] : null)));
    }
    if (an && !d.crime && !store.meta.crimeTypes.some((x) => x.key === inc.category) && !(store.meta.drivingTypes || []).some((x) => x.key === inc.category)) {
      const v = an.verification; const bar = h('i', { class: v.score >= threshold ? '' : 'low' }); bar.style.width = pct(v.score);
      const tick = h('b'); tick.style.left = pct(threshold);
      parts.push(h('section', {}, h('h3', { class: 'section-title' }, 'AI assessment'),
        h('p', {}, `${an.triage.summary || ''} Classified by ${an.triage.source === 'llm' ? 'Claude' : 'the keyword engine'} at ${pct(an.triage.confidence)} confidence. ${an.route_reason}.`),
        h('div', { class: 'meter', role: 'img', 'aria-label': `Verification score ${pct(v.score)}, threshold ${pct(threshold)}` }, bar, tick),
        h('p', { class: 'hint' }, `Verification score ${pct(v.score)}. Bids open automatically at ${pct(threshold)} or higher (red mark).`),
        h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Signal'), h('th', { class: 'num' }, 'Value'), h('th', { class: 'num' }, 'Weight'))),
          h('tbody', {}, Object.entries(v.breakdown).map(([k, b]) => h('tr', {}, h('td', {}, { classification: 'AI classification', evidence: 'Photo or video evidence', location: 'Location precision', detail: 'Description detail' }[k]), h('td', { class: 'num' }, pct(b.value)), h('td', { class: 'num' }, pct(b.weight)))))) ),
        v.reasons.length ? h('ul', {}, v.reasons.map((r) => h('li', {}, r))) : null));
    }

    // Actions
    const status = inc.status;
    if (status === 'under_review' && d.default_budget_cents) {
      const cap = h('input', { id: 'cap', type: 'number', min: 1, step: '1', value: String(Math.round(d.default_budget_cents / 100)) });
      parts.push(h('section', {}, h('h3', { class: 'section-title' }, 'Decide'),
        h('div', { class: 'inline' }, field('Budget guidance for bidders (USD)', cap), h('button', { class: 'btn', onclick: act(() => api(`/api/agency/incidents/${inc.id}/approve`, { method: 'POST', json: { budget_cap_cents: Math.round(Number(cap.value) * 100) } })) }, 'Open for bids')),
        h('div', { class: 'actions' }, h('button', { class: 'btn stop', onclick: act(() => api(`/api/agency/incidents/${inc.id}/reject`, { method: 'POST', json: { reason: 'Not actionable' } })) }, 'Close without action')),
        msg));
    } else if (status === 'forwarded') {
      const crimeLike = d.crime || store.meta.crimeTypes.some((x) => x.key === inc.category) || (store.meta.drivingTypes || []).some((x) => x.key === inc.category);
      const note = h('input', { id: 'resolve-note', maxlength: 200, placeholder: crimeLike ? 'For example: case number 26-001234' : 'What was done' });
      parts.push(h('section', {}, h('h3', { class: 'section-title' }, crimeLike ? 'Police review' : 'Handled by your office'),
        field('Note for the reporter (optional)', note),
        h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: act(() => api(`/api/agency/incidents/${inc.id}/resolve`, { method: 'POST', json: { note: note.value } })) }, crimeLike ? 'Mark reviewed' : 'Mark resolved'),
          h('button', { class: 'btn stop', onclick: act(() => api(`/api/agency/incidents/${inc.id}/reject`, { method: 'POST', json: { reason: 'Not actionable' } })) }, 'Close without action')), msg));
    }
    if (['under_review', 'forwarded', 'bidding'].includes(status) && d.departments.length > 1) {
      const dep = select(d.departments.map((x) => [x.id, x.name]), d.department.id, { id: 'dep' });
      parts.push(h('div', { class: 'inline' }, field('Wrong office? Move it to', dep), h('button', { class: 'btn quiet small', onclick: act(() => api(`/api/agency/incidents/${inc.id}/reroute`, { method: 'POST', json: { department_id: Number(dep.value) } })) }, 'Move')));
    }

    // Bids
    if (d.bids.length) {
      const ref = h('input', { id: 'poref', placeholder: 'e.g. PO-2026-0042' });
      const procurementBox = h('div');
      const accept = (bid, getRef) => act(async () => {
        try { await api(`/api/bids/${bid.id}/accept`, { method: 'POST', json: { procurement_ref: getRef ? getRef() : undefined } }); }
        catch (ex) {
          if (ex.code !== 'formal_procurement_required') throw ex;
          procurementBox.replaceChildren(notice(ex.message), field('Procurement reference', ref), h('button', { class: 'btn small', onclick: accept(bid, () => ref.value) }, 'Accept with reference'));
          throw new Error('Enter the procurement reference above to continue.');
        }
      });
      parts.push(h('section', {}, h('h3', { class: 'section-title' }, `Bids (${d.bids.length})`),
        d.bid_request && h('p', { class: 'hint' }, `Budget guidance ${usd(d.bid_request.budget_cap_cents)}. Opened ${d.bid_request.created_by === 'ai' ? 'automatically by AI verification' : 'by staff'}.`),
        h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Contractor'), h('th', { class: 'num' }, 'Bid'), h('th', { class: 'num' }, 'Days'), h('th', {}, 'Notes'), h('th', {}, ''))),
          h('tbody', {}, d.bids.map((b) => h('tr', {}, h('td', {}, h('strong', {}, b.vendor_name), h('br'), h('span', { class: 'muted' }, `${b.rating.toFixed(1)} of 5, ${b.completed_jobs} jobs${b.license_verified ? ', license verified' : ''}`)),
            h('td', { class: 'num' }, usd(b.amount_cents), b.over_cap ? h('div', { class: 'hint' }, 'Over guidance') : null), h('td', { class: 'num' }, b.days), h('td', {}, b.note || ''),
            h('td', {}, d.bid_request.status === 'open' ? h('button', { class: 'btn small', onclick: accept(b) }, 'Accept') : b.status === 'accepted' ? 'Accepted' : ''))))) ),
        procurementBox, msg));
    }

    // Contract
    if (d.contract) {
      const c = d.contract;
      const next = c.status === 'pending_funding' ? h('button', { class: 'btn', onclick: act(() => api(`/api/contracts/${c.id}/fund`, { method: 'POST' })) }, 'Fund contract')
        : c.status === 'work_submitted' ? h('button', { class: 'btn', onclick: act(() => api(`/api/contracts/${c.id}/approve`, { method: 'POST' })) }, 'Approve and release payment') : null;
      parts.push(h('section', {}, h('h3', { class: 'section-title' }, 'Contract'),
        h('p', {}, c.vendor_name, ': ', h('strong', {}, CONTRACT_LABELS[c.status] || c.status)),
        h('dl', { class: 'money' }, h('dt', {}, 'Contract amount'), h('dd', {}, usd(c.amount_cents)), h('dt', {}, `Platform fee (${store.meta.feeBps / 100}%, from contractor)`), h('dd', {}, usd(c.fee_cents)), h('dt', {}, 'Contractor receives'), h('dd', {}, usd(c.vendor_net_cents))),
        c.procurement_ref && h('p', { class: 'hint' }, `Procurement reference: ${c.procurement_ref}`),
        c.work_note && h('p', {}, h('strong', {}, 'Contractor note: '), c.work_note),
        c.status === 'pending_funding' && h('p', { class: 'hint' }, 'Funds are held until you approve the finished work.'),
        h('div', { class: 'actions' }, next), msg));
    }
    parts.push(h('section', {}, h('h3', { class: 'section-title' }, 'History'), h('ul', { class: 'timeline' }, [...d.events].reverse().map((e) => h('li', {}, h('time', {}, when(e.at)), h('span', {}, e.message))))));
    detail.replaceChildren(...parts.filter(Boolean));
  }

  mount(h('div', { class: 'shell page' }, h('h1', {}, `${store.user.jurisdiction.name} reports`), h('div', { class: 'console' }, h('div', {}, tabs, queue), detail)));
  await loadList();
}

async function viewAdmin() {
  const l = await api('/api/admin/ledger');
  const csv = h('input', { id: 'csv', type: 'file', accept: '.csv,text/csv' });
  const out = h('div', { 'aria-live': 'polite' });
  const pcsv = h('input', { id: 'pcsv', type: 'file', accept: '.csv,text/csv' });
  const pout = h('div', { 'aria-live': 'polite' });
  mount(h('div', { class: 'shell page stack' }, h('h1', {}, 'Platform ledger'),
    h('dl', { class: 'money' },
      h('dt', {}, 'Contract value funded'), h('dd', {}, usd(l.funded_cents)), h('dt', {}, `Commission earned (${l.fee_bps / 100}%)`), h('dd', {}, usd(l.fees_earned_cents)),
      h('dt', {}, 'Paid to contractors'), h('dd', {}, usd(l.vendor_payouts_cents)), h('dt', {}, 'Closed contracts'), h('dd', {}, l.closed_contracts),
      h('dt', {}, 'Agencies covered'), h('dd', {}, l.jurisdictions.toLocaleString()),
      h('dt', {}, 'Cities (major, large, other)'), h('dd', {}, `${l.coverage.metro}, ${l.coverage.large}, ${l.coverage.mid}`),
      h('dt', {}, 'Smaller cities and towns'), h('dd', {}, l.coverage.town.toLocaleString()),
      h('dt', {}, 'Counties and states'), h('dd', {}, `${l.coverage.county.toLocaleString()} and 51`), h('dt', {}, 'Vendors in local index'), h('dd', {}, l.vendors.toLocaleString()),
      h('dt', {}, 'Police and sheriff offices that confirmed an address'), h('dd', {}, l.connected_police.toLocaleString()),
      h('dt', {}, 'Offices with a publicly listed address'), h('dd', {}, l.public_police.toLocaleString()),
      h('dt', {}, 'Offices that opted out'), h('dd', {}, l.opted_out_police.toLocaleString())),
    l.police_sources.length > 0 && h('p', { class: 'hint' }, `Public police addresses from ${l.police_sources.map((x) => `${x.label} (${x.license})`).join(' and ')}${l.police_contacts_generated ? `, imported ${when(l.police_contacts_generated)}` : ''}.`),
    h('section', {}, h('h2', { class: 'section-title' }, 'Connect police and sheriff offices'),
      h('p', {}, 'Evidence files are emailed to an address the office confirmed, or to one it publishes in open data. Public addresses get at most a few reports a day and a link to opt out. Offices with neither are not emailed: reports are saved for them.'),
      h('p', { class: 'hint' }, 'Columns: state, place (city, town or county as shown in the place picker), email, and optionally office, phone, report_url, status, source, source_url. Use status "public" for an address taken from an open dataset such as a state open-data portal, with its source name and link. Leave it empty for an address the office confirmed to you.'),
      field('CSV file', pcsv), h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: async () => {
        pout.replaceChildren();
        if (!pcsv.files[0]) { pout.append(notice('Choose a CSV file first.', 'error')); return; }
        try { const r = await api('/api/admin/agency-contacts', { method: 'POST', text: await pcsv.files[0].text() }); pout.append(notice(`Connected ${r.updated} office${r.updated === 1 ? '' : 's'}.${r.unmatched.length ? ` Not matched: ${r.unmatched.slice(0, 10).join('; ')}${r.unmatched.length > 10 ? '…' : ''}` : ''}`, r.unmatched.length ? '' : 'ok')); }
        catch (ex) { pout.append(notice(ex.message, 'error')); }
      } }, 'Connect offices')), pout),
    h('section', {}, h('h2', { class: 'section-title' }, 'Recent ledger entries'),
      l.recent.length ? h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'When'), h('th', {}, 'Report'), h('th', {}, 'Entry'), h('th', { class: 'num' }, 'Amount'))),
        h('tbody', {}, l.recent.map((r) => h('tr', {}, h('td', {}, when(r.created_at)), h('td', {}, r.code), h('td', {}, { funding: 'Funding received', platform_fee: 'Platform fee', vendor_payout: 'Contractor payout' }[r.kind]), h('td', { class: 'num' }, usd(r.amount_cents))))))) : h('p', { class: 'muted' }, 'No transactions yet.')),
    h('section', {}, h('h2', { class: 'section-title' }, 'Import contractors from a licensed CSV'),
      h('p', { class: 'hint' }, 'Columns: name, email, phone, website, trades (separated by ;), lat, lng, city, state, service_radius_miles (or service_radius_km), license_no. Only import data you have the right to use.'),
      field('CSV file', csv), h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: async () => {
        out.replaceChildren();
        if (!csv.files[0]) { out.append(notice('Choose a CSV file first.', 'error')); return; }
        try { const r = await api('/api/admin/vendors/import', { method: 'POST', text: await csv.files[0].text() }); out.append(notice(`Imported ${r.added} contractors, skipped ${r.skipped} incomplete rows.`, 'ok')); }
        catch (ex) { out.append(notice(ex.message, 'error')); }
      } }, 'Import')), out)));
}

// ---------- contractor portal ----------
async function viewVendor() {
  if (!store.user || store.user.role !== 'vendor') return vendorAuth();
  let tab = 'jobs';
  const body = h('div', { 'aria-live': 'polite' });
  const tabs = h('div', { class: 'tabs', role: 'group', 'aria-label': 'Contractor sections' });
  const draw = async () => {
    tabs.replaceChildren(...[['jobs', 'Open jobs'], ['contracts', 'My contracts']].map(([k, l]) => h('button', { 'aria-pressed': String(k === tab), onclick: () => { tab = k; draw(); } }, l)));
    body.replaceChildren(h('p', { class: 'muted' }, 'Loading…'));
    body.replaceChildren(await (tab === 'jobs' ? jobsView(draw) : contractsView(draw)));
  };
  mount(h('div', { class: 'shell page stack' }, h('h1', {}, store.user.vendor.name), tabs, body));
  await draw();
}

async function jobsView() {
  const { opportunities } = await api('/api/vendor/opportunities');
  if (!opportunities.length) return notice('No open jobs match your trades and service area right now. We email you when one opens.');
  return h('ul', { class: 'rows' }, opportunities.map((o) => {
    const amount = h('input', { id: `a${o.id}`, type: 'number', min: 1, step: '0.01', placeholder: 'USD', value: o.my_bid_cents ? String(o.my_bid_cents / 100) : '' });
    const days = h('input', { id: `d${o.id}`, type: 'number', min: 1, max: 365, value: '7' });
    const note = h('input', { id: `n${o.id}`, type: 'text', maxlength: 500, placeholder: 'Materials, crew, warranty' });
    const msg = h('div', { 'aria-live': 'polite' });
    const btn = h('button', { class: 'btn', onclick: async (e) => {
      msg.replaceChildren(); const b = e.currentTarget; b.disabled = true;
      try { await api(`/api/bid-requests/${o.id}/bids`, { method: 'POST', json: { amount_cents: Math.round(Number(amount.value) * 100), days: days.value, note: note.value } }); msg.append(notice('Bid submitted. You can update it until the agency decides.', 'ok')); }
      catch (ex) { msg.append(notice(ex.message, 'error')); }
      b.disabled = false;
    } }, o.my_bid_cents ? 'Update bid' : 'Submit bid');
    return h('li', {}, h('div', { class: 'inline' }, o.photo && h('img', { class: 'thumb', src: o.photo, alt: 'Reported problem' }),
      h('div', {}, h('h3', {}, o.category_label), h('div', { class: 'meta' }, h('span', {}, `${o.jurisdiction}${o.address ? `, ${o.address}` : ''}`), h('span', {}, `${milesOf(o.distance_km, 1)} mi from your base`), h('span', {}, `Budget guidance up to ${usd(o.budget_cap_cents)}`), o.my_bid_cents && h('span', {}, `Your bid: ${usd(o.my_bid_cents)}`)))),
      h('p', {}, o.scope), h('div', { class: 'inline' }, field('Your price (USD)', amount), field('Days to finish', days), field('Note (optional)', note), btn), msg);
  }));
}

async function contractsView(redraw) {
  const { contracts } = await api('/api/vendor/contracts');
  if (!contracts.length) return notice('No contracts yet. Accepted bids appear here.');
  return h('ul', { class: 'rows' }, contracts.map((c) => {
    const note = h('input', { id: `w${c.id}`, type: 'text', maxlength: 500, placeholder: 'What was done' });
    const msg = h('div', { 'aria-live': 'polite' });
    return h('li', {}, h('div', { class: 'row-head' }, h('h3', {}, `${c.category_label}, ${c.code}`), h('span', { class: 'status' }, CONTRACT_LABELS[c.status] || c.status)),
      h('div', { class: 'meta' }, h('span', {}, c.department), c.address && h('span', {}, c.address)),
      h('dl', { class: 'money' }, h('dt', {}, 'Contract amount'), h('dd', {}, usd(c.amount_cents)), h('dt', {}, `Platform fee (${store.meta.feeBps / 100}%)`), h('dd', {}, usd(c.fee_cents)), h('dt', {}, 'You receive'), h('dd', {}, usd(c.vendor_net_cents))),
      c.status === 'funded' && h('div', { class: 'inline' }, field('Completion note', note), h('button', { class: 'btn', onclick: async () => {
        try { await api(`/api/contracts/${c.id}/complete`, { method: 'POST', json: { note: note.value } }); redraw(); } catch (ex) { msg.replaceChildren(notice(ex.message, 'error')); }
      } }, 'Mark work complete')), msg);
  }));
}

function vendorAuth() {
  const f = {
    name: h('input', { id: 'vn', required: true, maxlength: 120 }), email: h('input', { id: 've', type: 'email', required: true, autocomplete: 'email' }),
    pw: h('input', { id: 'vp', type: 'password', minlength: 8, required: true, autocomplete: 'new-password' }),
    base: placePicker('vc'),
    radius: h('input', { id: 'vr', type: 'number', min: 3, max: 100, step: 1, value: '15', inputmode: 'numeric' }), lic: h('input', { id: 'vl', maxlength: 60 }),
  };
  const checks = store.meta.trades.map((t) => h('label', {}, h('input', { type: 'checkbox', value: t.key }), t.label));
  const err = h('div', { 'aria-live': 'polite' });
  const reg = h('form', { class: 'panel', onsubmit: async (e) => {
    e.preventDefault(); err.replaceChildren();
    const trades = checks.map((l) => l.firstChild).filter((c) => c.checked).map((c) => c.value);
    try { signedIn(await api('/api/auth/register-vendor', { method: 'POST', json: { name: f.name.value, email: f.email.value, password: f.pw.value, trades, jurisdiction_id: f.base.place, service_radius_miles: f.radius.value, license_no: f.lic.value } })); }
    catch (ex) { err.append(notice(ex.message, 'error')); }
  } }, h('h2', {}, 'Create a free contractor profile'), field('Company name', f.name), field('Email', f.email), field('Password (8+ characters)', f.pw),
    h('fieldset', {}, h('legend', {}, 'Trades you offer'), h('div', { class: 'checks' }, checks)),
    h('div', { class: 'two' }, field('Base state', f.base.stateSel), field('Base city, town or county', f.base.placeSel)), field('How far will you travel (miles)?', f.radius), field('License number (optional)', f.lic), err,
    h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'submit' }, 'Create profile')), h('p', { class: 'hint' }, `Free to join. A ${store.meta.feeBps / 100}% platform fee applies only when a job you win is completed and paid.`));
  loginPanel({ title: 'Find local public-sector work', blurb: 'Get emailed when an agency near you needs your trade, send a price, and get paid through the platform when the work is approved.', extra: reg });
}

// ---------- boot ----------
(async function boot() {
  store.meta = await api('/api/meta');
  if (store.token) { try { store.user = (await api('/api/auth/me')).user; } catch { store.token = null; session('sat_token', null); } }
  window.addEventListener('hashchange', route);
  await route();
})().catch((e) => { app.replaceChildren(h('div', { class: 'shell page' }, notice(`Could not start: ${e.message}`, 'error'))); });
