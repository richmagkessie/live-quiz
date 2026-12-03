'use strict';
// Shared helpers for the host and player pages.

// Build DOM nodes. Text always goes in as text nodes (never HTML), so player
// names and question text cannot inject markup.
function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'style') Object.assign(node.style, v);
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

let appName = 'markIt';
const LETTERS = ['A', 'B', 'C', 'D'];
const SHAPES = [
  'M12 3 22 20H2Z',                       // triangle
  'M12 2 22 12 12 22 2 12Z',              // diamond
  'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z', // circle
  'M4 4h16v16H4Z',                        // square
];
const SVGNS = 'http://www.w3.org/2000/svg';
function shape(i) {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(SVGNS, 'path');
  p.setAttribute('d', SHAPES[i]);
  svg.append(p);
  return el('span', { class: 'shape' }, svg);
}

// Letter + shape, so an answer is never identified by colour alone.
function badge(i) { return el('span', { class: 'badge', role: 'img', 'aria-label': LETTERS[i] }, LETTERS[i], shape(i)); }

// Empty radio ring; CSS fills it when its button is selected.
function radio() { return el('span', { class: 'radio', 'aria-hidden': 'true' }); }

// A friendly character drawn from the name, so each player keeps the same one all
// quiz. Abstract on purpose: it makes no guess about who the player is.
const AVATAR = [['#f4a6c8', '#7a2f6b'], ['#ffc857', '#a34b00'], ['#8fb8ff', '#2b3fa8'], ['#86e0c3', '#0f6b5c'], ['#ff9e80', '#9c2b1b'], ['#c9b3ff', '#55309c'], ['#b8e06c', '#3f6b12'], ['#7fdcf0', '#155f86']];
function avatar(name) {
  let h = 7;
  for (const ch of String(name)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  h = (h ^ (h >>> 12)) >>> 0;
  const [bg, body] = AVATAR[h % AVATAR.length];
  const bodies = ['M6 48V31a18 18 0 0 1 36 0v17Z', 'M8 48V22l8 6 8-8 8 8 8-6v26Z', 'M5 48c0-20 8-28 19-28s19 8 19 28Z', 'M9 48V25a6 6 0 0 1 6-6h18a6 6 0 0 1 6 6v23Z'];
  const mouths = ['M19 38q5 5 10 0', 'M19 37h10', 'M18 36q6 8 12 0Z', 'M20 38q4 3 9-1'];
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('viewBox', '0 0 48 48');
  svg.setAttribute('aria-hidden', 'true');
  const add = (tag, attrs) => {
    const n = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    svg.append(n);
  };
  add('rect', { width: 48, height: 48, fill: bg });
  add('path', { d: bodies[(h >>> 4) % 4], fill: body });
  for (const x of [18, 30]) {
    add('circle', { cx: x, cy: 30, r: 4.2, fill: '#fff' });
    add('circle', { cx: x + ((h >>> 8) % 3) - 1, cy: 30.5, r: 2, fill: '#111' });
  }
  add('path', { d: mouths[(h >>> 10) % 4], fill: (h >>> 10) % 4 === 2 ? '#fff' : 'none', stroke: '#fff', 'stroke-width': 2, 'stroke-linecap': 'round' });
  return el('span', { class: 'avatar' }, svg);
}

// Server messages from a server started before the wording change still say "game".
function say(msg) { return typeof msg === 'string' ? msg.replace(/\bGame\b/g, 'Quiz').replace(/\bgames\b/g, 'quizzes').replace(/\bgame\b/g, 'quiz') : msg; }

// Tell screen readers about a new step, once.
function announce(text) {
  const n = document.getElementById('sr');
  if (n && n.textContent !== text) n.textContent = text;
}

// Logo: the app name in a speech bubble.
function brand(name) {
  return el('span', { class: 'brand' }, el('span', { class: 'bubble' },
    el('span', { class: 'word', 'data-app-name': true }, name || appName)));
}

function store(key, value) {
  try {
    if (value === undefined) return JSON.parse(localStorage.getItem(key) || 'null');
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch { /* private mode: run without persistence */ }
  return null;
}

// Countdown based on "milliseconds remaining" from the server, so a phone's
// wrong clock cannot change anyone's timer.
function countdown(onTick) {
  let end = 0, raf = 0, total = 0;
  const tick = () => {
    const left = Math.max(0, end - performance.now());
    onTick(left, total);
    if (left > 0) raf = requestAnimationFrame(tick);
  };
  return {
    start(remainingMs, totalMs) { cancelAnimationFrame(raf); total = totalMs || remainingMs; end = performance.now() + remainingMs; tick(); },
    stop() { cancelAnimationFrame(raf); },
  };
}

function loadConfig(suffix) {
  return fetch('/api/config').then((r) => r.json()).then((c) => {
    // A server started before the rename still sends the old name; ignore it.
    if (c.appName && c.appName !== 'Live Quiz') appName = c.appName;
    document.querySelectorAll('[data-app-name]').forEach((n) => { n.textContent = appName; });
    document.title = appName + (suffix ? ' · ' + suffix : '');
  }).catch(() => {});
}
function applyName() { document.querySelectorAll('[data-app-name]').forEach((n) => { n.textContent = appName; }); }

// Small print under the main button. Links open in a new tab so a half-filled form is kept.
function smallLink(href, text) { return el('a', { href, target: '_blank', rel: 'noopener' }, text); }
function agreement(action) {
  return el('p', { class: 'legal' }, `By ${action}, you agree to our `,
    smallLink('/terms', 'Terms & Conditions'), ' and ', smallLink('/privacy', 'Privacy Policy'), '.');
}

function siteFooter() {
  return el('footer', { class: 'foot' }, smallLink('/terms', 'Terms & Conditions'), smallLink('/privacy', 'Privacy'), smallLink('/help', 'Help'));
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const formatPin = (pin) => String(pin).replace(/(\d{3})(\d{3})/, '$1 $2');
