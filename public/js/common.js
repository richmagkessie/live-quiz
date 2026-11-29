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

function brand(name) {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  const p = document.createElementNS(SVGNS, 'path');
  p.setAttribute('d', 'M13 2 4 14h7l-1 8 9-12h-7z');
  svg.append(p);
  return el('span', { class: 'brand' }, el('span', { class: 'mark' }, svg), el('span', { 'data-app-name': true }, name || 'Live Quiz'));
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

let appName = 'Live Quiz';
function loadConfig(suffix) {
  return fetch('/api/config').then((r) => r.json()).then((c) => {
    appName = c.appName || appName;
    document.querySelectorAll('[data-app-name]').forEach((n) => { n.textContent = appName; });
    document.title = appName + (suffix ? ' · ' + suffix : '');
  }).catch(() => {});
}
function applyName() { document.querySelectorAll('[data-app-name]').forEach((n) => { n.textContent = appName; }); }

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const formatPin = (pin) => String(pin).replace(/(\d{3})(\d{3})/, '$1 $2');
