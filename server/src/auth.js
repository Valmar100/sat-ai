import crypto from 'node:crypto';
import { config } from './config.js';

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

export function verifyPassword(pw, stored) {
  const [s, h] = String(stored).split(':');
  if (!s || !h) return false;
  const hh = crypto.scryptSync(pw, Buffer.from(s, 'hex'), 64);
  const expected = Buffer.from(h, 'hex');
  return hh.length === expected.length && crypto.timingSafeEqual(hh, expected);
}

const sign = (body) => crypto.createHmac('sha256', config.jwtSecret).update(body).digest('base64url');

export function signToken(payload, ttlSec = 8 * 3600) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttlSec })).toString('base64url');
  return `${body}.${sign(body)}`;
}

export function readToken(token) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) return null;
  const good = sign(body);
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
  return payload.exp > Math.floor(Date.now() / 1000) ? payload : null;
}

// Express middleware factory: requireAuth(db, 'agency', 'admin')
export function requireAuth(db, ...roles) {
  return (req, res, next) => {
    const header = req.headers.authorization || '';
    const payload = header.startsWith('Bearer ') ? readToken(header.slice(7)) : null;
    const user = payload && db.prepare('SELECT * FROM users WHERE id=?').get(payload.uid);
    if (!user) return res.status(401).json({ error: 'Sign in required' });
    if (roles.length && !roles.includes(user.role)) return res.status(403).json({ error: 'Not allowed for your account type' });
    req.user = user;
    next();
  };
}
