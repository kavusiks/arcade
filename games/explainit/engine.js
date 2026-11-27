// Explain It rules engine. Runs only on the host.
//
// Players form 2–4 teams. Teams take turns. On a turn one player (the explainer) sees words one at a time
// and explains them to their own team without saying the word or parts of it. Their team shouts guesses.
// Players on the other teams can see the word, so they can call out cheating.
// The explainer taps "Got it" or "Skip". When the time is up, the explainer can correct any mistakes,
// then the points count: +1 for each word got, and -1 for each skip if skip penalty is on.
// The explainer rotates within each team. The first team to reach the target score wins.
import { WORDS } from './words.js?v=1795812741';

export const TEAM_COLORS = ['red', 'blue', 'green', 'yellow'];
export const TEAM_NAMES = { red: 'Red', blue: 'Blue', green: 'Green', yellow: 'Yellow' };
export const MIN_PLAYERS = 4, MAX_PLAYERS = 20;
export const SECONDS = [45, 60, 90, 120];
export const TARGETS = [20, 30, 50];

function log(G, msg) {
  G.log.unshift(msg);
  G.log = G.log.slice(0, 12);
}
const nm = (G, i) => G.players[i].name;
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

export function createGame(names, opts = {}) {
  const G = {
    players: names.map(name => ({ name, team: '', left: false })),
    teamCount: 2, lang: 'en', seconds: 60, target: 30, penalty: true,
    phase: 'teams', round: 0, log: [],
    scores: {}, next: {},          // per team: score, and index of the next explainer in that team
    order: [], turnIdx: 0,         // teams in play order, and whose turn it is
    explainer: -1, deck: [], word: '', turnWords: [], endsAt: 0, winner: '',
  };
  setOptions(G, opts);
  G.players.forEach((p, i) => { p.team = TEAM_COLORS[i % G.teamCount]; });
  return G;
}

export function setOptions(G, o) {
  if (G.phase !== 'teams' && G.phase !== 'over') return { ok: false, err: 'Change settings between games' };
  if ([2, 3, 4].includes(o.teamCount)) {
    G.teamCount = o.teamCount;
    const used = TEAM_COLORS.slice(0, G.teamCount);
    G.players.forEach((p, i) => { if (!used.includes(p.team)) p.team = used[i % G.teamCount]; });
  }
  if (WORDS[o.lang]) G.lang = o.lang;
  if (SECONDS.includes(o.seconds)) G.seconds = o.seconds;
  if (TARGETS.includes(o.target)) G.target = o.target;
  if (typeof o.penalty === 'boolean') G.penalty = o.penalty;
  return { ok: true };
}

export const teams = G => TEAM_COLORS.slice(0, G.teamCount);
export const members = (G, t) => G.players.map((p, i) => i).filter(i => !G.players[i].left && G.players[i].team === t);

export function readyProblem(G) {
  for (const t of teams(G)) if (members(G, t).length < 2) return TEAM_NAMES[t] + ' needs at least 2 players';
  return '';
}

export function setTeam(G, i, team) {
  if (G.phase !== 'teams' && G.phase !== 'over') return { ok: false, err: 'Teams are locked during a game' };
  if (!teams(G).includes(team) || !G.players[i] || G.players[i].left) return { ok: false, err: 'Pick a team' };
  G.players[i].team = team;
  return { ok: true };
}

export function newGame(G) {
  const problem = readyProblem(G);
  if (problem) return { ok: false, err: problem };
  G.round++;
  G.order = shuffle(teams(G).slice());
  G.scores = Object.fromEntries(teams(G).map(t => [t, 0]));
  G.next = Object.fromEntries(teams(G).map(t => [t, 0]));
  G.deck = shuffle(WORDS[G.lang].slice());
  G.turnIdx = -1; G.winner = ''; G.log = [];
  log(G, 'New game! First to ' + G.target + ' points wins.');
  nextTurn(G);
  return { ok: true };
}

function nextTurn(G) {
  G.turnIdx = (G.turnIdx + 1) % G.order.length;
  const t = G.order[G.turnIdx];
  const m = members(G, t);
  G.explainer = m[G.next[t] % m.length];
  G.next[t]++;
  Object.assign(G, { phase: 'ready', word: '', turnWords: [], endsAt: 0 });
  log(G, TEAM_NAMES[t] + "'s turn: " + nm(G, G.explainer) + ' explains.');
}

export const turnTeam = G => G.order[G.turnIdx];

function draw(G) {
  if (!G.deck.length) G.deck = shuffle(WORDS[G.lang].slice()); // reuse words once the list runs out
  G.word = G.deck.pop();
}

export function timeLeft(G, now) { return G.phase === 'turn' ? Math.max(0, G.endsAt - now) : 0; }

// Call regularly on the host: ends the turn when time runs out. Returns true if the state changed.
export function tick(G, now) {
  if (G.phase === 'turn' && now >= G.endsAt) {
    G.phase = 'review';
    G.word = '';
    log(G, "Time's up! " + nm(G, G.explainer) + ' checks the list.');
    return true;
  }
  return false;
}

export const turnPoints = G => G.turnWords.reduce((s, w) => s + (w.ok ? 1 : G.penalty ? -1 : 0), 0);

// a.t: start | got | skip | toggle { index } | done
export function act(G, i, a, now) {
  if (i !== G.explainer) return { ok: false, err: 'Only the explainer can do that' };
  switch (a.t) {
    case 'start':
      if (G.phase !== 'ready') return { ok: false, err: 'The turn has already started' };
      G.phase = 'turn'; G.endsAt = now + G.seconds * 1000;
      draw(G);
      return { ok: true };
    case 'got': case 'skip':
      if (G.phase !== 'turn') return { ok: false, err: 'The turn is not running' };
      G.turnWords.push({ word: G.word, ok: a.t === 'got' });
      draw(G);
      return { ok: true };
    case 'toggle':
      if (G.phase !== 'review' || !G.turnWords[a.index]) return { ok: false, err: 'Nothing to change' };
      G.turnWords[a.index].ok = !G.turnWords[a.index].ok;
      return { ok: true };
    case 'done': {
      if (G.phase !== 'review') return { ok: false, err: 'Finish the turn first' };
      finishTurn(G);
      return { ok: true };
    }
  }
  return { ok: false, err: 'Unknown action' };
}

function finishTurn(G) {
  const t = turnTeam(G), pts = turnPoints(G);
  G.scores[t] = Math.max(0, G.scores[t] + pts);
  log(G, TEAM_NAMES[t] + ' scores ' + pts + ' (' + G.turnWords.filter(w => w.ok).length + ' got, ' + G.turnWords.filter(w => !w.ok).length + ' skipped).');
  if (G.scores[t] >= G.target) {
    G.winner = t; G.phase = 'over'; G.explainer = -1; G.word = '';
    log(G, TEAM_NAMES[t] + ' reaches ' + G.target + ' and wins!');
    return;
  }
  nextTurn(G);
}

export function leave(G, i) {
  const p = G.players[i];
  if (!p || p.left) return false;
  p.left = true;
  log(G, p.name + ' left the game.');
  if (G.phase === 'ready' || G.phase === 'turn' || G.phase === 'review') {
    const t = p.team;
    if (members(G, t).length === 0) {
      // The team is gone: drop it from the rotation.
      G.order = G.order.filter(x => x !== t);
      if (G.order.length < 2) { G.winner = G.order[0] || ''; G.phase = 'over'; G.explainer = -1; G.word = ''; log(G, 'Only one team is left.'); return true; }
      G.turnIdx = (G.turnIdx - 1 + G.order.length) % G.order.length;
      if (i === G.explainer) nextTurn(G);
      return true;
    }
    if (i === G.explainer) {
      if (G.phase === 'turn' || G.phase === 'review') finishTurn(G); // the points so far still count
      else { G.turnIdx = (G.turnIdx - 1 + G.order.length) % G.order.length; G.next[t]--; nextTurn(G); }
    }
  }
  return true;
}

export function addPlayer(G, name) {
  if (G.players.filter(p => !p.left).length >= MAX_PLAYERS) return -1;
  const team = teams(G).slice().sort((a, b) => members(G, a).length - members(G, b).length)[0];
  G.players.push({ name, team, left: false });
  log(G, name + ' joined ' + TEAM_NAMES[team] + '.');
  return G.players.length - 1;
}

export function view(G, now) {
  return {
    phase: G.phase, round: G.round, lang: G.lang, seconds: G.seconds, target: G.target, penalty: G.penalty, teamCount: G.teamCount,
    teams: teams(G), order: G.order, turnTeam: G.order.length ? turnTeam(G) : '', explainer: G.explainer,
    scores: G.scores, timeLeft: timeLeft(G, now), winner: G.winner, log: G.log,
    turnCount: { got: G.turnWords.filter(w => w.ok).length, skip: G.turnWords.filter(w => !w.ok).length },
    problem: G.phase === 'teams' || G.phase === 'over' ? readyProblem(G) : '',
    players: G.players.map(p => ({ name: p.name, team: p.team, left: p.left })),
  };
}

// The explainer and the other teams see the word; the explainer's own team does not.
export function secretFor(G, i) {
  const p = G.players[i];
  if (!p || p.left) return null;
  if (i === G.explainer) return { word: G.word, list: G.phase === 'review' ? G.turnWords : [], points: turnPoints(G) };
  if (G.phase === 'turn' && p.team !== turnTeam(G)) return { word: G.word, watching: true };
  return null;
}
