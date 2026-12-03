'use strict';
// HTTP + Socket.IO server. Games live in memory; a restart ends them.
const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { Server } = require('socket.io');
const QRCode = require('qrcode');

const config = require('./config');
const { Game } = require('./game');
const { parseQuestions } = require('./csv');

function createApp(overrides = {}) {
  const cfg = { ...config, ...overrides };
  const games = new Map(); // pin → Game
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, { maxHttpBufferSize: 1.2e6, pingInterval: 10000, pingTimeout: 8000 });

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'SAMEORIGIN' });
    next();
  });
  app.get('/host', (req, res) => res.sendFile(path.join(cfg.PUBLIC_DIR, 'host.html')));
  app.get('/api/config', (req, res) => res.json({ appName: cfg.APP_NAME }));
  app.get('/health', (req, res) => res.json({ ok: true, games: games.size }));
  app.get('/api/results/:pin', (req, res) => {
    const game = games.get(req.params.pin);
    if (!game || !safeEqual(String(req.query.token || ''), game.hostToken)) return res.status(404).send('Results not found.');
    const name = `${cfg.APP_NAME}-${game.title}-${new Date().toISOString().slice(0, 10)}`.replace(/[^\w.-]+/g, '-');
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}.csv"`, 'Cache-Control': 'no-store' });
    res.send('﻿' + game.resultsCsv());
  });
  app.use(express.static(cfg.PUBLIC_DIR, { extensions: ['html'], maxAge: '1h', setHeaders: (res, p) => { if (p.endsWith('.html')) res.set('Cache-Control', 'no-cache'); } }));

  // ── helpers ──
  function safeEqual(a, b) {
    const x = Buffer.from(String(a)), y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  }

  function newPin() {
    for (let i = 0; i < 50; i++) {
      const pin = String(crypto.randomInt(100000, 1000000));
      if (!games.has(pin)) return pin;
    }
    throw new Error('No free quiz PIN. Try again.');
  }

  function joinUrl(socket, pin) {
    let base = cfg.PUBLIC_URL;
    if (!base) {
      const h = socket.handshake.headers;
      const proto = (h['x-forwarded-proto'] || '').split(',')[0] || (socket.handshake.secure ? 'https' : 'http');
      base = `${proto}://${h['x-forwarded-host'] || h.host}`;
    }
    return `${base}/?pin=${pin}`;
  }

  async function hostMeta(socket, game) {
    const url = joinUrl(socket, game.pin);
    const qr = await QRCode.toDataURL(url, { margin: 1, width: 360, errorCorrectionLevel: 'M', color: { dark: '#14112b', light: '#ffffff' } });
    return { ok: true, pin: game.pin, hostToken: game.hostToken, joinUrl: url, qr };
  }

  // Simple sliding-window limiter per key.
  const hits = new Map();
  function limited(key, max, windowMs) {
    const now = Date.now();
    const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
    list.push(now);
    hits.set(key, list);
    return list.length > max;
  }
  const ipOf = (socket) => (socket.handshake.headers['x-forwarded-for'] || '').split(',')[0].trim() || socket.handshake.address;

  // Coalesce bursts (e.g. 200 answers in a second) into one broadcast per game.
  const pending = new Map();
  function scheduleBroadcast(game) {
    if (pending.has(game.pin)) return;
    pending.set(game.pin, setTimeout(() => { pending.delete(game.pin); broadcast(game); }, 80));
  }
  function broadcast(game) {
    if (!games.has(game.pin)) return;
    io.to(`host:${game.pin}`).emit('host:state', game.hostView());
    for (const p of game.players.values()) {
      if (p.socketId && !p.kicked) io.to(p.socketId).emit('player:state', game.playerView(p));
    }
  }

  function reply(ack, fn) {
    try {
      const out = fn();
      if (out && typeof out.then === 'function') return out.then((v) => ack(v || { ok: true }), (e) => ack({ ok: false, error: e.message }));
      ack(out || { ok: true });
    } catch (e) {
      ack({ ok: false, error: e.message });
    }
  }

  // ── sockets ──
  io.on('connection', (socket) => {
    let role = null, game = null, player = null;
    const ackOf = (cb) => (typeof cb === 'function' ? cb : () => {});

    function asHost() {
      if (role !== 'host' || !game || !games.has(game.pin)) throw new Error('You are not hosting a quiz.');
      return game;
    }

    socket.on('host:create', (data, cb) => reply(ackOf(cb), async () => {
      data = data || {};
      if (limited('create:' + ipOf(socket), 10, 60000)) throw new Error('Too many attempts. Wait a minute and try again.');
      if (!safeEqual(data.password || '', cfg.HOST_PASSWORD)) throw new Error('Wrong host password.');
      if (typeof data.csv !== 'string' || data.csv.length > 1_000_000) throw new Error('Upload a CSV file under 1 MB.');
      const { questions, errors } = parseQuestions(data.csv);
      if (errors.length) return { ok: false, error: 'The questions file has problems.', errors };
      if (games.size >= cfg.MAX_GAMES) throw new Error('The server is full of quizzes right now. Try again later.');
      const g = new Game({
        pin: newPin(), title: data.title, questions, auto: data.auto !== false,
        revealMs: cfg.REVEAL_MS, leaderboardMs: cfg.LEADERBOARD_MS, onChange: scheduleBroadcast,
      });
      games.set(g.pin, g);
      role = 'host'; game = g;
      socket.join(`host:${g.pin}`);
      const meta = await hostMeta(socket, g);
      scheduleBroadcast(g);
      return { ...meta, questionCount: questions.length };
    }));

    socket.on('host:resume', (data, cb) => reply(ackOf(cb), async () => {
      const g = games.get(String((data || {}).pin || ''));
      if (!g || !safeEqual((data || {}).hostToken || '', g.hostToken)) throw new Error('That quiz has ended or the server restarted.');
      role = 'host'; game = g;
      socket.join(`host:${g.pin}`);
      socket.emit('host:state', g.hostView());
      return hostMeta(socket, g);
    }));

    socket.on('host:next', (d, cb) => reply(ackOf(cb), () => asHost().next()));
    socket.on('host:endQuestion', (d, cb) => reply(ackOf(cb), () => asHost().endQuestion()));
    socket.on('host:void', (d, cb) => reply(ackOf(cb), () => asHost().voidQuestion()));
    socket.on('host:pause', (d, cb) => reply(ackOf(cb), () => asHost().setPaused(!!(d || {}).paused)));
    socket.on('host:endGame', (d, cb) => reply(ackOf(cb), () => asHost().endGame()));
    socket.on('host:kick', (d, cb) => reply(ackOf(cb), () => {
      const p = asHost().kick(String((d || {}).playerId || ''));
      if (p.socketId) io.to(p.socketId).emit('player:kicked');
    }));

    socket.on('player:join', (data, cb) => reply(ackOf(cb), () => {
      data = data || {};
      if (limited('join:' + ipOf(socket), 60, 60000)) throw new Error('Too many attempts. Wait a minute and try again.');
      const g = games.get(String(data.pin || '').replace(/\D/g, ''));
      if (!g) throw new Error('No quiz with that PIN. Check the number on the main screen.');
      if (g.activePlayers().length >= cfg.MAX_PLAYERS) throw new Error('This quiz is full.');
      const p = g.addPlayer(data.name);
      // One socket plays as one player: release any previous identity on this connection.
      if (player && player.socketId === socket.id && games.has(game.pin)) { player.socketId = null; game.setConnected(player, false); }
      p.socketId = socket.id;
      role = 'player'; game = g; player = p;
      socket.emit('player:state', g.playerView(p));
      return { ok: true, pin: g.pin, token: p.token, name: p.name };
    }));

    socket.on('player:resume', (data, cb) => reply(ackOf(cb), () => {
      data = data || {};
      const g = games.get(String(data.pin || ''));
      const p = g && g.findByToken(String(data.token || ''));
      if (!p) throw new Error(g ? 'You are no longer in this quiz. Join again.' : 'That quiz has ended.');
      if (p.socketId && p.socketId !== socket.id) io.to(p.socketId).emit('player:replaced');
      if (player && player !== p && player.socketId === socket.id && games.has(game.pin)) { player.socketId = null; game.setConnected(player, false); }
      p.socketId = socket.id;
      role = 'player'; game = g; player = p;
      g.setConnected(p, true);
      socket.emit('player:state', g.playerView(p));
      return { ok: true, name: p.name };
    }));

    socket.on('player:answer', (data, cb) => reply(ackOf(cb), () => {
      if (role !== 'player' || !player || !games.has(game.pin)) throw new Error('Join a quiz first.');
      data = data || {};
      game.answer(player.id, Number(data.qIndex), Number(data.choice));
    }));

    socket.on('disconnect', () => {
      if (role === 'player' && player && player.socketId === socket.id && games.has(game.pin)) {
        player.socketId = null;
        game.setConnected(player, false);
      }
    });
  });

  // Drop finished or abandoned games so memory stays bounded.
  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [pin, g] of games) {
      const idle = now - g.lastActivity;
      if ((g.state === 'final' && idle > 2 * 3600e3) || idle > 12 * 3600e3) { g.destroy(); games.delete(pin); }
    }
    for (const [k, list] of hits) if (!list.some((t) => now - t < 60000)) hits.delete(k);
  }, 10 * 60e3);
  sweeper.unref();

  function close() {
    clearInterval(sweeper);
    for (const g of games.values()) g.destroy();
    for (const t of pending.values()) clearTimeout(t);
    io.close();
    return new Promise((r) => server.close(() => r()));
  }

  return { app, server, io, games, close, config: cfg };
}

if (require.main === module) {
  const { server, config: cfg } = createApp();
  server.listen(cfg.PORT, () => {
    console.log(`${cfg.APP_NAME} running at http://localhost:${cfg.PORT}  (players)  ·  /host  (host screen)`);
    if (cfg.GENERATED_PASSWORD) console.log(`No HOST_PASSWORD set. Host password for this run: ${cfg.HOST_PASSWORD}`);
  });
}

module.exports = { createApp };
