import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { CATEGORIES, TRADE_LABELS } from './ai.js';
import { bus, createJobs, now, setStatus, addEvent } from './events.js';
import { hashPassword, requireAuth, signToken, verifyPassword } from './auth.js';
import { haversineKm, validPoint } from './geo.js';
import { VendorIndex, importVendorsCsv, publicVendor } from './vendors.js';
import { placeLabel } from './routing.js';
import { appleToken, mapMeta, resolveProvider, securityPolicy } from './mapproviders.js';
import { createGeoIndex } from './geoindex.js';
import { loadGeodata } from './geodata.js';
import { SIZE_LABELS, SIZE_ORDER } from './catalog.js';
import { STATUS_LABELS, buildTracker, newCode, openBidRequest, processIncident, statusLabel } from './pipeline.js';
import { acceptBid, addSubcontract, approveWork, billFee, listSubcontracts, markFeePaid, payFee, recordCityPayment, removeSubcontract, submitWork } from './contracts.js';
import { purchasingRule } from './purchasing.js';
import { contractSplit } from './split.js';
import { STRIPE_PRICES, stripeCosts, stripeCostTotals } from './costs.js';
import { verifyStripeSignature } from './payments.js';
import { httpError } from './errors.js';
import { DEMO_LOGINS } from './seed.js';
import { CRIME_CATEGORIES } from './ai.js';
import { validateCrimeForm } from './crimeform.js';
import { buildPacket, checkPacketToken, packetToken, renderPacketPdf } from './packet.js';
import { parseCsv } from './vendors.js';
import { stripImageMetadata } from './metadata.js';
import { crimeCells, crimeFeedItem, crimeVisible, issueFeature, issueVisible, ISSUE_DONE, parseBbox, placesForView, PERIODS } from './maplayers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const MIME = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/heic': '.heic', 'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/webm': '.webm' };

function rateLimiter(max, windowMs) {
  const hits = new Map();
  return (req, res, next) => {
    if (!config.rateLimit) return next();
    const t = Date.now();
    const rec = hits.get(req.ip) || { n: 0, reset: t + windowMs };
    if (t > rec.reset) { rec.n = 0; rec.reset = t + windowMs; }
    rec.n++;
    hits.set(req.ip, rec);
    if (rec.n > max) return res.status(429).json({ error: 'Too many reports from this connection. Please try again later.' });
    next();
  };
}

// Contractors give their travel distance in miles (service_radius_miles); older clients and CSV files may
// send kilometres. Stored in km, kept between 3 and 100 miles; 15 miles if missing.
export const KM_PER_MILE = 1.609344;
export function serviceRadiusKm(b) {
  const km = Number(b.service_radius_miles) > 0 ? Number(b.service_radius_miles) * KM_PER_MILE : Number(b.service_radius_km) || 15 * KM_PER_MILE;
  return Math.round(Math.min(Math.max(km, 3 * KM_PER_MILE), 100 * KM_PER_MILE) * 100) / 100;
}

export function createApp(db) {
  fs.mkdirSync(config.uploadDir, { recursive: true });
  const jobs = createJobs();
  const ctx = { db, vendorIndex: new VendorIndex(db), jobs };
  ctx.geo = createGeoIndex({ jurisdictions: db.prepare('SELECT id,name,state,kind,size,lat,lng,radius_km,county_id FROM jurisdictions').all(), polygons: loadGeodata().polygons });

  // Coverage summary, computed once: every state with its places by size.
  const stateList = db.prepare("SELECT id, state code, name FROM jurisdictions WHERE kind='state' ORDER BY name").all();
  const tally = db.prepare("SELECT state, size, COUNT(*) n FROM jurisdictions WHERE kind<>'state' GROUP BY state, size").all();
  const coverage = stateList.map((s) => ({ ...s, label: s.name.replace(/^State of /, ''), counts: Object.fromEntries(SIZE_ORDER.map((k) => [k, tally.find((t) => t.state === s.code && t.size === k)?.n || 0])) }));
  const totals = Object.fromEntries(SIZE_ORDER.map((k) => [k, coverage.reduce((a, s) => a + s.counts[k], 0)]));
  const SIZE_RANK = "CASE j.size WHEN 'metro' THEN 0 WHEN 'large' THEN 1 WHEN 'mid' THEN 2 WHEN 'town' THEN 3 ELSE 4 END";
  const placeCache = new Map();
  const app = express();
  app.set('trust proxy', 1);

  // The live maps' service decides what the page's security policy allows (see mapproviders.js). Map
  // services check the site's address, so cross-site requests carry the origin as the referrer.
  const mapProvider = resolveProvider(config, (m) => console.warn(`[maps] ${m}`));
  const mapService = mapProvider !== 'drawn';
  const streetsOrigin = /^https?:\/\//.test(config.streetsUrl) ? [new URL(config.streetsUrl).origin] : [];
  app.use((req, res, next) => {
    res.locals.nonce = crypto.randomBytes(16).toString('base64');
    res.set({
      'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': mapService ? 'strict-origin-when-cross-origin' : 'same-origin',
      'Content-Security-Policy': securityPolicy(mapProvider, res.locals.nonce, streetsOrigin),
    });
    next();
  });
  // The page itself is served with its scripts stamped with this request's nonce.
  const indexHtml = fs.readFileSync(path.join(here, '..', 'public', 'index.html'), 'utf8');
  app.get(['/', '/index.html'], (req, res) => res.type('html').set('Cache-Control', 'no-store').send(indexHtml.replaceAll('<script ', `<script nonce="${res.locals.nonce}" `)));

  // Stripe needs the raw body for signature checks, so this route is registered before express.json().
  app.post('/api/webhooks/stripe', express.raw({ type: '*/*' }), wrap(async (req, res) => {
    const raw = req.body.toString('utf8');
    if (!config.stripeWebhookSecret || !verifyStripeSignature(raw, req.headers['stripe-signature'], config.stripeWebhookSecret)) {
      throw httpError(400, 'Bad signature');
    }
    const event = JSON.parse(raw);
    // The contractor paid SAT.ai's fee invoice (see payments.js).
    if (event.type === 'invoice.paid') {
      const id = Number(event.data?.object?.metadata?.contract_id);
      if (id) markFeePaid(ctx, id, event.data.object.id);
    }
    res.json({ received: true });
  }));

  app.use(express.json({ limit: '1mb' }));
  app.use(express.text({ type: 'text/csv', limit: '5mb' }));
  app.use('/uploads', express.static(path.resolve(config.uploadDir), { setHeaders: (r) => r.set('Content-Disposition', 'inline') }));
  // The drawn map's basemap data changes only when tools/build_basemap.py is rerun.
  app.use('/basemap', express.static(path.join(here, '..', 'public', 'basemap'), { maxAge: '7d' }));
  app.use(express.static(path.join(here, '..', 'public')));
  app.use('/vendor/leaflet', express.static(path.join(here, '..', 'node_modules', 'leaflet', 'dist')));

  const upload = multer({
    storage: multer.diskStorage({
      destination: config.uploadDir,
      filename: (req, file, cb) => cb(null, crypto.randomUUID() + MIME[file.mimetype]),
    }),
    // Client-declared MIME types can be spoofed. Before production, sniff magic bytes and virus-scan.
    fileFilter: (req, file, cb) => (MIME[file.mimetype] ? cb(null, true) : cb(httpError(415, 'Only JPEG, PNG, WebP, HEIC photos and MP4, MOV, WebM videos are accepted'))),
    limits: { files: 6, fileSize: 50 * 1024 * 1024 },
  });

  // ---------- Public ----------
  app.get('/api/meta', (req, res) => {
    res.json({
      categories: Object.entries(CATEGORIES).map(([key, c]) => ({ key, label: c.label, trade: c.trade })),
      trades: Object.entries(TRADE_LABELS).map(([key, label]) => ({ key, label })),
      map: { ...mapMeta(mapProvider, config), start: config.mapStart, streetsUrl: config.streetsUrl, sample: false },
      states: coverage, totals, sizeLabels: SIZE_LABELS, crimeTypes: CRIME_CATEGORIES.map((key) => ({ key, label: CATEGORIES[key].label })), pdf: true,
      confidenceThreshold: config.confidenceThreshold, feeBps: config.feeBps, testPayments: config.paymentProvider !== 'stripe',
      statusLabels: STATUS_LABELS, demoLogins: config.demo ? DEMO_LOGINS : undefined,
    });
  });

  // ---------- Live maps ----------
  const placeRank = { metro: 0, large: 1, mid: 2, town: 3 };
  const mapPlaces = db.prepare("SELECT name, lat, lng, size, population FROM jurisdictions WHERE kind IN('city','town')").all()
    .sort((a, b) => placeRank[a.size] - placeRank[b.size] || (b.population || 0) - (a.population || 0));
  const statesGeo = JSON.stringify({ type: 'FeatureCollection', features: Object.entries(loadGeodata().polygons).map(([code, coordinates]) => ({ type: 'Feature', properties: { code }, geometry: { type: 'MultiPolygon', coordinates } })) });
  const ISSUE_SQL = `SELECT i.*, d.name department, j.name jname, j.state jstate, j.kind jkind,
      (SELECT COUNT(*) FROM bids b JOIN bid_requests br ON br.id=b.bid_request_id WHERE br.incident_id=i.id) bids
    FROM incidents i LEFT JOIN departments d ON d.id=i.department_id LEFT JOIN jurisdictions j ON j.id=i.jurisdiction_id`;
  const toFeature = (r) => issueFeature(r, { place: r.jname ? placeLabel({ name: r.jname, state: r.jstate, kind: r.jkind }) : null, department: r.department, bids: r.bids, statusLabel: statusLabel(r.status) });

  // Apple Maps: a fresh token for this site, signed on the server. Only exists when Apple is in use.
  app.get('/api/map/apple-token', (req, res, next) => {
    if (mapProvider !== 'apple') return next(httpError(404, 'Apple Maps is not in use'));
    try { res.set('Cache-Control', 'no-store').type('text/plain').send(appleToken(config)); }
    catch (e) { console.error('[maps] could not sign the Apple Maps token:', e.message); next(httpError(500, 'Could not make an Apple Maps token')); }
  });
  app.get('/api/map/states', (req, res) => res.set('Cache-Control', 'public, max-age=86400').type('application/json').send(statesGeo));
  app.get('/api/map/places', (req, res) => res.json({ places: placesForView(mapPlaces, parseBbox(req.query.bbox), Number(req.query.zoom) || 4) }));

  app.get('/api/map/issues', (req, res) => {
    const b = parseBbox(req.query.bbox) || { s: -90, w: -180, n: 90, e: 180 };
    const status = ['open', 'done', 'all'].includes(req.query.status) ? req.query.status : 'all';
    const rows = db.prepare(`${ISSUE_SQL} WHERE i.kind='issue' AND i.location_precision='gps' AND i.lat BETWEEN ? AND ? AND i.lng BETWEEN ? AND ? ORDER BY i.updated_at DESC LIMIT 3000`)
      .all(b.s, b.n, b.w, b.e)
      .filter((r) => issueVisible(r) && (!req.query.category || r.category === req.query.category) && (status === 'all' || (status === 'done') === ISSUE_DONE.has(r.status)));
    res.json({ features: rows.slice(0, 2000).map(toFeature) });
  });

  app.get('/api/map/crime', (req, res) => {
    const period = PERIODS[req.query.period] ? req.query.period : '7d';
    const since = new Date(Date.now() - PERIODS[period] * 864e5).toISOString();
    const rows = db.prepare(`SELECT lat, lng, category, status, created_at FROM incidents WHERE category IN (${CRIME_CATEGORIES.map(() => '?').join(',')}) AND created_at >= ?`).all(...CRIME_CATEGORIES, since);
    res.json(crimeCells(rows, { period, type: CRIME_CATEGORIES.includes(req.query.type) ? req.query.type : '', bbox: parseBbox(req.query.bbox) }));
  });

  // Live updates for both maps. Problems: the changed point. Crimes: a type and a city or county only.
  app.get('/api/map/stream', (req, res) => {
    const layer = req.query.layer === 'crime' ? 'crime' : 'issues';
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
    const lastStatus = new Map(); // send a problem only when its status changes, once it has a place
    const onChange = ({ id, type }) => {
      const r = db.prepare(`${ISSUE_SQL} WHERE i.id=?`).get(id);
      if (!r) return;
      if (layer === 'issues' && issueVisible(r) && r.jurisdiction_id && lastStatus.get(id) !== r.status) {
        lastStatus.set(id, r.status);
        if (lastStatus.size > 5000) lastStatus.delete(lastStatus.keys().next().value);
        res.write(`event: issue\ndata: ${JSON.stringify(toFeature(r))}\n\n`);
      }
      if (layer === 'crime' && type === 'routed' && crimeVisible(r)) {
        res.write(`event: crime\ndata: ${JSON.stringify(crimeFeedItem(r, r.jname ? placeLabel({ name: r.jname, state: r.jstate, kind: r.jkind }) : null))}\n\n`);
      }
    };
    bus.on('incident-changed', onChange);
    const beat = setInterval(() => res.write(': keep-alive\n\n'), 25000);
    req.on('close', () => { bus.off('incident-changed', onChange); clearInterval(beat); });
    res.write('event: ready\ndata: {}\n\n');
  });

  // Every city, town and county in a state, biggest first (feeds the location pickers).
  app.get('/api/places', (req, res) => {
    const code = String(req.query.state || '').toUpperCase();
    if (!coverage.some((s) => s.code === code)) throw httpError(400, 'Choose a state');
    if (!placeCache.has(code)) {
      placeCache.set(code, db.prepare(`SELECT j.id, j.name, j.kind, j.size, j.population, c.name county FROM jurisdictions j LEFT JOIN jurisdictions c ON c.id=j.county_id
        WHERE j.state=? AND j.kind<>'state' ORDER BY ${SIZE_RANK}, j.population DESC, j.name`).all(code));
    }
    res.json({ state: code, places: placeCache.get(code) });
  });

  // Type-ahead search across the country: "boise", "springfield, il".
  app.get('/api/places/search', (req, res) => {
    const [rawName, rawState] = String(req.query.q || '').split(',').map((x) => x.trim());
    if (!rawName || rawName.length < 2) return res.json({ places: [] });
    const st = (rawState || String(req.query.state || '')).toUpperCase().slice(0, 2);
    const rows = db.prepare(`SELECT j.id, j.name, j.state, j.kind, j.size, j.population, c.name county FROM jurisdictions j LEFT JOIN jurisdictions c ON c.id=j.county_id
      WHERE j.kind<>'state' AND j.name LIKE ? ESCAPE '\\' ${st ? 'AND j.state=?' : ''} ORDER BY ${SIZE_RANK}, j.population DESC, j.name LIMIT 20`)
      .all(`${rawName.replace(/[\\%_]/g, '\\$&')}%`, ...(st ? [st] : []));
    res.json({ places: rows });
  });

  app.get('/api/vendors', (req, res) => {
    const { trade, q, jurisdiction_id: jid, state } = req.query;
    let rows = db.prepare('SELECT * FROM vendors').all();
    if (state) rows = rows.filter((v) => v.state === String(state).toUpperCase());
    if (trade) rows = rows.filter((v) => JSON.parse(v.trades).includes(trade));
    if (q) rows = rows.filter((v) => v.name.toLowerCase().includes(String(q).toLowerCase()));
    if (jid) {
      const j = db.prepare('SELECT * FROM jurisdictions WHERE id=?').get(jid);
      if (j) rows = rows.filter((v) => haversineKm(j.lat, j.lng, v.lat, v.lng) <= v.service_radius_km + j.radius_km);
    }
    rows.sort((a, b) => b.rating - a.rating);
    res.json({ total: rows.length, vendors: rows.slice(0, 100).map(publicVendor) });
  });

  // One-click opt-out for police offices emailed at a publicly listed address.
  app.get('/api/agencies/optout/:token', (req, res) => {
    const d = db.prepare('SELECT id, name FROM departments WHERE optout_token=?').get(String(req.params.token));
    if (d) db.prepare('UPDATE departments SET opted_out=1 WHERE id=?').run(d.id);
    res.status(d ? 200 : 404).type('text/plain').send(d
      ? 'SAT.ai will not email your office again. Resident reports for your area will be saved instead. To receive them at a different address, reply to any earlier SAT.ai email with the address you prefer.'
      : 'Link not recognized.');
  });

  app.get('/api/vendors/unsubscribe/:token', (req, res) => {
    const r = db.prepare('UPDATE vendors SET unsubscribed=1 WHERE unsub_token=?').run(req.params.token);
    res.status(r.changes ? 200 : 404).type('text/plain').send(r.changes ? 'You will no longer receive job emails from SAT.ai.' : 'Link not recognized.');
  });

  app.post('/api/incidents', rateLimiter(10, 3600 * 1000), upload.array('media', 6), wrap(async (req, res) => {
    const description = String(req.body.description || '').trim();
    if (description.length < 10 || description.length > 2000) throw httpError(400, 'Describe the problem in 10 to 2000 characters');
    let lat = parseFloat(req.body.lat); let lng = parseFloat(req.body.lng); let precision = 'gps';
    if (!validPoint(lat, lng)) {
      const j = db.prepare('SELECT * FROM jurisdictions WHERE id=? AND kind<>?').get(req.body.jurisdiction_id, 'state');
      if (!j) throw httpError(400, 'Share your location or choose your city, town or county');
      ({ lat, lng } = j); precision = 'city';
    }
    if (!ctx.geo.resolve(lat, lng)) throw httpError(422, 'This location is outside the 50 states and DC, so no agency here can take it');
    let email = String(req.body.email || '').trim().slice(0, 200) || null;
    const isCrime = req.body.kind === 'crime';
    let crimeForm = null;
    if (isCrime) {
      const v = validateCrimeForm(req.body);
      if (v.error) {
        for (const f of req.files || []) fs.rm(f.path, { force: true }, () => {});
        throw httpError(v.error.status, v.error.message, v.error.code);
      }
      crimeForm = v.value; email = v.value.email;
    }
    // Anonymous tips: remove hidden location, time and camera data from photos before anything else
    // (the fingerprint below is of the cleaned file, which is what police receive).
    const metadata = await Promise.all((req.files || []).map(async (f) => {
      if (crimeForm?.crime.report_type !== 'anonymous') return 'kept';
      const r = stripImageMetadata(await fs.promises.readFile(f.path), f.mimetype);
      if (!r.supported) return 'not_removed';
      await fs.promises.writeFile(f.path, r.bytes);
      f.size = r.bytes.length;
      return 'removed';
    }));
    // SHA-256 of each upload, so police can tell a photo has not been altered since it was sent.
    const hashes = await Promise.all((req.files || []).map((f) => new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      fs.createReadStream(f.path).on('data', (d) => hash.update(d)).on('end', () => resolve(hash.digest('hex'))).on('error', reject);
    })));
    const code = newCode();
    const id = db.transaction(() => {
      const r = db.prepare(`INSERT INTO incidents(code,reporter_email,description,address,lat,lng,location_precision,status,kind,crime_json,contact_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,'received',?,?,?,?,?)`)
        .run(code, email, description, String(req.body.address || '').trim().slice(0, 200) || null, lat, lng, precision,
          isCrime ? 'crime' : 'issue', crimeForm ? JSON.stringify(crimeForm.crime) : null, crimeForm?.contact ? JSON.stringify(crimeForm.contact) : null, now(), now());
      const iid = r.lastInsertRowid;
      (req.files || []).forEach((f, i) => {
        db.prepare('INSERT INTO media(incident_id,kind,filename,mime,bytes,sha256,metadata) VALUES(?,?,?,?,?,?,?)').run(iid, f.mimetype.startsWith('video/') ? 'video' : 'image', f.filename, f.mimetype, f.size, hashes[i], metadata[i]);
      });
      addEvent(db, iid, 'received', `Report received${req.files?.length ? ` with ${req.files.length} file${req.files.length > 1 ? 's' : ''}` : ''}`);
      return iid;
    })();
    jobs.run(() => processIncident(ctx, id)); // AI triage continues in the background
    const out = { code, tracker_url: `${config.publicUrl}/#/track/${code}` };
    if (isCrime) Object.assign(out, { packet_token: packetToken(code) });
    res.status(201).json(out);
  }));

  // The evidence file for a crime report, for the reporter and the agency (both hold the token).
  const packetFor = (req) => {
    const code = String(req.params.code).toUpperCase();
    const inc = db.prepare("SELECT id FROM incidents WHERE code=? AND kind='crime'").get(code);
    if (!inc || !checkPacketToken(code, req.query.t)) throw httpError(404, 'Evidence file not found');
    return buildPacket(db, inc.id);
  };
  app.get('/api/incidents/:code/packet', (req, res) => {
    const p = packetFor(req);
    res.set('Cache-Control', 'no-store').json({ ...p, media: p.media.map(({ filename, ...m }) => ({ ...m, url: `/uploads/${filename}` })) });
  });
  app.get('/api/incidents/:code/packet.pdf', wrap(async (req, res) => {
    const p = packetFor(req);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="sat-ai-evidence-${p.code}.pdf"`, 'Cache-Control': 'no-store' }).send(await renderPacketPdf(p));
  }));

  app.get('/api/incidents/:code', (req, res) => {
    const t = buildTracker(db, String(req.params.code).toUpperCase());
    return t ? res.json(t) : res.status(404).json({ error: 'No report found with that code' });
  });

  // Server-Sent Events: every timeline change pushes a fresh snapshot to the web and mobile trackers.
  app.get('/api/incidents/:code/stream', (req, res) => {
    const code = String(req.params.code).toUpperCase();
    const row = db.prepare('SELECT id FROM incidents WHERE code=?').get(code);
    if (!row) return res.status(404).json({ error: 'No report found with that code' });
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
    const push = () => res.write(`event: update\ndata: ${JSON.stringify(buildTracker(db, code))}\n\n`);
    const channel = `incident:${row.id}`;
    bus.on(channel, push);
    const beat = setInterval(() => res.write(': keep-alive\n\n'), 25000);
    req.on('close', () => { bus.off(channel, push); clearInterval(beat); });
    push();
  });

  // ---------- Auth ----------
  app.post('/api/auth/login', rateLimiter(30, 600 * 1000), (req, res) => {
    const user = db.prepare('SELECT * FROM users WHERE email=?').get(String(req.body.email || '').toLowerCase());
    if (!user || !verifyPassword(String(req.body.password || ''), user.pw_hash)) return res.status(401).json({ error: 'Email or password is incorrect' });
    res.json({ token: signToken({ uid: user.id }), user: sessionUser(db, user) });
  });
  app.get('/api/auth/me', requireAuth(db), (req, res) => res.json({ user: sessionUser(db, req.user) }));

  app.post('/api/auth/register-vendor', rateLimiter(10, 3600 * 1000), wrap(async (req, res) => {
    const b = req.body;
    const email = String(b.email || '').toLowerCase().trim();
    const trades = (Array.isArray(b.trades) ? b.trades : []).filter((t) => TRADE_LABELS[t]);
    const j = db.prepare("SELECT * FROM jurisdictions WHERE id=? AND kind<>'state'").get(b.jurisdiction_id);
    if (!b.name || !/^\S+@\S+\.\S+$/.test(email) || String(b.password || '').length < 8 || !trades.length || !j) {
      throw httpError(400, 'Company name, a valid email, an 8+ character password, at least one trade, and your base city are required');
    }
    if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) throw httpError(409, 'An account with this email already exists');
    const vid = db.transaction(() => {
      const v = db.prepare(`INSERT INTO vendors(name,email,phone,trades,lat,lng,city,state,service_radius_km,license_no,source,claimed,unsub_token,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,'self_signup',1,?,?)`).run(String(b.name).slice(0, 120), email, b.phone || null, JSON.stringify(trades), j.lat, j.lng, j.name, j.state,
        serviceRadiusKm(b), b.license_no || null, crypto.randomBytes(12).toString('hex'), now());
      db.prepare('INSERT INTO users(email,name,role,pw_hash,vendor_id) VALUES(?,?,?,?,?)').run(email, b.name, 'vendor', hashPassword(String(b.password)), v.lastInsertRowid);
      return v.lastInsertRowid;
    })();
    ctx.vendorIndex.rebuild();
    const user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
    res.status(201).json({ token: signToken({ uid: user.id }), user: sessionUser(db, user), vendor_id: vid });
  }));

  // ---------- Agency console ----------
  const agency = requireAuth(db, 'agency');
  const BUCKETS = {
    review: ['under_review'], active: ['bidding', 'awarded', 'funded', 'work_submitted', 'approved'], forwarded: ['forwarded'],
    closed: ['paid', 'resolved', 'rejected', 'duplicate'],
  };

  app.get('/api/agency/incidents', agency, (req, res) => {
    const statuses = BUCKETS[req.query.bucket] || BUCKETS.review;
    const rows = db.prepare(`SELECT i.id, i.code, i.category, i.severity, i.status, i.address, i.verify_score, i.decision, i.emergency, i.created_at,
      (SELECT COUNT(*) FROM bids b JOIN bid_requests br ON br.id=b.bid_request_id WHERE br.incident_id=i.id) bid_count
      FROM incidents i WHERE i.jurisdiction_id=? AND i.status IN (${statuses.map(() => '?').join(',')}) ORDER BY i.emergency DESC, i.created_at DESC LIMIT 200`).all(req.user.jurisdiction_id, ...statuses);
    const counts = {};
    for (const [k, s] of Object.entries(BUCKETS)) {
      counts[k] = db.prepare(`SELECT COUNT(*) c FROM incidents WHERE jurisdiction_id=? AND status IN (${s.map(() => '?').join(',')})`).get(req.user.jurisdiction_id, ...s).c;
    }
    res.json({ incidents: rows.map((r) => ({ ...r, category_label: r.category ? CATEGORIES[r.category].label : null, status_label: statusLabel(r.status) })), counts });
  });

  // A contract with its subcontractors and who gets what (see split.js).
  const withSplit = (c) => {
    if (!c) return c;
    const subcontracts = listSubcontracts(db, c.id).map((x) => ({ id: x.id, name: x.name, amount_cents: x.amount_cents }));
    return { ...c, subcontracts, split: contractSplit(c.amount_cents, c.fee_cents, subcontracts) };
  };

  const ownIncident = (req) => {
    const inc = db.prepare('SELECT * FROM incidents WHERE id=?').get(req.params.id);
    if (!inc || inc.jurisdiction_id !== req.user.jurisdiction_id) throw httpError(404, 'Report not found');
    return inc;
  };

  app.get('/api/agency/incidents/:id', agency, (req, res) => {
    const inc = ownIncident(req);
    const br = db.prepare('SELECT * FROM bid_requests WHERE incident_id=?').get(inc.id);
    const bids = br ? db.prepare(`SELECT b.*, v.name vendor_name, v.rating, v.completed_jobs, v.license_verified FROM bids b JOIN vendors v ON v.id=b.vendor_id WHERE b.bid_request_id=? ORDER BY b.amount_cents`).all(br.id) : [];
    const contract = withSplit(db.prepare('SELECT c.*, v.name vendor_name FROM contracts c JOIN vendors v ON v.id=c.vendor_id WHERE c.incident_id=?').get(inc.id) || null);
    const dept = db.prepare('SELECT * FROM departments WHERE id=?').get(inc.department_id);
    const rule = dept ? purchasingRule(db.prepare('SELECT name, state FROM jurisdictions WHERE id=?').get(inc.jurisdiction_id), dept) : null;
    res.json({
      incident: { ...inc, category_label: inc.category ? CATEGORIES[inc.category].label : null, status_label: statusLabel(inc.status), reporter_email: undefined },
      analysis: inc.triage_json ? JSON.parse(inc.triage_json) : null,
      media: db.prepare('SELECT kind, filename FROM media WHERE incident_id=?').all(inc.id).map((m) => ({ kind: m.kind, url: `/uploads/${m.filename}` })),
      events: db.prepare('SELECT type, message, created_at at FROM incident_events WHERE incident_id=? ORDER BY id').all(inc.id),
      bid_request: br, bids, contract,
      crime: inc.kind === 'crime' ? {
        ...JSON.parse(inc.crime_json), contact: inc.contact_json ? JSON.parse(inc.contact_json) : null, packet_token: packetToken(inc.code),
        delivered: db.prepare("SELECT 1 FROM incident_events WHERE incident_id=? AND type='delivered'").get(inc.id) != null,
      } : null,
      ledger: contract ? db.prepare('SELECT kind, amount_cents, created_at FROM ledger WHERE contract_id=? ORDER BY id').all(contract.id) : [],
      department: dept, departments: db.prepare('SELECT id, name FROM departments WHERE jurisdiction_id=?').all(inc.jurisdiction_id),
      default_budget_cents: inc.category ? CATEGORIES[inc.category].est?.[1] ?? null : null,
      purchasing: rule && {
        name: rule.name, limit_cents: rule.limitCents, inclusive: rule.inclusive, formal_off_platform: rule.formalOffPlatform,
        informal_note: rule.informalNote, formal_note: rule.formalNote, links: rule.links, source: rule.source, placeholder: rule.placeholder,
      },
    });
  });

  app.post('/api/agency/incidents/:id/approve', agency, wrap(async (req, res) => {
    const inc = ownIncident(req);
    if (inc.status !== 'under_review') throw httpError(409, 'Only reports awaiting review can be opened for bids');
    if (!CATEGORIES[inc.category]?.trade) throw httpError(409, 'This kind of report does not use contractors');
    const cap = req.body.budget_cap_cents ? Math.round(Number(req.body.budget_cap_cents)) : undefined;
    if (cap !== undefined && !(cap > 0)) throw httpError(400, 'Budget must be a positive amount');
    res.json(await openBidRequest(ctx, inc.id, { createdBy: 'human', confidence: inc.verify_score, budgetCapCents: cap, scope: req.body.scope }));
  }));

  app.post('/api/agency/incidents/:id/reject', agency, (req, res) => {
    const inc = ownIncident(req);
    if (!['under_review', 'forwarded'].includes(inc.status)) throw httpError(409, 'This report can no longer be closed this way');
    setStatus(db, inc.id, 'rejected', 'rejected', `Closed by staff${req.body.reason ? `: ${String(req.body.reason).slice(0, 200)}` : ''}`);
    res.json({ ok: true });
  });

  app.post('/api/agency/incidents/:id/resolve', agency, (req, res) => {
    const inc = ownIncident(req);
    if (inc.status !== 'forwarded') throw httpError(409, 'Only reports handled directly by an office can be marked resolved');
    setStatus(db, inc.id, 'resolved', 'resolved', `Resolved by ${db.prepare('SELECT name FROM departments WHERE id=?').get(inc.department_id).name}${req.body.note ? `: ${String(req.body.note).slice(0, 200)}` : ''}`);
    res.json({ ok: true });
  });

  app.post('/api/agency/incidents/:id/reroute', agency, (req, res) => {
    const inc = ownIncident(req);
    const dept = db.prepare('SELECT * FROM departments WHERE id=? AND jurisdiction_id=?').get(req.body.department_id, inc.jurisdiction_id);
    if (!dept) throw httpError(400, 'Choose an office within your agency');
    db.prepare('UPDATE incidents SET department_id=?, updated_at=? WHERE id=?').run(dept.id, now(), inc.id);
    addEvent(db, inc.id, 'rerouted', `Moved to ${dept.name}`);
    res.json({ ok: true });
  });

  app.post('/api/bids/:id/accept', agency, wrap(async (req, res) => res.json(await acceptBid(ctx, { bidId: Number(req.params.id), user: req.user, procurementRef: req.body.procurement_ref }))));
  app.post('/api/contracts/:id/approve', agency, wrap(async (req, res) => res.json(await approveWork(ctx, { contractId: Number(req.params.id), user: req.user }))));
  // The agency pays the contractor itself, then records the payment here; SAT.ai then bills its fee.
  app.post('/api/contracts/:id/city-payment', agency, wrap(async (req, res) => res.json(await recordCityPayment(ctx, { contractId: Number(req.params.id), user: req.user, paymentRef: req.body.payment_ref }))));

  // ---------- Contractor portal ----------
  const vendorOnly = requireAuth(db, 'vendor');

  app.get('/api/vendor/opportunities', vendorOnly, (req, res) => {
    const v = db.prepare('SELECT * FROM vendors WHERE id=?').get(req.user.vendor_id);
    const trades = JSON.parse(v.trades);
    const rows = db.prepare(`SELECT br.id, br.trade, br.scope, br.budget_cap_cents, br.created_at, i.address, i.lat, i.lng, i.category, i.severity, j.name jurisdiction, j.state jstate, j.kind jkind,
      (SELECT amount_cents FROM bids WHERE bid_request_id=br.id AND vendor_id=?) my_bid_cents,
      (SELECT status FROM bids WHERE bid_request_id=br.id AND vendor_id=?) my_bid_status,
      (SELECT filename FROM media WHERE incident_id=i.id AND kind='image' LIMIT 1) photo
      FROM bid_requests br JOIN incidents i ON i.id=br.incident_id JOIN jurisdictions j ON j.id=i.jurisdiction_id
      WHERE br.status='open' ORDER BY br.created_at DESC`).all(v.id, v.id);
    const out = rows.filter((r) => trades.includes(r.trade) && haversineKm(v.lat, v.lng, r.lat, r.lng) <= v.service_radius_km)
      .map((r) => ({ ...r, jurisdiction: placeLabel({ name: r.jurisdiction, state: r.jstate, kind: r.jkind }), jstate: undefined, jkind: undefined, lat: undefined, lng: undefined, distance_km: Math.round(haversineKm(v.lat, v.lng, r.lat, r.lng) * 10) / 10, category_label: CATEGORIES[r.category].label, photo: r.photo ? `/uploads/${r.photo}` : null }));
    res.json({ opportunities: out });
  });

  app.post('/api/bid-requests/:id/bids', vendorOnly, wrap(async (req, res) => {
    const v = db.prepare('SELECT * FROM vendors WHERE id=?').get(req.user.vendor_id);
    const br = db.prepare('SELECT br.*, i.lat, i.lng FROM bid_requests br JOIN incidents i ON i.id=br.incident_id WHERE br.id=?').get(req.params.id);
    if (!br || br.status !== 'open') throw httpError(409, 'This request is no longer open');
    if (!JSON.parse(v.trades).includes(br.trade) || haversineKm(v.lat, v.lng, br.lat, br.lng) > v.service_radius_km) throw httpError(403, 'This job is outside your trades or service area');
    const amount = Math.round(Number(req.body.amount_cents));
    if (!(amount >= 100 && amount <= 100000000)) throw httpError(400, 'Enter a bid amount between $1 and $1,000,000');
    const days = Math.min(Math.max(parseInt(req.body.days, 10) || 7, 1), 365);
    db.prepare(`INSERT INTO bids(bid_request_id,vendor_id,amount_cents,days,note,over_cap,created_at) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(bid_request_id,vendor_id) DO UPDATE SET amount_cents=excluded.amount_cents, days=excluded.days, note=excluded.note, over_cap=excluded.over_cap, created_at=excluded.created_at
      WHERE bids.status='submitted'`).run(br.id, v.id, amount, days, String(req.body.note || '').slice(0, 1000), amount > br.budget_cap_cents ? 1 : 0, now());
    addEvent(db, br.incident_id, 'bid_received', 'A contractor submitted a proposal');
    res.status(201).json({ ok: true });
  }));

  app.get('/api/vendor/contracts', vendorOnly, (req, res) => {
    res.json({ contracts: db.prepare(`SELECT c.id, c.amount_cents, c.fee_cents, c.vendor_net_cents, c.status, c.work_note, c.fee_invoice_url, i.code, i.address, i.category, d.name department
      FROM contracts c JOIN incidents i ON i.id=c.incident_id JOIN departments d ON d.id=c.department_id WHERE c.vendor_id=? ORDER BY c.id DESC`).all(req.user.vendor_id)
      .map((c) => ({ ...withSplit(c), category_label: CATEGORIES[c.category].label })) });
  });
  app.post('/api/contracts/:id/subcontracts', vendorOnly, (req, res) => {
    res.status(201).json(addSubcontract(ctx, { contractId: Number(req.params.id), user: req.user, name: req.body.name, amountCents: req.body.amount_cents }));
  });
  app.delete('/api/contracts/:id/subcontracts/:subId', vendorOnly, (req, res) => {
    removeSubcontract(ctx, { contractId: Number(req.params.id), subId: Number(req.params.subId), user: req.user });
    res.json({ ok: true });
  });
  // Test mode only: the contractor pays SAT.ai's fee here. With Stripe it pays on the invoice page.
  app.post('/api/contracts/:id/pay-fee', vendorOnly, wrap(async (req, res) => res.json(await payFee(ctx, { contractId: Number(req.params.id), user: req.user }))));
  app.post('/api/contracts/:id/complete', vendorOnly, wrap(async (req, res) => { await submitWork(ctx, { contractId: Number(req.params.id), user: req.user, note: req.body.note }); res.json({ ok: true }); }));

  // ---------- Platform admin ----------
  const admin = requireAuth(db, 'admin');

  // Stripe's likely cost for each contract and for everything paid out so far (see costs.js). Estimates only.
  // What Stripe likely charges to collect SAT.ai's fee, per contract and for fees paid so far (see costs.js).
  const stripeCostReport = () => {
    const rows = db.prepare(`SELECT c.id, c.amount_cents, c.fee_cents, c.status, i.code
      FROM contracts c JOIN incidents i ON i.id=c.incident_id WHERE c.status IN ('fee_billing','fee_billed','fee_paid','city_paid') ORDER BY c.id DESC`).all();
    return {
      prices: STRIPE_PRICES,
      paid: stripeCostTotals(rows.filter((c) => c.status === 'fee_paid')),
      contracts: rows.slice(0, 20).map((c) => ({ code: c.code, status: c.status, amount_cents: c.amount_cents, subcontractors: listSubcontracts(db, c.id).length, ...stripeCosts({ feeCents: c.fee_cents }) })),
    };
  };
  // Bills a fee again after billing failed (the agency's payment was recorded, the invoice wasn't sent).
  app.post('/api/admin/contracts/:id/bill-fee', admin, wrap(async (req, res) => res.json(await billFee(ctx, Number(req.params.id)))));
  app.get('/api/admin/ledger', admin, (req, res) => {
    const sum = (kind) => db.prepare('SELECT COALESCE(SUM(amount_cents),0) s FROM ledger WHERE kind=?').get(kind).s;
    res.json({
      stripe_costs: stripeCostReport(),
      fee_bps: config.feeBps, fees_earned_cents: sum('platform_fee'),
      // The agency pays contractors directly; these are what agencies recorded paying, not money SAT.ai held.
      city_paid_cents: db.prepare('SELECT COALESCE(SUM(amount_cents),0) s FROM contracts WHERE city_paid_at IS NOT NULL').get().s,
      fees_outstanding_cents: db.prepare("SELECT COALESCE(SUM(fee_cents),0) s FROM contracts WHERE status='fee_billed'").get().s,
      unbilled: db.prepare("SELECT c.id, c.fee_cents, i.code FROM contracts c JOIN incidents i ON i.id=c.incident_id WHERE c.status='city_paid' ORDER BY c.id").all(),
      closed_contracts: db.prepare("SELECT COUNT(*) c FROM contracts WHERE status='fee_paid'").get().c,
      connected_police: db.prepare("SELECT COUNT(*) c FROM departments WHERE verified=1 AND opted_out=0").get().c,
      public_police: db.prepare("SELECT COUNT(*) c FROM departments WHERE verified=0 AND public_email_source IS NOT NULL AND opted_out=0").get().c,
      opted_out_police: db.prepare('SELECT COUNT(*) c FROM departments WHERE opted_out=1').get().c,
      police_sources: loadGeodata().police.sources || [], police_contacts_generated: loadGeodata().police.generated_at || null, vendors: ctx.vendorIndex.count, jurisdictions: db.prepare('SELECT COUNT(*) c FROM jurisdictions').get().c, coverage: totals,
      recent: db.prepare('SELECT l.kind, l.amount_cents, l.created_at, l.subcontract_id IS NOT NULL sub, i.code FROM ledger l JOIN contracts c ON c.id=l.contract_id JOIN incidents i ON i.id=c.incident_id ORDER BY l.id DESC LIMIT 20').all(),
    });
  });
  // Agency-confirmed contacts. Columns: state, place, office, email, phone, report_url.
  // "place" is a city, town or county as listed in the place picker; "office" is optional and defaults
  // to the department that takes crime reports there. Each imported row marks the department verified,
  // which is what allows SAT.ai to email it. Import only addresses the agency itself confirmed.
  app.post('/api/admin/agency-contacts', admin, (req, res) => {
    const text = typeof req.body === 'string' ? req.body : '';
    if (!text) throw httpError(400, 'Send the CSV as the request body with Content-Type: text/csv');
    const [header, ...rows] = parseCsv(text);
    const col = Object.fromEntries(header.map((h, i) => [h.trim().toLowerCase(), i]));
    for (const need of ['state', 'place', 'email']) if (!(need in col)) throw httpError(400, `CSV is missing column "${need}"`);
    let updated = 0; const unmatched = [];
    db.transaction(() => {
      for (const r of rows) {
        const get = (k) => (k in col ? (r[col[k]] || '').trim() : '');
        const st = get('state').toUpperCase(); const place = get('place'); const email = get('email');
        if (!/^\S+@\S+\.\S+$/.test(email)) { unmatched.push(`${place}, ${st}: bad email`); continue; }
        const j = db.prepare("SELECT id FROM jurisdictions WHERE state=? AND name=? COLLATE NOCASE AND kind<>'state' ORDER BY population DESC LIMIT 1").get(st, place);
        const depts = j ? db.prepare('SELECT * FROM departments WHERE jurisdiction_id=?').all(j.id) : [];
        const d = get('office') ? depts.find((x) => x.name.toLowerCase() === get('office').toLowerCase()) : depts.find((x) => JSON.parse(x.categories).includes('theft'));
        if (!d) { unmatched.push(`${place}, ${st}`); continue; }
        // status=public: an address published in an open dataset (a state open-data portal, say). Anything else: confirmed by the office.
        const isPublic = get('status').toLowerCase() === 'public';
        db.prepare(`UPDATE departments SET email=?, phone=COALESCE(?, phone), report_url=COALESCE(?, report_url), verified=?, opted_out=0,
          public_email_source=?, public_email_url=?, optout_token=COALESCE(optout_token, ?) WHERE id=?`)
          .run(email, get('phone') || null, /^https:\/\//.test(get('report_url')) ? get('report_url') : null, isPublic ? 0 : 1,
            isPublic ? (get('source') || 'public list') : null, isPublic ? (get('source_url') || null) : null, crypto.randomBytes(12).toString('hex'), d.id);
        updated++;
      }
    })();
    res.json({ updated, unmatched });
  });

  app.post('/api/admin/vendors/import', admin, (req, res) => {
    const text = typeof req.body === 'string' ? req.body : '';
    if (!text) throw httpError(400, 'Send the CSV as the request body with Content-Type: text/csv');
    const r = importVendorsCsv(db, text, 'csv');
    ctx.vendorIndex.rebuild();
    res.json(r);
  });

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || (err instanceof multer.MulterError ? 400 : 500);
    if (status === 500) console.error(err);
    res.status(status).json({ error: status === 500 ? 'Something went wrong on our side' : err.message, code: err.code });
  });
  return { app, ctx };
}

function sessionUser(db, u) {
  const out = { id: u.id, email: u.email, name: u.name, role: u.role };
  if (u.jurisdiction_id) { const j = db.prepare('SELECT id,name,state,kind FROM jurisdictions WHERE id=?').get(u.jurisdiction_id); out.jurisdiction = { id: j.id, name: placeLabel(j), state: j.state }; }
  if (u.vendor_id) { const v = db.prepare('SELECT id,name,trades,stripe_account_id FROM vendors WHERE id=?').get(u.vendor_id); out.vendor = { ...v, trades: JSON.parse(v.trades) }; }
  return out;
}
