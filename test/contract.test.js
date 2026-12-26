'use strict';
// Starts a real server on a random port with a temporary database, then uses only the public contract.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'krik-'));
Object.assign(process.env, {
  PORT: '0', DB_FILE: path.join(dir, 't.db'), SIMULATOR: 'off', LLM_API_KEY: '', REDIS_URL: '',
  JWT_SECRET: 'test-secret', ADMIN_EMAIL: 'admin@test.dev', ADMIN_PASSWORD: 'admin-pass-1',
});
const { start } = require('../src/server');

let server;
let base;
const call = async (url, body, token) => {
  const res = await fetch(base + url, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};
const tokens = {};

test.before(async () => {
  server = await start();
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.closeAllConnections(); server.close(); setTimeout(() => process.exit(), 100).unref(); });

test('health', async () => assert.deepEqual((await call('/api/health')).body, { status: 'ok' }));

test('signup, login and roles', async () => {
  const fan = await call('/api/auth/signup', { email: 'fan@test.dev', password: 'secret123', name: 'Fan', role: 'admin' });
  assert.equal(fan.status, 200);
  assert.equal(fan.body.user.role, 'fan', 'role from the client is ignored');
  tokens.fan = fan.body.token;
  tokens.admin = (await call('/api/auth/login', { email: 'admin@test.dev', password: 'admin-pass-1' })).body.token;
  assert.equal((await call('/api/auth/login', { email: 'fan@test.dev', password: 'wrong-pass' })).status, 401);
  assert.equal((await call('/api/matches/demo/simulate', {}, tokens.fan)).status, 403);
  assert.equal((await call('/api/matches/demo/simulate', {})).status, 401);
});

test('predictions lock, block doubles and score', async () => {
  const pick = { innings: 1, over: 1, bucket: '0-5' };
  assert.equal((await call('/api/matches/demo/predictions', pick, tokens.fan)).status, 201);
  assert.equal((await call('/api/matches/demo/predictions', pick, tokens.fan)).status, 409);
  await call('/api/matches/demo/simulate', { balls: 1, outcome: 'dot' }, tokens.admin);
  assert.equal((await call('/api/matches/demo/predictions', pick, tokens.admin)).status, 409, 'over started');
  await call('/api/matches/demo/simulate', { balls: 5, outcome: 'dot' }, tokens.admin);
  const board = (await call('/api/matches/demo/leaderboard')).body.leaderboard;
  assert.equal(board[0].points, 10);
});

test('balls since seq', async () => {
  const { balls } = (await call('/api/matches/demo/balls?since=3')).body;
  assert.deepEqual(balls.map((b) => b.seq), [4, 5, 6]);
});

test('websocket replays missed balls in order, then sends live ones', async () => {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws?matchId=demo&since=2`);
  const seqs = [];
  const done = new Promise((resolve) => {
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type !== 'ball') return;
      seqs.push(m.seq);
      if (seqs.length === 4) call('/api/matches/demo/simulate', { balls: 2 }, tokens.admin);
      if (seqs.length === 6) resolve();
    };
  });
  await done;
  ws.close();
  assert.deepEqual(seqs, [3, 4, 5, 6, 7, 8]);
});

test('chat moderation and rate limit', async () => {
  const say = (text) => call('/api/matches/demo/chat', { text }, tokens.fan);
  assert.equal((await say('you idiot')).status, 422);
  for (let i = 0; i < 4; i += 1) assert.equal((await say(`go team ${i}`)).status, 201);
  assert.equal((await say('one too many')).status, 429);
});

test('ask is grounded in stored balls', async () => {
  const score = await call('/api/matches/demo/ask', { question: 'What is the score?' }, tokens.fan);
  const last = (await call('/api/matches/demo/balls?since=0')).body.balls.at(-1);
  assert.match(score.body.answer, new RegExp(`${last.score.runs}/${last.score.wickets}`));
  const no = await call('/api/matches/demo/ask', { question: 'Who will win the toss next week?' }, tokens.fan);
  assert.match(no.body.answer, /only answer/);
});
