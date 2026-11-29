'use strict';
// Player phone view: join with PIN + name, answer, see results.
(() => {
  const app = document.getElementById('app');
  const meEl = document.getElementById('me');
  const connEl = document.getElementById('conn');
  const KEY = 'lq-player';
  const urlPin = (new URLSearchParams(location.search).get('pin') || '').replace(/\D/g, '').slice(0, 6);

  document.getElementById('brand').append(brand());
  loadConfig();

  let session = store(KEY); // { pin, token, name }
  if (session && urlPin && session.pin !== urlPin) session = null; // a link to a new game starts fresh
  let view = null;
  let sending = false;
  const timer = countdown((left, total) => {
    const t = document.getElementById('ptimer');
    if (!t) return;
    t.style.setProperty('--p', `${total ? (left / total) * 100 : 0}%`);
    t.firstChild.textContent = Math.ceil(left / 1000);
  });

  const socket = io({ reconnectionDelayMax: 3000 });
  socket.on('connect', () => {
    connEl.classList.add('hidden');
    if (session) {
      socket.emit('player:resume', { pin: session.pin, token: session.token }, (res) => {
        if (!res || !res.ok) { forget(); renderJoin(res && res.error); }
      });
    }
  });
  socket.on('disconnect', () => connEl.classList.remove('hidden'));
  socket.on('player:state', (v) => { view = v; sending = false; render(); });
  socket.on('player:kicked', () => {
    forget();
    screen('🚪', 'You were removed from the game', 'Ask the host if this was a mistake.', el('button', { class: 'btn', onclick: () => renderJoin() }, 'Join again'));
  });
  socket.on('player:replaced', () => {
    view = null;
    screen('📱', 'Playing on another screen', 'This game was opened in another tab or device.');
    socket.disconnect();
  });

  function forget() { session = null; view = null; store(KEY, null); meEl.textContent = ''; }

  function screen(emoji, title, text, extra, cls) {
    timer.stop();
    app.replaceChildren(el('div', { class: `card status ${cls || ''}` }, el('div', { class: 'big' }, emoji), el('h2', {}, title), text ? el('p', { class: 'muted' }, text) : null, extra ? el('div', { style: { marginTop: '16px' } }, extra) : null));
  }

  if (session) screen('⏳', 'Rejoining your game…', '');
  else renderJoin();

  function renderJoin(error) {
    timer.stop();
    meEl.textContent = '';
    const pinInput = el('input', { id: 'pin', inputmode: 'numeric', autocomplete: 'off', maxlength: '7', placeholder: 'Game PIN', 'aria-label': 'Game PIN', value: urlPin });
    const nameInput = el('input', { id: 'name', autocomplete: 'nickname', maxlength: '20', placeholder: 'Your name', 'aria-label': 'Your name', enterkeyhint: 'go' });
    const err = el('p', { class: 'error center', role: 'alert' }, error || '');
    const btn = el('button', { class: 'btn primary big', type: 'submit' }, "Let's go");
    const form = el('form', {
      class: 'card join',
      onsubmit: (e) => {
        e.preventDefault();
        const pin = pinInput.value.replace(/\D/g, '');
        const name = nameInput.value.trim();
        if (pin.length !== 6) { err.textContent = 'The game PIN has 6 digits.'; return; }
        if (!name) { err.textContent = 'Please enter your name.'; nameInput.focus(); return; }
        btn.disabled = true; err.textContent = '';
        socket.emit('player:join', { pin, name }, (res) => {
          btn.disabled = false;
          if (!res || !res.ok) { err.textContent = (res && res.error) || 'Could not join.'; return; }
          session = { pin: res.pin, token: res.token, name: res.name };
          store(KEY, session);
        });
      },
    },
      el('h1', {}, 'Join the quiz'),
      urlPin ? el('p', { class: 'pinnote' }, 'Game PIN ', el('b', {}, formatPin(urlPin))) : pinInput,
      nameInput, btn, err);
    app.replaceChildren(form);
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
      const msg = el('p', { class: 'error center' }, (res && res.error) || 'Answer not sent. Try again.');
      app.prepend(msg);
      setTimeout(() => msg.remove(), 3000);
    });
  }

  function render() {
    if (!view) return;
    const v = view, q = v.question;
    meEl.textContent = `${v.me.name} · ${v.me.score} pts`;
    timer.stop();

    if (v.state === 'lobby') return screen('✅', `You're in, ${v.me.name}!`, 'See your name on the big screen? The quiz starts soon.');

    const counter = q ? el('div', { class: 'qcount' }, el('span', {}, `Question ${v.qIndex + 1} of ${v.total}`, q.type === 'poll' ? el('span', { class: 'tag' }, 'Poll') : null), el('span', {}, `#${v.me.rank}`)) : null;

    if (v.state === 'question') {
      if (v.myChoice !== null) {
        app.replaceChildren(counter, el('div', { class: `card locked opt-${v.myChoice}` },
          el('div', { class: 'chosen' }, shape(v.myChoice)),
          el('h2', {}, q.type === 'poll' ? 'Vote recorded' : 'Answer locked in'),
          el('p', { class: 'muted' }, 'Waiting for everyone else…')));
        return;
      }
      app.replaceChildren(
        counter,
        el('div', { id: 'ptimer', class: 'ptimer', role: 'timer' }, el('span', {}, '')),
        el('p', { class: 'ptext' }, q.text),
        el('div', { class: `answers${q.options.length === 2 ? ' two' : ''}` },
          q.options.map((o, i) => el('button', { class: `answer opt-${i}`, onclick: () => answer(i), disabled: sending, 'aria-label': `${LETTERS[i]}: ${o}` }, shape(i), el('span', {}, o)))),
      );
      timer.start(q.remainingMs, q.timeLimit * 1000);
      return;
    }

    if (v.state === 'reveal' || v.state === 'leaderboard') {
      const r = v.result;
      const rank = el('p', { class: 'rankline' }, 'You are ', el('b', {}, `#${v.me.rank}`), ` of ${v.playerCount} · `, el('b', {}, `${v.me.score} pts`));
      const answerName = r.correctIndex != null ? `${LETTERS[r.correctIndex]}: ${q.options[r.correctIndex]}` : '';
      let box;
      if (q.type === 'poll') box = statusBox('🗳️', r.answered ? 'Thanks for voting' : 'No vote this time', 'See how everyone voted on the big screen.');
      else if (r.voided) box = statusBox('🚫', 'Question voided', 'No points for anyone on this one.');
      else if (!r.answered) box = statusBox('⏱️', "Time's up", `Correct answer: ${answerName}`, 'wrong');
      else if (r.correct) box = statusBox('🎉', 'Correct!', v.me.streak > 1 ? `🔥 ${v.me.streak} in a row` : '', 'right', `+${r.points}`);
      else box = statusBox('💭', 'Not this time', `Correct answer: ${answerName}`, 'wrong');
      app.replaceChildren(counter, box, rank);
      return;
    }

    if (v.state === 'final') {
      const medal = ['🥇', '🥈', '🥉'][v.me.rank - 1] || '🏁';
      screen(medal, `You finished #${v.me.rank} of ${v.playerCount}`, `${v.me.score} points. Thanks for playing!`,
        el('button', { class: 'btn', onclick: () => { forget(); renderJoin(); } }, 'Join another game'));
      store(KEY, null);
    }
  }

  function statusBox(emoji, title, text, cls, pts) {
    return el('div', { class: `card status ${cls || ''}` }, el('div', { class: 'big' }, emoji), el('h2', {}, title), pts ? el('p', { class: 'pts' }, pts) : null, text ? el('p', { class: 'muted' }, text) : null);
  }
})();
