import crypto from 'node:crypto';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { config } from './config.js';
import { CATEGORIES } from './ai.js';
import { placeLabel } from './routing.js';
import { REPORTER_PLACES, ROAD_TYPES } from './drivingform.js';

// The evidence file: a resident's crime report or Drivers report with their photos, packaged for police.
// It is NOT an official police report and does not create a case number.

export const PACKET_DISCLAIMER = 'Resident-submitted information sent through SAT.ai. This is not an official police report and does not create a case number. SAT.ai is not a law enforcement agency and has not verified these claims.';

export const packetToken = (code) => crypto.createHmac('sha256', config.jwtSecret).update(`packet:${code}`).digest('base64url').slice(0, 24);
export const checkPacketToken = (code, t) => {
  const good = packetToken(code);
  return typeof t === 'string' && t.length === good.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(good));
};

export function buildPacket(db, incidentId) {
  const inc = db.prepare(`SELECT i.*, d.name department, d.phone dept_phone, j.name jname, j.state jstate, j.kind jkind FROM incidents i
    LEFT JOIN departments d ON d.id=i.department_id LEFT JOIN jurisdictions j ON j.id=i.jurisdiction_id WHERE i.id=?`).get(incidentId);
  const crime = inc.crime_json ? JSON.parse(inc.crime_json) : {};
  const contact = inc.contact_json ? JSON.parse(inc.contact_json) : null;
  const place = inc.jname ? placeLabel({ name: inc.jname, state: inc.jstate, kind: inc.jkind }) : null;
  const anonymous = crime.report_type === 'anonymous' || (!crime.report_type && !contact);
  const driving = inc.kind === 'driving' || crime.form === 'driving';
  return {
    code: inc.code, submitted_at: inc.created_at, type: CATEGORIES[inc.category]?.label || CATEGORIES[crime.type]?.label || (driving ? 'Drivers report' : 'Crime report'),
    driving, title: driving ? 'Drivers report' : 'Resident crime report',
    road: driving ? {
      type: ROAD_TYPES[crime.road_type] || null, name: crime.road || null, direction: crime.direction || null,
      vehicle: crime.vehicle || null, plate: crime.plate ? `${crime.plate}${crime.plate_state ? ` (${crime.plate_state})` : ''}` : null,
      transit: Boolean(crime.transit_vehicle), reporter_place: REPORTER_PLACES[crime.reporter_place] || null,
    } : null,
    report_type: anonymous ? 'anonymous' : 'formal', report_label: anonymous ? 'Anonymous tip' : 'Formal resident report (named and signed)',
    relationship: crime.relationship || null, signature: crime.signature || null,
    occurred_at: crime.occurred_at || null, attested_at: crime.attested_at || null,
    place,
    address: inc.address, lat: inc.lat, lng: inc.lng, precision: inc.location_precision,
    description: inc.description, property: crime.property || null, value: crime.value || null, suspect: crime.suspect || null,
    contact: anonymous ? null : contact, anonymous, department: inc.department && place ? `${inc.department}, ${place}` : inc.department, department_phone: inc.dept_phone || null,
    media: db.prepare('SELECT kind, filename, mime, bytes, sha256, metadata FROM media WHERE incident_id=? ORDER BY id').all(inc.id)
      .map((m) => ({ kind: m.kind, mime: m.mime, bytes: m.bytes, sha256: m.sha256, metadata: m.metadata || 'kept', url: `${config.publicUrl}/uploads/${m.filename}`, filename: m.filename })),
    disclaimer: PACKET_DISCLAIMER,
  };
}

const RELATIONSHIP = { victim: 'the victim', witness: 'a witness', other: 'reporting for someone else' };
export const reporterLine = (p) => (p.anonymous
  ? 'Anonymous tip. The reporter gave no name or contact details, so police cannot follow up with them.'
  : `${[p.contact.name, p.contact.phone, p.contact.email].filter(Boolean).join(', ')}. ${p.relationship ? `Reporter is ${RELATIONSHIP[p.relationship]}. ` : ''}Agrees to be contacted. Signed: ${p.signature || p.contact.name}`);
export const metadataNote = (m) => ({ removed: 'location, time and camera data removed for anonymity', not_removed: 'hidden data could not be removed from this format', kept: 'original file, including any location, time and camera data' }[m.metadata] || '');

// Lines about the road and the vehicle, for a Drivers report.
export function roadLines(p) {
  if (!p.road) return [];
  const r = p.road;
  return [
    ['Road', [r.name, r.type, r.direction].filter(Boolean).join(', ') || 'Not given'],
    ['Vehicle', [r.vehicle, r.transit ? 'public transit vehicle' : null].filter(Boolean).join(', ') || 'Not given'],
    ['License plate', r.plate || 'Not given'],
    ['Where the reporter was', r.reporter_place || 'Not given'],
  ];
}

const when = (iso) => (iso ? new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }) + ' UTC' : 'Not given');
// The PDF uses built-in fonts, which cover Latin-1 only.
const latin = (s) => String(s ?? '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/[^\n\x20-\x7E\xA0-\xFF]/g, '?');

export function packetText(p) {
  const lines = [
    `SAT.ai evidence file ${p.code}: ${p.driving ? 'Drivers report, ' : ''}${p.report_label}`, p.disclaimer, '',
    `Type: ${p.type}`, `When it happened: ${when(p.occurred_at)}`, `Submitted: ${when(p.submitted_at)}`,
    ...roadLines(p).map(([k, v]) => `${k}: ${v}`),
    `Where: ${[p.address, p.place].filter(Boolean).join(', ') || 'Not given'}${p.precision === 'gps' ? ` (GPS ${p.lat.toFixed(5)}, ${p.lng.toFixed(5)})` : ' (city-level location only)'}`,
    '', 'What happened:', p.description,
  ];
  if (p.property || p.value) lines.push('', `Property taken or damaged: ${p.property || 'Not given'}${p.value ? ` (estimated value ${p.value})` : ''}`);
  if (p.suspect) lines.push('', `People or vehicles involved: ${p.suspect}`);
  lines.push('', `Reporter: ${reporterLine(p)}`);
  lines.push(`Reporter confirmed the information is true to the best of their knowledge on ${when(p.attested_at)}.`);
  if (p.media.length) {
    lines.push('', 'Photos and videos (SHA-256 shows the file has not changed since upload):');
    p.media.forEach((m, i) => lines.push(`${i + 1}. ${m.kind} ${(m.bytes / 1024).toFixed(0)} KB, ${metadataNote(m)}. ${m.url}  sha256 ${m.sha256 || 'n/a'}`));
  }
  return lines.join('\n');
}

export function renderPacketPdf(p) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'LETTER', margin: 54, info: { Title: `SAT.ai evidence file ${p.code}`, Author: 'SAT.ai' } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject);
    const W = doc.page.width - 108;
    doc.font('Helvetica-Bold').fontSize(18).text(`Evidence file ${p.code}`);
    doc.font('Helvetica').fontSize(12).text(p.driving ? `Drivers report. ${p.report_label}` : p.report_label);
    doc.moveDown(0.3).font('Helvetica').fontSize(9).fillColor('#a00').text(latin(p.disclaimer), { width: W }).fillColor('#000');
    const row = (k, v) => { doc.moveDown(0.5).font('Helvetica-Bold').fontSize(10).text(k); doc.font('Helvetica').fontSize(11).text(latin(v), { width: W }); };
    row('Type', p.type);
    row('When it happened', when(p.occurred_at));
    row('Where', `${[p.address, p.place].filter(Boolean).join(', ') || 'Not given'}${p.precision === 'gps' ? `  (GPS ${p.lat.toFixed(5)}, ${p.lng.toFixed(5)})` : '  (city-level location only)'}`);
    for (const [k, v] of roadLines(p)) row(k, v);
    row('What happened', p.description);
    if (p.property || p.value) row('Property taken or damaged', `${p.property || 'Not given'}${p.value ? `  (estimated value ${p.value})` : ''}`);
    if (p.suspect) row('People or vehicles involved', p.suspect);
    row('Reporter', reporterLine(p));
    row('Confirmation', `The reporter confirmed this is true to the best of their knowledge (${when(p.attested_at)}). Submitted ${when(p.submitted_at)}. Routed to ${p.department || 'police'}.`);

    const images = p.media.filter((m) => ['image/jpeg', 'image/png'].includes(m.mime));
    if (images.length) {
      doc.addPage().font('Helvetica-Bold').fontSize(14).text('Photos');
      let x = 54; let y = doc.y + 10; const w = (W - 18) / 2; const h = w * 0.75;
      images.forEach((m, i) => {
        if (y + h + 30 > doc.page.height - 54) { doc.addPage(); y = 54; }
        try { doc.image(path.join(config.uploadDir, m.filename), x, y, { fit: [w, h], align: 'center', valign: 'center' }); } catch { doc.rect(x, y, w, h).stroke(); }
        doc.font('Helvetica').fontSize(8).text(`Photo ${i + 1}  sha256 ${(m.sha256 || '').slice(0, 16)}...`, x, y + h + 4, { width: w });
        if (i % 2 === 0) x += w + 18; else { x = 54; y += h + 28; }
      });
    }
    const others = p.media.filter((m) => !images.includes(m));
    doc.addPage().font('Helvetica-Bold').fontSize(14).text('All attached files');
    doc.font('Helvetica').fontSize(9).moveDown(0.3).text('SHA-256 fingerprints show a file has not changed since it was uploaded. Videos and other files are linked, not embedded.', { width: W });
    if (!p.media.length) doc.moveDown().fontSize(10).text('No photos or videos were attached.');
    p.media.forEach((m, i) => {
      doc.moveDown(0.6).font('Helvetica-Bold').fontSize(10).text(`${i + 1}. ${m.kind} (${m.mime}, ${(m.bytes / 1024).toFixed(0)} KB)${others.includes(m) ? '' : ', shown on the photos page'}`);
      doc.font('Helvetica').fontSize(9).text(metadataNote(m), { width: W });
      doc.font('Helvetica').fontSize(9).text(m.url, { link: m.url, underline: true, width: W }).text(`sha256 ${m.sha256 || 'n/a'}`, { width: W });
    });
    doc.end();
  });
}
