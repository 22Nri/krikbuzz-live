'use strict';
const $ = (id) => document.getElementById(id);
const MATCH = 'demo';
const state = { lastSeq: 0, ws: null, retry: 0, open: [], picked: new Map(), user: null, token: null, signup: false };

// Storage can fail in private mode, so wrap it.
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } },
};

async function api(path, body) {
  const headers = { 'content-type': 'application/json' };
  if (state.token) headers.authorization = `Bearer ${state.token}`;
  const res = await fetch(`/api${path}`, body ? { method: 'POST', headers, body: JSON.stringify(body) } : { headers });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && state.token) setSession(null);
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// textContent only: user text is never treated as HTML.
function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

// ---------- Scoreboard and feed ----------
function showScore(b) {
  const s = b.score;
  $('team').textContent = `${s.battingTeam} · Innings ${s.innings}`;
  $('runs').textContent = `${s.runs}/${s.wickets}`;
  $('overs').textContent = `(${s.overs} ov)`;
  $('rate').textContent = `Run rate ${s.runRate.toFixed(2)}${s.target ? ` · Target ${s.target}` : ''}`;
}

function addBall(b) {
  if (b.seq <= state.lastSeq) return; // duplicate
  state.lastSeq = b.seq;
  const label = b.wicket ? 'W' : b.extra ? { wide: 'Wd', noball: 'Nb', legbye: 'Lb' }[b.extra] : String(b.runs);
  const li = el('li');
  li.dataset.seq = b.seq;
  li.append(el('span', `${b.over - 1}.${b.ball}`, 'ov'), el('span', label, `chip ${b.wicket ? 'w' : `b${b.runs}`}`),
    el('span', b.commentary || `${b.bowler} to ${b.batter}`, 'line'));
  $('feed').prepend(li);
  while ($('feed').children.length > 120) $('feed').lastChild.remove();
  $('feed-empty').hidden = true;
  showScore(b);
  if (b.wicket || b.runs >= 4 || b.overComplete) $('announce').textContent = `${label === 'W' ? 'Wicket' : `${b.runs} runs`}. Score ${b.score.runs} for ${b.score.wickets}, ${b.score.overs} overs.`;
  updateOpen(b);
}

// ---------- Predictions ----------
let openTimer;
function updateOpen(b) {
  // A first ball locks that over, so ask the server what is open now.
  if (b.ball !== 1 && !b.overComplete) return;
  clearTimeout(openTimer);
  openTimer = setTimeout(() => api(`/matches/${MATCH}`).then((d) => { state.open = d.open; renderPredict(); }).catch(() => {}), 200);
}

const keyOf = (o) => `${o.game}-${o.innings}-${o.over}`;
function renderPredict() {
  const target = state.open[0];
  const picked = target && state.picked.get(keyOf(target));
  $('predict-title').textContent = target ? `Runs in over ${target.over} of innings ${target.innings}?` : 'No over open right now';
  for (const button of document.querySelectorAll('[data-bucket]')) {
    button.disabled = !target || Boolean(picked);
    button.setAttribute('aria-pressed', String(picked === button.dataset.bucket));
    button.textContent = picked === button.dataset.bucket ? `✓ ${button.dataset.bucket}` : button.dataset.bucket;
  }
}

document.querySelectorAll('[data-bucket]').forEach((button) => button.addEventListener('click', async () => {
  if (!state.token) return openAuth();
  const target = state.open[0];
  try {
    await api(`/matches/${MATCH}/predictions`, { innings: target.innings, over: target.over, bucket: button.dataset.bucket });
    state.picked.set(keyOf(target), button.dataset.bucket);
    $('predict-msg').textContent = `Saved: ${button.dataset.bucket} for over ${target.over}.`;
  } catch (err) {
    $('predict-msg').textContent = err.message;
  }
  renderPredict();
}));

function renderLeaders(rows) {
  $('board-empty').hidden = rows.length > 0;
  $('leaders').replaceChildren(...rows.map((r) => el('li', `${r.rank}. ${r.name}${r.userId === state.user?.id ? ' (you)' : ''}: ${r.points} pts from ${r.played} over(s)`)));
}

// ---------- Chat ----------
const seenChat = new Set();
function addChat(m) {
  if (seenChat.has(m.id)) return;
  seenChat.add(m.id);
  const li = el('li');
  li.append(el('strong', `${m.name}: `), el('span', m.text));
  $('messages').append(li);
  while ($('messages').children.length > 100) $('messages').firstChild.remove();
  $('messages').scrollTop = $('messages').scrollHeight;
  $('chat-empty').hidden = true;
}

$('chat-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!state.token) return openAuth();
  const input = $('chat-text');
  $('chat-msg').textContent = '';
  try {
    addChat((await api(`/matches/${MATCH}/chat`, { text: input.value })).message);
    input.value = '';
  } catch (err) {
    $('chat-msg').textContent = err.message;
  }
});

// ---------- Ask (text and voice) ----------
async function ask() {
  if (!state.token) return openAuth();
  const out = $('answer');
  out.hidden = false;
  out.textContent = 'Checking the scorebook…';
  try {
    out.textContent = (await api(`/matches/${MATCH}/ask`, { question: $('ask-text').value })).answer;
  } catch (err) {
    out.textContent = err.message;
  }
}
$('ask-form').addEventListener('submit', (e) => { e.preventDefault(); ask(); });

const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
if (Speech) {
  $('voice').hidden = false;
  $('voice').addEventListener('click', () => {
    const rec = new Speech();
    rec.lang = 'en-IN';
    rec.onresult = (e) => { $('ask-text').value = e.results[0][0].transcript; ask(); };
    rec.onerror = () => { $('answer').hidden = false; $('answer').textContent = 'Could not hear you. Type the question instead.'; };
    rec.start();
  });
}

// ---------- Summary ----------
function showSummary(s) {
  if (!s) return;
  const list = el('ul');
  list.append(...s.highlights.map((h) => el('li', `• ${h}`)));
  $('summary').replaceChildren(el('h2', `Innings ${s.innings} summary`), el('p', s.text), list);
  $('summary').hidden = false;
}

// ---------- Live connection ----------
function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?matchId=${MATCH}&since=${state.lastSeq}`);
  state.ws = ws;
  ws.onopen = () => {
    state.retry = 0;
    $('conn').textContent = '● Live';
    api(`/matches/${MATCH}/chat`).then((d) => d.messages.forEach(addChat)).catch(() => {});
  };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'ball') addBall(m);
    else if (m.type === 'commentary') { const line = document.querySelector(`#feed li[data-seq="${m.seq}"] .line`); if (line) line.textContent = m.text; }
    else if (m.type === 'chat') addChat(m.message);
    else if (m.type === 'leaderboard') renderLeaders(m.leaderboard);
    else if (m.type === 'summary') showSummary(m.summary);
  };
  ws.onclose = () => {
    $('conn').textContent = navigator.onLine ? 'Reconnecting…' : 'Offline';
    const delay = Math.min(10000, 500 * 2 ** state.retry++) + Math.random() * 500; // jitter avoids a reconnect stampede
    setTimeout(connect, delay);
  };
}

async function load() {
  $('error').hidden = true;
  try {
    const data = await api(`/matches/${MATCH}`);
    data.balls.forEach(addBall);
    state.lastSeq = data.lastSeq;
    state.open = data.open;
    showSummary(data.summary);
    renderPredict();
    renderLeaders((await api(`/matches/${MATCH}/leaderboard`)).leaderboard);
    store.set('scorecard', data);
    connect();
  } catch (err) {
    $('error').hidden = false;
    $('error').firstElementChild.textContent = `Could not load the match: ${err.message}.`;
    const saved = store.get('scorecard');
    if (saved) { saved.balls.forEach(addBall); $('conn').textContent = 'Offline copy'; state.lastSeq = 0; }
  }
}
$('error').querySelector('button').addEventListener('click', () => { $('feed').replaceChildren(); state.lastSeq = 0; load(); });

// Keep the offline scorecard fresh.
setInterval(() => { if (navigator.onLine) api(`/matches/${MATCH}`).then((d) => store.set('scorecard', d)).catch(() => {}); }, 30000);

// ---------- Tabs (arrow keys work too) ----------
const tabs = [...document.querySelectorAll('[role="tab"]')];
function selectTab(tab) {
  for (const t of tabs) {
    t.setAttribute('aria-selected', String(t === tab));
    t.tabIndex = t === tab ? 0 : -1;
    $(t.getAttribute('aria-controls')).hidden = t !== tab;
  }
}
tabs.forEach((t, i) => {
  t.addEventListener('click', () => selectTab(t));
  t.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const next = tabs[(i + step + tabs.length) % tabs.length];
    selectTab(next);
    next.focus();
  });
});
selectTab(tabs[0]);

// ---------- Auth ----------
function setSession(session) {
  state.token = session?.token || null;
  state.user = session?.user || null;
  state.picked.clear();
  store.set('session', session);
  $('account').textContent = state.user ? `Log out (${state.user.name})` : 'Log in';
  renderPredict();
}
function openAuth() { $('auth-msg').textContent = ''; $('auth').showModal(); }
$('account').addEventListener('click', () => (state.user ? setSession(null) : openAuth()));
$('auth-close').addEventListener('click', () => $('auth').close());
$('auth-switch').addEventListener('click', () => {
  state.signup = !state.signup;
  $('name-row').hidden = !state.signup;
  $('name').required = state.signup;
  $('auth-title').textContent = $('auth-submit').textContent = state.signup ? 'Sign up' : 'Log in';
  $('auth-switch').textContent = state.signup ? 'Have an account? Log in' : 'New here? Sign up';
});
$('auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    setSession(await api(`/auth/${state.signup ? 'signup' : 'login'}`, { email: $('email').value, password: $('password').value, name: $('name').value }));
    $('auth').close();
  } catch (err) {
    $('auth-msg').textContent = err.message;
  }
});

setSession(store.get('session'));
load();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
