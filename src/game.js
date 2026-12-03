'use strict';
// One live game: players, questions, scoring and the host-driven state machine.
//   lobby → question → reveal → leaderboard → question … → final
// Polls skip the leaderboard (they score nothing). The last question goes from
// reveal straight to final.

const crypto = require('node:crypto');

const MAX_NAME = 24;
const ANSWER_GRACE_MS = 400; // network allowance after the visible timer ends
const MAX_POINTS = 1000;     // instant correct answer
const MIN_POINTS = 500;      // correct answer on the last tick
const STREAK_BONUS = 50;     // per consecutive correct answer after the first
const MAX_STREAK_BONUS = 250;

const token = () => crypto.randomBytes(18).toString('base64url');

function cleanName(name) {
  return String(name || '').normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
}

class Game {
  constructor({ pin, title, questions, auto = true, revealMs = 6000, leaderboardMs = 10000, now = Date.now, onChange = () => {} }) {
    this.pin = pin;
    this.title = String(title || '').trim().slice(0, 80) || 'Live quiz';
    this.questions = questions;
    this.hostToken = token();
    this.players = new Map(); // id → player
    this.state = 'lobby';
    this.qIndex = -1;
    this.voided = new Set();
    this.auto = { enabled: !!auto, paused: false, deadline: 0 };
    this.timing = { revealMs, leaderboardMs };
    this.now = now;
    this.onChange = onChange;
    this.timers = { question: null, auto: null };
    this.createdAt = now();
    this.lastActivity = now();
  }

  get question() { return this.questions[this.qIndex] || null; }
  get isLastQuestion() { return this.qIndex >= this.questions.length - 1; }
  activePlayers() { return [...this.players.values()].filter((p) => !p.kicked); }

  touch() { this.lastActivity = this.now(); this.onChange(this); }

  // ── players ──
  addPlayer(rawName) {
    const name = cleanName(rawName);
    if (!name) throw new Error('Please enter your index number.');
    if (this.state === 'final') throw new Error('This quiz has finished.');
    const taken = this.activePlayers().some((p) => p.name.toLowerCase() === name.toLowerCase());
    if (taken) throw new Error('That index number has already joined this quiz. Check it and try again.');
    const p = { id: crypto.randomUUID(), token: token(), name, answers: [], connected: true, kicked: false, joinedAt: this.now() };
    this.players.set(p.id, p);
    this.touch();
    return p;
  }

  findByToken(t) {
    if (!t) return null;
    for (const p of this.players.values()) {
      if (!p.kicked && p.token.length === t.length && crypto.timingSafeEqual(Buffer.from(p.token), Buffer.from(t))) return p;
    }
    return null;
  }

  setConnected(p, connected) {
    if (p.connected === connected) return;
    p.connected = connected;
    this.touch();
    // A disconnect can mean everyone still connected has now answered.
    if (!connected && this.state === 'question') this.maybeEndEarly();
  }

  kick(playerId) {
    const p = this.players.get(playerId);
    if (!p || p.kicked) throw new Error('Player not found.');
    p.kicked = true;
    p.connected = false;
    this.touch();
    if (this.state === 'question') this.maybeEndEarly();
    return p;
  }

  // ── flow ──
  next() {
    if (this.state === 'lobby') {
      if (!this.activePlayers().length) throw new Error('Wait for at least one player to join.');
      return this.startQuestion(0);
    }
    if (this.state === 'question') return this.endQuestion();
    if (this.state === 'reveal') {
      if (this.isLastQuestion) return this.finish();
      if (this.question.type === 'poll') return this.startQuestion(this.qIndex + 1);
      return this.showLeaderboard();
    }
    if (this.state === 'leaderboard') {
      return this.isLastQuestion ? this.finish() : this.startQuestion(this.qIndex + 1);
    }
    throw new Error('The quiz has finished.');
  }

  startQuestion(i) {
    this.clearTimers();
    this.state = 'question';
    this.qIndex = i;
    this.startedAt = this.now();
    this.deadline = this.startedAt + this.question.timeLimit * 1000;
    this.timers.question = setTimeout(() => this.endQuestion(), this.question.timeLimit * 1000 + ANSWER_GRACE_MS);
    this.touch();
  }

  endQuestion() {
    if (this.state !== 'question') return;
    this.clearTimers();
    this.state = 'reveal';
    this.scheduleAuto(this.timing.revealMs);
    this.touch();
  }

  showLeaderboard() {
    this.clearTimers();
    this.state = 'leaderboard';
    this.scheduleAuto(this.timing.leaderboardMs);
    this.touch();
  }

  finish() {
    this.clearTimers();
    this.state = 'final';
    this.touch();
  }

  endGame() {
    if (this.state === 'final') throw new Error('The quiz has already finished.');
    if (this.state === 'lobby') throw new Error('The quiz has not started yet.');
    this.finish();
  }

  voidQuestion() {
    if (this.state !== 'reveal' && this.state !== 'leaderboard') throw new Error('You can void a question after it closes.');
    if (this.question.type !== 'quiz') throw new Error('Polls score nothing, so there is nothing to void.');
    this.voided.add(this.qIndex);
    this.touch();
  }

  setPaused(paused) {
    if (!this.auto.enabled) throw new Error('Auto-advance is off for this quiz.');
    this.auto.paused = !!paused;
    if (this.auto.paused) {
      clearTimeout(this.timers.auto);
      this.auto.deadline = 0;
    } else if (this.state === 'reveal') this.scheduleAuto(this.timing.revealMs);
    else if (this.state === 'leaderboard') this.scheduleAuto(this.timing.leaderboardMs);
    this.touch();
  }

  scheduleAuto(ms) {
    clearTimeout(this.timers.auto);
    this.auto.deadline = 0;
    if (!this.auto.enabled || this.auto.paused) return;
    this.auto.deadline = this.now() + ms;
    this.timers.auto = setTimeout(() => {
      this.auto.deadline = 0;
      try { this.next(); } catch { /* game ended meanwhile */ }
    }, ms);
  }

  clearTimers() {
    clearTimeout(this.timers.question);
    clearTimeout(this.timers.auto);
    this.auto.deadline = 0;
  }

  destroy() { this.clearTimers(); }

  // ── answers & scoring ──
  answer(playerId, qIndex, choice) {
    const p = this.players.get(playerId);
    if (!p || p.kicked) throw new Error('You are not in this quiz.');
    if (this.state !== 'question' || qIndex !== this.qIndex) throw new Error('This question has closed.');
    const q = this.question;
    if (!Number.isInteger(choice) || choice < 0 || choice >= q.options.length) throw new Error('Choose one of the answers.');
    if (p.answers[this.qIndex]) throw new Error('You have already answered.');
    const elapsed = this.now() - this.startedAt;
    if (elapsed > q.timeLimit * 1000 + ANSWER_GRACE_MS) throw new Error("Time's up.");

    let points = 0, correct = null;
    if (q.type === 'quiz') {
      correct = choice === q.correct;
      if (correct) {
        const remaining = Math.max(0, 1 - elapsed / (q.timeLimit * 1000));
        const streak = this.streakBefore(p, this.qIndex) + 1;
        points = Math.round(MIN_POINTS + (MAX_POINTS - MIN_POINTS) * remaining) + Math.min((streak - 1) * STREAK_BONUS, MAX_STREAK_BONUS);
      }
    }
    p.answers[this.qIndex] = { choice, correct, points, ms: elapsed };
    this.touch();
    this.maybeEndEarly();
    return p.answers[this.qIndex];
  }

  // Close the question once every connected player has answered.
  maybeEndEarly() {
    if (this.state !== 'question') return;
    const live = this.activePlayers().filter((p) => p.connected);
    if (live.length && live.every((p) => p.answers[this.qIndex])) this.endQuestion();
  }

  // Consecutive correct answers on scored questions before index i (polls and voided skipped).
  streakBefore(p, i) {
    let n = 0;
    for (let k = i - 1; k >= 0; k--) {
      if (this.questions[k].type !== 'quiz' || this.voided.has(k)) continue;
      if (p.answers[k] && p.answers[k].correct) n++;
      else break;
    }
    return n;
  }

  closedUpTo() { return this.state === 'question' ? this.qIndex - 1 : this.qIndex; }

  score(p) {
    let s = 0;
    p.answers.forEach((a, k) => { if (a && !this.voided.has(k)) s += a.points; });
    return s;
  }

  streak(p) { return this.streakBefore(p, this.closedUpTo() + 1); }

  leaderboard() {
    const showDelta = this.state !== 'question';
    const rows = this.activePlayers().map((p) => {
      const a = p.answers[this.qIndex];
      return {
        id: p.id,
        name: p.name,
        score: this.score(p),
        streak: this.streak(p),
        delta: showDelta && a && !this.voided.has(this.qIndex) ? a.points : 0,
        connected: p.connected,
      };
    });
    rows.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    rows.forEach((r, i) => { r.rank = i > 0 && r.score === rows[i - 1].score ? rows[i - 1].rank : i + 1; });
    return rows;
  }

  distribution() {
    const q = this.question;
    if (!q) return null;
    const counts = q.options.map(() => 0);
    for (const p of this.activePlayers()) {
      const a = p.answers[this.qIndex];
      if (a) counts[a.choice]++;
    }
    return counts;
  }

  answeredCount() {
    return this.activePlayers().filter((p) => p.answers[this.qIndex]).length;
  }

  // ── views ──
  questionView() {
    const q = this.question;
    if (!q) return null;
    const open = this.state === 'question';
    return {
      type: q.type,
      text: q.text,
      options: q.options,
      timeLimit: q.timeLimit,
      remainingMs: open ? Math.max(0, this.deadline - this.now()) : 0,
      correct: open || q.type === 'poll' ? null : q.correct,
      explanation: open ? '' : q.explanation,
      voided: this.voided.has(this.qIndex),
    };
  }

  hostView() {
    const board = this.leaderboard();
    const q = this.question;
    // Quiz answers stay hidden during the question so a screen glance can't give them away.
    const showBars = this.state !== 'question' || (q && q.type === 'poll');
    return {
      pin: this.pin,
      title: this.title,
      state: this.state,
      qIndex: this.qIndex,
      total: this.questions.length,
      isLastQuestion: this.isLastQuestion,
      auto: { enabled: this.auto.enabled, paused: this.auto.paused, nextInMs: this.auto.deadline ? Math.max(0, this.auto.deadline - this.now()) : 0 },
      players: this.activePlayers().map((p) => ({ id: p.id, name: p.name, connected: p.connected })),
      playerCount: this.activePlayers().length,
      answeredCount: q ? this.answeredCount() : 0,
      question: this.questionView(),
      distribution: q && showBars ? this.distribution() : null,
      leaderboard: board,
    };
  }

  // Time until the next question (or final results) while auto-advance runs, else null.
  // Reveal is followed by the leaderboard except after a poll or the last question.
  nextWait() {
    if (!this.auto.deadline || (this.state !== 'reveal' && this.state !== 'leaderboard')) return null;
    const left = Math.max(0, this.auto.deadline - this.now());
    const { revealMs, leaderboardMs } = this.timing;
    if (this.state === 'leaderboard') return { leftMs: left, totalMs: revealMs + leaderboardMs };
    const after = this.question.type === 'quiz' && !this.isLastQuestion ? leaderboardMs : 0;
    return { leftMs: left + after, totalMs: revealMs + after };
  }

  playerView(p) {
    const board = this.leaderboard();
    const mine = board.find((r) => r.id === p.id) || { score: 0, rank: board.length, streak: 0 };
    const q = this.question;
    const a = q ? p.answers[this.qIndex] : null;
    const view = {
      state: this.state,
      qIndex: this.qIndex,
      total: this.questions.length,
      playerCount: board.length,
      me: { name: p.name, score: mine.score, rank: mine.rank, streak: mine.streak },
      question: null,
      myChoice: a ? a.choice : null,
      result: null,
      wait: this.nextWait(),
    };
    if (q && this.state !== 'lobby' && this.state !== 'final') {
      view.question = { type: q.type, text: q.text, options: q.options, timeLimit: q.timeLimit, remainingMs: this.state === 'question' ? Math.max(0, this.deadline - this.now()) : 0 };
    }
    if (this.state === 'reveal' || this.state === 'leaderboard') {
      const voided = this.voided.has(this.qIndex);
      view.result = {
        answered: !!a,
        correct: q.type === 'quiz' ? !!(a && a.correct) : null,
        points: a && !voided ? a.points : 0,
        correctIndex: q.type === 'quiz' ? q.correct : null,
        voided,
      };
    }
    return view;
  }

  resultsCsv() {
    const esc = (v) => {
      let s = String(v == null ? '' : v);
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheets running formulas
      return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const head = ['rank', 'index_number', 'score', 'correct', 'answered'];
    this.questions.forEach((q, i) => head.push(`Q${i + 1}${q.type === 'poll' ? ' (poll)' : ''}${this.voided.has(i) ? ' (voided)' : ''}`));
    const lines = [head.map(esc).join(',')];
    const byId = new Map(this.activePlayers().map((p) => [p.id, p]));
    for (const row of this.leaderboard()) {
      const p = byId.get(row.id);
      const answered = p.answers.filter(Boolean).length;
      const correct = p.answers.filter((a, k) => a && a.correct && !this.voided.has(k)).length;
      const cells = [row.rank, p.name, row.score, correct, answered];
      this.questions.forEach((q, i) => {
        const a = p.answers[i];
        cells.push(!a ? '' : `${'ABCD'[a.choice]}${q.type === 'quiz' ? (a.correct ? ' ✓' : ' ✗') : ''}`);
      });
      lines.push(cells.map(esc).join(','));
    }
    return lines.join('\r\n');
  }
}

module.exports = { Game, cleanName, ANSWER_GRACE_MS, MAX_POINTS, MIN_POINTS, STREAK_BONUS };
