'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Game, MAX_POINTS, MIN_POINTS, STREAK_BONUS } = require('../src/game');

const Q = (text, correct = 0, type = 'quiz') => ({ type, text, options: ['A1', 'B1', 'C1', 'D1'], correct: type === 'poll' ? null : correct, timeLimit: 20, explanation: 'why' });

function makeGame(questions, opts = {}) {
  let t = 1_000_000;
  const clock = { now: () => t, advance: (ms) => { t += ms; } };
  const g = new Game({ pin: '123456', title: 'Test', questions, auto: false, now: clock.now, ...opts });
  return { g, clock };
}

test('full flow: lobby → question → reveal → leaderboard → question → final', () => {
  const { g } = makeGame([Q('q1'), Q('q2')]);
  assert.throws(() => g.next(), /at least one player/);
  g.addPlayer('Ama');
  g.next(); assert.equal(g.state, 'question'); assert.equal(g.qIndex, 0);
  g.next(); assert.equal(g.state, 'reveal');
  g.next(); assert.equal(g.state, 'leaderboard');
  g.next(); assert.equal(g.state, 'question'); assert.equal(g.qIndex, 1);
  g.next(); assert.equal(g.state, 'reveal');
  g.next(); assert.equal(g.state, 'final', 'last question goes straight to final');
  g.destroy();
});

test('polls skip the leaderboard and score nothing', () => {
  const { g } = makeGame([Q('poll', 0, 'poll'), Q('q2')]);
  const p = g.addPlayer('Kofi');
  g.next();
  g.answer(p.id, 0, 2);
  assert.equal(g.state, 'reveal', 'closes early when everyone answered');
  assert.equal(g.score(p), 0);
  g.next(); assert.equal(g.state, 'question', 'poll reveal goes straight to next question');
  g.destroy();
});

test('faster correct answers score more; wrong answers score zero', () => {
  const { g, clock } = makeGame([Q('q1', 1)]);
  const fast = g.addPlayer('Fast'), slow = g.addPlayer('Slow'), wrong = g.addPlayer('Wrong');
  g.next();
  g.answer(fast.id, 0, 1);
  assert.equal(fast.answers[0].points, MAX_POINTS);
  clock.advance(15000);
  g.answer(slow.id, 0, 1);
  assert.equal(slow.answers[0].points, Math.round(MIN_POINTS + (MAX_POINTS - MIN_POINTS) * 0.25));
  g.answer(wrong.id, 0, 3);
  assert.equal(wrong.answers[0].points, 0);
  assert.equal(g.state, 'reveal');
  g.destroy();
});

test('streak bonus grows with consecutive correct answers and resets on a miss', () => {
  const { g } = makeGame([Q('q1'), Q('q2'), Q('q3'), Q('q4')]);
  const p = g.addPlayer('Esi');
  const play = (choice) => { g.next(); g.answer(p.id, g.qIndex, choice); g.next(); /* leaderboard */ };
  play(0); assert.equal(p.answers[0].points, MAX_POINTS);
  play(0); assert.equal(p.answers[1].points, MAX_POINTS + STREAK_BONUS);
  assert.equal(g.streak(p), 2);
  play(3); assert.equal(g.streak(p), 0);
  play(0); assert.equal(p.answers[3].points, MAX_POINTS, 'streak restarted');
  g.destroy();
});

test('answers are validated: closed, duplicate, out of range, late', () => {
  const { g, clock } = makeGame([Q('q1'), Q('q2')]);
  const a = g.addPlayer('A'); g.addPlayer('B');
  assert.throws(() => g.answer(a.id, 0, 0), /closed/);
  g.next();
  assert.throws(() => g.answer(a.id, 1, 0), /closed/, 'wrong question index');
  assert.throws(() => g.answer(a.id, 0, 9), /Choose one/);
  g.answer(a.id, 0, 0);
  assert.throws(() => g.answer(a.id, 0, 1), /already answered/);
  clock.advance(25000);
  const b = [...g.players.values()].find((p) => p.name === 'B');
  assert.throws(() => g.answer(b.id, 0, 0), /Time's up/);
  g.destroy();
});

test('voiding a question removes its points for everyone', () => {
  const { g } = makeGame([Q('q1'), Q('q2')]);
  const p = g.addPlayer('Yaw');
  g.next(); g.answer(p.id, 0, 0);
  assert.equal(g.score(p), MAX_POINTS);
  g.voidQuestion();
  assert.equal(g.score(p), 0);
  assert.equal(g.playerView(p).result.voided, true);
  g.destroy();
});

test('names are unique per game, trimmed and length-limited', () => {
  const { g } = makeGame([Q('q1')]);
  g.addPlayer('  Abena   Mensah ');
  assert.equal([...g.players.values()][0].name, 'Abena Mensah');
  assert.throws(() => g.addPlayer('abena mensah'), /already joined/);
  assert.throws(() => g.addPlayer('   '), /enter your index number/);
  assert.equal(g.addPlayer('x'.repeat(50)).name.length, 24);
  g.destroy();
});

test('ties share a rank; players never see the answer while a question is open', () => {
  const { g } = makeGame([Q('q1', 2)]);
  const a = g.addPlayer('Ann'), b = g.addPlayer('Ben'), c = g.addPlayer('Cy');
  g.next();
  const pv = g.playerView(a);
  assert.equal(pv.question.correct, undefined);
  assert.equal(g.hostView().question.correct, null);
  assert.equal(g.hostView().distribution, null, 'quiz bars hidden while open');
  g.answer(a.id, 0, 2); g.answer(b.id, 0, 2); g.answer(c.id, 0, 0);
  const board = g.leaderboard();
  assert.equal(board[0].rank, 1); assert.equal(board[1].rank, 1); assert.equal(board[2].rank, 3);
  assert.equal(g.hostView().question.correct, 2, 'revealed after close');
  g.destroy();
});

test('a disconnected straggler does not hold the question open', () => {
  const { g } = makeGame([Q('q1')]);
  const a = g.addPlayer('A'), b = g.addPlayer('B');
  g.next();
  g.answer(a.id, 0, 0);
  assert.equal(g.state, 'question');
  g.setConnected(b, false);
  assert.equal(g.state, 'reveal');
  g.destroy();
});

test('auto-advance moves on by itself and can be paused', async () => {
  const g = new Game({ pin: '999999', title: 'Auto', questions: [Q('q1'), Q('q2')], auto: true, revealMs: 30, leaderboardMs: 30 });
  const p = g.addPlayer('Auto');
  g.next(); g.answer(p.id, 0, 0);
  assert.equal(g.state, 'reveal');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(g.state, 'leaderboard');
  g.setPaused(true);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(g.state, 'leaderboard', 'paused');
  g.setPaused(false);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(g.state, 'question');
  g.destroy();
});

test('results CSV has one row per player and guards against formulas', () => {
  const { g } = makeGame([Q('q1'), Q('poll', 0, 'poll')]);
  const p = g.addPlayer('=cmd');
  g.next(); g.answer(p.id, 0, 0); g.next(); g.next(); g.answer(p.id, 1, 3); g.next();
  const csv = g.resultsCsv().split('\r\n');
  assert.equal(csv.length, 2);
  assert.match(csv[0], /Q2 \(poll\)/);
  assert.match(csv[1], /^1,'=cmd,1000,1,2,A ✓,D$/);
  g.destroy();
});

test('players see how long until the next question while auto-advance runs', () => {
  const { g, clock } = makeGame([Q('q1'), Q('poll', 0, 'poll'), Q('q3')], { auto: true, revealMs: 6000, leaderboardMs: 10000 });
  const p = g.addPlayer('Esi');
  g.next();
  assert.equal(g.playerView(p).wait, null, 'no wait bar data while the question is open');
  g.next(); // reveal of a quiz question: reveal + leaderboard still to come
  clock.advance(1000);
  assert.deepEqual(g.playerView(p).wait, { leftMs: 15000, totalMs: 16000 });
  g.next(); // leaderboard
  clock.advance(4000);
  assert.deepEqual(g.playerView(p).wait, { leftMs: 6000, totalMs: 16000 });
  g.next(); g.next(); // poll reveal goes straight to the next question
  assert.deepEqual(g.playerView(p).wait, { leftMs: 6000, totalMs: 6000 });
  g.setPaused(true);
  assert.equal(g.playerView(p).wait, null, 'paused: no set length');
  g.destroy();
  const manual = makeGame([Q('q1'), Q('q2')]);
  const m = manual.g.addPlayer('Yaw');
  manual.g.next(); manual.g.next();
  assert.equal(manual.g.playerView(m).wait, null, 'host advances by hand: no set length');
  manual.g.destroy();
});
