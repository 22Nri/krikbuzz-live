'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const { q, tx } = require('./db');
const auth = require('./auth');
const match = require('./match');
const engine = require('./engine');
const hub = require('./ws');
const bus = require('./bus');
const ai = require('./ai');
const ask = require('./ask');

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 10000) throw new HttpError(413, 'Request too large');
  }
  try {
    const body = JSON.parse(raw || '{}');
    if (!body || typeof body !== 'object') throw new Error('not an object');
    return body;
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
}

function requireUser(req, role) {
  const user = auth.userFromToken((req.headers.authorization || '').replace(/^Bearer /i, ''));
  if (!user) throw new HttpError(401, 'Log in first');
  if (role && user.role !== role) throw new HttpError(403, 'Not allowed');
  return user;
}

// Simple in-memory limiter, per instance.
const hits = new Map();
function limit(key, max, windowMs) {
  const now = Date.now();
  const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
  if (recent.length >= max) throw new HttpError(429, 'Too many requests, please wait');
  recent.push(now);
  hits.set(key, recent);
}
setInterval(() => hits.clear(), 3600000).unref();

const publicUser = ({ id, email, name, role }) => ({ id, email, name, role });
const session = (user) => ({ token: auth.makeToken(user), user: publicUser(user) });

// 5 messages per 10 seconds, stored in the database so it holds across instances.
function chatLimit(userId) {
  tx(() => {
    const now = Date.now();
    q('DELETE FROM chat_hits WHERE ts <= ?').run(now - 10000);
    if (q('SELECT COUNT(*) AS n FROM chat_hits WHERE user_id = ?').get(userId).n >= 5) {
      throw new HttpError(429, 'Slow down: 5 messages per 10 seconds');
    }
    q('INSERT INTO chat_hits (user_id, ts) VALUES (?, ?)').run(userId, now);
  });
}

// Store + broadcast happen first; commentary and summary follow without blocking the feed.
function deliver(ball) {
  bus.publish(ball.matchId, ball);
  if (ball.overComplete) bus.publish(ball.matchId, { type: 'leaderboard', leaderboard: match.leaderboard(ball.matchId) });
  ai.commentary(ball, hub.watchers(ball.matchId) > 0 || Boolean(config.redisUrl))
    .then(({ text, source }) => {
      q('UPDATE balls SET commentary = ? WHERE match_id = ? AND seq = ?').run(text, ball.matchId, ball.seq);
      bus.publish(ball.matchId, { type: 'commentary', seq: ball.seq, text, source });
    })
    .catch((err) => console.error('commentary:', err.message));
  if (ball.inningsComplete) {
    const balls = match.gameBalls(ball.matchId, ball.game).filter((b) => b.innings === ball.innings);
    ai.inningsSummary(ball.matchId, balls)
      .then((summary) => bus.publish(ball.matchId, { type: 'summary', summary }))
      .catch((err) => console.error('summary:', err.message));
  }
}

const routes = [
  ['GET', /^\/api\/health$/, async () => [200, { status: 'ok' }]],

  ['POST', /^\/api\/auth\/signup$/, async (req) => {
    const { email, password, name } = await readJson(req);
    const mail = String(email || '').trim().toLowerCase();
    const display = String(name || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail) || mail.length > 200) throw new HttpError(400, 'Enter a valid email');
    if (typeof password !== 'string' || password.length < 6 || password.length > 100) throw new HttpError(400, 'Password must be 6-100 characters');
    if (!display || display.length > 40) throw new HttpError(400, 'Name must be 1-40 characters');
    if (await ai.isAbusive(display)) throw new HttpError(422, 'Choose a different name');
    const hash = await auth.hashPassword(password);
    try {
      const info = q("INSERT INTO users (email, name, pass, role) VALUES (?, ?, ?, 'fan')").run(mail, display, hash);
      return [200, session({ id: Number(info.lastInsertRowid), email: mail, name: display, role: 'fan' })];
    } catch (err) {
      if (/UNIQUE/.test(err.message)) throw new HttpError(409, 'Email already registered');
      throw err;
    }
  }],

  ['POST', /^\/api\/auth\/login$/, async (req) => {
    const { email, password } = await readJson(req);
    const mail = String(email || '').trim().toLowerCase();
    limit(`login:${mail}`, 10, 60000);
    const user = q('SELECT * FROM users WHERE email = ?').get(mail);
    if (!user || typeof password !== 'string' || !(await auth.checkPassword(password, user.pass))) {
      throw new HttpError(401, 'Wrong email or password');
    }
    return [200, session(user)];
  }],

  ['GET', /^\/api\/matches$/, async () => [200, {
    matches: q('SELECT id, title FROM matches').all().map((m) => ({ ...m, status: 'live', score: match.recentBalls(m.id, 1)[0]?.score || null })),
  }]],

  ['GET', /^\/api\/matches\/([\w-]+)$/, async (req, id) => [200, {
    match: { id, title: match.getMatch(id).title },
    lastSeq: match.lastSeq(id),
    balls: match.recentBalls(id, 36),
    open: match.openOvers(id),
    summary: JSON.parse(q('SELECT data FROM summaries WHERE match_id = ? ORDER BY game DESC, innings DESC LIMIT 1').get(id)?.data || 'null'),
  }]],

  ['GET', /^\/api\/matches\/([\w-]+)\/balls$/, async (req, id, url) =>
    [200, { balls: match.ballsSince(id, Math.max(0, parseInt(url.searchParams.get('since'), 10) || 0)) }]],

  ['POST', /^\/api\/matches\/([\w-]+)\/predictions$/, async (req, id) => {
    const user = requireUser(req);
    const { status, body } = match.predict(id, user.id, await readJson(req));
    return [status, body];
  }],

  ['GET', /^\/api\/matches\/([\w-]+)\/leaderboard$/, async (req, id) => [200, { leaderboard: match.leaderboard(id) }]],

  ['GET', /^\/api\/matches\/([\w-]+)\/chat$/, async (req, id) => [200, {
    messages: q('SELECT id, name, text, ts FROM chat WHERE match_id = ? ORDER BY id DESC LIMIT 50').all(id).reverse(),
  }]],

  ['POST', /^\/api\/matches\/([\w-]+)\/chat$/, async (req, id) => {
    const user = requireUser(req);
    const { text } = await readJson(req);
    const clean = typeof text === 'string' ? text.trim() : '';
    if (!clean || clean.length > 280) throw new HttpError(400, 'Message must be 1-280 characters');
    chatLimit(user.id);
    if (await ai.isAbusive(clean)) throw new HttpError(422, 'Message blocked by moderation');
    const ts = Date.now();
    const info = q('INSERT INTO chat (match_id, user_id, name, text, ts) VALUES (?, ?, ?, ?, ?)').run(id, user.id, user.name, clean, ts);
    const message = { id: Number(info.lastInsertRowid), name: user.name, text: clean, ts };
    bus.publish(id, { type: 'chat', message });
    return [201, { message }];
  }],

  ['POST', /^\/api\/matches\/([\w-]+)\/ask$/, async (req, id) => {
    const user = requireUser(req);
    limit(`ask:${user.id}`, 10, 60000);
    const { question } = await readJson(req);
    if (typeof question !== 'string' || !question.trim() || question.length > 300) throw new HttpError(400, 'Question must be 1-300 characters');
    const { game } = JSON.parse(match.getMatch(id).state);
    return [200, { answer: await ask.answer(question, match.gameBalls(id, game)) }];
  }],

  ['POST', /^\/api\/matches\/([\w-]+)\/simulate$/, async (req, id) => {
    requireUser(req, 'admin');
    const { balls = 1, outcome } = await readJson(req);
    const forced = { dot: { runs: 0 }, four: { runs: 4 }, six: { runs: 6 }, wicket: { wicket: true }, wide: { extra: 'wide' }, noball: { extra: 'noball' } };
    if (!Number.isInteger(balls) || balls < 1 || balls > 30) throw new HttpError(400, 'balls must be 1-30');
    if (outcome !== undefined && !Object.hasOwn(forced, outcome)) throw new HttpError(400, `outcome must be one of ${Object.keys(forced)}`);
    const made = [];
    for (let i = 0; i < balls; i += 1) {
      const ball = match.bowl(id, outcome ? forced[outcome] : engine.randomOutcome());
      deliver(ball);
      made.push(ball);
    }
    return [200, { balls: made }];
  }],
];

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const PUBLIC = path.join(config.root, 'public');
const FILES = new Set(fs.readdirSync(PUBLIC)); // allow-list: no path traversal possible

function serveStatic(res, pathname) {
  const name = pathname === '/' ? 'index.html' : pathname.slice(1);
  if (!FILES.has(name)) return send(res, 404, { error: 'Not found' });
  res.writeHead(200, {
    'content-type': TYPES[path.extname(name)],
    'cache-control': 'no-cache',
    'content-security-policy': "default-src 'self'; connect-src 'self' ws: wss:",
    'x-content-type-options': 'nosniff',
  });
  fs.createReadStream(path.join(PUBLIC, name)).pipe(res);
}

async function handle(req, res) {
  try {
    const url = new URL(req.url, 'http://x');
    for (const [method, pattern, fn] of routes) {
      const found = url.pathname.match(pattern);
      if (!found || req.method !== method) continue;
      if (found[1] && !match.getMatch(found[1])) throw new HttpError(404, 'Match not found');
      const [status, body] = await fn(req, found[1], url);
      return send(res, status, body);
    }
    if (req.method === 'GET' && !url.pathname.startsWith('/api/')) return serveStatic(res, url.pathname);
    throw new HttpError(404, 'Not found');
  } catch (err) {
    if (!err.status) console.error(err);
    if (!res.headersSent) send(res, err.status || 500, { error: err.status ? err.message : 'Server error' });
  }
}

async function start() {
  match.ensureDemo();
  console.log(`[admin-seed] config: ADMIN_EMAIL=${config.adminEmail || 'MISSING'} ADMIN_PASSWORD=${config.adminPassword ? 'SET' : 'MISSING'} DB_FILE=${config.dbFile}`);
  await auth.seedAdmin();
  bus.start();
  const server = http.createServer(handle);
  server.on('upgrade', (req, socket, head) => {
    try { hub.upgrade(req, socket, head); } catch (err) { console.error('ws:', err.message); socket.destroy(); }
  });
  await new Promise((resolve) => server.listen(config.port, '0.0.0.0', resolve));
  if (config.simulator) {
    setInterval(() => {
      try { deliver(match.bowl('demo')); } catch (err) { console.error('simulator:', err.message); }
    }, config.ballIntervalMs);
  }
  console.log(`Krikbuzz Live on http://localhost:${server.address().port} | AI: ${config.llm.key ? config.llm.model : 'offline fallback (set LLM_API_KEY)'}`);
  return server;
}

if (require.main === module) start();
module.exports = { start };

