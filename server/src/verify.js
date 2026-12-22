import { config } from './config.js';
import { CATEGORIES } from './ai.js';

// Autonomous Verification Engine.
// Produces an explainable score in [0,1]. A bid request is opened automatically only when the score
// clears the threshold (default 0.90) AND the report is eligible. The engine can open a request for
// bids; it can never award a contract or move money. Those stay with a human at the agency.
export function verify({ triage, mediaCount, precision, descriptionLength, duplicateOf, routed }) {
  const breakdown = {
    classification: { weight: 0.55, value: triage.confidence },
    evidence: { weight: 0.2, value: mediaCount > 0 ? 1 : 0.4 },
    location: { weight: 0.15, value: precision === 'gps' ? 1 : 0.5 },
    detail: { weight: 0.1, value: Math.min(descriptionLength / 120, 1) },
  };
  const score = Object.values(breakdown).reduce((s, b) => s + b.weight * b.value, 0);
  const rounded = Math.round(score * 1000) / 1000;
  const reasons = [];
  if (mediaCount === 0) reasons.push('No photo or video attached');
  if (precision !== 'gps') reasons.push('Location is approximate (city level)');
  if (descriptionLength < 60) reasons.push('Description is short');
  if (triage.confidence < 0.85) reasons.push(`Classification confidence is ${Math.round(triage.confidence * 100)}%`);
  for (const n of triage.notes || []) reasons.push(n);

  let decision;
  if (CATEGORIES[triage.category]?.crime || CATEGORIES[triage.category]?.driving) {
    decision = 'police';
    if (triage.emergency) reasons.unshift('Possible emergency: the reporter was told to call 911');
  } else if (triage.emergency) { decision = 'emergency'; reasons.unshift('Possible emergency: staff attention required'); }
  else if (!CATEGORIES[triage.category]?.trade) decision = 'no_contractor';
  else if (duplicateOf) decision = 'duplicate';
  else if (!routed) decision = 'human_review';
  else if (rounded >= config.confidenceThreshold) decision = 'auto_bid';
  else decision = 'human_review';

  return { score: rounded, threshold: config.confidenceThreshold, breakdown, decision, reasons };
}
