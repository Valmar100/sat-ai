// What Stripe is likely to charge SAT.ai for one contract, and what is left of the 1% fee after it.
// An estimate for planning only: nothing here is read from Stripe. Integer cents.
//
// Prices are Stripe's published US prices as noted in the CivicFix prototype (read Dec 15, 2026),
// and assume the agency pays by bank transfer (ACH Direct Debit). Check them on stripe.com/pricing
// before relying on the numbers; a card payment from the agency would cost far more (about 2.9% + 30c).
export const STRIPE_PRICES = {
  achInBps: 80, // 0.8% of the amount the agency pays in...
  achInCapCents: 500, // ...capped at $5
  payoutBps: 25, // 0.25% of each payout to a contractor's bank...
  payoutFixedCents: 25, // ...plus 25c each
  activeAccountCents: 200, // $2 for each connected account that gets paid in a month
  readOn: '2026-12-15',
  assumes: 'The agency pays by bank transfer (ACH). Each contractor and subcontractor paid counts as one payout and one active account for the month.',
};

const bps = (cents, b) => Math.round((cents * b) / 10000);

// payouts: amounts in cents of each transfer out (the prime's share and each subcontractor's).
// activeAccounts: how many connected accounts to charge the monthly fee for; defaults to one per payout.
export function stripeCosts({ amountCents, feeCents, payouts, activeAccounts = payouts.length }, p = STRIPE_PRICES) {
  const achIn = Math.min(bps(amountCents, p.achInBps), p.achInCapCents);
  const payoutCost = payouts.reduce((a, x) => a + bps(x, p.payoutBps) + p.payoutFixedCents, 0);
  const accountCost = activeAccounts * p.activeAccountCents;
  const stripe = achIn + payoutCost + accountCost;
  return { fee_cents: feeCents, ach_in_cents: achIn, payout_cents: payoutCost, payouts: payouts.length, account_cents: accountCost, accounts: activeAccounts, stripe_cents: stripe, net_cents: feeCents - stripe };
}

// Totals across many contracts. The monthly account fee is counted once per account per calendar month,
// not once per contract, so a contractor paid three times in March is one active account.
// rows: [{ amount_cents, fee_cents, payouts: [cents], payees: [key], month: 'YYYY-MM' }]
export function stripeCostTotals(rows, p = STRIPE_PRICES) {
  const months = new Map();
  for (const r of rows) {
    if (!months.has(r.month)) months.set(r.month, new Set());
    for (const k of r.payees) months.get(r.month).add(k);
  }
  const accounts = [...months.values()].reduce((a, s) => a + s.size, 0);
  const t = { fee_cents: 0, ach_in_cents: 0, payout_cents: 0, payouts: 0 };
  for (const r of rows) {
    const c = stripeCosts({ amountCents: r.amount_cents, feeCents: r.fee_cents, payouts: r.payouts, activeAccounts: 0 }, p);
    t.fee_cents += c.fee_cents; t.ach_in_cents += c.ach_in_cents; t.payout_cents += c.payout_cents; t.payouts += c.payouts;
  }
  const accountCost = accounts * p.activeAccountCents;
  const stripe = t.ach_in_cents + t.payout_cents + accountCost;
  return { contracts: rows.length, ...t, accounts, account_cents: accountCost, stripe_cents: stripe, net_cents: t.fee_cents - stripe };
}
