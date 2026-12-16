import { config } from './config.js';
import { addEvent, setStatus, now } from './events.js';
import { feeCents, provider } from './payments.js';
import { sendMail } from './notify.js';
import { httpError, usd } from './errors.js';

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
  // Public-sector purchasing above a threshold normally needs formal procurement. Require a reference
  // so the award is auditable. Thresholds are per-department and are placeholders in the seed data.
  if (bid.amount_cents > dept.procurement_threshold_cents && !String(procurementRef || '').trim()) {
    throw httpError(409, `This bid is above ${dept.name}'s ${usd(dept.procurement_threshold_cents)} purchasing threshold. Enter the formal procurement or purchase-order reference to continue.`, 'formal_procurement_required');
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

export async function approveWork(ctx, { contractId, user }) {
  const { db } = ctx;
  const c = loadContract(db, contractId);
  assertAgency(c, user);
  const claimed = db.prepare(`UPDATE contracts SET status='releasing', updated_at=? WHERE id=? AND status='work_submitted'`).run(now(), contractId).changes;
  if (!claimed) throw httpError(409, 'Work has not been submitted, or payment was already released');
  const vendor = db.prepare('SELECT * FROM vendors WHERE id=?').get(c.vendor_id);
  try {
    const r = await provider().payout(c, vendor);
    db.transaction(() => {
      const ins = db.prepare('INSERT INTO ledger(contract_id,kind,amount_cents,ref,created_at) VALUES(?,?,?,?,?)');
      ins.run(contractId, 'platform_fee', c.fee_cents, r.ref, now());
      ins.run(contractId, 'vendor_payout', c.vendor_net_cents, r.ref, now());
      db.prepare(`UPDATE contracts SET status='paid_out', payout_ref=?, updated_at=? WHERE id=?`).run(r.ref, now(), contractId);
      db.prepare('UPDATE vendors SET completed_jobs=completed_jobs+1 WHERE id=?').run(c.vendor_id);
      setStatus(db, c.incident_id, 'paid', 'paid', `Work approved. Contractor paid ${usd(c.vendor_net_cents)} after the ${config.feeBps / 100}% platform fee of ${usd(c.fee_cents)}`);
    })();
    await sendMail(db, { to: vendor.email, vendor, kind: 'bid_result', subject: `Payment released (${c.incident_code})`, body: `You were paid ${usd(c.vendor_net_cents)} (${usd(c.amount_cents)} less the ${usd(c.fee_cents)} platform fee).` });
    return { status: 'paid_out', payout_ref: r.ref };
  } catch (e) {
    db.prepare(`UPDATE contracts SET status='work_submitted', updated_at=? WHERE id=?`).run(now(), contractId);
    throw e.status ? e : httpError(502, `Payment provider error: ${e.message}`);
  }
}
