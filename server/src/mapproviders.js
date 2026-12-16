// Which map service draws the live maps, what the page's security policy must allow for it, and the
// signed token Apple Maps needs. Providers: google, apple, azure (Microsoft), or drawn (no service).
import crypto from 'node:crypto';
import fs from 'node:fs';

export const PROVIDER_NAMES = { google: 'Google Maps', apple: 'Apple Maps', azure: 'Azure Maps', drawn: 'Drawn map' };
const ALIASES = { microsoft: 'azure', bing: 'azure', azure_maps: 'azure', apple_maps: 'apple', mapkit: 'apple', google_maps: 'google', none: 'drawn', off: 'drawn' };

export function appleKey(config) {
  if (config.appleMapsPrivateKey) return config.appleMapsPrivateKey.replace(/\\n/g, '\n');
  if (config.appleMapsPrivateKeyFile) return fs.readFileSync(config.appleMapsPrivateKeyFile, 'utf8');
  return '';
}

export function configured(config) {
  return {
    google: !!config.googleMapsKey,
    apple: !!(config.appleMapsToken || (config.appleMapsTeamId && config.appleMapsKeyId && (config.appleMapsPrivateKey || config.appleMapsPrivateKeyFile))),
    azure: !!config.azureMapsKey,
  };
}

// MAP_PROVIDER picks one; left empty, the first service with credentials wins (Google, Apple, Azure).
// A named service without credentials falls back to the drawn map, with a warning in the log.
export function resolveProvider(config, warn = () => {}) {
  const have = configured(config);
  let want = String(config.mapProvider || '').trim().toLowerCase();
  want = ALIASES[want] || want;
  if (want === 'drawn') return 'drawn';
  if (want) {
    if (!(want in have)) { warn(`MAP_PROVIDER=${config.mapProvider} is not one of google, apple, azure, drawn: using the drawn map`); return 'drawn'; }
    if (!have[want]) { warn(`MAP_PROVIDER=${want} but its credentials are missing: using the drawn map`); return 'drawn'; }
    return want;
  }
  return ['google', 'apple', 'azure'].find((p) => have[p]) || 'drawn';
}

// Hosts each service needs, from its own guidance: Google's CSP guide, Apple's MapKit JS hosts
// (*.apple-mapkit.com, *.ls.apple.com) and the Azure Maps Web SDK (atlas.microsoft.com).
const HOSTS = {
  google: { img: 'https://*.googleapis.com https://*.gstatic.com *.google.com *.googleusercontent.com', connect: 'https://*.googleapis.com *.google.com https://*.gstatic.com', frame: '*.google.com', eval: true },
  apple: { img: 'https://*.apple-mapkit.com https://*.ls.apple.com', connect: 'https://*.apple-mapkit.com https://*.ls.apple.com', style: 'https://*.apple-mapkit.com' },
  azure: { img: 'https://atlas.microsoft.com https://*.atlas.microsoft.com', connect: 'https://atlas.microsoft.com https://*.atlas.microsoft.com', style: 'https://atlas.microsoft.com' },
};

// With a map service on, page scripts carry a per-request nonce and may load that service's scripts
// ('strict-dynamic'). Without one, the policy stays 'self' only. Map SDKs set inline styles on their
// markers and controls, so styles allow 'unsafe-inline' while a service is on.
export function securityPolicy(provider, nonce, extraConnect = []) {
  const h = HOSTS[provider];
  const extra = extraConnect.length ? ` ${extraConnect.join(' ')}` : '';
  return [
    "default-src 'self'",
    h ? `script-src 'nonce-${nonce}' 'strict-dynamic' https:${h.eval ? " 'unsafe-eval'" : ''} blob:` : "script-src 'self'",
    `style-src 'self'${h ? ` 'unsafe-inline'${h.style ? ` ${h.style}` : ''}` : ''} https://fonts.googleapis.com`,
    'font-src https://fonts.gstatic.com',
    `img-src 'self' data: blob:${h ? ` ${h.img}` : ''}`,
    "media-src 'self' blob:",
    `connect-src 'self'${extra}${h ? ` ${h.connect} data: blob:` : ''}`,
    ...(h?.frame ? [`frame-src ${h.frame}`] : []),
    ...(h ? ['worker-src blob:'] : []),
    "frame-ancestors 'none'",
  ].join('; ');
}

const b64url = (x) => Buffer.from(x).toString('base64url');

// MapKit JS token: an ES256 JWT signed with the Maps key from the Apple Developer account, limited to
// this site's origin and valid for 30 minutes (MapKit asks again when it runs out). A long-lived token
// made in the developer account (APPLE_MAPS_TOKEN) is passed through instead, if set.
export function appleToken(config, now = Date.now()) {
  if (config.appleMapsToken) return config.appleMapsToken;
  const iat = Math.floor(now / 1000);
  const header = { alg: 'ES256', kid: config.appleMapsKeyId, typ: 'JWT' };
  const payload = { iss: config.appleMapsTeamId, iat, exp: iat + 30 * 60, origin: new URL(config.publicUrl).origin, scope: 'mapkit_js' };
  const data = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const sig = crypto.sign('sha256', Buffer.from(data), { key: appleKey(config), dsaEncoding: 'ieee-p1363' });
  return `${data}.${sig.toString('base64url')}`;
}

// What the browser needs to start the chosen service. Apple's signing key never leaves the server.
export function mapMeta(provider, config) {
  return {
    provider,
    google: provider === 'google' ? { key: config.googleMapsKey, mapId: config.googleMapsMapId } : null,
    apple: provider === 'apple' ? { tokenUrl: '/api/map/apple-token' } : null,
    azure: provider === 'azure' ? { key: config.azureMapsKey } : null,
  };
}
