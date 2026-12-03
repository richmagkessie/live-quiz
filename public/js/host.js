'use strict';
// Host screen: create a quiz from a CSV, run the lobby, questions, reveals,
// leaderboards and the final podium. Meant for a projector or big screen.
(() => {
  const app = document.getElementById('app');
  const connEl = document.getElementById('conn');
  const toastEl = document.getElementById('toast');
  const KEY = 'lq-host';
  const LAST = 'lq-host-last'; // the quiz left with Home, so the host can return to it

  let session = store(KEY); // { pin, hostToken }
  let meta = null;          // { joinUrl, qr }
  let view = null;
  let screenKey = '';
  let board = null;
  let pickFile = null;
  let zoom = Math.min(1.6, Math.max(0.8, Number(store('lq-zoom')) || 1)); // text size, remembered on this computer

  loadConfig('Host');
  const qTimer = countdown((left, total) => {
    const n = document.getElementById('timer-num'), b = document.getElementById('timer-bar');
    if (n) n.textContent = Math.ceil(left / 1000);
    if (b) b.style.transform = `scaleX(${total ? left / total : 0})`;
  });
  const autoTimer = countdown((left, total) => {
    const bar = document.getElementById('load-bar'), n = document.getElementById('load-num'), skip = document.getElementById('skip');
    if (bar) bar.style.transform = `scaleX(${total ? 1 - left / total : 1})`;
    if (n) n.textContent = left > 0 ? Math.ceil(left / 1000) : '…';
    // A skip sent just as the quiz moves on by itself would skip the next step too.
    if (skip) skip.disabled = left < 500;
  });

  const socket = io({ reconnectionDelayMax: 3000 });
  socket.on('connect', () => {
    connEl.classList.add('hidden');
    if (!session) return;
    socket.emit('host:resume', session, (res) => {
      if (!res || !res.ok) { session = null; store(KEY, null); renderSetup(res && say(res.error)); return; }
      meta = res;
      if (view) { screenKey = ''; render(); }
    });
  });
  socket.on('disconnect', () => connEl.classList.remove('hidden'));
  socket.on('host:state', (v) => {
    if (!session || v.pin !== session.pin) return; // ignore an older quiz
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
    socket.emit(event, payload || {}, (res) => { if (res && !res.ok) toast(say(res.error) || 'That did not work.'); });
  }

  // ── setup ──
  function renderSetup(error) {
    qTimer.stop(); autoTimer.stop();
    view = null; screenKey = ''; board = null;
    let file = null;
    const last = store(LAST);
    const pw = el('input', { type: 'password', autocomplete: 'current-password', 'aria-describedby': 'pw-error' });
    const title = el('input', { maxlength: '80' });
    const fileInput = el('input', { type: 'file', accept: '.xlsx,.csv,text/csv', class: 'sr' });
    const fileLabel = el('span', { class: 'droptext' }, uploadIcon(), el('span', {}, el('b', {}, 'Choose file'), ' or drag and drop'));
    const drop = el('label', { class: 'drop' }, fileInput, fileLabel);
    const isExcel = (f) => /\.xlsx$/i.test(f.name);
    const isQuestions = (f) => isExcel(f) || /\.csv$/i.test(f.name) || f.type === 'text/csv';
    const pick = (f) => {
      if (!f) return;
      if (!isQuestions(f)) { errs.replaceChildren(el('p', { class: 'error' }, 'Please choose an Excel (.xlsx) or .csv file.')); return false; }
      errs.replaceChildren();
      file = f;
      drop.classList.add('has-file');
      fileLabel.replaceChildren(el('span', { class: 'fname' }, `✓ ${f.name}`), el('span', { class: 'change' }, 'Change'));
      announce(`${f.name} selected`);
      return true;
    };
    pickFile = pick; // files dropped anywhere on the page land here
    fileInput.addEventListener('change', () => pick(fileInput.files[0]));

    const auto = el('input', { type: 'checkbox', checked: true });
    const pwErr = el('p', { class: 'error', id: 'pw-error', role: 'alert' });
    const errs = el('div', { class: 'errors', role: 'alert' }, error ? el('p', { class: 'error' }, error) : null);
    const btn = el('button', { class: 'btn primary big', type: 'submit' }, 'Create quiz');

    const form = el('form', {
      class: 'card setup',
      onsubmit: async (e) => {
        e.preventDefault();
        errs.replaceChildren(); pwErr.textContent = '';
        if (!pw.value) { pwErr.textContent = 'Enter the host password.'; pw.focus(); return; }
        if (!file) return errs.append(el('p', { class: 'error' }, 'Choose your questions file.'));
        if (file.size > (isExcel(file) ? 5_000_000 : 1_000_000)) return errs.append(el('p', { class: 'error' }, 'That file is too big. Is it the right file?'));
        btn.disabled = true; btn.textContent = 'Creating…';
        let csv, offset = 0;
        try {
          if (isExcel(file)) ({ csv, offset } = await workbookToCsv(file));
          else csv = await file.text();
        } catch (err) {
          btn.disabled = false; btn.textContent = 'Create quiz';
          return errs.replaceChildren(el('p', { class: 'error' }, err.message || 'That file could not be read.'));
        }
        socket.emit('host:create', { password: pw.value, title: title.value, csv, auto: auto.checked }, (res) => {
          btn.disabled = false; btn.textContent = 'Create quiz';
          if (!res || !res.ok) {
            if (res && /password/i.test(res.error)) { pwErr.textContent = `${res.error} Please try again.`; pw.select(); return; }
            const list = (res && res.errors) || [];
            errs.replaceChildren(...[el('p', { class: 'error' }, (res && say(res.error)) || 'Could not create the quiz.'), list.length ? el('ul', {}, list.map((m) => el('li', {}, say(m).replace(/^Row (\d+)/, (t, n) => `Row ${Number(n) + offset}`)))) : null, list.length ? el('p', { class: 'small muted', style: { marginTop: '8px' } }, 'Fix these in your file, save it and choose it again.') : null].filter(Boolean));
            return;
          }
          meta = res;
          session = { pin: res.pin, hostToken: res.hostToken };
          store(KEY, session);
          chosen = { q: -1, i: -1 };
        });
      },
    },
      el('h1', {}, 'Set up your quiz'),
      last ? el('p', { class: 'forgot back' }, `Quiz ${formatPin(last.pin)} is still open. `, el('button', { type: 'button', class: 'linkbtn', onclick: () => returnTo(last) }, 'Return to it')) : null,
      el('div', {}, el('label', { class: 'f' }, 'Password', pw), pwErr),
      el('div', {}, drop, errs),
      el('details', { class: 'more' }, el('summary', {}, 'Options'),
        el('label', { class: 'f' }, 'Quiz title', title),
        el('label', { class: 'check' }, auto, el('span', {}, 'Move on automatically'))),
      btn,
      el('p', { class: 'forgot' }, 'Forgot your password? ', smallLink('/reset', 'Reset')),
      el('p', { class: 'forgot' }, 'No questions file? ', el('a', { href: '/question-template.xlsx', download: 'markIt-questions.xlsx', title: 'Fill it in with Excel, save it, then drop it here' }, 'Get the template')));
    app.replaceChildren(el('div', { class: 'stage' }, el('div', { class: 'welcome' },
      el('div', { class: 'intro' }, brand(appName), el('p', { class: 'tagline' }, 'made for the ', el('b', {}, 'whole class'))),
      form, agreement('creating a quiz'))), siteFooter());
    applyZoom();
    applyName();
    pw.focus();
  }

  // Back to the setup screen. The quiz itself carries on and can be reopened.
  function goHome(v) {
    const playing = v.state !== 'lobby' && v.state !== 'final';
    if (playing && !confirm('Go back to the setup screen? The quiz keeps running, and you can return to it.')) return;
    store(LAST, session);
    store(KEY, null);
    session = null; meta = null;
    announce('');
    renderSetup();
  }
  function returnTo(last) {
    session = last;
    socket.emit('host:resume', last, (res) => {
      store(LAST, null);
      if (!res || !res.ok) { session = null; renderSetup(res && say(res.error)); return; }
      store(KEY, last);
      meta = res;
      if (view) { screenKey = ''; render(); }
    });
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
        el('button', { class: 'btn small', onclick: () => goHome(v) }, 'Home'),
        playing && v.auto.enabled ? el('button', { class: `btn small${v.auto.paused ? ' primary' : ''}`, id: 'pausebtn', title: 'Shortcut: P', onclick: () => send('host:pause', { paused: !v.auto.paused }) }, v.auto.paused ? '▶ Resume' : '⏸ Pause') : null,
        el('button', { class: 'btn small ghost', title: 'Fullscreen (F)', 'aria-label': 'Toggle fullscreen', onclick: toggleFullscreen }, fullscreenIcon()),
        playing ? el('button', { class: 'btn small ghost', onclick: () => confirm('End the quiz now and show the final results?') && send('host:endGame') }, 'End quiz') : null));
  }

  function buildScreen(v) {
    pickFile = null; // dropping files only makes sense on the setup screen
    qTimer.stop(); autoTimer.stop(); board = null;
    const q = v.question;
    let body;

    if (v.state === 'lobby') {
      const url = meta ? meta.joinUrl.replace(/^https?:\/\//, '').replace(/\/?\?pin=.*$/, '') : '';
      body = el('div', { class: 'lobby' },
        el('div', { class: 'card join-panel' },
          el('div', {}, el('p', { class: 'lead' }, 'On your phone, go to'),
            el('p', { class: 'join-url' }, url),
            el('p', { class: 'lead' }, 'or scan this code')),
          meta ? el('img', { class: 'qr', src: meta.qr, alt: 'QR code: scan to join with the PIN filled in' }) : null,
          el('div', { class: 'pinbox' }, el('p', { class: 'lead' }, 'Quiz PIN'), el('p', { class: 'big-pin' }, formatPin(v.pin)))),
        el('div', { class: 'card players-panel' },
          el('h1', {}, v.playerCount ? `${plural(v.playerCount, 'player')} in` : 'Welcome! Come on in'),
          el('div', { class: 'chips' }, v.players.length
            ? v.players.map((p) => el('button', { class: `chip${p.connected ? '' : ' offline'}`, title: `Remove ${p.name}`, 'aria-label': `Remove ${p.name}${p.connected ? '' : ' (disconnected)'}`, onclick: () => confirm(`Remove ${p.name} from the quiz?`) && send('host:kick', { playerId: p.id }) }, p.name))
            : el('p', { class: 'waiting' }, 'Index numbers appear here as people join.')),
          el('div', { class: 'controls' }, el('span', { class: 'small muted', style: { marginRight: 'auto' } }, `${plural(v.total, 'question')} ready`),
            el('button', { class: 'btn primary big', disabled: !v.playerCount, onclick: () => send('host:next') }, 'Start quiz ▶'))));
    } else if (v.state === 'question') {
      const options = q.type === 'poll'
        ? el('div', { id: 'bars', class: 'bars' })
        : el('div', { class: 'options' }, q.options.map((o, i) => el('button', { class: `option opt-${i}`, type: 'button', 'data-pick': i, onclick: () => choose(v.qIndex, i) }, radio(), badge(i), el('span', {}, o))));
      body = el('div', { class: 'qwrap', style: { display: 'flex', flexDirection: 'column', gap: '20px' } },
        el('div', { class: 'qmeta' },
          el('span', {}, `Question ${v.qIndex + 1} of ${v.total}`, q.type === 'poll' ? el('span', { class: 'tag' }, 'Poll') : null),
          el('span', { id: 'timer-num', class: 'timer-num', role: 'timer' }),
          el('span', { style: { display: 'flex', gap: '12px', alignItems: 'center' } }, el('span', { id: 'answered' }, answered(v)), el('button', { class: 'btn small', onclick: () => send('host:endQuestion') }, 'End now'))),
        el('div', { class: 'timer' }, el('div', { id: 'timer-bar', class: 'timer-bar' })),
        el('h1', { class: 'qtext' }, q.text),
        q.type === 'poll' ? options : el('div', { class: 'qsplit' }, options, el('div', { class: 'live' }, el('h2', {}, 'Live leaderboard'), el('ol', { id: 'board', class: 'board compact' }))));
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
      body = el('div', { class: 'board-wrap', style: { display: 'flex', flexDirection: 'column', gap: '14px' } },
        el('h1', { class: 'lbtitle' }, 'Leaderboard'),
        el('div', { class: 'lb' }, podium(v.leaderboard), el('div', { class: 'lbpanel' }, el('ol', { id: 'board', class: 'board rich' }))),
        el('div', { class: 'controls' }, el('button', { class: 'btn primary big', onclick: () => send('host:next') }, v.isLastQuestion ? 'Final results 🏆' : 'Next question ▶')));
    } else if (v.state === 'final') {
      // Top 5 only: nobody is shown in last place to the room. The CSV has everyone.
      body = el('div', { class: 'board-wrap final', style: { display: 'flex', flexDirection: 'column', gap: '14px' } },
        el('h1', { class: 'lbtitle' }, 'Well done, everyone!'),
        el('div', { class: 'lb' }, podium(v.leaderboard), el('div', { class: 'lbpanel' }, el('ol', { id: 'board', class: 'board rich' }))),
        el('div', { class: 'controls', style: { justifyContent: 'center' } },
          session ? resultsButton(v) : null,
          el('button', { class: 'btn ghost', onclick: () => { if (confirm('Start a new quiz? Download the results first if you need them.')) { store(KEY, null); session = null; meta = null; renderSetup(); } } }, 'New quiz')));
    }

    app.replaceChildren(header(v), el('div', { class: 'stage' }, v.state === 'lobby' ? body : el('div', { class: 'card sheet' }, body)));
    applyName();
    applyZoom();
    announce(v.state === 'lobby' ? '' : v.state === 'question' ? `Question ${v.qIndex + 1}. ${q.text}`
      : v.state === 'reveal' ? (q.correct != null ? `Correct answer: ${LETTERS[q.correct]}, ${q.options[q.correct]}` : 'Poll results')
        : v.state === 'final' ? 'Final results' : 'Leaderboard');

    if (v.state === 'question') qTimer.start(q.remainingMs, q.timeLimit * 1000);
    const controls = app.querySelector('.stage .controls');
    if (controls && v.auto.enabled && (v.state === 'reveal' || v.state === 'leaderboard')) {
      const next = controls.querySelector('.btn.primary');
      if (v.auto.paused) controls.prepend(el('span', { class: 'autonext' }, 'Paused'));
      else if (v.auto.nextInMs > 0) {
        // Hands-free: a loading bar fills, then the quiz moves on. Skip is there if needed.
        const what = v.state === 'reveal' && v.isLastQuestion ? 'Final results' : v.state === 'reveal' && q.type === 'quiz' ? 'Leaderboard' : 'Next question';
        next.replaceWith(el('button', { id: 'skip', class: 'skip', onclick: () => send('host:next') }, 'Skip'));
        controls.prepend(el('div', { class: 'loading' }, el('span', { class: 'spin', 'aria-hidden': 'true' }), el('span', {}, `${what} in `, el('span', { id: 'load-num', class: 'load-num' }))));
        controls.before(el('div', { class: 'loadtrack', 'aria-hidden': 'true' }, el('div', { id: 'load-bar', class: 'loadbar' })));
        autoTimer.start(v.auto.nextInMs);
      }
    }
    const list = document.getElementById('board');
    if (list) board = animatedBoard(list, list.classList.contains('rich'));
    liveUpdate(v);
  }

  const answered = (v) => `${v.answeredCount} / ${v.playerCount} answered`;

  function liveUpdate(v) {
    const a = document.getElementById('answered');
    if (a) a.textContent = answered(v);
    const bars = document.getElementById('bars');
    if (bars && v.distribution) drawBars(bars, v.question, v.distribution);
    showChoice();
    if (board) board.update(v.leaderboard.slice(0, 5));
  }

  // The presenter can select an answer on the big screen to point at it. It stays
  // on this screen: it is not scored and says nothing about which answer is correct.
  let chosen = { q: -1, i: -1 };
  function choose(q, i) {
    chosen = chosen.q === q && chosen.i === i ? { q: -1, i: -1 } : { q, i };
    showChoice();
  }
  function showChoice() {
    app.querySelectorAll('[data-pick]').forEach((n) => {
      n.setAttribute('aria-pressed', String(!!view && chosen.q === view.qIndex && chosen.i === Number(n.dataset.pick)));
    });
  }

  function drawBars(box, q, counts) {
    const total = counts.reduce((s, n) => s + n, 0), max = Math.max(1, ...counts);
    const reveal = q.correct != null;
    if (box.children.length !== q.options.length) {
      const open = view && view.state === 'question';
      box.replaceChildren(...q.options.map((o, i) => el(open ? 'button' : 'div', { type: open ? 'button' : null, 'data-pick': open ? i : null, onclick: open ? () => choose(view.qIndex, i) : () => {}, class: `barrow opt-${i}${reveal && q.correct !== i ? ' dim' : ''}${reveal && q.correct === i ? ' correct' : ''}` },
        open ? radio() : null, badge(i), el('span', { class: 'bartext' }, o, reveal && q.correct === i ? el('span', { class: 'tick' }, '  ✓ Correct answer') : null),
        el('div', { class: 'bartrack' }, el('div', { class: 'barfill' })), el('span', { class: 'barcount' }, '0'))));
    }
    [...box.children].forEach((row, i) => {
      row.querySelector('.barfill').style.width = `${(counts[i] / max) * 100}%`;
      row.querySelector('.barcount').textContent = `${counts[i]} · ${total ? Math.round((counts[i] / total) * 100) : 0}%`;
    });
  }

  // Leaderboard rows glide to their new positions (FLIP: First, Last, Invert, Play).
  function crown() {
    const svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('viewBox', '0 0 40 26');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'crown');
    for (const [d, fill] of [['M4 22 2 6l9 7 9-12 9 12 9-7-2 16Z', '#ffcf4a'], ['M4 22h32v4H4Z', '#e39b12']]) {
      const p = document.createElementNS(SVGNS, 'path');
      p.setAttribute('d', d); p.setAttribute('fill', fill);
      svg.append(p);
    }
    return svg;
  }

  // Second, first, third. Equal scores share a place; nobody stands here on zero points.
  function podium(lb) {
    const top = lb.slice(0, 3).filter((p) => p.score > 0);
    if (!top.length) return null;
    return el('div', { class: 'pod' }, [top[1], top[0], top[2]].map((p) => (p
      ? el('div', { class: `pod-col r${p.rank}` },
        p.rank === 1 ? crown() : null,
        el('div', { class: 'pod-face' }, avatar(p.name)),
        el('p', { class: 'pod-name' }, p.name),
        el('div', { class: 'pod-block' }, el('span', {}, p.rank)))
      : el('div', { class: 'pod-col' }))));
  }

  function animatedBoard(list, rich) {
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
            node = el('li', { class: 'row' }, el('span', { class: 'rank' }), rich ? avatar(e.name) : null, el('span', { class: 'name' }), el('span', { class: 'streak' }), el('span', { class: 'delta' }), el('span', { class: 'score' }));
            rows.set(e.id, node);
          }
          node.classList.toggle('top1', e.rank === 1 && e.score > 0);
          node.querySelector('.rank').textContent = e.rank;
          if (rich) for (const n of [1, 2, 3]) node.classList.toggle(`medal${n}`, e.rank === n && e.score > 0);
          node.querySelector('.name').textContent = e.name;
          node.querySelector('.streak').textContent = e.streak > 1 ? `🔥 ${e.streak}` : '';
          const d = node.querySelector('.delta'), text = e.delta > 0 ? `+${e.delta}` : '';
          if (d.textContent !== text) { d.textContent = text; if (text) { node.classList.remove('pop'); void node.offsetWidth; node.classList.add('pop'); } }
          node.querySelector('.score').textContent = rich ? `${e.score} pts` : e.score;
          list.append(node); // appending in order sorts the list
        });
        rows.forEach((node, id) => {
          const was = first.get(id);
          if (was === undefined) return;
          const dy = (was - node.getBoundingClientRect().top) / zoom;
          if (!dy) return;
          node.style.transition = 'none';
          node.style.transform = `translateY(${dy}px)`;
          requestAnimationFrame(() => { node.style.transition = 'transform .5s cubic-bezier(.2,.8,.2,1)'; node.style.transform = ''; });
        });
      },
    };
  }

  function applyZoom() {
    const stage = app.querySelector('.stage');
    if (stage) { stage.style.zoom = zoom; stage.style.setProperty('--z', zoom); }
  }
  function setZoom(dir) {
    zoom = Math.min(1.6, Math.max(0.8, Math.round((zoom + dir * 0.1) * 10) / 10));
    store('lq-zoom', zoom);
    applyZoom();
  }

  function uploadIcon(path) {
    const svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(SVGNS, 'path');
    p.setAttribute('d', path || 'M12 16V5M7.5 9.5 12 5l4.5 4.5M5 19h14');
    svg.append(p);
    return svg;
  }

  function resultsButton(v) {
    const btn = el('button', { class: 'btn', onclick: async () => {
      btn.disabled = true; btn.textContent = 'Preparing…';
      try { await downloadResults(v.pin, session.hostToken, v.title); } catch (err) { toast(err.message || 'Could not prepare the results.'); }
      btn.disabled = false; btn.textContent = '⬇ Download results';
    } }, '⬇ Download results');
    return btn;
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

  // ── drop a file anywhere on the setup page ──
  const dropWord = el('p', { class: 'dz-title' });
  const dropHint = el('p', { class: 'dz-hint' });
  const tick = uploadIcon('M5 12.5 10 17.5 19 7');
  tick.setAttribute('class', 'dz-tick');
  const arrow = uploadIcon('M12 4v12M6.5 10.5 12 16l5.5-5.5');
  arrow.setAttribute('class', 'dz-arrow');
  const zone = el('div', { class: 'dz', 'aria-hidden': 'true' }, el('div', { class: 'dz-frame' }),
    el('div', { class: 'dz-mid' }, el('div', { class: 'dz-bubble' }, arrow, tick), dropWord, dropHint));
  document.body.append(zone);
  let dragTimer = 0, doneTimer = 0;
  const hideZone = () => { clearTimeout(dragTimer); zone.classList.remove('on', 'done'); };
  const hasFiles = (e) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');

  document.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); // without this the browser opens the file and leaves the page
    e.dataTransfer.dropEffect = pickFile ? 'copy' : 'none';
    if (!pickFile) return;
    clearTimeout(doneTimer);
    if (!zone.classList.contains('on') || zone.classList.contains('done')) {
      zone.classList.remove('done');
      dropWord.textContent = 'Drop it anywhere';
      dropHint.textContent = 'Your questions file (Excel or CSV)';
      zone.classList.add('on');
    }
    // Dragover repeats while a file is held here, so silence means it was cancelled.
    clearTimeout(dragTimer);
    dragTimer = setTimeout(hideZone, 1000);
  });
  document.addEventListener('dragleave', (e) => {
    if (!e.relatedTarget && !zone.classList.contains('done')) hideZone(); // left the window
  });
  document.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    clearTimeout(dragTimer);
    const f = e.dataTransfer.files[0];
    if (!pickFile || !f || !pickFile(f)) { hideZone(); return; }
    dropWord.textContent = 'Got it';
    dropHint.textContent = f.name;
    zone.classList.add('on', 'done');
    doneTimer = setTimeout(hideZone, 1000);
  });

  // Presenter keys: Space or → = next step, P = pause/resume, F = fullscreen, + and - = text size.
  document.addEventListener('keydown', (e) => {
    if (!view || e.target.closest('input, textarea, select') || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'p' && document.getElementById('pausebtn')) { e.preventDefault(); document.getElementById('pausebtn').click(); }
    else if (k === '+' || k === '=') { e.preventDefault(); setZoom(1); }
    else if (k === '-') { e.preventDefault(); setZoom(-1); }
    else if (k === 'f') { e.preventDefault(); toggleFullscreen(); }
    else if (e.key === ' ' || e.key === 'ArrowRight') {
      if (e.repeat) { e.preventDefault(); return; } // holding the key must not skip several steps
      const btn = app.querySelector('.controls .btn.primary, #skip');
      if (btn && !btn.disabled) { e.preventDefault(); btn.click(); }
    }
  });

  if (!session) renderSetup();
})();
