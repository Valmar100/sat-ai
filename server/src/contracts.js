import { config } from './config.js';
import { addEvent, setStatus, now } from './events.js';
import { feeCents, provider } from './payments.js';
import { checkNewSubcontract, contractSplit } from './split.js';
import { sendMail } from './notify.js';
import { httpError, usd } from './errors.js';
import { formalAwardMessage, needsFormal, purchasingRule } from './purchasing.js';

// Contract lifecycle:  pending_funding -> funding -> funded -> work_submitted -> releasing -> paid_out
// Every transition is a conditional UPDATE, so double-clicks and retries can't double-charge or double-pay.

function loadContract(db, id) {
  const c = db.prepare(`SELECT c.*, i.jurisdiction_id, i.code incident_code FROM contracts c JOIN incidents i ON i.id=c.incident_id WHERE c.id=?`).get(id);
  if (!c) throw httpError(404, 'Contract not found');
  return c;
}
const assertAgency = (c, user) => {
  if (user.role !== 'agency' || user.jurisdiction_id !== c.jurisdiction_id) throw httpError(403, 'This contract belongs to another agency');
};

export async function acceptBid(ctx, { bidId, user, procurementRef }) {
  const { db } = ctx;
  const bid = db.prepare(`SELECT b.*, br.incident_id, br.status br_status FROM bids b JOIN bid_requests br ON br.id=b.bid_request_id WHERE b.id=?`).get(bidId);
  if (!bid) throw httpError(404, 'Bid not found');
  const inc = db.prepare('SELECT * FROM incidents WHERE id=?').get(bid.incident_id);
  if (user.role !== 'agency' || inc.jurisdiction_id !== user.jurisdiction_id) throw httpError(403, 'This report belongs to another agency');
  if (bid.br_status !== 'open' || bid.status !== 'submitted') throw httpError(409, 'This request is no longer open');
  const dept = db.prepare('SELECT * FROM departments WHERE id=?').get(inc.department_id);
  // Public-sector purchasing past a limit normally needs formal procurement. Require a reference so the
  // award is auditable. The limit is the place's own published rule where purchasing.js has one
  // (Philadelphia: $34,000 or more), otherwise the per-department placeholder from the seed data.
  const jur = db.prepare('SELECT name, state FROM jurisdictions WHERE id=?').get(inc.jurisdiction_id);
  const rule = purchasingRule(jur, dept);
  if (needsFormal(rule, bid.amount_cents) && !String(procurementRef || '').trim()) {
    throw httpError(409, formalAwardMessage(rule), 'formal_procurement_required');
  }
  const fee = feeCents(bid.amount_cents);
  const contractId = db.transaction(() => {
    db.prepare(`UPDATE bids SET status = CASE WHEN id=? THEN 'accepted' ELSE 'rejected' END WHERE bid_request_id=? AND status='submitted'`).run(bidId, bid.bid_request_id);
    db.prepare(`UPDATE bid_requests SET status='awarded', awarded_bid_id=? WHERE id=?`).run(bidId, bid.bid_request_id);
    const r = db.prepare(`INSERT INTO contracts(bid_id,incident_id,vendor_id,department_id,amount_cents,fee_cents,vendor_net_cents,status,procurement_ref,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,'pending_funding',?,?,?)`).run(bidId, inc.id, bid.vendor_id, dept.id, bid.amount_cents, fee, bid.amount_cents - fee, procurementRef || null, now(), now());
    setStatus(db, inc.id, 'awarded', 'awarded', `Contractor selected for ${usd(bid.amount_cents)}`);
    return r.lastInsertRowid;
  })();

  const vendors = db.prepare(`SELECT v.*, b.status bid_status FROM bids b JOIN vendors v ON v.id=b.vendor_id WHERE b.bid_request_id=?`).all(bid.bid_request_id);
  await Promise.all(vendors.map((v) => sendMail(db, {
    to: v.email, vendor: v, kind: 'bid_result',
    subject: v.bid_status === 'accepted' ? `Your bid was accepted (${inc.code})` : `Bid not selected (${inc.code})`,
    body: v.bid_status === 'accepted'
      ? `Your proposal of ${usd(bid.amount_cents)} was accepted. The agency will now fund the contract; you will be notified before work starts. Platform fee (${config.feeBps / 100}%): ${usd(fee)}, deducted from your payout.`
      : 'Another contractor was selected for this job. Thank you for bidding.',
  })));
  return { contractId, feeCents: fee };
}

export function finalizeFunding(ctx, contractId, ref) {
  const { db } = ctx;
  const c = loadContract(db, contractId);
  if (!['funding', 'funding_pending'].includes(c.status)) return false;
  db.transaction(() => {
    db.prepare(`UPDATE contracts SET status='funded', funding_ref=?, updated_at=? WHERE id=?`).run(ref, now(), contractId);
    db.prepare(`INSERT INTO ledger(contract_id,kind,amount_cents,ref,created_at) VALUES(?,?,?,?,?)`).run(contractId, 'funding', c.amount_cents, ref, now());
    setStatus(db, c.incident_id, 'funded', 'funded', 'Funds secured and held until the work is approved. The contractor can start');
  })();
  const vendor = db.prepare('SELECT * FROM vendors WHERE id=?').get(c.vendor_id);
  sendMail(db, { to: vendor.email, vendor, kind: 'bid_result', subject: `Contract funded: start work (${c.incident_code})`, body: `Funds for ${usd(c.amount_cents)} are secured. You can start now. Mark the job complete in your portal when finished.` });
  return true;
}

export async function fundContract(ctx, { contractId, user }) {
  const { db } = ctx;
  const c = loadContract(db, contractId);
  assertAgency(c, user);
  const claimed = db.prepare(`UPDATE contracts SET status='funding', updated_at=? WHERE id=? AND status='pending_funding'`).run(now(), contractId).changes;
  if (!claimed) throw httpError(409, 'Contract is not waiting for funding');
  try {
    const r = await provider().fund(c);
    if (r.status === 'succeeded') { finalizeFunding(ctx, contractId, r.ref); return { status: 'funded' }; }
    db.prepare(`UPDATE contracts SET status='funding_pending', funding_ref=?, updated_at=? WHERE id=?`).run(r.ref, now(), contractId);
    return { status: 'funding_pending', clientSecret: r.clientSecret };
  } catch (e) {
    db.prepare(`UPDATE contracts SET status='pending_funding', updated_at=? WHERE id=?`).run(now(), contractId);
    throw httpError(502, `Payment provider error: ${e.message}`);
  }
}

export async function submitWork(ctx, { contractId, user, note }) {
  const { db } = ctx;
  const c = loadContract(db, contractId);
  if (user.role !== 'vendor' || user.vendor_id !== c.vendor_id) throw httpError(403, 'This is not your contract');
  const ok = db.prepare(`UPDATE contracts SET status='work_submitted', work_note=?, updated_at=? WHERE id=? AND status='funded'`).run(String(note || '').slice(0, 1000), now(), contractId).changes;
  if (!ok) throw httpError(409, 'Work can only be submitted once the contract is funded');
  setStatus(db, c.incident_id, 'work_submitted', 'completed', 'Contractor reports the work is complete. Waiting for the agency to approve');
  const dept = db.prepare('SELECT * FROM departments WHERE id=?').get(c.department_id);
  await sendMail(db, { to: dept.email, kind: 'department', subject: `Work ready for approval (${c.incident_code})`, body: `The contractor marked this job complete. Approve to release payment: ${config.publicUrl}/#/agency` });
}

// ---------- Subcontractors ----------
// The prime contractor lists its subcontractors before it marks the work complete. SAT.ai pays each one
// directly at payout, out of the prime's share; they pay no fee. A subcontractor with an email that
// matches a SAT.ai contractor profile is linked to it, which is what lets Stripe pay it.
const SUB_EDITABLE = ['pending_funding', 'funding_pending', 'funded'];
const assertOwnContract = (c, user) => {
  if (user.role !== 'vendor' || user.vendor_id !== c.vendor_id) throw httpError(403, 'This is not your contract');
};
export const listSubcontracts = (db, contractId) =>
  db.prepare('SELECT id, name, email, vendor_id, amount_cents, payout_ref FROM subcontracts WHERE contract_id=? ORDER BY id').all(contractId);

export function addSubcontract(ctx, { contractId, user, name, email, amountCents }) {
  const { db } = ctx;
  const c = loadContract(db, contractId);
  assertOwnContract(c, user);
  const cleanName = String(name || '').trim().slice(0, 120);
  if (!cleanName) throw httpError(400, "Enter the subcontractor's name");
  const cleanEmail = String(email || '').trim().toLowerCase().slice(0, 200) || null;
  if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) throw httpError(400, 'Enter a valid email address, or leave it empty');
  const prime = db.prepare('SELECT email FROM vendors WHERE id=?').get(c.vendor_id);
  if (cleanEmail && prime.email && cleanEmail === prime.email.toLowerCase()) throw httpError(400, 'That is your own email. List only other companies as subcontractors');
  const amount = Math.round(Number(amountCents));
  // One transaction, so two quick adds can't both fit into the same remaining share.
  return db.transaction(() => {
    const fresh = db.prepare('SELECT status FROM contracts WHERE id=?').get(contractId);
    if (!SUB_EDITABLE.includes(fresh.status)) throw httpError(409, 'Subcontractors can only be changed before you mark the work complete');
    const subs = listSubcontracts(db, contractId);
    try { checkNewSubcontract({ amountCents: c.amount_cents, feeCents: c.fee_cents, subs, newAmountCents: amount }); } catch (e) { throw httpError(e.status || 400, e.message); }
    const linked = cleanEmail ? db.prepare('SELECT id FROM vendors WHERE lower(email)=? AND id<>?').get(cleanEmail, c.vendor_id) : null;
    const r = db.prepare('INSERT INTO subcontracts(contract_id,name,email,vendor_id,amount_cents,created_at) VALUES(?,?,?,?,?,?)')
      .run(contractId, cleanName, cleanEmail, linked?.id ?? null, amount, now());
    return { id: r.lastInsertRowid, linked: Boolean(linked), split: contractSplit(c.amount_cents, c.fee_cents, listSubcontracts(db, contractId)) };
  })();
}

export function removeSubcontract(ctx, { contractId, subId, user }) {
  const { db } = ctx;
  const c = loadContract(db, contractId);
  assertOwnContract(c, user);
  db.transaction(() => {
    if (!SUB_EDITABLE.includes(db.prepare('SELECT status FROM contracts WHERE id=?').get(contractId).status)) throw httpError(409, 'Subcontractors can only be changed before you mark the work complete');
    if (!db.prepare('DELETE FROM subcontracts WHERE id=? AND contract_id=?').run(subId, contractId).changes) throw httpError(404, 'Subcontractor not found');
  })();
}

export async function approveWork(ctx, { contractId, user }) {
  const { db } = ctx;
  const c = loadContract(db, contractId);
  assertAgency(c, user);
  const claimed = db.prepare(`UPDATE contracts SET status='releasing', updated_at=? WHERE id=? AND status='work_submitted'`).run(now(), contractId).changes;
  if (!claimed) throw httpError(409, 'Work has not been submitted, or payment was already released');
  const vendor = db.prepare('SELECT * FROM vendors WHERE id=?').get(c.vendor_id);
  // Subcontractors can't change once work is submitted, so this list is final.
  const subs = listSubcontracts(db, contractId).map((s) => ({ ...s, vendor: s.vendor_id ? db.prepare('SELECT * FROM vendors WHERE id=?').get(s.vendor_id) : null }));
  const split = contractSplit(c.amount_cents, c.fee_cents, subs);
  try {
    const r = await provider().payout(c, vendor, { primeCents: split.prime_keeps_cents, subs });
    db.transaction(() => {
      const ins = db.prepare('INSERT INTO ledger(contract_id,kind,amount_cents,ref,subcontract_id,created_at) VALUES(?,?,?,?,?,?)');
      ins.run(contractId, 'platform_fee', c.fee_cents, r.ref, null, now());
      if (split.prime_keeps_cents > 0) ins.run(contractId, 'vendor_payout', split.prime_keeps_cents, r.ref, null, now());
      for (const sub of subs) {
        const ref = r.subRefs?.[sub.id] ?? r.ref;
        ins.run(contractId, 'vendor_payout', sub.amount_cents, ref, sub.id, now());
        db.prepare('UPDATE subcontracts SET payout_ref=? WHERE id=?').run(ref, sub.id);
      }
      db.prepare(`UPDATE contracts SET status='paid_out', payout_ref=?, updated_at=? WHERE id=?`).run(r.ref, now(), contractId);
      db.prepare('UPDATE vendors SET completed_jobs=completed_jobs+1 WHERE id=?').run(c.vendor_id);
      setStatus(db, c.incident_id, 'paid', 'paid', `Work approved. Contractor paid ${usd(c.vendor_net_cents)} after the ${config.feeBps / 100}% platform fee of ${usd(c.fee_cents)}`
        + (subs.length ? `, including ${usd(split.sub_total_cents)} paid directly to ${subs.length} subcontractor${subs.length > 1 ? 's' : ''}` : ''));
    })();
    await sendMail(db, {
      to: vendor.email, vendor, kind: 'bid_result', subject: `Payment released (${c.incident_code})`,
      body: subs.length
        ? `You were paid ${usd(split.prime_keeps_cents)}: ${usd(c.amount_cents)} less the ${usd(c.fee_cents)} platform fee, less ${usd(split.sub_total_cents)} that SAT.ai paid directly to your subcontractors (${subs.map((s) => `${s.name} ${usd(s.amount_cents)}`).join(', ')}).`
        : `You were paid ${usd(c.vendor_net_cents)} (${usd(c.amount_cents)} less the ${usd(c.fee_cents)} platform fee).`,
    });
    await Promise.all(subs.filter((s) => s.email).map((s) => sendMail(db, {
      to: s.email, vendor: s.vendor, kind: 'bid_result', subject: `Subcontract payment released (${c.incident_code})`,
      body: `SAT.ai paid you ${usd(s.amount_cents)} for your subcontract work for ${vendor.name}. Subcontractors pay no platform fee.`,
    })));
    return { status: 'paid_out', payout_ref: r.ref };
  } catch (e) {
    db.prepare(`UPDATE contracts SET status='work_submitted', updated_at=? WHERE id=?`).run(now(), contractId);
    throw e.status ? e : httpError(502, `Payment provider error: ${e.message}`);
  }
}
