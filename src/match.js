'use strict';
const { q, tx } = require('./db');
const engine = require('./engine');

function ensureDemo() {
  q('INSERT OR IGNORE INTO matches (id, title, state) VALUES (?, ?, ?)')
    .run('demo', `${engine.TEAMS[0].name} vs ${engine.TEAMS[1].name}`, JSON.stringify(engine.newInnings(1, 1)));
}

const getMatch = (id) => q('SELECT * FROM matches WHERE id = ?').get(id);
const toBall = (row) => ({ type: 'ball', matchId: row.match_id, seq: row.seq, ...JSON.parse(row.data), commentary: row.commentary });
const ballsSince = (matchId, since) =>
  q('SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq').all(matchId, since).map(toBall);
const recentBalls = (matchId, n) =>
  q('SELECT * FROM balls WHERE match_id = ? ORDER BY seq DESC LIMIT ?').all(matchId, n).reverse().map(toBall);
const lastSeq = (matchId) => q('SELECT COALESCE(MAX(seq), 0) AS s FROM balls WHERE match_id = ?').get(matchId).s;
const gameBalls = (matchId, game) =>
  q('SELECT * FROM balls WHERE match_id = ? AND game = ? ORDER BY seq').all(matchId, game).map(toBall);

// Generate, store and score one delivery in a single transaction.
function bowl(matchId, outcome = engine.randomOutcome()) {
  return tx(() => {
    const match = getMatch(matchId);
    const { state, ball } = engine.applyBall(JSON.parse(match.state), outcome);
    const seq = lastSeq(matchId) + 1;
    q('INSERT INTO balls (match_id, seq, game, innings, over, data) VALUES (?, ?, ?, ?, ?, ?)')
      .run(matchId, seq, ball.game, ball.innings, ball.over, JSON.stringify(ball));
    q('UPDATE matches SET state = ? WHERE id = ?').run(JSON.stringify(state), matchId);
    if (ball.overComplete) settle(matchId, ball);
    return { type: 'ball', matchId, seq, ...ball, commentary: null };
  });
}

function overRuns(matchId, game, innings, over) {
  return q('SELECT data FROM balls WHERE match_id = ? AND game = ? AND innings = ? AND over = ?')
    .all(matchId, game, innings, over)
    .reduce((sum, r) => { const b = JSON.parse(r.data); return sum + b.runs + b.extras; }, 0);
}

function settle(matchId, { game, innings, over }) {
  const runs = overRuns(matchId, game, innings, over);
  const key = [matchId, game, innings, over];
  const rows = q('SELECT user_id, bucket FROM predictions WHERE match_id = ? AND game = ? AND innings = ? AND over = ?').all(...key);
  for (const p of rows) {
    q('UPDATE predictions SET points = ?, runs = ? WHERE match_id = ? AND game = ? AND innings = ? AND over = ? AND user_id = ?')
      .run(engine.pointsFor(p.bucket, runs), runs, ...key, p.user_id);
  }
}

// The overs a fan may predict right now: the next one that has not started.
function openOvers(matchId) {
  const s = JSON.parse(getMatch(matchId).state);
  if (s.done) {
    return s.innings === 1 ? [{ game: s.game, innings: 2, over: 1 }] : [{ game: s.game + 1, innings: 1, over: 1 }];
  }
  const started = (over) => q('SELECT 1 AS x FROM balls WHERE match_id = ? AND game = ? AND innings = ? AND over = ? LIMIT 1')
    .get(matchId, s.game, s.innings, over);
  let over = Math.floor(s.legal / 6) + 1;
  if (started(over)) over += 1;
  const open = over <= engine.OVERS ? [{ game: s.game, innings: s.innings, over }] : [];
  if (s.innings === 1) open.push({ game: s.game, innings: 2, over: 1 });
  return open;
}

// Returns { status, body } for the HTTP layer.
function predict(matchId, userId, { innings, over, bucket } = {}) {
  if (![1, 2].includes(innings) || !Number.isInteger(over) || over < 1 || over > engine.OVERS || !engine.BUCKETS.includes(bucket)) {
    return { status: 400, body: { error: 'Send innings (1 or 2), over (1-20) and bucket (0-5, 6-10 or 11+)' } };
  }
  return tx(() => {
    const open = openOvers(matchId);
    const target = open.find((o) => o.innings === innings && o.over === over);
    if (!target) return { status: 409, body: { error: 'That over is locked or not open yet', open } };
    try {
      q('INSERT INTO predictions (match_id, game, innings, over, user_id, bucket) VALUES (?, ?, ?, ?, ?, ?)')
        .run(matchId, target.game, innings, over, userId, bucket);
    } catch (err) {
      if (/UNIQUE/.test(err.message)) return { status: 409, body: { error: 'You already predicted this over' } };
      throw err;
    }
    return { status: 201, body: { prediction: { ...target, bucket } } };
  });
}

const leaderboard = (matchId) =>
  q(`SELECT u.id AS userId, u.name, SUM(p.points) AS points, COUNT(*) AS played
     FROM predictions p JOIN users u ON u.id = p.user_id
     WHERE p.match_id = ? AND p.points IS NOT NULL
     GROUP BY u.id ORDER BY points DESC, played ASC, u.id LIMIT 50`)
    .all(matchId).map((r, i) => ({ rank: i + 1, ...r }));

module.exports = { ensureDemo, getMatch, bowl, ballsSince, recentBalls, gameBalls, lastSeq, openOvers, predict, leaderboard, overRuns };
