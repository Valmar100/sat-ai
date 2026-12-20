import crypto from 'node:crypto';
import { config } from './config.js';

// Platform commission: 1% by default (PLATFORM_FEE_BPS=100), rounded to the nearest cent.
export const feeCents = (amountCents) => Math.round((amountCents * config.feeBps) / 10000);

// "mock" keeps a ledger and pretends money moved. Use it for demos and tests.
const mock = {
  name: 'mock',
  async fund(contract) { return { ref: `mock_pi_${contract.id}`, status: 'succeeded' }; },
  async payout(contract, vendor, { subs = [] } = {}) {
    return { ref: `mock_tr_${contract.id}`, subRefs: Object.fromEntries(subs.map((s) => [s.id, `mock_tr_${contract.id}_sub_${s.id}`])) };
  },
};

// Reference adapter for Stripe "separate charges and transfers". NOT exercised by the test suite and
// not run against live Stripe: verify every parameter against Stripe's current docs, run it in test
// mode, and have counsel confirm your money-movement model (see README) before using real funds.
async function stripe(pathname, params, idempotencyKey) {
  const res = await fetch(`https://api.stripe.com/v1${pathname}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.stripeKey}`, 'Content-Type': 'application/x-www-form-urlencoded', 'Idempotency-Key': idempotencyKey },
    body: new URLSearchParams(params),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error?.message || `Stripe ${res.status}`);
  return json;
}

const stripeProvider = {
  name: 'stripe',
  async fund(contract) {
    const pi = await stripe('/payment_intents', {
      amount: String(contract.amount_cents), currency: 'usd', 'automatic_payment_methods[enabled]': 'true',
      transfer_group: `contract_${contract.id}`, 'metadata[contract_id]': String(contract.id),
    }, `sat_ai_fund_${contract.id}`);
    // The agency confirms payment client-side with this secret; the webhook below finalizes funding.
    return { ref: pi.id, status: 'requires_payment', clientSecret: pi.client_secret };
  },
  // primeCents is the prime's share after the fee and its subcontractors; each sub gets its own transfer.
  // Every account is checked before any money moves, and each transfer has its own idempotency key,
  // so a retry after a failure part-way through never pays anyone twice.
  async payout(contract, vendor, { primeCents = contract.vendor_net_cents, subs = [] } = {}) {
    const stop = (m) => { const e = new Error(m); e.status = 409; throw e; };
    if (primeCents > 0 && !vendor.stripe_account_id) stop('Contractor has not finished payout onboarding');
    const unpaid = subs.filter((s) => !s.vendor?.stripe_account_id);
    if (unpaid.length) stop(`Subcontractor${unpaid.length > 1 ? 's' : ''} ${unpaid.map((s) => s.name).join(', ')} must have a SAT.ai contractor profile with finished payout onboarding before payment can be released`);
    const common = { currency: 'usd', transfer_group: `contract_${contract.id}`, 'metadata[contract_id]': String(contract.id) };
    let ref = null;
    if (primeCents > 0) {
      ref = (await stripe('/transfers', { ...common, amount: String(primeCents), destination: vendor.stripe_account_id }, `sat_ai_payout_${contract.id}`)).id;
    }
    const subRefs = {};
    for (const s of subs) {
      subRefs[s.id] = (await stripe('/transfers', { ...common, amount: String(s.amount_cents), destination: s.vendor.stripe_account_id, 'metadata[subcontract_id]': String(s.id) }, `sat_ai_payout_${contract.id}_sub_${s.id}`)).id;
    }
    return { ref: ref || Object.values(subRefs)[0], subRefs };
  },
};

export const provider = () => (config.paymentProvider === 'stripe' ? stripeProvider : mock);

// Verifies a Stripe webhook signature header ("t=...,v1=...") against the raw request body.
export function verifyStripeSignature(rawBody, header, secret, toleranceSec = 300) {
  const parts = Object.fromEntries(String(header || '').split(',').map((p) => p.split('=')));
  if (!parts.t || !parts.v1) return false;
  if (Math.abs(Date.now() / 1000 - Number(parts.t)) > toleranceSec) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${parts.t}.${rawBody}`).digest('hex');
  return expected.length === parts.v1.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(parts.v1));
}
