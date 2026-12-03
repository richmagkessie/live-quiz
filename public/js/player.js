'use strict';
// Player phone view: join with PIN + index number, answer, see results.
(() => {
  const app = document.getElementById('app');
  const meEl = document.getElementById('me');
  const connEl = document.getElementById('conn');
  const KEY = 'lq-player';
  const urlPin = (new URLSearchParams(location.search).get('pin') || '').replace(/\D/g, '').slice(0, 6);

  document.getElementById('brand').append(brand());
  const foot = siteFooter();
  foot.append(el('a', { href: '/host' }, 'Host a quiz'));
  document.body.append(foot);
  loadConfig();

  let session = store(KEY); // { pin, token, name }
  if (session && urlPin && session.pin !== urlPin) session = null; // a link to a new quiz starts fresh
  let view = null;
  let sending = false;
  let shown = ''; // the question screen currently displayed
  const timer = countdown((left, total) => {
    const t = document.getElementById('ptimer');
    if (!t) return;
    t.style.setProperty('--p', `${total ? (left / total) * 100 : 0}%`);
    t.firstChild.textContent = Math.ceil(left / 1000);
  });

  // Progress bar shown while a player waits: drains to zero, or slides when the wait has no set length.
  const waitTimer = countdown((left, total) => {
    const w = document.getElementById('pwait');
    if (!w) return;
    w.querySelector('.fill').style.width = `${total ? (left / total) * 100 : 0}%`;
    const s = Math.ceil(left / 1000);
    w.querySelector('.secs').textContent = s ? `${s}s` : '';
  });
  function waitBar(label, leftMs, totalMs) {
    const timed = leftMs != null;
    const bar = el('div', { id: 'pwait', class: `waitbar${timed ? '' : ' open'}` },
      el('div', { class: 'waitlabel' }, el('span', {}, label), el('span', { class: 'secs', 'aria-hidden': 'true' })),
      el('div', { class: 'track', 'aria-hidden': 'true' }, el('div', { class: 'fill' })));
    if (timed) requestAnimationFrame(() => waitTimer.start(leftMs, totalMs));
    return bar;
  }

  const socket = io({ reconnectionDelayMax: 3000 });
  socket.on('connect', () => {
    connEl.classList.add('hidden');
    if (session) {
      socket.emit('player:resume', { pin: session.pin, token: session.token }, (res) => {
        if (!res || !res.ok) { forget(); renderJoin(res && say(res.error)); }
      });
    }
  });
  socket.on('disconnect', () => connEl.classList.remove('hidden'));
  socket.on('player:state', (v) => { view = v; sending = false; render(); });
  socket.on('player:kicked', () => {
    forget();
    screen('🚪', 'You were removed from the quiz', 'Ask the host if this was a mistake.', el('button', { class: 'btn', onclick: () => renderJoin() }, 'Join again'));
  });
  socket.on('player:replaced', () => {
    view = null;
    screen('📱', 'Playing on another screen', 'This quiz was opened in another tab or device.');
    socket.disconnect();
  });

  function forget() { session = null; view = null; store(KEY, null); meEl.textContent = ''; }

  function screen(emoji, title, text, extra, cls) {
    timer.stop();
    shown = '';
    announce([title, text].filter(Boolean).join('. '));
    app.replaceChildren(el('div', { class: `card status ${cls || ''}` }, el('div', { class: 'big' }, emoji), el('h1', {}, title), text ? el('p', { class: 'muted' }, text) : null, extra ? el('div', { style: { marginTop: '16px' } }, extra) : null));
  }

  if (session) screen('⏳', 'Rejoining your quiz…', '');
  else renderJoin();

  function renderJoin(error) {
    timer.stop();
    shown = '';
    meEl.textContent = '';
    const pinInput = el('input', { id: 'pin', inputmode: 'numeric', autocomplete: 'off', maxlength: '7', placeholder: '123 456', value: urlPin });
    const nameInput = el('input', { id: 'name', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', maxlength: '24', enterkeyhint: 'go' });
    const err = el('p', { class: 'error center', role: 'alert' }, error || '');
    const btn = el('button', { class: 'btn primary big', type: 'submit' }, "Let's go");
    const form = el('form', {
      class: 'card join',
      onsubmit: (e) => {
        e.preventDefault();
        const pin = pinInput.value.replace(/\D/g, '');
        const name = nameInput.value.trim();
        if (pin.length !== 6) { err.textContent = 'The quiz PIN has 6 digits.'; return; }
        if (!name) { err.textContent = 'Please enter your index number.'; nameInput.focus(); return; }
        btn.disabled = true; err.textContent = '';
        socket.emit('player:join', { pin, name }, (res) => {
          btn.disabled = false;
          if (!res || !res.ok) { err.textContent = (res && say(res.error)) || 'Could not join.'; return; }
          session = { pin: res.pin, token: res.token, name: res.name };
          store(KEY, session);
        });
      },
    },
      el('h1', {}, 'Join the quiz'),
      el('label', { class: 'f' }, 'Quiz PIN', pinInput),
      el('label', { class: 'f' }, 'Index number', nameInput),
      err, btn,
      el('p', { class: 'forgot' }, "Can't find the PIN? ", smallLink('/help', 'Get help')));
    app.replaceChildren(form, agreement('joining'));
    (urlPin ? nameInput : pinInput).focus();
  }

  function answer(i) {
    if (sending || !view || view.myChoice !== null) return;
    sending = true;
    const qIndex = view.qIndex;
    view.myChoice = i; // optimistic: show "locked in" immediately
    render();
    if (navigator.vibrate) navigator.vibrate(30);
    socket.emit('player:answer', { qIndex, choice: i }, (res) => {
      if (res && res.ok) return;
      sending = false;
      if (view && view.qIndex === qIndex && view.state === 'question') { view.myChoice = null; render(); }
      const msg = el('p', { class: 'error center' }, (res && say(res.error)) || 'Answer not sent. Try again.');
      app.prepend(msg);
      setTimeout(() => msg.remove(), 3000);
    });
  }

  function render() {
    if (!view) return;
    const v = view, q = v.question;
    meEl.textContent = `${v.me.name} · ${v.me.score} pts`;
    // Other people's answers also send updates. Leave this screen alone so taps,
    // keyboard focus and screen readers are not interrupted.
    const key = v.state === 'question' ? `${v.qIndex}|${v.myChoice}` : '';
    if (key && key === shown) return;
    shown = key;
    timer.stop();
    waitTimer.stop();

    if (v.state === 'lobby') return screen('✅', `You're in, ${v.me.name}!`, 'See your index number on the big screen? The quiz starts soon.');

    const counter = q ? el('div', { class: 'qcount' }, el('span', {}, `Question ${v.qIndex + 1} of ${v.total}`, q.type === 'poll' ? el('span', { class: 'tag' }, 'Poll') : null)) : null;

    if (v.state === 'question') {
      if (v.myChoice !== null) {
        announce(`Answer ${LETTERS[v.myChoice]} received: ${q.options[v.myChoice]}`);
        app.replaceChildren(counter, el('div', { class: `card locked opt-${v.myChoice}` },
          el('div', { class: 'chosen' }, badge(v.myChoice)),
          el('h1', {}, q.type === 'poll' ? 'Vote recorded' : 'Got it, thank you!'),
          el('p', { class: 'muted' }, 'Waiting for everyone else…')),
          waitBar('Time left for others', q.remainingMs, q.timeLimit * 1000));
        return;
      }
      announce(`Question ${v.qIndex + 1}. ${q.text}`);
      app.replaceChildren(
        counter,
        el('div', { id: 'ptimer', class: 'ptimer', role: 'timer' }, el('span', {}, '')),
        el('h1', { class: 'ptext' }, q.text),
        el('div', { class: `answers${q.options.length === 2 ? ' two' : ''}` },
          q.options.map((o, i) => el('button', { class: `answer option opt-${i}`, onclick: () => answer(i), disabled: sending }, radio(), badge(i), el('span', {}, o)))),
      );
      timer.start(q.remainingMs, q.timeLimit * 1000);
      return;
    }

    if (v.state === 'reveal' || v.state === 'leaderboard') {
      const r = v.result;
      // Rank is shown only as good news, so nobody is told they are last.
      const top = v.me.rank <= 3 && v.me.score > 0;
      const rank = el('p', { class: 'rankline' }, top ? `You are #${v.me.rank} with ${v.me.score} pts` : `You have ${v.me.score} pts`);
      const answerName = r.correctIndex != null ? `${LETTERS[r.correctIndex]}: ${q.options[r.correctIndex]}` : '';
      let box;
      if (q.type === 'poll') box = statusBox('🗳️', r.answered ? 'Thanks for voting' : 'No vote this time', 'See how everyone voted on the big screen.');
      else if (r.voided) box = statusBox('🚫', 'Question voided', 'No points for anyone on this one.');
      else if (!r.answered) box = statusBox('⏱️', "Time ran out, and that's okay", `The answer is ${answerName}`, 'wrong');
      else if (r.correct) box = statusBox('🎉', 'Correct!', v.me.streak > 1 ? `🔥 ${v.me.streak} in a row` : '', 'right', `+${r.points}`);
      else box = statusBox('💡', 'Good try, keep going!', `The answer is ${answerName}`, 'wrong');
      const more = v.qIndex + 1 < v.total;
      const label = more ? 'Next question coming up' : 'Final results coming up';
      app.replaceChildren(counter, box, rank, v.wait ? waitBar(label, v.wait.leftMs, v.wait.totalMs) : waitBar(`${label} when the host is ready`));
      return;
    }

    if (v.state === 'final') {
      const medal = (v.me.score > 0 && ['🥇', '🥈', '🥉'][v.me.rank - 1]) || '👏';
      screen(medal, medal !== '👏' ? `You finished #${v.me.rank}!` : `Well played, ${v.me.name}!`, `${v.me.score} points. Thanks for playing!`,
        el('button', { class: 'btn', onclick: () => { forget(); renderJoin(); } }, 'Join another quiz'));
      store(KEY, null);
    }
  }

  function statusBox(emoji, title, text, cls, pts) {
    announce([title, pts, text].filter(Boolean).join('. '));
    return el('div', { class: `card status ${cls || ''}` }, el('div', { class: 'big' }, emoji), el('h1', {}, title), pts ? el('p', { class: 'pts' }, pts) : null, text ? el('p', { class: 'muted' }, text) : null);
  }
})();
