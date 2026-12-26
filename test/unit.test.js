'use strict';
const test = require('node:test');
const assert = require('node:assert');
const e = require('../src/engine');

const play = (outcomes, state = e.newInnings(1, 1)) => outcomes.reduce(({ state: s }, o) => e.applyBall(s, o), { state });

test('wides and no-balls add runs but not legal balls', () => {
  const { state, ball } = play([{ runs: 1 }, { extra: 'wide' }, { extra: 'noball' }]);
  assert.equal(state.runs, 3);
  assert.equal(ball.score.overs, '0.1');
});

test('an over is six legal balls and run rate follows', () => {
  const { ball } = play(Array(6).fill({ runs: 2 }));
  assert.equal(ball.overComplete, true);
  assert.equal(ball.score.overs, '1.0');
  assert.equal(ball.score.runRate, 12);
});

test('ten wickets end the innings and the next ball starts innings 2 with a target', () => {
  const first = play([{ runs: 4 }, ...Array(10).fill({ wicket: true })]);
  assert.equal(first.ball.inningsComplete, true);
  const second = e.applyBall(first.state, { runs: 6 });
  assert.equal(second.ball.innings, 2);
  assert.equal(second.ball.score.target, 5);
  assert.equal(second.ball.inningsComplete, true);
  assert.equal(e.applyBall(second.state, { runs: 0 }).ball.game, 2);
});

test('bucket edges and points', () => {
  assert.deepEqual([5, 6, 10, 11].map(e.bucketFor), ['0-5', '6-10', '6-10', '11+']);
  assert.equal(e.pointsFor('6-10', 8), 10);
  assert.equal(e.pointsFor('0-5', 8), 3);
  assert.equal(e.pointsFor('0-5', 14), 0);
});

test('ask refuses what the data cannot answer', () => {
  const { classify } = require('../src/ask');
  assert.equal(classify('Who is the top scorer?').intent, 'top_scorer');
  assert.equal(classify('Who is the highest run scorer in this match and how many runs did he score?').intent, 'top_scorer');
  assert.equal(classify('Who took the most wickets?').intent, 'top_bowler');
  assert.equal(classify('How many wickets have fallen?').intent, 'wickets');
  assert.equal(classify('How many wickets have been lost?').intent, 'wickets');
  assert.equal(classify('What is the current wicket count?').intent, 'wickets');
  assert.equal(classify('Who will win?'), null);
  assert.equal(classify('How many runs did Virat Kohli score?'), null);
  assert.equal(classify('Who was the top scorer in 2011?'), null);
  // Natural wording should map to the same data-backed intents without a whitelist.
  assert.equal(classify('Can you give me the latest score for Mumbai?').intent, 'score');
  assert.equal(classify('How is Bengaluru playing today?').intent, 'team_performance');
  assert.equal(classify('Who has made the most runs for Mumbai Mariners?').intent, 'top_scorer');
  assert.equal(classify('How many total fours have both teams hit?').intent, 'total_fours');
  assert.equal(classify('Tell me what is happening in this game').intent, 'summary');
  assert.equal(classify('How many overs have been completed by Bengaluru?').intent, 'overs');
  assert.equal(classify('Which side has the higher run rate?').intent, 'comparison');
});

test('commentary with an invented number is rejected', () => {
  const { numbersGrounded } = require('../src/ai');
  assert.equal(numbersGrounded('Four more, 40 up!', { runs: 4, score: '40/1' }), true);
  assert.equal(numbersGrounded('That is his 50!', { runs: 4 }), false);
});

test('ask identifies and answers the second-highest run scorer', () => {
  const { classify, render } = require('../src/ask');
  const question = 'Who is the second highest run scorer in this match?';
  assert.equal(classify(question).intent, 'second_scorer');
  const makeBall = (batter, runs, scoreRuns, ball) => ({
    innings: 1, battingTeam: 'Bengaluru Blazers', batter, bowler: 'Yash Patil',
    runs, extras: 0, extra: null, legal: true, wicket: false, over: 1, ball,
    score: { runs: scoreRuns, wickets: 0, overs: `0.${ball}`, target: null },
    inningsComplete: false,
  });
  const balls = [
    makeBall('Arjun Rao', 4, 4, 1),
    makeBall('Kabir Shetty', 3, 7, 2),
    makeBall('Arjun Rao', 5, 12, 3),
  ];
  assert.equal(render(classify(question), balls), 'Second-highest scorer: Kabir Shetty 3 off 1.');
});


test('ask calculates individual, all-player and ranked batting strike rates', () => {
  const { classify, render } = require('../src/ask');
  const makeBall = (batter, runs, scoreRuns, ball) => ({
    innings: 1, battingTeam: 'Bengaluru Blazers', batter, bowler: 'Yash Patil',
    runs, extras: 0, extra: null, legal: true, wicket: false, over: 1, ball,
    score: { runs: scoreRuns, wickets: 0, overs: `0.${ball}`, target: null },
    inningsComplete: false,
  });
  const balls = [
    makeBall('Arjun Rao', 4, 4, 1),
    makeBall('Kabir Shetty', 3, 7, 2),
    makeBall('Arjun Rao', 5, 12, 3),
    makeBall('Kabir Shetty', 1, 13, 4),
  ];
  const individual = classify("What is Arjun Rao's strike rate?");
  assert.equal(individual.intent, 'player_strike_rate');
  assert.match(render(individual, balls), /Arjun Rao's strike rate is 450/);

  const all = classify('Show me the strike rate of every batsman in this match');
  assert.equal(all.intent, 'all_strike_rates');
  assert.match(render(all, balls), /Arjun Rao 450/);
  assert.match(render(all, balls), /Kabir Shetty 200/);

  const highest = classify('Which batsman has the best strike rate?');
  assert.equal(highest.intent, 'top_strike_rate');
  assert.match(render(highest, balls), /Highest strike rate: Arjun Rao 450/);
});
