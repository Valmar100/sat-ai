import crypto from 'node:crypto';
import { config } from './config.js';

// Money model: the agency pays the prime contractor directly, through its own accounts payable, and
// SAT.ai never holds the agency's money. Once the agency records that payment, SAT.ai bills the prime
// contractor its commission. Subcontractors are paid by the prime and pay nothing.

// Platform commission: 1% by default (PLATFORM_FEE_BPS=100), rounded to the nearest cent.
export const feeCents = (amountCents) => Math.round((amountCents * config.feeBps) / 10000);

// "mock" bills and collects nothing real. The contractor portal offers a test-mode "Pay fee" button.
const mock = {
  name: 'mock',
  async billFee(contract) { return { ref: `mock_inv_${contract.id}`, url: null }; },
  async payFee(contract) { return { ref: `mock_feepay_${contract.id}` }; },
};

// Reference adapter for Stripe Invoicing: one invoice per contract, sent to the prime contractor by
// Stripe and paid on Stripe's hosted page; the invoice.paid webhook (app.js) marks the fee paid.
// NOT exercised by the test suite and not run against live Stripe: check every parameter against
// Stripe's current API docs and run it in test mode before using it.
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
  // Returns { ref: invoice id, url: hosted invoice page, customer } and leaves the invoice open.
  async billFee(contract, vendor) {
    const id = contract.id;
    const customer = vendor.stripe_customer_id || (await stripe('/customers', {
      name: vendor.name, ...(vendor.email ? { email: vendor.email } : {}), 'metadata[vendor_id]': String(vendor.id),
    }, `sat_ai_customer_${vendor.id}`)).id;
    const description = `SAT.ai platform fee (${config.feeBps / 100}%) on contract ${contract.incident_code}`;
    const inv = await stripe('/invoices', {
      customer, collection_method: 'send_invoice', days_until_due: '30', auto_advance: 'false',
      description, 'metadata[contract_id]': String(id),
    }, `sat_ai_fee_invoice_${id}`);
    await stripe('/invoiceitems', { customer, invoice: inv.id, amount: String(contract.fee_cents), currency: 'usd', description }, `sat_ai_fee_item_${id}`);
    const done = await stripe(`/invoices/${inv.id}/finalize`, {}, `sat_ai_fee_finalize_${id}`);
    await stripe(`/invoices/${inv.id}/send`, {}, `sat_ai_fee_send_${id}`);
    return { ref: inv.id, url: done.hosted_invoice_url || null, customer };
  },
  // With Stripe the contractor pays on the invoice page, never through SAT.ai's own screens.
  async payFee() { const e = new Error('Pay the fee from the invoice Stripe emailed you'); e.status = 409; throw e; },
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
