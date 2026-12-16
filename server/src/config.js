import fs from 'node:fs';
// Central configuration. Everything is overridable via environment variables.
const env = process.env;

export const config = {
  port: Number(env.PORT) || 3000,
  // Before the rename to SAT.ai the default file was civicfix.db; an existing one is still used.
  dbPath: env.DB_PATH || (fs.existsSync('./data/civicfix.db') && !fs.existsSync('./data/sat-ai.db') ? './data/civicfix.db' : './data/sat-ai.db'),
  uploadDir: env.UPLOAD_DIR || './uploads',
  publicUrl: env.PUBLIC_URL || 'http://localhost:3000',
  production: env.NODE_ENV === 'production',
  jwtSecret: env.JWT_SECRET || 'dev-only-secret-change-me',

  // Autonomous Verification Engine: reports scoring at or above this open bids automatically.
  confidenceThreshold: Number(env.CONFIDENCE_THRESHOLD) || 0.9,

  // Platform commission in basis points (100 bps = 1%), charged on each closed contract.
  feeBps: Number(env.PLATFORM_FEE_BPS) || 100,

  // AI triage. Without a key the server falls back to a conservative keyword classifier.
  anthropicKey: env.ANTHROPIC_API_KEY || '',
  anthropicModel: env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',

  // Email. Without SMTP_URL, messages are written to the `outbox` table only.
  smtpUrl: env.SMTP_URL || '',
  mailFrom: env.MAIL_FROM || 'SAT.ai <notifications@sat-ai.test>',
  // CAN-SPAM requires a valid physical postal address in commercial email.
  postalAddress: env.POSTAL_ADDRESS || 'SAT.ai, 100 Example Street, Suite 1, Springfield (set POSTAL_ADDRESS)',
  maxVendorEmailsPerDay: Number(env.MAX_VENDOR_EMAILS_PER_DAY) || 5,
  // Most evidence files a police office gets per day at an address it has not confirmed (public listing).
  publicAgencyDailyCap: Number(env.PUBLIC_AGENCY_DAILY_CAP) || 10,

  // Payments: "mock" (ledger only) or "stripe" (reference adapter, see payments.js).
  paymentProvider: env.PAYMENT_PROVIDER || 'mock',
  stripeKey: env.STRIPE_SECRET_KEY || '',
  stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET || '',

  // Live maps: google, apple or azure (Microsoft). Empty = the first one with credentials, in that
  // order. With none (or if the service refuses the credentials) the maps fall back to a simple drawn
  // map of state borders and place names. See README "Live maps" for setting up each service.
  mapProvider: env.MAP_PROVIDER || '',
  // Google: a browser key, sent to every visitor. Restrict it to the Maps JavaScript API and your site.
  // DEMO_MAP_ID is Google's map ID for testing; create your own map ID for production.
  googleMapsKey: env.GOOGLE_MAPS_API_KEY || '',
  googleMapsMapId: env.GOOGLE_MAPS_MAP_ID || 'DEMO_MAP_ID',
  // Apple (MapKit JS): the server signs short-lived tokens with a Maps key from the Apple Developer
  // account, so the key stays on the server. Or set APPLE_MAPS_TOKEN to a token made in the account.
  appleMapsTeamId: env.APPLE_MAPS_TEAM_ID || '',
  appleMapsKeyId: env.APPLE_MAPS_KEY_ID || '',
  appleMapsPrivateKey: env.APPLE_MAPS_PRIVATE_KEY || '',
  appleMapsPrivateKeyFile: env.APPLE_MAPS_PRIVATE_KEY_FILE || '',
  appleMapsToken: env.APPLE_MAPS_TOKEN || '',
  // Microsoft (Azure Maps; Bing Maps for Enterprise is being retired): an Azure Maps subscription key,
  // sent to every visitor. See README for limiting it, or Microsoft Entra ID for production.
  azureMapsKey: env.AZURE_MAPS_KEY || '',
  mapStart: (env.MAP_START || '39.5,-98.35,4').split(',').map(Number),
  // Street tiles for the drawn map (tools/build_streets.py). A full US build is a few GB, so it can
  // live on a CDN or bucket: set BASEMAP_STREETS_URL to its base address (with CORS allowed).
  // Default: the nationwide set the "Street tiles (whole country)" workflow publishes on GitHub Pages.
  // BASEMAP_STREETS_URL=/basemap/streets uses the small set in this repo (Philadelphia and Chicago).
  streetsUrl: (env.BASEMAP_STREETS_URL || 'https://valmar100.github.io/sat-ai/streets').replace(/\/$/, ''),
  rateLimit: env.RATE_LIMIT !== 'off',
  demo: env.NODE_ENV !== 'production',
};

export function assertProductionSafe() {
  if (config.production && config.jwtSecret === 'dev-only-secret-change-me') {
    throw new Error('JWT_SECRET must be set in production');
  }
}
