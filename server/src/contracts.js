import { config } from './config.js';
import { addEvent, setStatus, now } from './events.js';
import { feeCents, provider } from './payments.js';
import { checkNewSubcontract, contractSplit } from './split.js';
import { sendMail } from './notify.js';
import { httpError, usd } from './errors.js';
import { formalAwardMessage, needsFormal, purchasingRule } from './purchasing.js';

// Contract lifecycle (the agency pays the contractor directly; SAT.ai never holds its money):
//   awarded -> work_submitted -> approved -> city_paid -> fee_billed -> fee_paid
// The agency approves the work, then records that it paid the prime contractor. SAT.ai then bills the
// prime its commission (1%) on the whole contract, and records it in the ledger once it is paid.
// Every transition is a conditional UPDATE, so double-clicks and retries can't bill or count twice.
// Contracts started under the earlier flow (pending_funding, funded) can still be completed.
const CAN_SUBMIT = ['awarded', 'pending_funding', 'funding_pending', 'funded'];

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
      VALUES(?,?,?,?,?,?,?,'awarded',?,?,?)`).run(bidId, inc.id, bid.vendor_id, dept.id, bid.amount_cents, fee, bid.amount_cents - fee, procurementRef || null, now(), now());
    setStatus(db, inc.id, 'awarded', 'awarded', `Contractor selected for ${usd(bid.amount_cents)}`);
    return r.lastInsertRowid;
  })();

  const vendors = db.prepare(`SELECT v.*, b.status bid_status FROM bids b JOIN vendors v ON v.id=b.vendor_id WHERE b.bid_request_id=?`).all(bid.bid_request_id);
  await Promise.all(vendors.map((v) => sendMail(db, {
    to: v.email, vendor: v, kind: 'bid_result',
    subject: v.bid_status === 'accepted' ? `Your bid was accepted (${inc.code})` : `Bid not selected (${inc.code})`,
    body: v.bid_status === 'accepted'
      ? `Your proposal of ${usd(bid.amount_cents)} was accepted. Do the work as agreed with ${dept.name}, then mark it complete in your portal. ${dept.name} pays you the full ${usd(bid.amount_cents)} directly once it approves the work. After that, SAT.ai bills you its ${config.feeBps / 100}% platform fee of ${usd(fee)}. If you use subcontractors, you pay them; they pay no fee.`
      : 'Another contractor was selected for this job. Thank you for bidding.',
  })));
  return { contractId, feeCents: fee };
}

export async function submitWork(ctx, { contractId, user, note }) {
  const { db } = ctx;
  const c = loadContract(db, contractId);
  if (user.role !== 'vendor' || user.vendor_id !== c.vendor_id) throw httpError(403, 'This is not your contract');
  const ok = db.prepare(`UPDATE contracts SET status='work_submitted', work_note=?, updated_at=? WHERE id=? AND status IN (${CAN_SUBMIT.map(() => '?').join(',')})`)
    .run(String(note || '').slice(0, 1000), now(), contractId, ...CAN_SUBMIT).changes;
  if (!ok) throw httpError(409, 'This contract is not waiting for the work');
  setStatus(db, c.incident_id, 'work_submitted', 'completed', 'Contractor reports the work is complete. Waiting for the agency to approve');
  const dept = db.prepare('SELECT * FROM departments WHERE id=?').get(c.department_id);
  await sendMail(db, { to: dept.email, kind: 'department', subject: `Work ready for approval (${c.incident_code})`, body: `The contractor marked this job complete. Review and approve it: ${config.publicUrl}/#/agency` });
}

// ---------- Subcontractors ----------
// The prime contractor lists its subcontractors before it marks the work complete, so the agency and
// the record show who did the work. The prime pays them itself, out of what the agency pays it; they
// pay no fee, and the prime's 1% is on the whole contract.
const SUB_EDITABLE = CAN_SUBMIT;
const assertOwnContract = (c, user) => {
  if (user.role !== 'vendor' || user.vendor_id !== c.vendor_id) throw httpError(403, 'This is not your contract');
};
export const listSubcontracts = (db, contractId) =>
  db.prepare('SELECT id, name, amount_cents FROM subcontracts WHERE contract_id=? ORDER BY id').all(contractId);

export function addSubcontract(ctx, { contractId, user, name, amountCents }) {
  const { db } = ctx;
  const c = loadContract(db, contractId);
  assertOwnContract(c, user);
  const cleanName = String(name || '').trim().slice(0, 120);
  if (!cleanName) throw httpError(400, "Enter the subcontractor's name");
  const amount = Math.round(Number(amountCents));
  // One transaction, so two quick adds can't both fit into the same remaining share.
  return db.transaction(() => {
    const fresh = db.prepare('SELECT status FROM contracts WHERE id=?').get(contractId);
    if (!SUB_EDITABLE.includes(fresh.status)) throw httpError(409, 'Subcontractors can only be changed before you mark the work complete');
    const subs = listSubcontracts(db, contractId);
    try { checkNewSubcontract({ amountCents: c.amount_cents, feeCents: c.fee_cents, subs, newAmountCents: amount }); } catch (e) { throw httpError(e.status || 400, e.message); }
    const r = db.prepare('INSERT INTO subcontracts(contract_id,name,amount_cents,created_at) VALUES(?,?,?,?)').run(contractId, cleanName, amount, now());
    return { id: r.lastInsertRowid, split: contractSplit(c.amount_cents, c.fee_cents, listSubcontracts(db, contractId)) };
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

// ---------- Agency: approve, then record its own payment ----------
export async function approveWork(ctx, { contractId, user }) {
  const { db } = ctx;
  const c = loadContract(db, contractId);
  assertAgency(c, user);
  const ok = db.prepare(`UPDATE contracts SET status='approved', updated_at=? WHERE id=? AND status='work_submitted'`).run(now(), contractId).changes;
  if (!ok) throw httpError(409, 'Work has not been submitted, or it was already approved');
  setStatus(db, c.incident_id, 'approved', 'approved', 'Work approved by the agency. The agency pays the contractor directly');
  const vendor = db.prepare('SELECT * FROM vendors WHERE id=?').get(c.vendor_id);
  await sendMail(db, { to: vendor.email, vendor, kind: 'bid_result', subject: `Work approved (${c.incident_code})`, body: `Your work was approved. The agency pays you ${usd(c.amount_cents)} directly, through its usual payment process.` });
  return { status: 'approved' };
}

// The agency records that it paid the prime contractor (a check, ACH or voucher number). SAT.ai moves
// no money here; it then bills the prime its fee. If billing fails, the payment stays recorded and the
// fee can be billed again from the platform ledger.
export async function recordCityPayment(ctx, { contractId, user, paymentRef }) {
  const { db } = ctx;
  const c = loadContract(db, contractId);
  assertAgency(c, user);
  const ref = String(paymentRef || '').trim().slice(0, 100);
  if (!ref) throw httpError(400, 'Enter the payment reference, such as the check or ACH number');
  const ok = db.prepare(`UPDATE contracts SET status='city_paid', city_paid_ref=?, city_paid_at=?, updated_at=? WHERE id=? AND status='approved'`).run(ref, now(), now(), contractId).changes;
  if (!ok) throw httpError(409, 'Approve the work first, or this payment was already recorded');
  db.transaction(() => {
    db.prepare('UPDATE vendors SET completed_jobs=completed_jobs+1 WHERE id=?').run(c.vendor_id);
    setStatus(db, c.incident_id, 'paid', 'paid', `The agency paid the contractor ${usd(c.amount_cents)} directly. Repair complete`);
  })();
  return billFee(ctx, contractId);
}

// ---------- SAT.ai's fee ----------
export async function billFee(ctx, contractId) {
  const { db } = ctx;
  const claimed = db.prepare(`UPDATE contracts SET status='fee_billing', updated_at=? WHERE id=? AND status='city_paid'`).run(now(), contractId).changes;
  if (!claimed) throw httpError(409, 'This fee was already billed');
  const c = loadContract(db, contractId);
  const vendor = db.prepare('SELECT * FROM vendors WHERE id=?').get(c.vendor_id);
  try {
    const r = await provider().billFee(c, vendor);
    db.transaction(() => {
      db.prepare(`UPDATE contracts SET status='fee_billed', fee_invoice_ref=?, fee_invoice_url=?, fee_billed_at=?, updated_at=? WHERE id=?`).run(r.ref, r.url, now(), now(), contractId);
      if (r.customer && r.customer !== vendor.stripe_customer_id) db.prepare('UPDATE vendors SET stripe_customer_id=? WHERE id=?').run(r.customer, vendor.id);
    })();
    await sendMail(db, {
      to: vendor.email, vendor, kind: 'bid_result', subject: `SAT.ai platform fee for ${c.incident_code}`,
      body: `The agency recorded paying you ${usd(c.amount_cents)} for ${c.incident_code}. SAT.ai's ${config.feeBps / 100}% platform fee on that contract is ${usd(c.fee_cents)}.${r.url ? ` Pay it here: ${r.url}` : ' Pay it from My contracts in your portal.'}`,
    });
    return { status: 'fee_billed', fee_cents: c.fee_cents, invoice_url: r.url };
  } catch (e) {
    db.prepare(`UPDATE contracts SET status='city_paid', updated_at=? WHERE id=?`).run(now(), contractId);
    return { status: 'city_paid', billing_error: e.message };
  }
}

// Marks the fee paid and puts it in the ledger. Called by the contractor's test-mode payment or by the
// Stripe invoice.paid webhook; safe to call twice.
export function markFeePaid(ctx, contractId, ref) {
  const { db } = ctx;
  return db.transaction(() => {
    const ok = db.prepare(`UPDATE contracts SET status='fee_paid', fee_paid_at=?, fee_paid_ref=?, updated_at=? WHERE id=? AND status='fee_billed'`).run(now(), ref, now(), contractId).changes;
    if (!ok) return false;
    const c = db.prepare('SELECT fee_cents, incident_id FROM contracts WHERE id=?').get(contractId);
    db.prepare('INSERT INTO ledger(contract_id,kind,amount_cents,ref,created_at) VALUES(?,?,?,?,?)').run(contractId, 'platform_fee', c.fee_cents, ref, now());
    addEvent(db, c.incident_id, 'fee_paid', 'Contract closed');
    return true;
  })();
}

export async function payFee(ctx, { contractId, user }) {
  const { db } = ctx;
  const c = loadContract(db, contractId);
  assertOwnContract(c, user);
  if (c.status !== 'fee_billed') throw httpError(409, 'There is no fee to pay on this contract right now');
  const r = await provider().payFee(c);
  markFeePaid(ctx, contractId, r.ref);
  return { status: 'fee_paid' };
}
