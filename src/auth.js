'use strict';
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const config = require('./config');
const { q } = require('./db');

const scrypt = promisify(crypto.scrypt);
const b64 = (v) => Buffer.from(v).toString('base64url');
const sign = (body) => crypto.createHmac('sha256', config.jwtSecret).update(body).digest('base64url');

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${(await scrypt(password, salt, 64)).toString('hex')}`;
}

async function checkPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  const got = await scrypt(password, Buffer.from(salt, 'hex'), 64);
  return crypto.timingSafeEqual(got, Buffer.from(hash, 'hex'));
}

// Standard HS256 JWT, valid for 7 days.
function makeToken(user) {
  const body = `${b64('{"alg":"HS256","typ":"JWT"}')}.${b64(JSON.stringify({ sub: user.id, exp: Math.floor(Date.now() / 1000) + 604800 }))}`;
  return `${body}.${sign(body)}`;
}

// Returns the user from the database (so the role is always the server's), or null.
function userFromToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const expected = Buffer.from(sign(`${parts[0]}.${parts[1]}`));
  const given = Buffer.from(parts[2]);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
  try {
    const { sub, exp } = JSON.parse(Buffer.from(parts[1], 'base64url'));
    if (exp < Date.now() / 1000) return null;
    return q('SELECT id, email, name, role FROM users WHERE id = ?').get(sub) || null;
  } catch {
    return null;
  }
}

async function seedAdmin() {
  if (!config.adminEmail || !config.adminPassword) {
    console.error('[admin-seed] SKIPPED: ADMIN_EMAIL or ADMIN_PASSWORD is missing');
    return;
  }
  q(`INSERT INTO users (email, name, pass, role) VALUES (?, 'Admin', ?, 'admin')
     ON CONFLICT(email) DO UPDATE SET pass = excluded.pass, role = 'admin'`)
    .run(config.adminEmail, await hashPassword(config.adminPassword));
  const seeded = q('SELECT email, role FROM users WHERE email = ?').get(config.adminEmail);
  console.log(`[admin-seed] OK: email=${seeded?.email || 'NOT FOUND'} role=${seeded?.role || 'NOT FOUND'}`);
}

module.exports = { hashPassword, checkPassword, makeToken, userFromToken, seedAdmin };
