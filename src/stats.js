'use strict';
// Every number the app states is computed here from stored balls.
const { oversText, runRate } = require('./engine');

function compute(balls) {
  const batters = new Map();
  const bowlers = new Map();
  const innings = new Map();
  const get = (map, key, init) => map.get(key) || map.set(key, init).get(key);
  for (const b of balls) {
    const total = b.runs + b.extras;
    const bat = get(batters, `${b.innings}|${b.batter}`, { name: b.batter, innings: b.innings, runs: 0, balls: 0, fours: 0, sixes: 0, out: false });
    bat.runs += b.runs;
    if (b.extra !== 'wide') bat.balls += 1;
    if (b.runs === 4) bat.fours += 1;
    if (b.runs === 6) bat.sixes += 1;
    if (b.wicket) bat.out = true;
    const bowl = get(bowlers, `${b.innings}|${b.bowler}`, { name: b.bowler, innings: b.innings, runs: 0, legal: 0, wickets: 0 });
    bowl.runs += b.extra === 'legbye' ? b.runs : total;
    if (b.legal) bowl.legal += 1;
    if (b.wicket) bowl.wickets += 1;
    const inn = get(innings, b.innings, { innings: b.innings, team: b.battingTeam, extras: 0, fours: 0, sixes: 0, partnership: 0, lastWicket: null, overs: new Map() });
    inn.extras += b.extras;
    if (b.runs === 4) inn.fours += 1;
    if (b.runs === 6) inn.sixes += 1;
    inn.partnership = b.wicket ? 0 : inn.partnership + total;
    if (b.wicket) inn.lastWicket = { name: b.playerOut, bowler: b.bowler, score: b.score.runs, overs: b.score.overs };
    inn.overs.set(b.over, (inn.overs.get(b.over) || 0) + total);
    Object.assign(inn, { runs: b.score.runs, wickets: b.score.wickets, oversText: b.score.overs, target: b.score.target, complete: b.inningsComplete });
  }
  return {
    batters: [...batters.values()].map((b) => ({ ...b, strikeRate: b.balls ? Number(((b.runs * 100) / b.balls).toFixed(2)) : null }))
      .sort((a, b) => b.runs - a.runs || a.balls - b.balls),
    bowlers: [...bowlers.values()].map((b) => ({ ...b, overs: oversText(b.legal), economy: runRate(b.runs, b.legal) }))
      .sort((a, b) => b.wickets - a.wickets || a.runs - b.runs),
    innings: [...innings.values()],
    last: balls.at(-1) || null,
  };
}

module.exports = { compute };
