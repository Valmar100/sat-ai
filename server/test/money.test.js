// Pure money rules: purchasing limits, the subcontractor split and the Stripe cost estimate.
// No server or database, so these run without installing anything.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PURCHASING_RULES, formalAwardMessage, needsFormal, purchasingRule } from '../src/purchasing.js';
import { MAX_SUBCONTRACTS, checkNewSubcontract, contractSplit } from '../src/split.js';
import { STRIPE_PRICES, stripeCostTotals, stripeCosts } from '../src/costs.js';

const dept = { name: 'Public Works', procurement_threshold_cents: 2500000 };

test("Philadelphia uses its own $34,000 limit, and the limit itself already needs a formal bid", () => {
  const r = purchasingRule({ name: 'Philadelphia', state: 'PA' }, dept);
  assert.equal(r.limitCents, 3400000);
  assert.equal(r.placeholder, false);
  assert.equal(needsFormal(r, 3399999), false);
  assert.equal(needsFormal(r, 3400000), true);
  assert.equal(r.formalOffPlatform, true);
  assert.ok(r.links.every((l) => l.url.startsWith('https://')));
  assert.match(formalAwardMessage(r), /at or above Philadelphia's small order purchase limit of \$34,000\.00/);
});

test('everywhere else keeps the per-department placeholder, strictly above it', () => {
  for (const j of [{ name: 'Boise', state: 'ID' }, { name: 'Philadelphia', state: 'MS' }, { name: 'Philadelphia County', state: 'PA' }, null]) {
    const r = purchasingRule(j, dept);
    assert.equal(r.limitCents, 2500000);
    assert.equal(r.placeholder, true);
    assert.equal(r.formalOffPlatform, false);
    assert.equal(needsFormal(r, 2500000), false);
    assert.equal(needsFormal(r, 2500001), true);
  }
  assert.ok(Object.keys(PURCHASING_RULES).every((k) => /^[A-Z]{2}\|/.test(k)));
});

test('split: the 1% comes from the prime on the whole contract; subcontractors get their full amounts', () => {
  const s = contractSplit(3500000, 35000, [{ amount_cents: 1000000 }, { amount_cents: 250000 }]);
  assert.deepEqual(s, { amount_cents: 3500000, fee_cents: 35000, to_prime_cents: 3465000, sub_total_cents: 1250000, prime_keeps_cents: 2215000 });
  assert.equal(s.fee_cents + s.prime_keeps_cents + s.sub_total_cents, s.amount_cents);
  assert.equal(contractSplit(38050, 381).prime_keeps_cents, 37669, 'no subcontractors: prime gets contract less fee');
});

test('split: a new subcontract must fit in what the prime has left', () => {
  const base = { amountCents: 100000, feeCents: 1000, subs: [{ amount_cents: 60000 }] };
  assert.doesNotThrow(() => checkNewSubcontract({ ...base, newAmountCents: 39000 }), 'exactly what is left');
  assert.throws(() => checkNewSubcontract({ ...base, newAmountCents: 39001 }), /more than is left of your share/);
  assert.throws(() => checkNewSubcontract({ ...base, newAmountCents: 99 }), /at least \$1/);
  assert.throws(() => checkNewSubcontract({ ...base, newAmountCents: 1000.5 }), /at least \$1/);
  const full = { ...base, subs: Array.from({ length: MAX_SUBCONTRACTS }, () => ({ amount_cents: 100 })) };
  assert.throws(() => checkNewSubcontract({ ...full, newAmountCents: 100 }), /at most 10/);
});

test('Stripe estimate matches the prototype prices: ACH in capped at $5, 0.25% + 25c a payout, $2 an account', () => {
  assert.equal(STRIPE_PRICES.readOn, '2026-12-15');
  const small = stripeCosts({ amountCents: 38050, feeCents: 381, payouts: [37669] });
  assert.equal(small.ach_in_cents, 304, '0.8% of $380.50');
  assert.equal(small.payout_cents, 94 + 25);
  assert.equal(small.account_cents, 200);
  assert.equal(small.net_cents, 381 - 304 - 119 - 200, 'a small job can cost more than it earns');
  const big = stripeCosts({ amountCents: 3500000, feeCents: 35000, payouts: [2465000, 1000000] });
  assert.equal(big.ach_in_cents, 500);
  assert.equal(big.payouts, 2);
  assert.equal(big.net_cents, 35000 - 500 - 8713 - 400);
});

test('Stripe totals count each paid account once a month, not once per contract', () => {
  const rows = [
    { amount_cents: 100000, fee_cents: 1000, payouts: [99000], payees: ['v1'], month: '2026-12' },
    { amount_cents: 200000, fee_cents: 2000, payouts: [150000, 48000], payees: ['v1', 's9'], month: '2026-12' },
    { amount_cents: 100000, fee_cents: 1000, payouts: [99000], payees: ['v1'], month: '2027-01' },
  ];
  const t = stripeCostTotals(rows);
  assert.equal(t.contracts, 3);
  assert.equal(t.accounts, 3, 'v1 and s9 in December, v1 again in January');
  assert.equal(t.account_cents, 600);
  assert.equal(t.payouts, 4);
  assert.equal(t.fee_cents, 4000);
  assert.equal(t.net_cents, t.fee_cents - t.stripe_cents);
  assert.equal(stripeCostTotals([]).net_cents, 0);
});
