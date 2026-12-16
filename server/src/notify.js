import { config } from './config.js';
import { now } from './events.js';

let transport = null;
async function getTransport() {
  if (!config.smtpUrl) return null;
  if (!transport) {
    const nodemailer = (await import('nodemailer')).default;
    transport = nodemailer.createTransport(config.smtpUrl);
  }
  return transport;
}

const footerFor = (vendor) =>
  vendor?.unsub_token
    ? `\n\n--\nYou receive this because your business is listed for this trade. Stop these emails: ${config.publicUrl}/api/vendors/unsubscribe/${vendor.unsub_token}\n${config.postalAddress}`
    : '';

// Every message is recorded in `outbox` (audit trail) and sent via SMTP when configured.
// Vendor opportunity emails honor unsubscribes and a per-vendor daily cap.
const record = (db, { to, subject, body, kind, vendor, department, attachments, status }) =>
  db.prepare('INSERT INTO outbox(to_email,subject,body,kind,vendor_id,department_id,attachments,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(to, subject, body, kind, vendor?.id ?? null, department?.id ?? null, attachments?.length ? JSON.stringify(attachments.map((a) => a.filename)) : null, status, now());

// Agencies only get email once they confirm their address with SAT.ai (departments.verified=1).
// Mail for any other department is recorded as 'held_unverified' and never sent, so a guessed or
// placeholder address is never emailed. attachments: [{ filename, content: Buffer | path }]
// Police offices are emailed at a confirmed address (verified=1) or at an address they publish in an
// open dataset (public_email_source). Public addresses get a daily cap and a one-click opt-out link.
export function agencyMailPolicy(department) {
  if (!department) return 'send';
  if (department.opted_out) return 'held_opted_out';
  if (department.verified) return 'send';
  if (department.public_email_source) return 'send_public';
  return 'held_unverified';
}

export async function sendMail(db, { to, subject, body, kind, vendor = null, department = null, attachments = [] }) {
  if (!to) return 'skipped';
  const policy = agencyMailPolicy(department);
  if (policy.startsWith('held')) {
    record(db, { to, subject, body, kind, vendor, department, attachments, status: policy });
    return policy;
  }
  if (policy === 'send_public') {
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const sent = db.prepare(`SELECT COUNT(*) c FROM outbox WHERE department_id=? AND status IN('sent','logged') AND created_at>?`).get(department.id, since).c;
    if (sent >= config.publicAgencyDailyCap) {
      record(db, { to, subject, body, kind, vendor, department, attachments, status: 'throttled' });
      return 'throttled';
    }
    body += `\n\n--\nSAT.ai sent this to the address listed for your office on ${department.public_email_source} (${department.public_email_url}). Your office has not confirmed this address with SAT.ai. To stop these emails or tell us a better address, open: ${config.publicUrl}/api/agencies/optout/${department.optout_token}\n${config.postalAddress}`;
  }
  if (vendor) {
    if (vendor.unsubscribed) return 'skipped_unsubscribed';
    if (kind === 'opportunity') {
      const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
      const sent = db.prepare(`SELECT COUNT(*) c FROM outbox WHERE vendor_id=? AND kind='opportunity' AND status IN('sent','logged') AND created_at>?`).get(vendor.id, since).c;
      if (sent >= config.maxVendorEmailsPerDay) {
        record(db, { to, subject, body, kind, vendor, status: 'throttled' });
        return 'throttled';
      }
    }
  }
  const text = body + footerFor(vendor);
  let status = 'logged';
  try {
    const t = await getTransport();
    if (t) { await t.sendMail({ from: config.mailFrom, to, subject, text, attachments: attachments.map((a) => (Buffer.isBuffer(a.content) ? { filename: a.filename, content: a.content } : { filename: a.filename, path: a.content })) }); status = 'sent'; }
  } catch (e) {
    status = 'failed';
    console.error('[mail]', e.message);
  }
  record(db, { to, subject, body: text, kind, vendor, department, attachments, status });
  return status;
}
