'use strict';
// Pure cricket rules. No database, no network: easy to unit test.

const OVERS = 20;
const TEAMS = [
  { name: 'Bengaluru Blazers', players: ['Arjun Rao', 'Kabir Shetty', 'Dev Menon', 'Nikhil Gowda', 'Ishaan Bhat', 'Rohan Das', 'Varun Hegde', 'Sameer Khan', 'Tejas Naik', 'Anil Murthy', 'Farhan Ali'] },
  { name: 'Mumbai Mariners', players: ['Yash Patil', 'Aditya Joshi', 'Rahul Sawant', 'Karan Mehta', 'Omkar Desai', 'Zaid Shaikh', 'Manav Kulkarni', 'Pranav Iyer', 'Siddharth Jain', 'Harsh Pawar', 'Vivek Nair'] },
];
const BOWLERS = [6, 7, 8, 9, 10]; // squad positions that bowl, in rotation

const battingTeam = (innings) => TEAMS[innings - 1];
const bowlingTeam = (innings) => TEAMS[2 - innings];

function newInnings(game, innings, target = null) {
  return { game, innings, runs: 0, wickets: 0, legal: 0, striker: 0, nonStriker: 1, next: 2, target, done: false };
}

function randomOutcome(rand = Math.random) {
  const r = rand();
  const table = [
    [0.30, { runs: 0 }], [0.62, { runs: 1 }], [0.71, { runs: 2 }], [0.72, { runs: 3 }],
    [0.83, { runs: 4 }], [0.89, { runs: 6 }], [0.94, { wicket: true }],
    [0.97, { extra: 'wide', extras: 1 }], [0.98, { extra: 'noball', extras: 1 }], [1, { extra: 'legbye', extras: 1 }],
  ];
  return table.find(([limit]) => r < limit)[1];
}

const oversText = (legal) => `${Math.floor(legal / 6)}.${legal % 6}`;
const runRate = (runs, legal) => (legal ? Number(((runs * 6) / legal).toFixed(2)) : 0);

// Apply one delivery. Returns the next state and the ball record.
function applyBall(prev, outcome) {
  let s = prev.done
    ? (prev.innings === 1 ? newInnings(prev.game, 2, prev.runs + 1) : newInnings(prev.game + 1, 1))
    : { ...prev };
  const extra = outcome.extra || null;
  const wicket = Boolean(outcome.wicket) && !extra;
  const runs = wicket ? 0 : outcome.runs || 0;
  const extras = extra ? outcome.extras || 1 : 0;
  const legal = extra !== 'wide' && extra !== 'noball';
  const over = Math.floor(s.legal / 6) + 1;
  const batting = battingTeam(s.innings).players;
  const bowler = bowlingTeam(s.innings).players[BOWLERS[(over - 1) % BOWLERS.length]];
  const ball = {
    game: s.game, innings: s.innings, over, ball: (s.legal % 6) + 1,
    battingTeam: battingTeam(s.innings).name,
    batter: batting[s.striker], nonStriker: batting[s.nonStriker], bowler,
    runs, extras, extra, legal, wicket, playerOut: wicket ? batting[s.striker] : null,
  };

  s.runs += runs + extras;
  if (legal) s.legal += 1;
  if (wicket) {
    s.wickets += 1;
    if (s.next < batting.length) s.striker = s.next++;
  }
  if ((runs + (extra === 'legbye' ? extras : 0)) % 2 === 1) [s.striker, s.nonStriker] = [s.nonStriker, s.striker];
  const overComplete = legal && s.legal % 6 === 0;
  if (overComplete) [s.striker, s.nonStriker] = [s.nonStriker, s.striker];
  s.done = s.wickets >= 10 || s.legal >= OVERS * 6 || (s.target !== null && s.runs >= s.target);

  ball.overComplete = overComplete || s.done;
  ball.inningsComplete = s.done;
  ball.score = {
    runs: s.runs, wickets: s.wickets, overs: oversText(s.legal), runRate: runRate(s.runs, s.legal),
    target: s.target, battingTeam: ball.battingTeam, innings: s.innings,
  };
  return { state: s, ball };
}

const BUCKETS = ['0-5', '6-10', '11+'];
const bucketFor = (runs) => (runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+');
function pointsFor(predicted, runs) {
  const gap = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(bucketFor(runs)));
  return gap === 0 ? 10 : gap === 1 ? 3 : 0;
}

module.exports = { OVERS, TEAMS, BUCKETS, newInnings, randomOutcome, applyBall, bucketFor, pointsFor, oversText, runRate };
