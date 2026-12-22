import crypto from 'node:crypto';
import path from 'node:path';
import { config } from './config.js';
import { CATEGORIES, TRADE_LABELS, heuristicTriage, triage } from './ai.js';
import { verify } from './verify.js';
import { route, placeLabel } from './routing.js';
import { routeDriving } from './drivingroute.js';
import { haversineKm } from './geo.js';
import { addEvent, setStatus, now } from './events.js';
import { sendMail } from './notify.js';
import { usd } from './errors.js';
import { buildPacket, packetText, renderPacketPdf } from './packet.js';

export const STATUS_LABELS = {
  received: 'Received', under_review: 'Awaiting staff review', bidding: 'Open for bids', awarded: 'Contractor selected',
  funded: 'Funds secured, work underway', work_submitted: 'Work done, awaiting approval', paid: 'Complete, contractor paid',
  forwarded: 'With the responsible office',
  unrouted: 'Outside covered areas',
  duplicate: 'Linked to an earlier report', rejected: 'Closed by staff', resolved: 'Resolved',
};
// Every status a report can have shows in plain words; a new one without a label still reads sensibly.
export const statusLabel = (s) => STATUS_LABELS[s] || String(s || '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

export const newCode = () => {
  const h = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `SAT-${h.slice(0, 4)}-${h.slice(4)}`;
};

const OPEN_STATUSES = ['under_review', 'bidding', 'awarded', 'funded', 'work_submitted', 'forwarded'];

function findDuplicate(db, inc) {
  if (inc.location_precision !== 'gps') return null;
  const rows = db.prepare(`SELECT id, lat, lng FROM incidents WHERE id<>? AND category=? AND jurisdiction_id=? AND location_precision='gps'
    AND status IN (${OPEN_STATUSES.map(() => '?').join(',')})`).all(inc.id, inc.category, inc.jurisdiction_id, ...OPEN_STATUSES);
  return rows.find((r) => haversineKm(inc.lat, inc.lng, r.lat, r.lng) <= 0.04)?.id ?? null;
}

// Opens a request for bids and emails matched local vendors. Called by the verification engine
// (createdBy = 'ai') or by agency staff approving a flagged report (createdBy = 'human').
export async function openBidRequest(ctx, incidentId, { createdBy, confidence = null, budgetCapCents, scope }) {
  const { db, vendorIndex } = ctx;
  const inc = db.prepare('SELECT i.*, j.name jurisdiction_name, j.state jurisdiction_state, j.kind jurisdiction_kind FROM incidents i JOIN jurisdictions j ON j.id=i.jurisdiction_id WHERE i.id=?').get(incidentId);
  const where = placeLabel({ name: inc.jurisdiction_name, state: inc.jurisdiction_state, kind: inc.jurisdiction_kind });
  const cat = CATEGORIES[inc.category];
  const cap = budgetCapCents ?? cat.est[1];
  const scopeText = scope || `${cat.label} at ${inc.address || 'the reported location'}. ${inc.description.slice(0, 300)}`;
  const br = db.prepare('INSERT INTO bid_requests(incident_id,trade,scope,budget_cap_cents,status,created_by,confidence,created_at) VALUES(?,?,?,?,?,?,?,?)')
    .run(incidentId, cat.trade, scopeText, cap, 'open', createdBy, confidence, now());
  setStatus(db, incidentId, 'bidding', 'bidding',
    createdBy === 'ai' ? 'Verified automatically. Open for bids from local contractors' : 'Approved by staff. Open for bids from local contractors');

  const { matches, ms } = vendorIndex.match({ trade: cat.trade, lat: inc.lat, lng: inc.lng, limit: 25 });
  addEvent(db, incidentId, 'matched', `${matches.length} local contractor${matches.length === 1 ? '' : 's'} matched and notified`);
  await Promise.all(matches.filter((m) => m.vendor.email).map((m) => sendMail(db, {
    to: m.vendor.email, vendor: m.vendor, kind: 'opportunity',
    subject: `New job near you: ${cat.label} in ${where}`,
    body: [
      `${where} is requesting bids.`,
      `Work: ${cat.label} (${TRADE_LABELS[cat.trade]})`,
      `Where: ${inc.address || 'see portal'}, about ${(m.distanceKm / 1.609344).toFixed(1)} miles from your base`,
      `Budget guidance: up to ${usd(cap)}`,
      `Scope: ${scopeText}`,
      '',
      `Submit your proposal: ${config.publicUrl}/#/vendor`,
    ].join('\n'),
  })));
  return { bidRequestId: br.lastInsertRowid, matched: matches.length, matchMs: ms };
}

// The "AI agent" pipeline: triage, route, notify the office, verify, and (if confident) open bidding.
export async function processIncident(ctx, incidentId) {
  const { db } = ctx;
  const inc = db.prepare('SELECT * FROM incidents WHERE id=?').get(incidentId);
  const media = db.prepare('SELECT * FROM media WHERE incident_id=?').all(incidentId);
  const image = media.find((m) => m.kind === 'image');

  const crimeForm = ['crime', 'driving'].includes(inc.kind) ? JSON.parse(inc.crime_json) : null;
  const driving = inc.kind === 'driving';
  // Drivers reports skip the AI model: the reporter picks the type, and the keyword check only looks for urgency.
  let t = driving ? heuristicTriage(`${inc.description} ${inc.address || ''}`) : await triage({
    description: inc.description, address: inc.address,
    imageFile: image && path.join(config.uploadDir, image.filename), imageMime: image?.mime,
  });
  // On the crime and Drivers report forms the reporter picks the type; triage still checks urgency.
  if (crimeForm) t = { ...t, category: crimeForm.type, confidence: 1, source: 'reporter', notes: [...t.notes, driving ? 'Report type chosen by the reporter' : 'Crime type chosen by the reporter'] };
  db.prepare('UPDATE incidents SET category=?, severity=?, ai_confidence=?, emergency=?, updated_at=? WHERE id=?')
    .run(t.category, t.severity, t.confidence, t.emergency ? 1 : 0, now(), incidentId);
  if (!crimeForm) addEvent(db, incidentId, 'triaged', `AI triage: ${CATEGORIES[t.category].label}, severity ${t.severity} of 5, ${Math.round(t.confidence * 100)}% confidence`);
  const isCrime = Boolean(CATEGORIES[t.category].crime || CATEGORIES[t.category].driving);

  const r = driving
    ? routeDriving(ctx, { lat: inc.lat, lng: inc.lng, roadType: crimeForm.road_type, road: crimeForm.road, address: inc.address, transit: crimeForm.transit_vehicle })
    : route(ctx, { lat: inc.lat, lng: inc.lng, category: t.category, text: `${inc.description} ${inc.address || ''}` });
  if (!r) {
    db.prepare('UPDATE incidents SET decision=? WHERE id=?').run('unrouted', incidentId);
    setStatus(db, incidentId, 'unrouted', 'unrouted', 'This location is not covered by a participating agency yet');
    return;
  }
  db.prepare('UPDATE incidents SET jurisdiction_id=?, department_id=? WHERE id=?').run(r.jurisdiction.id, r.department.id, incidentId);
  const where = r.jurisdiction.kind === 'state' ? '' : `, ${placeLabel(r.jurisdiction)}`;
  addEvent(db, incidentId, 'routed', isCrime ? `Matched to ${r.department.name}${where}` : `Sent to ${r.department.name}${where}`);
  const fresh = db.prepare('SELECT * FROM incidents WHERE id=?').get(incidentId);

  const dup = CATEGORIES[t.category].trade ? findDuplicate(db, fresh) : null;
  const v = verify({ triage: t, mediaCount: media.length, precision: inc.location_precision, descriptionLength: inc.description.length, duplicateOf: dup, routed: true });
  db.prepare('UPDATE incidents SET verify_score=?, decision=?, duplicate_of=?, triage_json=? WHERE id=?')
    .run(v.score, v.decision, dup, JSON.stringify({ triage: t, verification: v, route_reason: r.reason }), incidentId);

  if (!isCrime) await sendMail(db, {
    to: r.department.email, kind: 'department', department: r.department,
    subject: `${t.emergency ? 'URGENT ' : ''}New report: ${CATEGORIES[t.category].label} (${inc.code})`,
    body: `${r.reason}.\n\nSeverity ${t.severity}/5. ${inc.address || ''}\n${inc.description}\n\nReview in the console: ${config.publicUrl}/#/agency`,
  });

  switch (v.decision) {
    case 'police':
      if (crimeForm) await deliverPacket(ctx, incidentId, r.department, t.emergency);
      else setStatus(db, incidentId, 'forwarded', 'review', `Matched to ${r.department.name}. To send your photos and details to police, use Report a crime`);
      break;
    case 'auto_bid':
      addEvent(db, incidentId, 'verified', `Verification score ${Math.round(v.score * 100)}% cleared the ${Math.round(v.threshold * 100)}% threshold`);
      await openBidRequest(ctx, incidentId, { createdBy: 'ai', confidence: v.score });
      break;
    case 'duplicate':
      setStatus(db, incidentId, 'duplicate', 'duplicate', 'Matches an existing open report at this spot, so it is linked rather than handled twice');
      break;
    case 'no_contractor':
      setStatus(db, incidentId, 'forwarded', 'review', `${r.department.name} will handle this directly. No contractor is needed`);
      break;
    case 'emergency':
      setStatus(db, incidentId, 'under_review', 'review', 'Flagged as possibly urgent. Staff have been alerted. If anyone is in danger, call 911');
      break;
    default:
      addEvent(db, incidentId, 'verified', `Verification score ${Math.round(v.score * 100)}% is below the ${Math.round(v.threshold * 100)}% threshold`);
      setStatus(db, incidentId, 'under_review', 'review', 'A staff member will review this before contractors are invited');
  }
}

const STEP_LABELS = {
  delivered: 'Evidence file sent to police',
  received: 'Report received', triaged: 'AI triage', routed: 'Sent to the right office', bidding: 'Open for contractor bids',
  awarded: 'Contractor selected', funded: 'Funds secured', completed: 'Work completed', paid: 'Contractor paid', resolved: 'Resolved',
};
const CRIME_STEP_LABELS = { received: 'Report received', routed: 'Matched to the right police department', delivered: 'Evidence file sent to police', resolved: 'Reviewed by police' };
const DRIVING_STEP_LABELS = { ...CRIME_STEP_LABELS, routed: 'Matched to the police for that road' };

// Builds the evidence file and emails it to the police department, but only if that department has
// confirmed its address with SAT.ai. Otherwise it is saved for the department and nothing is sent.
async function deliverPacket(ctx, incidentId, department, urgent) {
  const { db } = ctx;
  const inc = db.prepare('SELECT * FROM incidents WHERE id=?').get(incidentId);
  const packet = buildPacket(db, incidentId);
  const pdf = await renderPacketPdf(packet);
  const attachments = [{ filename: `sat-ai-evidence-${packet.code}.pdf`, content: pdf }];
  if (urgent) addEvent(db, incidentId, 'review', 'Your description sounds urgent. If anyone is in danger now, call 911');
  const status = await sendMail(db, {
    to: department.email, department, kind: 'police_packet', attachments,
    subject: `${urgent ? 'URGENT ' : ''}${packet.driving ? 'Drivers report, ' : ''}${packet.anonymous ? 'Anonymous tip' : 'Formal resident report'} with evidence: ${packet.type} (${packet.code}). Not an official police report`,
    body: packetText(packet),
  });
  if (status === 'held_unverified') {
    setStatus(db, incidentId, 'forwarded', 'held', `Saved for ${packet.department}. This department has not confirmed an email address with SAT.ai yet, so nothing was emailed. For an official report or a case number, contact the department directly`);
  } else if (status === 'held_opted_out') {
    setStatus(db, incidentId, 'forwarded', 'held', `Saved for ${packet.department}. This office asked SAT.ai not to email it. For an official report or a case number, contact the department directly`);
  } else if (status === 'throttled') {
    setStatus(db, incidentId, 'forwarded', 'held', `Saved for ${packet.department}. SAT.ai sends only a few reports a day to an address an office has not confirmed, and today's limit was reached, so this one was not emailed. For an official report or a case number, contact the department directly`);
  } else if (status === 'failed') {
    setStatus(db, incidentId, 'forwarded', 'held', `Saved for ${packet.department}, but the email could not be sent. SAT.ai staff will retry`);
  } else {
    const files = packet.media.length ? ` with ${packet.media.length} attached file${packet.media.length === 1 ? '' : 's'}` : '';
    setStatus(db, incidentId, 'forwarded', 'delivered', department.verified
      ? `Evidence file${files} emailed to ${packet.department}`
      : `Evidence file${files} emailed to ${packet.department}, at the address it lists publicly on ${department.public_email_source}. The office has not confirmed this address with SAT.ai`);
  }
  if (inc.reporter_email) {
    await sendMail(db, {
      to: inc.reporter_email, kind: 'reporter', attachments,
      subject: `Your SAT.ai confirmation file (${packet.code})`,
      body: `Thanks for your report. Your confirmation file is attached.\n\n${packet.disclaimer}\n\nFollow it at ${config.publicUrl}/#/track/${packet.code}`,
    });
  }
}

// Public, privacy-safe view of an incident for the citizen tracker (web and mobile).
export function buildTracker(db, code) {
  const inc = db.prepare(`SELECT i.*, d.name department, j.name jurisdiction, j.state jstate, j.kind jkind FROM incidents i
    LEFT JOIN departments d ON d.id=i.department_id LEFT JOIN jurisdictions j ON j.id=i.jurisdiction_id WHERE i.code=?`).get(code);
  if (!inc) return null;
  const events = db.prepare('SELECT type, message, created_at at FROM incident_events WHERE incident_id=? ORDER BY id').all(inc.id);
  const have = new Set(events.map((e) => e.type));
  const terminal = ['duplicate', 'rejected', 'unrouted'].includes(inc.status) ? inc.status : null;
  const contractorPath = Boolean(inc.category && CATEGORIES[inc.category]?.trade);
  const crimePath = inc.kind === 'crime' || inc.kind === 'driving';
  const drivingPath = inc.kind === 'driving';
  const held = crimePath && have.has('held') && !have.has('delivered');
  const keys = crimePath ? ['received', 'routed', 'delivered', 'resolved']
    : contractorPath ? ['received', 'triaged', 'routed', 'bidding', 'awarded', 'funded', 'completed', 'paid'] : ['received', 'triaged', 'routed', 'resolved'];
  let currentSet = false;
  const steps = keys.map((key) => {
    const done = have.has(key);
    let state = done ? 'done' : 'todo';
    if (!done && key === 'delivered' && held) state = 'held';
    else if (!done && !currentSet && !terminal && !held) { state = 'current'; currentSet = true; }
    return { key, label: (drivingPath ? DRIVING_STEP_LABELS : crimePath ? CRIME_STEP_LABELS : STEP_LABELS)[key], state };
  });
  const dept = inc.department_id ? db.prepare('SELECT phone, report_url FROM departments WHERE id=?').get(inc.department_id) : null;
  const mediaRows = db.prepare('SELECT kind, filename FROM media WHERE incident_id=?').all(inc.id);
  const contract = db.prepare('SELECT c.*, v.name vendor_name FROM contracts c JOIN vendors v ON v.id=c.vendor_id WHERE c.incident_id=?').get(inc.id);
  const br = db.prepare('SELECT id, status FROM bid_requests WHERE incident_id=?').get(inc.id);
  const bidCount = br ? db.prepare('SELECT COUNT(*) c FROM bids WHERE bid_request_id=?').get(br.id).c : 0;
  return {
    code: inc.code, status: inc.status, status_label: statusLabel(inc.status), terminal,
    category: inc.category, category_label: inc.category ? CATEGORIES[inc.category].label : null,
    severity: inc.severity, emergency: !!inc.emergency, address: inc.address, jurisdiction: inc.jurisdiction && placeLabel({ name: inc.jurisdiction, state: inc.jstate, kind: inc.jkind }), department: inc.department,
    created_at: inc.created_at, updated_at: inc.updated_at,
    // Evidence for crime reports is not shown on the public tracker, only in the evidence file.
    media: crimePath ? [] : mediaRows.map((m) => ({ kind: m.kind, url: `/uploads/${m.filename}` })),
    crime: crimePath, driving: drivingPath, held, evidence_count: mediaRows.length, report_type: crimePath ? (JSON.parse(inc.crime_json || '{}').report_type || null) : null,
    department_phone: crimePath ? dept?.phone || null : null, department_report_url: crimePath ? dept?.report_url || null : null,
    steps, events,
    bidding: br ? { open: br.status === 'open', bids: bidCount } : null,
    contract: contract && {
      vendor_name: contract.vendor_name, amount_cents: contract.amount_cents, fee_cents: contract.fee_cents,
      vendor_net_cents: contract.vendor_net_cents, status: contract.status,
    },
  };
}
