// Purchasing limits. Most places use the placeholder threshold stored on each department (see catalog.js):
// above it, an award needs a formal procurement reference. A place that has published its own rule gets
// an entry in PURCHASING_RULES, which takes the place of the placeholder for every department there.
// Pure module (no I/O), so the server and the in-browser preview can share it.

export const PURCHASING_RULES = {
  // City of Philadelphia, read Dec 20, 2026 at
  // https://www.phila.gov/departments/procurement-department/contracts-information/types-of-contracts
  // Services, supplies and equipment: "less than $34,000, but greater than $500" is a small order purchase
  // by informal quote; "$34,000 or more" is a formal sealed bid, advertised and posted on PHLContracts.
  // Public works: "more than $34,000 must be publicly advertised", posted on Contracts Hub.
  // SAT.ai uses the stricter reading for both: $34,000 or more must go through the city's own bidding.
  'PA|Philadelphia': {
    name: "Philadelphia's small order purchase limit",
    limitCents: 3400000,
    inclusive: true, // the limit itself already needs a formal bid
    formalOffPlatform: true, // at or over the limit the job can't be bid on SAT.ai at all
    informalNote: 'Under $34,000 this is a small order purchase by informal quote, so it can be bid here.',
    formalNote: 'At $34,000 or more Philadelphia must advertise the job through its own formal bidding: PHLContracts for services, supplies and equipment, or Contracts Hub for public works. Post it there instead.',
    links: [
      { label: 'PHLContracts', url: 'https://www.phlcontracts.phila.gov/bso/' },
      { label: 'Contracts Hub', url: 'https://contracts.phila.gov' },
    ],
    source: 'https://www.phila.gov/departments/procurement-department/contracts-information/types-of-contracts',
    checked: '2026-12-20',
  },
};

// Same format as errors.js#usd, kept here so this module has no imports.
const usd = (c) => (c / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

// jurisdiction: { name, state }; department: { name, procurement_threshold_cents }
export function purchasingRule(jurisdiction, department) {
  const own = jurisdiction && PURCHASING_RULES[`${jurisdiction.state}|${jurisdiction.name}`];
  if (own) return { ...own, placeholder: false };
  const limit = department.procurement_threshold_cents;
  return {
    name: `${department.name}'s purchasing threshold`,
    limitCents: limit,
    inclusive: false,
    formalOffPlatform: false,
    informalNote: `Up to ${usd(limit)} can be awarded here directly.`,
    formalNote: `Above ${usd(limit)} the award needs a formal procurement or purchase-order reference.`,
    links: [],
    source: null,
    placeholder: true,
  };
}

// True when an amount is at or past the point where informal purchasing stops.
export const needsFormal = (rule, amountCents) => (rule.inclusive ? amountCents >= rule.limitCents : amountCents > rule.limitCents);

// Text for the 409 when a bid at or over the limit is accepted without a reference.
export const formalAwardMessage = (rule) => (rule.inclusive
  ? `This bid is at or above ${rule.name} of ${usd(rule.limitCents)}. Enter the formal bid or purchase-order reference to continue.`
  : `This bid is above ${rule.name} of ${usd(rule.limitCents)}. Enter the formal procurement or purchase-order reference to continue.`);
