import crypto from 'node:crypto';
import { config } from './config.js';

// Platform commission: 1% by default (PLATFORM_FEE_BPS=100), rounded to the nearest cent.
export const feeCents = (amountCents) => Math.round((amountCents * config.feeBps) / 10000);

// "mock" keeps a ledger and pretends money moved. Use it for demos and tests.
const mock = {
  name: 'mock',
  async fund(contract) { return { ref: `mock_pi_${contract.id}`, status: 'succeeded' }; },
  async payout(contract) { return { ref: `mock_tr_${contract.id}` }; },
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
  async payout(contract, vendor) {
    if (!vendor.stripe_account_id) {
      const e = new Error('Contractor has not finished payout onboarding'); e.status = 409; throw e;
    }
    const tr = await stripe('/transfers', {
      amount: String(contract.vendor_net_cents), currency: 'usd', destination: vendor.stripe_account_id,
      transfer_group: `contract_${contract.id}`, 'metadata[contract_id]': String(contract.id),
    }, `sat_ai_payout_${contract.id}`);
    return { ref: tr.id };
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
