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

test('split: the 1% is on the whole contract and billed to the prime; subcontractors get their full amounts from the prime', () => {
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

test('Stripe estimate: only the fee goes through Stripe, as a 0.4% invoice paid by bank transfer (0.8%, capped at $5)', () => {
  assert.equal(STRIPE_PRICES.readOn, '2026-12-24');
  const small = stripeCosts({ feeCents: 381 });
  assert.equal(small.invoice_cents, 2, '0.4% of $3.81');
  assert.equal(small.payment_cents, 3, '0.8% of $3.81');
  assert.equal(small.net_cents, 381 - 5);
  assert.equal(small.card_stripe_cents, 2 + 11 + 30, 'by card: 2.9% + 30c');
  const big = stripeCosts({ feeCents: 100000 });
  assert.equal(big.payment_cents, 500, 'bank transfer capped at $5 on a $1,000 fee');
  assert.equal(big.invoice_cents, 400);
  assert.equal(big.net_cents, 100000 - 900);
});

test('Stripe totals add up across contracts', () => {
  const t = stripeCostTotals([{ fee_cents: 381 }, { fee_cents: 35000 }, { fee_cents: 100000 }]);
  assert.equal(t.contracts, 3);
  assert.equal(t.fee_cents, 135381);
  assert.equal(t.invoice_cents, 2 + 140 + 400);
  assert.equal(t.payment_cents, 3 + 280 + 500);
  assert.equal(t.net_cents, t.fee_cents - t.stripe_cents);
  assert.equal(stripeCostTotals([]).net_cents, 0);
});
