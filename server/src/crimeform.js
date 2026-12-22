import { CRIME_CATEGORIES } from './ai.js';

// Validates the "Report a crime" form. Pure, so the in-browser preview uses it too.
// Returns { error: { status, message, code } } or { value: { crime, contact, email } }.
// crime.report_type is 'formal' (named, signed, police may follow up) or 'anonymous' (a tip).
export function validateCrimeForm(b, nowMs = Date.now()) {
  const fail = (status, message, code) => ({ error: { status, message, code } });
  if (b.happening_now !== 'no') return fail(422, 'If it is happening now or anyone is hurt or in danger, call 911. This site cannot send help.', 'call_911');
  if (!CRIME_CATEGORIES.includes(b.crime_type)) return fail(400, 'Choose what kind of crime this was');
  const occurred = Date.parse(b.occurred_at || '');
  if (!Number.isFinite(occurred)) return fail(400, 'Enter when it happened');
  if (occurred > nowMs + 10 * 60 * 1000) return fail(400, 'The time it happened cannot be in the future');
  const who = validateReporter(b);
  if (who.error) return who;
  const { reportType, contact, email, relationship, signature } = who.value;
  const clip = (v, n) => String(v || '').trim().slice(0, n) || null;
  return {
    value: {
      crime: { type: b.crime_type, report_type: reportType, relationship, signature, occurred_at: new Date(occurred).toISOString(), property: clip(b.property, 300), value: clip(b.value, 40), suspect: clip(b.suspect, 600), attested_at: new Date(nowMs).toISOString() },
      contact, email,
    },
  };
}

// Who is sending: a formal (named, signed) report police can follow up on, or an anonymous tip, plus the
// statement that it is true. Shared by Report a crime and Drivers report.
export function validateReporter(b) {
  const fail = (status, message, code) => ({ error: { status, message, code } });
  const clip = (v, n) => String(v || '').trim().slice(0, n) || null;
  const reportType = b.report_type || (b.contact === 'yes' ? 'formal' : b.contact === 'no' ? 'anonymous' : '');
  if (!['formal', 'anonymous'].includes(reportType)) return fail(400, 'Choose a formal report or an anonymous tip');
  let contact = null; let email = null; let relationship = null; let signature = null;
  if (reportType === 'formal') {
    const name = clip(b.name, 120); const phone = clip(b.phone, 40); email = clip(b.email, 200);
    if (!name) return fail(400, 'Add your full name for a formal report, or send an anonymous tip instead');
    if (!phone && !email) return fail(400, 'Add a phone number or email so police can reach you');
    if (email && !/^\S+@\S+\.\S+$/.test(email)) return fail(400, 'Check the email address');
    relationship = ['victim', 'witness', 'other'].includes(b.relationship) ? b.relationship : null;
    if (!relationship) return fail(400, 'Say whether you are the victim, a witness, or reporting for someone else');
    signature = clip(b.signature, 120);
    const same = (x) => String(x || '').toLowerCase().replace(/\s+/g, ' ').trim();
    if (!signature || same(signature) !== same(name)) return fail(400, 'Sign by typing your full name exactly as above');
    contact = { name, phone, email };
  } else {
    // Nothing that identifies the reporter is kept with the report or sent to police. The optional
    // email is only for the reporter's own copy and is never put in the evidence file.
    email = clip(b.confirm_email, 200);
    if (email && !/^\S+@\S+\.\S+$/.test(email)) return fail(400, 'Check the email address');
  }
  if (b.attest !== 'yes') return fail(400, 'Confirm that the information is true before sending');
  return { value: { reportType, contact, email, relationship, signature } };
}
