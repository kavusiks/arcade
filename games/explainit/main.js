// Explain It UI and networking. The host runs the engine; players send actions and render what the host sends.
// Sessions are kept in sessionStorage so a refresh rejoins the same game in the same tab.
import { createGame, newGame, setOptions, setTeam, act, tick, leave, addPlayer, view, secretFor, TEAM_COLORS, TEAM_NAMES, SECONDS, TARGETS, MIN_PLAYERS, MAX_PLAYERS } from './engine.js?v=1795900431';

const $ = id => document.getElementById(id);
let libs = null;
function showErr(t) { $('err').textContent = t || ''; }
// Load networking separately so the buttons still work (and show errors) if it fails.
import('../../lib/lobby.js?v=1795900431')
  .then(m => { libs = m; if (!joinFromHash()) resume(); })
  .catch(e => showErr('Networking failed to load: ' + e.message + '. Check your connection and reload.'));

const MAX_SEAT_INDEX = 63; // players who leave keep their index

// ---------- helpers: everything from the network is untrusted ----------
const esc = t => String(t).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const int = (x, lo, hi) => { if (x === null || x === undefined || x === '') return null; const n = Number(x); return Number.isInteger(n) && n >= lo && n <= hi ? n : null; };
const rate = new Map(); // flood protection: at most 10 messages per second per peer
function tooFast(peer) {
  const now = Date.now(), r = rate.get(peer) || { t: now, n: 0 };
  if (now - r.t > 1000) { r.t = now; r.n = 0; }
  r.n++; rate.set(peer, r);
  return r.n > 10;
}
function cleanAction(a) {
  if (!a || typeof a !== 'object') return null;
  if (a.t === 'team') return TEAM_COLORS.includes(a.team) ? { t: 'team', team: a.team } : null;
  if (['start', 'got', 'skip', 'done'].includes(a.t)) return { t: a.t };
  if (a.t === 'toggle') { const index = int(a.index, 0, 500); return index === null ? null : { t: 'toggle', index }; }
  return null;
}

// ---------- session (survives refresh in the same tab) ----------
const SKEY = 'arcade-explainit-session';
function saveSession(o) { try { sessionStorage.setItem(SKEY, JSON.stringify(o)); } catch (e) {} }
function loadSession() { try { return JSON.parse(sessionStorage.getItem(SKEY)); } catch (e) { return null; } }
function clearSession() { try { sessionStorage.removeItem(SKEY); } catch (e) {} }
const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now());

// ---------- state ----------
let lobby = null, isHost = false, myName = '', myKey = '', pin = '', secret = '';
// host
let G = null, roster = new Map(), seatKey = [], seatPeer = [];
// player
let hostId = null, hostAway = false, seat = -1, V = null, mySecret = null, lobbyNames = [];
let err = '';
let inviteOpen = false;
let Vat = 0; // when the last state arrived, for the local countdown

function show(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.toggle('on', s.id === id));
}
function playerName() { return ($('name').value.trim() || 'Player').slice(0, 20); }

function openRoom() {
  lobby = libs.openLobby({ game: 'explainit', pin, secret, info: { name: myName, key: myKey, host: isHost } });
  lobby.on('message', onMessage);
  lobby.on('join', onPeerInfo);
  lobby.on('leave', onPeerLeave);
  lobby.on('status', () => { if (!isHost && !hostId) render(); });
}

// ---------- entering and leaving ----------
function hostGame() {
  if (!libs) { showErr('Still loading networking, try again in a moment.'); return; }
  myName = playerName(); myKey = newKey(); pin = libs.makePin(); secret = libs.makeSecret(); isHost = true; G = null;
  openRoom();
  saveHost();
  render();
}

// A join code looks like 4821-<22 chars>; it can be typed, pasted alone, or pasted as the full link.
const CODE_RE = /(\d{4})-([A-Za-z0-9]{22})/;
const joinLink = () => location.origin + location.pathname + location.search + '#join=' + pin + '-' + secret;

function joinGame(code) {
  const m = String(code || $('pinIn').value).trim().match(CODE_RE);
  if (!m) { $('pinIn').value = ''; $('pinIn').placeholder = 'Scan the QR code or paste the join link'; return; }
  if (!libs) { showErr('Still loading networking, try again in a moment.'); return; }
  myName = playerName(); myKey = newKey(); pin = m[1]; secret = m[2]; isHost = false;
  saveSession({ role: 'player', pin, secret, name: myName, key: myKey });
  openRoom();
  render();
}

// Opened from a join link or QR code: fill in the code, then remove the secret from the address bar.
// Someone who came from a join link or QR code only sees the name box and the Join button.
function setJoining(on) {
  document.documentElement?.classList.toggle('joining', on);
  $('joinBtn')?.classList.toggle('ghost', !on);
}

function joinFromHash() {
  const m = location.hash.match(/^#join=(\d{4}-[A-Za-z0-9]{22})$/);
  setJoining(false);
  if (!m) return false;
  history.replaceState(null, '', location.pathname + location.search);
  const s = loadSession();
  if (s && s.pin + '-' + s.secret === m[1]) return false; // same game as this tab's session: just resume
  if (s && s.role === 'host') return false;                // never kick a host out of their own game
  $('pinIn').value = m[1];                                  // pre-fill; the player adds a name and presses Join
  setJoining(true);
  $('joinHint').textContent = 'You are joining game ' + m[1].slice(0, 4) + '. Type your name and press Join.';
  $('name').focus();
  return true;
}

// After a refresh: rejoin the same room with the same identity.
function resume() {
  const s = loadSession();
  if (!s || !s.pin || !s.key || !s.secret) return;
  pin = s.pin; secret = s.secret; myName = s.name || 'Player'; myKey = s.key; isHost = s.role === 'host';
  if (isHost) {
    G = s.G || null;
    seatKey = Array.isArray(s.seatKey) ? s.seatKey : [];
    seatPeer = seatKey.map(() => null); // players reconnect with new peer ids
  }
  openRoom();
  if (isHost && G) update(); else render();
}

function saveHost() { saveSession({ role: 'host', pin, secret, name: myName, key: myKey, G, seatKey }); }

function cancelGame() {
  if (!confirm('Cancel the game for everyone?')) return;
  lobby.broadcast({ t: 'cancel' });
  setTimeout(() => reset('You cancelled the game.'), 300); // give the message time to go out
}

function exitGame() {
  if (!confirm('Leave the game?')) return;
  if (hostId) lobby.send({ t: 'leave', key: myKey }, hostId);
  setTimeout(() => reset('You left the game.'), 300);
}

function leaveOrCancel() { isHost ? cancelGame() : exitGame(); }

function reset(message) {
  setJoining(false);
  clearSession();
  try { if (lobby) lobby.leave(); } catch (e) {}
  lobby = null; secret = ''; G = null; V = null; hostId = null; hostAway = false; seat = -1; mySecret = null;
  roster = new Map(); seatKey = []; seatPeer = []; lobbyNames = []; err = '';
  document.body.dataset.phase = '';
  show('join');
  showErr(message);
}

// ---------- peer events ----------
function onPeerInfo(id, p) {
  // Players: when the host appears (also after the host refreshes), ask for our seat and the state.
  if (!isHost && p.host && !hostId) {
    hostId = id; hostAway = false;
    lobby.send({ t: 'sync', key: myKey, name: myName }, id);
    render();
  }
}

function onPeerLeave(id) {
  if (isHost) {
    if (!G) {
      for (const [k, r] of roster) if (r.peerId === id) roster.delete(k);
      broadcastLobby(); render();
    } else {
      const i = seatPeer.indexOf(id);
      if (i >= 0) { seatPeer[i] = null; update(); } // seat is kept; they can come back
    }
  } else if (id === hostId) {
    hostId = null; hostAway = true; render();
  }
}

// ---------- messages ----------
function onMessage(m, from) {
  if (!m || typeof m !== 'object') return;
  if (isHost) { if (!tooFast(from)) hostMessage(m, from); return; } // only players are rate-limited
  if (from !== hostId) return; // players only listen to the host
  switch (m.t) {
    case 'lobby': lobbyNames = Array.isArray(m.names) ? m.names.slice(0, MAX_PLAYERS).map(x => String(x).slice(0, 30)) : []; break;
    case 'you': { const s = int(m.seat, 0, MAX_SEAT_INDEX); if (s !== null) seat = s; break; }
    case 'state': { const v = cleanView(m.v); if (v) { V = v; Vat = Date.now(); err = ''; } break; }
    case 'secret': mySecret = cleanSecret(m.s); break;
    case 'error': err = String(m.err).slice(0, 120); break;
    case 'full': reset('That game is full.'); return;
    case 'cancel': reset('The host cancelled the game.'); return;
  }
  render();
}

function hostMessage(m, from) {
  const key = String(m.key ?? '').slice(0, 40);
  if (m.t === 'sync' && key) {
    const name = String(m.name ?? '').slice(0, 20) || 'Player';
    if (!G) {
      if (!roster.has(key) && roster.size >= MAX_PLAYERS - 1) { lobby.send({ t: 'full' }, from); return; }
      roster.set(key, { peerId: from, name });
      broadcastLobby(); render();
    } else {
      let i = seatKey.indexOf(key);
      if (i < 0) { // a newcomer joins the smallest team straight away
        i = addPlayer(G, name);
        if (i < 0) { lobby.send({ t: 'full' }, from); return; }
        seatKey[i] = key;
      }
      seatPeer[i] = from;
      lobby.send({ t: 'you', seat: i }, from);
      update();
    }
  } else if (m.t === 'leave') {
    if (!G) {
      if (roster.get(key)?.peerId === from) { roster.delete(key); broadcastLobby(); render(); }
    } else {
      const i = seatPeer.indexOf(from);
      if (i > 0) { leave(G, i); seatKey[i] = null; seatPeer[i] = null; update(); }
    }
  } else if (m.t === 'move' && G) {
    const i = seatPeer.indexOf(from);
    const a = cleanAction(m.a);
    if (i <= 0 || !a) return;
    const r = hostAct(i, a);
    if (!r.ok) lobby.send({ t: 'error', err: r.err }, from);
    else update();
  }
}

function broadcastLobby() {
  const names = [myName + ' (host)', ...[...roster.values()].map(r => r.name)];
  lobby.broadcast({ t: 'lobby', names });
}

// ---------- host game flow ----------
function readOptions() {
  return { teamCount: Number($('teamCount').value), lang: $('lang').value, seconds: Number($('seconds').value), target: Number($('target').value), penalty: $('penalty').checked };
}

function startGame() {
  const entries = [...roster.entries()].slice(0, MAX_PLAYERS - 1);
  if (entries.length + 1 < MIN_PLAYERS) { err = 'You need at least ' + MIN_PLAYERS + ' players (including you).'; render(); return; }
  const names = [myName, ...entries.map(e => e[1].name)];
  seatKey = [myKey, ...entries.map(e => e[0])];
  seatPeer = [null, ...entries.map(e => e[1].peerId)];
  G = createGame(names, readOptions());
  seatPeer.forEach((id, i) => { if (id) lobby.send({ t: 'you', seat: i }, id); });
  update();
}

function beginGame() {
  if (!G) return;
  setOptions(G, { teamCount: Number($('teamCount2').value), lang: $('lang2').value, seconds: Number($('seconds2').value), target: Number($('target2').value), penalty: $('penalty2').checked });
  const r = newGame(G);
  if (!r.ok) { err = r.err; render(); return; }
  update();
}

function changeTeams() {
  if (!G) return;
  setOptions(G, { teamCount: Number($('teamCount2').value) });
  update();
}

// The host checks the clock: when time is up, the turn moves to review.
setInterval(() => {
  if (isHost && G && tick(G, Date.now())) update();
  else if ((isHost && G) || V) renderClock();
}, 500);

function update() {
  err = '';
  saveHost();
  render();
  lobby.broadcast({ t: 'state', v: view(G, Date.now()) });
  seatPeer.forEach((id, i) => { if (id) lobby.send({ t: 'secret', s: secretFor(G, i) }, id); });
}

const hostAct = (i, a) => (a.t === 'team' ? setTeam(G, i, a.team) : act(G, i, a, Date.now()));

function cleanView(v) {
  if (!v || !Array.isArray(v.players) || v.players.length < 1 || v.players.length > MAX_SEAT_INDEX + 1) return null;
  const n = v.players.length;
  const T = x => (TEAM_COLORS.includes(x) ? x : '');
  const scores = {};
  if (v.scores && typeof v.scores === 'object') TEAM_COLORS.forEach(t => { if (t in v.scores) scores[t] = int(v.scores[t], 0, 1e6) ?? 0; });
  return {
    phase: ['teams', 'ready', 'turn', 'review', 'over'].includes(v.phase) ? v.phase : 'teams',
    round: int(v.round, 0, 1e6) ?? 0, lang: v.lang === 'no' ? 'no' : 'en',
    seconds: SECONDS.includes(v.seconds) ? v.seconds : 60, target: TARGETS.includes(v.target) ? v.target : 30,
    penalty: !!v.penalty, teamCount: [2, 3, 4].includes(v.teamCount) ? v.teamCount : 2,
    teams: Array.isArray(v.teams) ? v.teams.map(T).filter(Boolean) : ['red', 'blue'],
    order: Array.isArray(v.order) ? v.order.map(T).filter(Boolean) : [],
    turnTeam: T(v.turnTeam), explainer: int(v.explainer, -1, n - 1) ?? -1,
    scores, timeLeft: int(v.timeLeft, 0, 600000) ?? 0, winner: T(v.winner),
    turnCount: { got: int(v.turnCount && v.turnCount.got, 0, 999) ?? 0, skip: int(v.turnCount && v.turnCount.skip, 0, 999) ?? 0 },
    problem: String(v.problem ?? '').slice(0, 80),
    log: Array.isArray(v.log) ? v.log.slice(0, 12).map(x => String(x).slice(0, 160)) : [],
    players: v.players.map(p => ({ name: String(p && p.name).slice(0, 30), team: T(p && p.team) || 'red', left: !!(p && p.left) })),
  };
}

function cleanSecret(s) {
  if (!s || typeof s !== 'object') return null;
  return {
    word: String(s.word ?? '').slice(0, 40),
    watching: !!s.watching,
    points: int(s.points, -999, 999) ?? 0,
    list: Array.isArray(s.list) ? s.list.slice(0, 200).map(w => ({ word: String(w && w.word).slice(0, 40), ok: !!(w && w.ok) })) : [],
  };
}

// ---------- player actions ----------
function send(a) {
  err = '';
  if (isHost) {
    const r = hostAct(0, a);
    if (!r.ok) { err = r.err; render(); } else update();
  } else if (hostId) {
    lobby.send({ t: 'move', a }, hostId);
  }
}

const safe = fn => (...a) => { try { showErr(''); return fn(...a); } catch (e) { showErr('Error: ' + (e && e.message || e)); console.error(e); } };
window.hostGame = safe(hostGame);
window.joinGame = safe(() => joinGame());
window.copyLink = safe(copyLink);
window.startGame = safe(startGame);
window.beginGame = safe(beginGame);
window.changeTeams = safe(changeTeams);
window.cancelGame = safe(cancelGame);
window.exitGame = safe(exitGame);
window.leaveOrCancel = safe(leaveOrCancel);
window.pickTeam = safe(team => send({ t: 'team', team }));
window.turnAct = safe(t => send({ t }));
window.toggleWord = safe(index => send({ t: 'toggle', index }));
window.toggleInvite = safe(() => { inviteOpen = !inviteOpen; render(); });
window.addEventListener('error', e => showErr('Error: ' + e.message));
window.addEventListener('unhandledrejection', e => showErr('Error: ' + (e.reason && e.reason.message || e.reason)));

// ---------- rendering ----------
function currentView() { return isHost ? (G ? view(G, Date.now()) : null) : V; }
function currentSecret() { return isHost ? (G ? secretFor(G, 0) : null) : mySecret; }
function mySeat() { return isHost ? 0 : seat; }

function render() {
  if (isHost) {
    if (G) renderGame(); else renderLobby();
  } else if (lobby) {
    if (V && seat >= 0) renderGame(); else renderWaiting();
  }
}

const qrFor = {};
function renderInvite(qrId, linkId) {
  const link = joinLink();
  $(linkId).textContent = link;
  if (qrFor[qrId] !== link) { // draw once per game; the link still works if the QR library failed to load
    $(qrId).innerHTML = '';
    try { new window.QRCode($(qrId), { text: link, width: 200, height: 200 }); qrFor[qrId] = link; }
    catch (e) { $(qrId).textContent = 'QR code unavailable. Share the link instead.'; }
  }
}

const initial = n => esc((String(n).trim()[0] || '?').toUpperCase());

function renderLobby() {
  show('lobby');
  $('pinShow').textContent = pin;
  renderInvite('qr', 'joinLink');
  const names = [myName + ' (host)', ...[...roster.values()].map(r => r.name)];
  $('roster').innerHTML = '<div class="label">Players (' + names.length + '/' + MAX_PLAYERS + ')</div><div class="avatars">' +
    names.map((n, i) => `<div class="av"><div class="face" style="--c:var(--${TEAM_COLORS[i % 2]})">${initial(n)}</div><div>${esc(n)}</div></div>`).join('') + '</div>' +
    (names.length < MIN_PLAYERS ? '<div class="muted">You need at least ' + MIN_PLAYERS + ' players: two teams of two.</div>' : '');
  $('lobbyErr').textContent = err;
}

async function copyLink() {
  const btns = [$('copyBtn'), $('copyBtn2')];
  try { await navigator.clipboard.writeText(joinLink()); btns.forEach(b => { b.textContent = 'Copied!'; }); }
  catch (e) { btns.forEach(b => { b.textContent = 'Copy failed: select the link and copy it'; }); }
  setTimeout(() => btns.forEach(b => { b.textContent = 'Copy link'; }), 2000);
}

function renderWaiting() {
  show('waiting');
  $('pinWait').textContent = pin;
  $('roster2').innerHTML = hostId
    ? (lobbyNames.length ? '<b>In the lobby:</b> ' + lobbyNames.map(esc).join(', ') + '.<br>Waiting for the host to start…' : 'Connected. Waiting for the host…')
    : hostAway ? 'The host disconnected. Waiting for them to come back…'
    : (lobby && lobby.searchHint ? lobby.searchHint() : 'Searching for the host… this can take up to 30 seconds.');
}

function renderClock() {
  const v = currentView();
  if (!v) return;
  const left = v.phase === 'turn' ? (isHost ? v.timeLeft : Math.max(0, v.timeLeft - (Date.now() - Vat))) : 0;
  const s = Math.ceil(left / 1000);
  $('clock').textContent = v.phase === 'turn' ? s + 's' : '';
  $('clock').classList.toggle('low', v.phase === 'turn' && s <= 10);
  $('bar').style.width = v.phase === 'turn' ? (100 * left / (v.seconds * 1000)) + '%' : '0';
}

function renderGame() {
  show('game');
  const v = currentView(), s = currentSecret(), me = mySeat();
  const connected = isHost || !hostAway;
  const meP = v.players[me] || { team: 'red' };
  const name = i => (i === me ? 'You' : v.players[i] ? v.players[i].name : '?');
  const between = v.phase === 'teams' || v.phase === 'over';
  const amExplainer = connected && v.explainer === me;
  document.body.dataset.team = between ? '' : v.turnTeam;

  // Scores
  const shownTeams = v.order.length ? v.order : v.teams;
  $('score').style.gridTemplateColumns = 'repeat(' + shownTeams.length + ', 1fr)';
  $('score').innerHTML = shownTeams.map(t => `<div class="tm ${t}${!between && v.turnTeam === t ? ' now' : ''}${v.winner === t ? ' won' : ''}">` +
    `<div class="tn">${TEAM_NAMES[t]}</div><div class="big">${v.scores[t] ?? 0}</div></div>`).join('') ;
  $('targetNote').textContent = v.phase === 'teams' ? '' : 'First to ' + v.target + ' wins.';

  // Teams (with team picking between games)
  $('teams').innerHTML = v.teams.map(t => `<div class="col ${t}"><div class="tn">${TEAM_NAMES[t]}</div>` +
    v.players.map((p, i) => (p.left || p.team !== t ? '' : `<div class="mem">${esc(name(i))}${i === v.explainer && !between ? ' <span class="muted">explaining</span>' : ''}</div>`)).join('') +
    (between ? `<button class="small ${meP.team === t ? '' : 'ghost'}" onclick="pickTeam('${t}')">${meP.team === t ? 'Your team' : 'Join'}</button>` : '') + '</div>').join('');
  $('teams').style.gridTemplateColumns = 'repeat(' + Math.min(v.teams.length, 2) + ', 1fr)';

  // Host setup
  $('setup').style.display = between && isHost ? '' : 'none';
  if (between && isHost) {
    $('teamCount2').value = String(v.teamCount); $('lang2').value = v.lang; $('seconds2').value = String(v.seconds); $('target2').value = String(v.target); $('penalty2').checked = v.penalty;
    $('beginBtn').disabled = !!v.problem; $('beginBtn').textContent = v.round ? 'Play again' : 'Start game';
  }
  $('problem').textContent = between ? (v.problem ? v.problem + '.' : isHost ? 'Ready when you are.' : 'Waiting for the host to start…') : '';

  // The word card
  let card = '', msg = '';
  if (!connected) msg = 'The host disconnected. Waiting for them to come back…';
  else if (v.phase === 'over') msg = TEAM_NAMES[v.winner] + ' wins!';
  else if (v.phase === 'teams') msg = 'Pick a team. The host starts when every team has at least 2 players.';
  else if (v.phase === 'ready') {
    msg = amExplainer ? "You're explaining! Get ready, then start the clock." : name(v.explainer) + ' (' + TEAM_NAMES[v.turnTeam] + ') explains next.';
    card = amExplainer ? '<div class="hint">Explain the words without saying them, or any part of them. No gestures that spell or point at the word.</div>' : '';
  } else if (v.phase === 'turn') {
    if (amExplainer) { card = `<div class="word">${esc(s ? s.word : '')}</div>`; msg = 'Explain this word to your team!'; }
    else if (s && s.watching) { card = `<div class="word watch">${esc(s.word)}</div><div class="muted">You can see the word because you're on another team. Call out cheating!</div>`; msg = name(v.explainer) + ' is explaining to ' + TEAM_NAMES[v.turnTeam] + '.'; }
    else { card = '<div class="word hidden">?</div>'; msg = meP.team === v.turnTeam ? 'Guess! Shout out your answers.' : ''; }
  } else if (v.phase === 'review') {
    msg = amExplainer ? 'Time is up. Tap a word to fix it, then confirm.' : name(v.explainer) + ' is checking the words.';
    if (amExplainer && s) card = '<div class="list">' + s.list.map((w, k) =>
      `<button class="ri ${w.ok ? 'ok' : 'skip'}" onclick="toggleWord(${k})"><span>${w.ok ? '✓' : '✕'}</span>${esc(w.word)}</button>`).join('') +
      (s.list.length ? '' : '<div class="muted">No words this turn.</div>') + `</div><div class="pts">This turn: <b>${s.points >= 0 ? '+' : ''}${s.points}</b></div>`;
  }
  $('card').innerHTML = card;
  $('card').style.display = card ? '' : 'none';
  $('msg').textContent = err || msg;
  $('turnCount').textContent = v.phase === 'turn' || v.phase === 'review' ? v.turnCount.got + ' got, ' + v.turnCount.skip + ' skipped' : '';
  renderClock();

  // Buttons for the explainer
  $('dock').innerHTML = !amExplainer ? '' : v.phase === 'ready' ? '<button onclick="turnAct(\'start\')">Start the clock</button>'
    : v.phase === 'turn' ? '<button class="ghost skipb" onclick="turnAct(\'skip\')">Skip</button><button class="gotb" onclick="turnAct(\'got\')">Got it</button>'
    : v.phase === 'review' ? '<button onclick="turnAct(\'done\')">Confirm points</button>' : '';

  const inviting = isHost && (between || inviteOpen);
  $('inviteBox').style.display = inviting ? '' : 'none';
  if (inviting) renderInvite('qr2', 'joinLink2');
  $('inviteBtn').style.display = isHost && !between ? '' : 'none';
  $('inviteBtn').textContent = inviteOpen ? 'Hide invite' : 'Invite more players';
  $('log').innerHTML = v.log.map(esc).join('<br>');
  $('leaveBtn').textContent = isHost ? 'Cancel game' : 'Leave game';
}
