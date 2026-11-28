// Shared lobby: host creates a room with a PIN, players join with it.
// Uses Trystero (serverless signaling via public relays); the PIN is the room name.
// Written for trystero 0.25.x: makeAction returns an object, handlers are properties.
// Signaling network is chosen with ?s=mqtt | nostr | torrent (default mqtt). All players must use the same one.
const STRATEGIES = {
  mqtt: 'https://esm.run/@trystero-p2p/mqtt@0.25',
  nostr: 'https://esm.run/trystero@0.25',
  torrent: 'https://esm.run/@trystero-p2p/torrent@0.25',
};
const wanted = new URLSearchParams(location.search).get('s');
export const strategy = STRATEGIES[wanted] ? wanted : 'mqtt';
const mod = await import(STRATEGIES[strategy]);
const { joinRoom } = mod;

const APP_ID = 'kavusiks-arcade-v4';

// Every phone connects to all of these meeting servers, so two phones can never end up on different ones.
// (With a list given, Trystero uses the whole list.) Any one of them working is enough.
const RELAYS = {
  mqtt: ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt', 'wss://test.mosquitto.org:8081/mqtt'],
};

export function makePin() {
  return String(Math.floor(1000 + Math.random() * 9000));
}

// 128-bit random secret, shared only through the join link/QR code (never sent to the broker).
export function makeSecret() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...b)).replace(/[+/=]/g, '').padEnd(22, 'x').slice(0, 22);
}

// info: { name, key, host } is sent to every peer that connects.
// Events (set with on()): join(peerId, info), leave(peerId, info), message(data, peerId).
// The secret is used as Trystero's password: the handshake is encrypted with it,
// so a relay/broker cannot read or tamper with it.
//
// Phones pause a page when the screen locks or another app opens, and the connections die quietly.
// So the lobby keeps itself alive:
// - it asks the phone to keep the screen on while a game is open (Screen Wake Lock),
// - every peer sends a small heartbeat; a peer that goes quiet counts as gone (the games keep its seat),
//   and counts as back as soon as it is heard from again,
// - when the page comes back to the front, or nobody has been heard from for a while,
//   it leaves the room and joins it again. The games then re-sync exactly as after a refresh.
const BEAT = 2500, QUIET = 9000, LONELY = 12000, MIN_GAP = 8000;

export function openLobby({ game, pin, secret, info, timing = {} }) {
  const T = { BEAT, QUIET, LONELY, MIN_GAP, ...timing };
  const handlers = { join() {}, leave() {}, message() {}, status() {} };
  const peers = new Map(); // peers we can talk to now: peerId -> { name, key, host }
  const known = new Map(); // every peer we have met, so one that comes back is recognised
  const quiet = new Set(); // peers that stopped answering (as opposed to leaving properly)
  const seen = new Map();  // peerId -> when we last heard from them
  let room = null, msg = null, hb = null, closed = false;
  let lastContact = Date.now(), lastReconnect = Date.now(), timer = null, wake = null;
  let problem = '', everMet = false; const openedAt = Date.now();
  const now = () => Date.now();

  const arrive = (id, p) => {
    known.set(id, p); seen.set(id, now()); quiet.delete(id); lastContact = now();
    if (p.host || info.host) { everMet = true; problem = ''; }
    if (!peers.has(id)) { peers.set(id, p); handlers.join(id, p); }
  };
  const heard = id => {
    seen.set(id, now()); quiet.delete(id); lastContact = now();
    if (!peers.has(id) && known.has(id)) { peers.set(id, known.get(id)); handlers.join(id, known.get(id)); }
  };
  const drop = id => {
    const p = peers.get(id);
    if (p) { peers.delete(id); handlers.leave(id, p); }
  };

  function connect() {
    const r = joinRoom({ appId: `${APP_ID}-${game}`, password: `${pin}:${secret}`, ...(RELAYS[strategy] ? { relayConfig: { urls: RELAYS[strategy] } } : {}) }, pin, {
      onJoinError: d => {
        const e = String((d && d.error) || '');
        problem = /password|decrypt|passphrase|key/i.test(e) ? 'code' : 'direct';
        handlers.status();
      },
    });
    room = r;
    msg = r.makeAction('msg');
    const hello = r.makeAction('hello');
    hb = r.makeAction('hb');
    r.onPeerJoin = id => { if (room === r) hello.send(info, { target: id }); };
    // A late leave for an old, dead connection is harmless: the next message from that peer brings it back.
    r.onPeerLeave = id => { if (room !== r) return; seen.delete(id); quiet.delete(id); drop(id); };
    hello.onMessage = (data, { peerId }) => {
      if (room !== r || !data || typeof data !== 'object') return;
      arrive(peerId, {
        name: String(data.name ?? '').slice(0, 20) || 'Player',
        key: String(data.key ?? '').slice(0, 40),
        host: !!data.host,
      });
    };
    msg.onMessage = (data, { peerId }) => { if (room !== r) return; heard(peerId); handlers.message(data, peerId); };
    hb.onMessage = (_, { peerId }) => { if (room === r) heard(peerId); };
  }

  function reconnect() {
    if (closed) return;
    lastReconnect = now(); lastContact = now();
    const old = room;
    room = null;
    try { old.leave(); } catch (e) {}
    for (const id of [...peers.keys()]) drop(id);
    seen.clear(); quiet.clear();
    setTimeout(() => { if (!closed && !room) connect(); }, 400);
  }

  function check() {
    if (closed || document.hidden || !room) return;
    try { hb.send(1); } catch (e) {}
    const t = now();
    for (const [id, at] of seen) if (t - at > T.QUIET && peers.has(id)) { quiet.add(id); drop(id); }
    if (t - lastReconnect < T.MIN_GAP) return;
    const hostHere = [...peers.values()].some(p => p.host);
    // Everyone we knew went quiet, or (for a player) the host is missing: start over.
    // A first join can be slow, so give it longer before starting over.
    const patience = everMet ? T.LONELY : T.LONELY * 2;
    if ((quiet.size && !peers.size && t - lastContact > T.LONELY) || (!info.host && !hostHere && t - lastContact > patience)) reconnect();
    if (!info.host && !hostHere) handlers.status();
  }

  async function keepAwake() {
    try { if (!closed && !document.hidden && navigator.wakeLock && !wake) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); } } catch (e) { wake = null; }
  }

  let hiddenAt = 0;
  const onVisible = () => {
    if (document.hidden) { hiddenAt = now(); return; }
    keepAwake();
    if (!hiddenAt) return;
    const away = now() - hiddenAt;
    hiddenAt = 0;
    for (const id of seen.keys()) seen.set(id, now()); // our own clock was paused; give everyone a fresh chance
    // A few seconds away is usually survived; longer and the connections are most likely gone.
    if (away > 3000) reconnect();
  };
  const onOnline = () => reconnect();

  // How many meeting servers this phone is connected to, when the strategy can tell us.
  function relayCount() {
    try {
      const socks = Object.values((mod.getRelaySockets && mod.getRelaySockets()) || {});
      if (!socks.length || socks.some(w => typeof (w && w.readyState) !== 'number')) return null;
      return { open: socks.filter(w => w.readyState === 1).length, total: socks.length };
    } catch (e) { return null; }
  }

  connect();
  timer = setInterval(check, T.BEAT);
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('online', onOnline);
  keepAwake();

  return {
    pin,
    peers,
    on: (event, fn) => { handlers[event] = fn; },
    send: (data, peerId) => { if (room) msg.send(data, { target: peerId }); },
    broadcast: data => { if (room) msg.send(data); },
    // A line for the "searching for the host" screen that says what is going on.
    searchHint() {
      if (problem === 'code') return "This join code doesn't match the host's game. It may be from an earlier game: scan the QR code on the host's phone again.";
      if (problem === 'direct') return "Found the host's phone, but couldn't connect to it. Check that both phones are on the same Wi-Fi (not a guest network). Still trying…";
      const relays = relayCount();
      if (relays && relays.open === 0 && now() - openedAt > 8000) return "Can't reach the servers used to find the host. Check that this phone is online. Still trying…";
      return 'Searching for the host… this can take up to 30 seconds.';
    },
    leave: () => {
      closed = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
      try { if (wake) wake.release(); } catch (e) {}
      try { if (room) room.leave(); } catch (e) {}
      room = null;
    },
  };
}
