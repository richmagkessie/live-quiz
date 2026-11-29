'use strict';
// Host screen: create a game from a CSV, run the lobby, questions, reveals,
// leaderboards and the final podium. Meant for a projector or big screen.
(() => {
  const app = document.getElementById('app');
  const connEl = document.getElementById('conn');
  const toastEl = document.getElementById('toast');
  const KEY = 'lq-host';

  let session = store(KEY); // { pin, hostToken }
  let meta = null;          // { joinUrl, qr }
  let view = null;
  let screenKey = '';
  let board = null;

  loadConfig('Host');
  const qTimer = countdown((left, total) => {
    const n = document.getElementById('timer-num'), b = document.getElementById('timer-bar');
    if (n) n.textContent = Math.ceil(left / 1000);
    if (b) b.style.transform = `scaleX(${total ? left / total : 0})`;
  });
  const autoTimer = countdown((left) => {
    const n = document.getElementById('autonext');
    if (n && !(view && view.auto.paused)) n.textContent = left > 0 ? `Moving on in ${Math.ceil(left / 1000)}s` : '';
  });

  const socket = io({ reconnectionDelayMax: 3000 });
  socket.on('connect', () => {
    connEl.classList.add('hidden');
    if (!session) return;
    socket.emit('host:resume', session, (res) => {
      if (!res || !res.ok) { session = null; store(KEY, null); renderSetup(res && res.error); return; }
      meta = res;
      if (view) { screenKey = ''; render(); }
    });
  });
  socket.on('disconnect', () => connEl.classList.remove('hidden'));
  socket.on('host:state', (v) => {
    if (!session || v.pin !== session.pin) return; // ignore an older game
    view = v;
    render();
  });

  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => toastEl.classList.add('hidden'), 3500);
  }
  function send(event, payload) {
    socket.emit(event, payload || {}, (res) => { if (res && !res.ok) toast(res.error || 'That did not work.'); });
  }

  // ── setup ──
  function renderSetup(error) {
    qTimer.stop(); autoTimer.stop();
    view = null; screenKey = ''; board = null;
    let file = null;
    const pw = el('input', { type: 'password', placeholder: 'Host password', autocomplete: 'current-password', required: true });
    const title = el('input', { placeholder: 'e.g. GCP refresher, Day 2', maxlength: '80' });
    const fileInput = el('input', { type: 'file', accept: '.csv,text/csv' });
    const fileLabel = el('span', {}, el('b', {}, 'Choose your questions file'), el('br'), el('span', { class: 'small muted' }, 'or drop the .csv here'));
    const drop = el('label', { class: 'drop' }, fileInput, fileLabel);
    const pick = (f) => {
      if (!f) return;
      file = f;
      fileLabel.replaceChildren(el('b', {}, f.name), el('br'), el('span', { class: 'small muted' }, `${Math.ceil(f.size / 1024)} KB · click to change`));
    };
    fileInput.addEventListener('change', () => pick(fileInput.files[0]));
    ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
    drop.addEventListener('drop', (e) => pick(e.dataTransfer.files[0]));

    const auto = el('input', { type: 'checkbox', checked: true });
    const errs = el('div', { class: 'errors', role: 'alert' }, error ? el('p', { class: 'error' }, error) : null);
    const btn = el('button', { class: 'btn primary big', type: 'submit' }, 'Create game');

    const form = el('form', {
      class: 'card setup',
      onsubmit: async (e) => {
        e.preventDefault();
        errs.replaceChildren();
        if (!file) return errs.append(el('p', { class: 'error' }, 'Choose your questions file (.csv).'));
        if (file.size > 1_000_000) return errs.append(el('p', { class: 'error' }, 'That file is over 1 MB. Is it the right file?'));
        const csv = await file.text();
        btn.disabled = true; btn.textContent = 'Creating…';
        socket.emit('host:create', { password: pw.value, title: title.value, csv, auto: auto.checked }, (res) => {
          btn.disabled = false; btn.textContent = 'Create game';
          if (!res || !res.ok) {
            const list = (res && res.errors) || [];
            errs.replaceChildren(el('p', { class: 'error' }, (res && res.error) || 'Could not create the game.'), list.length ? el('ul', {}, list.map((m) => el('li', {}, m))) : null, list.length ? el('p', { class: 'small muted', style: { marginTop: '8px' } }, 'Fix these in your spreadsheet, save as CSV again, and re-upload.') : null);
            return;
          }
          meta = res;
          session = { pin: res.pin, hostToken: res.hostToken };
          store(KEY, session);
        });
      },
    },
      el('h1', {}, brand(appName), el('span', { class: 'muted', style: { fontWeight: 600 } }, '· Host')),
      el('label', { class: 'f' }, 'Password', pw),
      el('label', { class: 'f' }, 'Quiz title', title),
      el('div', { class: 'f' }, el('span', {}, 'Questions file (CSV)'), drop),
      el('label', { class: 'check' }, auto, el('span', {}, el('b', { style: { color: 'var(--text)' } }, 'Auto-advance. '), 'Show each answer for 6 seconds and the leaderboard for 10, then continue. You can pause any time.')),
      el('p', { class: 'small muted' }, 'Fill in the template in Excel or Google Sheets, then save as "CSV UTF-8". ', el('a', { href: '/question-template.csv', download: 'question-template.csv', style: { color: 'var(--accent)' } }, 'Download the template')),
      btn, errs);
    app.replaceChildren(el('div', { class: 'stage' }, form));
    applyName();
    pw.focus();
  }

  // ── rendering ──
  // Rebuild the screen only when the step changes; otherwise update counts in place.
  function render() {
    if (!view) return;
    const v = view;
    const key = [v.state, v.qIndex, v.question && v.question.voided, v.auto.paused].join('|');
    if (key !== screenKey || v.state === 'lobby') { screenKey = key; buildScreen(v); }
    else liveUpdate(v);
  }

  function header(v) {
    const playing = v.state !== 'lobby' && v.state !== 'final';
    return el('header', { class: 'hbar' }, brand(appName), el('span', { class: 'htitle' }, v.title), el('span', { class: 'hpin' }, `PIN ${formatPin(v.pin)}`),
      el('span', { class: 'hactions' },
        playing && v.auto.enabled ? el('button', { class: `btn small${v.auto.paused ? ' primary' : ''}`, id: 'pausebtn', title: 'Shortcut: P', onclick: () => send('host:pause', { paused: !v.auto.paused }) }, v.auto.paused ? '▶ Resume' : '⏸ Pause') : null,
        el('button', { class: 'btn small ghost', title: 'Fullscreen (F)', 'aria-label': 'Toggle fullscreen', onclick: toggleFullscreen }, fullscreenIcon()),
        playing ? el('button', { class: 'btn small ghost', onclick: () => confirm('End the game now and show the final results?') && send('host:endGame') }, 'End game') : null));
  }

  function buildScreen(v) {
    qTimer.stop(); autoTimer.stop(); board = null;
    const q = v.question;
    let body;

    if (v.state === 'lobby') {
      const url = meta ? meta.joinUrl.replace(/^https?:\/\//, '').replace(/\/?\?pin=.*$/, '') : '';
      body = el('div', { class: 'lobby' },
        el('div', { class: 'card join-panel' },
          el('p', { class: 'muted' }, 'Join on your phone at'),
          el('p', { class: 'join-url' }, url),
          el('p', { class: 'muted' }, 'with the game PIN'),
          el('p', { class: 'big-pin' }, formatPin(v.pin)),
          meta ? el('img', { class: 'qr', src: meta.qr, alt: 'QR code: scan to join with the PIN filled in' }) : null,
          el('p', { class: 'small muted' }, 'or scan to join instantly')),
        el('div', { class: 'card players-panel' },
          el('h2', {}, v.playerCount ? `${plural(v.playerCount, 'player')} in` : 'Waiting for players…'),
          el('div', { class: 'chips' }, v.players.length
            ? v.players.map((p) => el('button', { class: `chip${p.connected ? '' : ' offline'}`, title: `Remove ${p.name}`, onclick: () => confirm(`Remove ${p.name} from the game?`) && send('host:kick', { playerId: p.id }) }, p.name))
            : el('p', { class: 'waiting' }, 'Names appear here as people join. Click a name to remove it.')),
          el('div', { class: 'controls' }, el('span', { class: 'small muted', style: { marginRight: 'auto' } }, `${plural(v.total, 'question')} ready`),
            el('button', { class: 'btn primary big', disabled: !v.playerCount, onclick: () => send('host:next') }, 'Start quiz ▶'))));
    } else if (v.state === 'question') {
      const options = q.type === 'poll'
        ? el('div', { id: 'bars', class: 'bars' })
        : el('div', { class: 'options' }, q.options.map((o, i) => el('div', { class: `option opt-${i}` }, shape(i), el('span', {}, o))));
      body = el('div', { class: 'qwrap', style: { display: 'flex', flexDirection: 'column', gap: '20px' } },
        el('div', { class: 'qmeta' },
          el('span', {}, `Question ${v.qIndex + 1} of ${v.total}`, q.type === 'poll' ? el('span', { class: 'tag' }, 'Poll') : null),
          el('span', { id: 'timer-num', class: 'timer-num', role: 'timer' }),
          el('span', { style: { display: 'flex', gap: '12px', alignItems: 'center' } }, el('span', { id: 'answered' }, answered(v)), el('button', { class: 'btn small', onclick: () => send('host:endQuestion') }, 'End now'))),
        el('div', { class: 'timer' }, el('div', { id: 'timer-bar', class: 'timer-bar' })),
        el('h1', { class: 'qtext' }, q.text),
        q.type === 'poll' ? options : el('div', { class: 'qsplit' }, options, el('div', { class: 'live' }, el('h3', {}, 'Live leaderboard'), el('ol', { id: 'board', class: 'board compact' }))));
    } else if (v.state === 'reveal') {
      const label = v.isLastQuestion ? 'Final results 🏆' : q.type === 'poll' ? 'Next question ▶' : 'Leaderboard ▶';
      body = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '18px' } },
        el('div', { class: 'qmeta' }, el('span', {}, `Question ${v.qIndex + 1} of ${v.total}`, q.type === 'poll' ? el('span', { class: 'tag' }, 'Poll results') : null, q.voided ? el('span', { class: 'tag warn' }, 'Voided') : null), el('span', {}, answered(v))),
        el('h1', { class: 'qtext' }, q.text),
        el('div', { id: 'bars', class: 'bars' }),
        q.explanation ? el('div', { class: 'card explain' }, el('strong', {}, q.type === 'poll' ? 'Talking point: ' : 'Why: '), q.explanation) : null,
        el('div', { class: 'controls' },
          q.type === 'quiz' && !q.voided ? el('button', { class: 'btn ghost', onclick: () => confirm('Void this question? Everyone loses the points from it.') && send('host:void') }, 'Void question') : null,
          el('button', { class: 'btn primary big', onclick: () => send('host:next') }, label)));
    } else if (v.state === 'leaderboard') {
      body = el('div', { class: 'board-wrap', style: { display: 'flex', flexDirection: 'column', gap: '20px' } },
        el('h1', { class: 'lbtitle' }, `Leaderboard after question ${v.qIndex + 1}`),
        el('ol', { id: 'board', class: 'board large' }),
        el('div', { class: 'controls' }, el('button', { class: 'btn primary big', onclick: () => send('host:next') }, v.isLastQuestion ? 'Final results 🏆' : 'Next question ▶')));
    } else if (v.state === 'final') {
      const lb = v.leaderboard;
      const step = (p, place) => p
        ? el('div', { class: `step p${place}` }, el('div', { class: 'pname' }, p.name), el('div', { class: 'pscore' }, `${p.score} pts`), el('div', { class: 'block' }, ['🥇', '🥈', '🥉'][place - 1]))
        : el('div', { class: `step p${place} empty` }, el('div', { class: 'block' }));
      body = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '22px' } },
        el('h1', { class: 'lbtitle' }, '🏆 Final results'),
        el('div', { class: 'podium' }, step(lb[1], 2), step(lb[0], 1), step(lb[2], 3)),
        lb.length > 3 ? el('ol', { class: 'board large board-wrap' }, lb.slice(3).map((p) => el('li', { class: 'row' }, el('span', { class: 'rank' }, p.rank), el('span', { class: 'name' }, p.name), el('span'), el('span'), el('span', { class: 'score' }, p.score)))) : null,
        el('div', { class: 'controls', style: { justifyContent: 'center' } },
          session ? el('a', { class: 'btn', href: `/api/results/${v.pin}?token=${encodeURIComponent(session.hostToken)}` }, '⬇ Download results (CSV)') : null,
          el('button', { class: 'btn ghost', onclick: () => { if (confirm('Start a new game? Download the results first if you need them.')) { store(KEY, null); session = null; meta = null; renderSetup(); } } }, 'New game')));
    }

    app.replaceChildren(header(v), el('div', { class: 'stage' }, body));
    applyName();

    if (v.state === 'question') qTimer.start(q.remainingMs, q.timeLimit * 1000);
    const controls = app.querySelector('.stage .controls');
    if (controls && v.auto.enabled && (v.state === 'reveal' || v.state === 'leaderboard')) {
      controls.prepend(el('span', { id: 'autonext', class: 'autonext' }, v.auto.paused ? 'Auto-advance paused. Press Next when ready.' : ''));
      if (!v.auto.paused && v.auto.nextInMs > 0) autoTimer.start(v.auto.nextInMs);
    }
    const list = document.getElementById('board');
    if (list) board = animatedBoard(list);
    liveUpdate(v);
  }

  const answered = (v) => `${v.answeredCount} / ${v.playerCount} answered`;

  function liveUpdate(v) {
    const a = document.getElementById('answered');
    if (a) a.textContent = answered(v);
    const bars = document.getElementById('bars');
    if (bars && v.distribution) drawBars(bars, v.question, v.distribution);
    if (board) board.update(v.state === 'question' ? v.leaderboard.slice(0, 8) : v.leaderboard.slice(0, 10));
  }

  function drawBars(box, q, counts) {
    const total = counts.reduce((s, n) => s + n, 0), max = Math.max(1, ...counts);
    const reveal = q.correct != null;
    if (box.children.length !== q.options.length) {
      box.replaceChildren(...q.options.map((o, i) => el('div', { class: `barrow opt-${i}${reveal && q.correct !== i ? ' dim' : ''}${reveal && q.correct === i ? ' correct' : ''}` },
        shape(i), el('span', { class: 'bartext' }, o, reveal && q.correct === i ? el('span', { class: 'tick' }, '  ✓') : null),
        el('div', { class: 'bartrack' }, el('div', { class: 'barfill' })), el('span', { class: 'barcount' }, '0'))));
    }
    [...box.children].forEach((row, i) => {
      row.querySelector('.barfill').style.width = `${(counts[i] / max) * 100}%`;
      row.querySelector('.barcount').textContent = `${counts[i]} · ${total ? Math.round((counts[i] / total) * 100) : 0}%`;
    });
  }

  // Leaderboard rows glide to their new positions (FLIP: First, Last, Invert, Play).
  function animatedBoard(list) {
    const rows = new Map();
    return {
      update(entries) {
        const first = new Map();
        rows.forEach((node, id) => first.set(id, node.getBoundingClientRect().top));
        const keep = new Set(entries.map((e) => e.id));
        rows.forEach((node, id) => { if (!keep.has(id)) { node.remove(); rows.delete(id); } });
        entries.forEach((e) => {
          let node = rows.get(e.id);
          if (!node) {
            node = el('li', { class: 'row' }, el('span', { class: 'rank' }), el('span', { class: 'name' }), el('span', { class: 'streak' }), el('span', { class: 'delta' }), el('span', { class: 'score' }));
            rows.set(e.id, node);
          }
          node.classList.toggle('top1', e.rank === 1 && e.score > 0);
          node.querySelector('.rank').textContent = e.rank;
          node.querySelector('.name').textContent = e.name;
          node.querySelector('.streak').textContent = e.streak > 1 ? `🔥 ${e.streak}` : '';
          const d = node.querySelector('.delta'), text = e.delta > 0 ? `+${e.delta}` : '';
          if (d.textContent !== text) { d.textContent = text; if (text) { node.classList.remove('pop'); void node.offsetWidth; node.classList.add('pop'); } }
          node.querySelector('.score').textContent = e.score;
          list.append(node); // appending in order sorts the list
        });
        rows.forEach((node, id) => {
          const was = first.get(id);
          if (was === undefined) return;
          const dy = was - node.getBoundingClientRect().top;
          if (!dy) return;
          node.style.transition = 'none';
          node.style.transform = `translateY(${dy}px)`;
          requestAnimationFrame(() => { node.style.transition = 'transform .5s cubic-bezier(.2,.8,.2,1)'; node.style.transform = ''; });
        });
      },
    };
  }

  function fullscreenIcon() {
    const svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    const p = document.createElementNS(SVGNS, 'path');
    p.setAttribute('d', 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5');
    svg.append(p);
    return svg;
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
  }

  // Presenter keys: Space or → = next step, P = pause/resume, F = fullscreen.
  document.addEventListener('keydown', (e) => {
    if (!view || e.target.closest('input, textarea, select') || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'p' && document.getElementById('pausebtn')) { e.preventDefault(); document.getElementById('pausebtn').click(); }
    else if (k === 'f') { e.preventDefault(); toggleFullscreen(); }
    else if (e.key === ' ' || e.key === 'ArrowRight') {
      const btn = app.querySelector('.controls .btn.primary');
      if (btn && !btn.disabled) { e.preventDefault(); btn.click(); }
    }
  });

  if (!session) renderSetup();
})();
