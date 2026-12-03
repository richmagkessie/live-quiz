'use strict';
// End-to-end over real sockets: a host and three players play a whole game.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { io } = require('socket.io-client');
const { createApp } = require('../src/server');

const CSV = [
  'type,question,option_a,option_b,option_c,option_d,correct,time_limit,explanation',
  'quiz,Who is responsible for participant medical care at the site?,The sponsor,The investigator,The monitor,The ethics committee,B,10,ICH E6 4.3',
  'poll,How confident do you feel about consent?,Very,Somewhat,Not yet,,,10,',
  'quiz,What does IB stand for?,Inspection Bulletin,Investigational Batch,Investigator\'s Brochure,,C,10,',
].join('\n');

let ctx, url;
const sockets = [];
const connect = () => new Promise((resolve) => { const s = io(url, { transports: ['websocket'], forceNew: true }); sockets.push(s); s.on('connect', () => resolve(s)); });
const emit = (s, ev, data) => new Promise((resolve) => s.emit(ev, data, resolve));
// Resolve with the next state event that satisfies pred.
const until = (s, ev, pred) => new Promise((resolve, reject) => {
  const t = setTimeout(() => { s.off(ev, h); reject(new Error(`timed out waiting for ${ev}`)); }, 3000);
  const h = (v) => { if (pred(v)) { clearTimeout(t); s.off(ev, h); resolve(v); } };
  s.on(ev, h);
});

before(async () => {
  ctx = createApp({ HOST_PASSWORD: 'secret', REVEAL_MS: 60000, LEADERBOARD_MS: 60000, APP_NAME: 'Test Quiz' });
  await new Promise((r) => ctx.server.listen(0, r));
  url = `http://127.0.0.1:${ctx.server.address().port}`;
});
after(async () => { sockets.forEach((s) => s.close()); await ctx.close(); });

test('config and pages are served', async () => {
  assert.deepEqual(await (await fetch(url + '/api/config')).json(), { appName: 'Test Quiz' });
  assert.equal((await fetch(url + '/host')).status, 200);
  assert.equal((await fetch(url + '/')).status, 200);
  assert.equal((await fetch(url + '/question-template.csv')).status, 200);
});

test('host needs the password and a valid file', async () => {
  const host = await connect();
  let r = await emit(host, 'host:create', { password: 'nope', title: 'x', csv: CSV });
  assert.equal(r.ok, false); assert.match(r.error, /password/);
  r = await emit(host, 'host:create', { password: 'secret', title: 'x', csv: 'type,question\nquiz,hi' });
  assert.equal(r.ok, false); assert.ok(r.errors.length);
  assert.equal((await emit(host, 'host:next', {})).ok, false, 'no game yet');
});

test('a full game: join, answer, reveal, poll, leaderboard, final, results', async () => {
  const host = await connect();
  const created = await emit(host, 'host:create', { password: 'secret', title: 'GCP Day 2', csv: CSV, auto: false });
  assert.equal(created.ok, true);
  assert.match(created.pin, /^\d{6}$/);
  assert.match(created.joinUrl, new RegExp(`/\\?pin=${created.pin}$`));
  assert.match(created.qr, /^data:image\/png;base64,/);
  const pin = created.pin;

  assert.equal((await emit(host, 'host:next', {})).ok, false, 'cannot start without players');

  const names = ['Ama', 'Kofi', 'Esi'];
  const players = [];
  for (const n of names) {
    const s = await connect();
    const r = await emit(s, 'player:join', { pin, name: n });
    assert.equal(r.ok, true);
    players.push({ s, token: r.token });
  }
  assert.equal((await emit(players[0].s, 'player:join', { pin, name: 'x' })).ok, true, 'a socket can rejoin as someone else');
  const dupe = await connect();
  assert.match((await emit(dupe, 'player:join', { pin, name: 'ama' })).error, /already joined/);
  assert.match((await emit(dupe, 'player:join', { pin: '000000', name: 'Zed' })).error, /No quiz/);

  const lobby = await until(host, 'host:state', (v) => v.playerCount === 4);
  const extra = lobby.players.find((p) => p.name === 'x');
  const kicked = new Promise((r) => players[0].s.once('player:kicked', r));
  assert.equal((await emit(host, 'host:kick', { playerId: extra.id })).ok, true);
  await kicked;
  // Ama's original token still works; resume her on a fresh socket.
  const amaSocket = await connect();
  assert.equal((await emit(amaSocket, 'player:resume', { pin, token: players[0].token })).ok, true);
  players[0].s = amaSocket;

  // Q1 (quiz, correct B)
  const q1 = until(players[1].s, 'player:state', (v) => v.state === 'question' && v.qIndex === 0);
  await emit(host, 'host:next', {});
  const pv = await q1;
  assert.equal(pv.question.options.length, 4);
  assert.equal(pv.question.correct, undefined, 'answer not sent to players');
  assert.equal((await emit(players[0].s, 'player:answer', { qIndex: 0, choice: 1 })).ok, true);
  assert.equal((await emit(players[0].s, 'player:answer', { qIndex: 0, choice: 1 })).ok, false, 'no double answers');
  await emit(players[1].s, 'player:answer', { qIndex: 0, choice: 0 });
  const revealed = until(host, 'host:state', (v) => v.state === 'reveal');
  await emit(players[2].s, 'player:answer', { qIndex: 0, choice: 1 });
  const reveal = await revealed; // all answered → closes early
  assert.deepEqual(reveal.distribution, [1, 2, 0, 0]);
  assert.equal(reveal.question.correct, 1);
  assert.equal(reveal.question.explanation, 'ICH E6 4.3');
  const kofi = await until(players[1].s, 'player:state', (v) => v.state === 'reveal');
  assert.equal(kofi.result.correct, false);
  assert.equal(kofi.result.correctIndex, 1);

  await emit(host, 'host:next', {}); // leaderboard
  const board = await until(host, 'host:state', (v) => v.state === 'leaderboard');
  assert.deepEqual(board.leaderboard.map((r) => r.name).slice(2), ['Kofi']);
  assert.ok(board.leaderboard[0].delta > 0);

  // Q2 (poll): bars visible live, no score
  await emit(host, 'host:next', {});
  await until(host, 'host:state', (v) => v.state === 'question' && v.qIndex === 1);
  await emit(players[0].s, 'player:answer', { qIndex: 1, choice: 2 });
  const live = await until(host, 'host:state', (v) => v.answeredCount === 1);
  assert.deepEqual(live.distribution, [0, 0, 1]);
  await emit(host, 'host:endQuestion', {});
  await until(host, 'host:state', (v) => v.state === 'reveal' && v.qIndex === 1);
  assert.equal((await emit(host, 'host:void', {})).ok, false, 'polls cannot be voided');

  // Q3 (quiz, last): reveal then straight to final
  await emit(host, 'host:next', {});
  await until(host, 'host:state', (v) => v.state === 'question' && v.qIndex === 2);
  for (const p of players) await emit(p.s, 'player:answer', { qIndex: 2, choice: 2 });
  await until(host, 'host:state', (v) => v.state === 'reveal' && v.qIndex === 2);
  await emit(host, 'host:next', {});
  const fin = await until(host, 'host:state', (v) => v.state === 'final');
  assert.equal(fin.leaderboard.length, 3);
  const esiFinal = await until(players[2].s, 'player:state', (v) => v.state === 'final');
  assert.ok(esiFinal.me.rank <= 2);

  // Host can resume after a refresh, and download results with the token only
  const host2 = await connect();
  assert.equal((await emit(host2, 'host:resume', { pin, hostToken: 'wrong' })).ok, false);
  assert.equal((await emit(host2, 'host:resume', { pin, hostToken: created.hostToken })).ok, true);
  assert.equal((await fetch(`${url}/api/results/${pin}?token=bad`)).status, 404);
  const res = await fetch(`${url}/api/results/${pin}?token=${encodeURIComponent(created.hostToken)}`);
  assert.equal(res.status, 200);
  const csv = await res.text();
  assert.match(csv, /rank,index_number,score,correct,answered,Q1,Q2 \(poll\),Q3/);
  assert.equal(csv.trim().split('\r\n').length, 4);
});
