// Who ends up with what from one contract, in integer cents. The agency pays the prime contractor the
// whole amount directly. SAT.ai bills the prime its fee (1% by default) on that whole amount. The prime
// pays its subcontractors their full amounts; they pay no fee. Pure module (no I/O).

export const MAX_SUBCONTRACTS = 10;

// subs: [{ amount_cents }]
export function contractSplit(amountCents, feeCents, subs = []) {
  const toPrime = amountCents - feeCents;
  const subTotal = subs.reduce((a, s) => a + s.amount_cents, 0);
  return {
    amount_cents: amountCents,
    fee_cents: feeCents,
    to_prime_cents: toPrime, // the agency's payment less SAT.ai's fee
    sub_total_cents: subTotal, // what the prime pays its subcontractors
    prime_keeps_cents: toPrime - subTotal, // what the prime keeps after both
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
