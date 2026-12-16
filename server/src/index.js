import { config, assertProductionSafe } from './config.js';
import { openDb } from './db.js';
import { seed } from './seed.js';
import { createApp } from './app.js';

assertProductionSafe();
const db = openDb(config.dbPath);
if (seed(db)) console.log('Seeded demo jurisdictions, departments, vendors and logins.');
const { app, ctx } = createApp(db);

app.listen(config.port, () => {
  console.log(`SAT.ai running at ${config.publicUrl.replace(/:\d+$/, '')}:${config.port}`);
  console.log(`  AI triage:  ${config.anthropicKey ? `Claude (${config.anthropicModel})` : 'keyword fallback (set ANTHROPIC_API_KEY)'}`);
  console.log(`  Payments:   ${config.paymentProvider}   Fee: ${config.feeBps / 100}%   Auto-bid threshold: ${config.confidenceThreshold * 100}%`);
  console.log(`  Vendors indexed in memory: ${ctx.vendorIndex.count}`);
});
