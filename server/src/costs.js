// What Stripe is likely to charge SAT.ai to collect its fee on one contract, and what is left of it.
// An estimate for planning only: nothing here is read from Stripe. Integer cents.
//
// The agency pays the contractor directly, so none of the contract money passes through Stripe. Only
// the fee does: SAT.ai sends the prime contractor a Stripe invoice for it, and the contractor pays it.
// Prices are Stripe's published US prices, read Dec 24, 2026 at stripe.com/invoicing/pricing and
// stripe.com/pricing. Check them again before relying on the numbers.
export const STRIPE_PRICES = {
  invoiceBps: 40, // Stripe Invoicing Starter: 0.4% per paid invoice (Plus is 0.5%)
  achBps: 80, // ACH Direct Debit: 0.8%...
  achCapCents: 500, // ...capped at $5
  cardBps: 290, // Domestic card: 2.9%...
  cardFixedCents: 30, // ...plus 30c
  readOn: '2026-12-24',
  assumes: 'The contractor pays each fee invoice by bank transfer (ACH). The agency pays the contractor outside Stripe, so the contract amount costs SAT.ai nothing.',
};

const bps = (cents, b) => Math.round((cents * b) / 10000);

// Cost of collecting one fee of feeCents, paid by bank transfer, with the card price beside it.
export function stripeCosts({ feeCents }, p = STRIPE_PRICES) {
  const invoice = bps(feeCents, p.invoiceBps);
  const ach = Math.min(bps(feeCents, p.achBps), p.achCapCents);
  const card = bps(feeCents, p.cardBps) + p.cardFixedCents;
  return {
    fee_cents: feeCents, invoice_cents: invoice, payment_cents: ach, stripe_cents: invoice + ach, net_cents: feeCents - invoice - ach,
    card_stripe_cents: invoice + card, card_net_cents: feeCents - invoice - card,
  };
}

// Totals across many contracts. rows: [{ fee_cents }]
export function stripeCostTotals(rows, p = STRIPE_PRICES) {
  const t = { contracts: rows.length, fee_cents: 0, invoice_cents: 0, payment_cents: 0, stripe_cents: 0, net_cents: 0, card_stripe_cents: 0, card_net_cents: 0 };
  for (const r of rows) {
    const c = stripeCosts({ feeCents: r.fee_cents }, p);
    for (const k of Object.keys(c)) t[k] += c[k];
  }
  return t;
}
