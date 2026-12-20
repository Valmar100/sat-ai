// Who gets what from one contract, in integer cents. The platform fee (1% by default) is taken from the
// prime contractor on the whole contract amount. Subcontractors are paid their full amounts out of the
// prime's share and pay no fee. Pure module (no I/O), shared by the server and the cost estimate.

export const MAX_SUBCONTRACTS = 10;

// subs: [{ amount_cents }]
export function contractSplit(amountCents, feeCents, subs = []) {
  const toPrime = amountCents - feeCents;
  const subTotal = subs.reduce((a, s) => a + s.amount_cents, 0);
  return {
    amount_cents: amountCents,
    fee_cents: feeCents,
    to_prime_cents: toPrime, // what the prime is owed before it pays its subcontractors
    sub_total_cents: subTotal,
    prime_keeps_cents: toPrime - subTotal, // what SAT.ai transfers to the prime itself
  };
}

// Throws a plain Error with .status 400 when a new subcontract would not fit in the prime's share.
export function checkNewSubcontract({ amountCents, feeCents, subs, newAmountCents }) {
  const bad = (m) => Object.assign(new Error(m), { status: 400 });
  if (!Number.isInteger(newAmountCents) || newAmountCents < 100) throw bad('Enter an amount of at least $1');
  if (subs.length >= MAX_SUBCONTRACTS) throw bad(`A contract can have at most ${MAX_SUBCONTRACTS} subcontractors`);
  const left = contractSplit(amountCents, feeCents, subs).prime_keeps_cents;
  if (newAmountCents > left) {
    throw bad(`That is more than is left of your share after the platform fee and other subcontractors (${(left / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })})`);
  }
}
