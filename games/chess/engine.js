// Chess rules engine. Runs only on the host.
// Board: 64 squares, index = row * 8 + col, row 0 is rank 8 (black's back rank), col 0 is file a.
// Pieces: 'P N B R Q K' for white, lowercase for black, '' for empty.
// Full rules: check, checkmate, stalemate, castling, en passant, promotion, and draws by threefold
// repetition, the 50-move rule and insufficient material. Players can resign or agree to a draw.

const FILES = 'abcdefgh';
export const sqName = k => FILES[k % 8] + (8 - Math.floor(k / 8));
const isWhite = p => p && p === p.toUpperCase();
const colorOf = p => (p ? (isWhite(p) ? 'w' : 'b') : '');
const on = (r, c) => r >= 0 && r < 8 && c >= 0 && c < 8;

export function fromFen(fen) {
  const [placement, turn, castle, ep, half, full] = fen.split(' ');
  const board = [];
  for (const ch of placement.replace(/\//g, '')) {
    if (/\d/.test(ch)) for (let k = 0; k < +ch; k++) board.push('');
    else board.push(ch);
  }
  return {
    board, turn, castle: { K: castle.includes('K'), Q: castle.includes('Q'), k: castle.includes('k'), q: castle.includes('q') },
    ep: ep === '-' ? -1 : FILES.indexOf(ep[0]) + (8 - +ep[1]) * 8, half: +half || 0, full: +full || 1,
  };
}
export const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const KNIGHT = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
const KING = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
const ROOK = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const BISHOP = [[-1, -1], [-1, 1], [1, -1], [1, 1]];

// Is square k attacked by side `by` ('w' or 'b')?
export function attacked(board, k, by) {
  const r = Math.floor(k / 8), c = k % 8, W = by === 'w';
  const pr = W ? r + 1 : r - 1; // pawns attack "forward" from their side
  for (const dc of [-1, 1]) if (on(pr, c + dc) && board[pr * 8 + c + dc] === (W ? 'P' : 'p')) return true;
  for (const [dr, dc] of KNIGHT) if (on(r + dr, c + dc) && board[(r + dr) * 8 + c + dc] === (W ? 'N' : 'n')) return true;
  for (const [dr, dc] of KING) if (on(r + dr, c + dc) && board[(r + dr) * 8 + c + dc] === (W ? 'K' : 'k')) return true;
  const slide = (dirs, pieces) => dirs.some(([dr, dc]) => {
    for (let y = r + dr, x = c + dc; on(y, x); y += dr, x += dc) {
      const p = board[y * 8 + x];
      if (p) return colorOf(p) === by && pieces.includes(p.toUpperCase());
    }
    return false;
  });
  return slide(ROOK, 'RQ') || slide(BISHOP, 'BQ');
}

const kingSquare = (board, side) => board.indexOf(side === 'w' ? 'K' : 'k');
export const inCheck = (S, side = S.turn) => attacked(S.board, kingSquare(S.board, side), side === 'w' ? 'b' : 'w');

// Moves that obey how pieces move, before checking whether they leave the king in check.
function pseudoMoves(S) {
  const { board, turn } = S, out = [], W = turn === 'w', foe = W ? 'b' : 'w';
  const add = (from, to, extra = {}) => out.push({ from, to, ...extra });
  for (let k = 0; k < 64; k++) {
    const p = board[k];
    if (!p || colorOf(p) !== turn) continue;
    const r = Math.floor(k / 8), c = k % 8, t = p.toUpperCase();
    if (t === 'P') {
      const dir = W ? -1 : 1, start = W ? 6 : 1, last = W ? 0 : 7;
      const pushTo = (to, extra) => (Math.floor(to / 8) === last ? 'QRBN'.split('').forEach(q => add(k, to, { ...extra, promo: q })) : add(k, to, extra));
      const f = (r + dir) * 8 + c;
      if (on(r + dir, c) && !board[f]) {
        pushTo(f);
        const f2 = (r + 2 * dir) * 8 + c;
        if (r === start && !board[f2]) add(k, f2, { double: true });
      }
      for (const dc of [-1, 1]) {
        if (!on(r + dir, c + dc)) continue;
        const to = (r + dir) * 8 + c + dc;
        if (board[to] && colorOf(board[to]) === foe) pushTo(to);
        else if (to === S.ep) add(k, to, { ep: true });
      }
    } else if (t === 'N' || t === 'K') {
      for (const [dr, dc] of t === 'N' ? KNIGHT : KING) {
        if (!on(r + dr, c + dc)) continue;
        const to = (r + dr) * 8 + c + dc;
        if (!board[to] || colorOf(board[to]) === foe) add(k, to);
      }
      if (t === 'K') {
        // Castling: rights kept, squares between empty, king not in, through or into check.
        const row = W ? 7 : 0, home = row * 8 + 4;
        if (k === home && !attacked(board, home, foe)) {
          if (S.castle[W ? 'K' : 'k'] && !board[home + 1] && !board[home + 2] && board[home + 3] === (W ? 'R' : 'r') &&
              !attacked(board, home + 1, foe) && !attacked(board, home + 2, foe)) add(k, home + 2, { castle: 'K' });
          if (S.castle[W ? 'Q' : 'q'] && !board[home - 1] && !board[home - 2] && !board[home - 3] && board[home - 4] === (W ? 'R' : 'r') &&
              !attacked(board, home - 1, foe) && !attacked(board, home - 2, foe)) add(k, home - 2, { castle: 'Q' });
        }
      }
    } else {
      const dirs = t === 'R' ? ROOK : t === 'B' ? BISHOP : [...ROOK, ...BISHOP];
      for (const [dr, dc] of dirs) {
        for (let y = r + dr, x = c + dc; on(y, x); y += dr, x += dc) {
          const to = y * 8 + x;
          if (board[to]) { if (colorOf(board[to]) === foe) add(k, to); break; }
          add(k, to);
        }
      }
    }
  }
  return out;
}

// Returns a new position after the move (positions are never changed in place).
export function apply(S, m) {
  const board = S.board.slice(), p = board[m.from], W = S.turn === 'w';
  const captured = m.ep ? board[m.to + (W ? 8 : -8)] : board[m.to];
  board[m.to] = m.promo ? (W ? m.promo : m.promo.toLowerCase()) : p;
  board[m.from] = '';
  if (m.ep) board[m.to + (W ? 8 : -8)] = '';
  if (m.castle) {
    const row = W ? 7 : 0;
    if (m.castle === 'K') { board[row * 8 + 5] = board[row * 8 + 7]; board[row * 8 + 7] = ''; }
    else { board[row * 8 + 3] = board[row * 8]; board[row * 8] = ''; }
  }
  const castle = { ...S.castle };
  if (p === 'K') castle.K = castle.Q = false;
  if (p === 'k') castle.k = castle.q = false;
  for (const [sq, right] of [[63, 'K'], [56, 'Q'], [7, 'k'], [0, 'q']]) if (m.from === sq || m.to === sq) castle[right] = false;
  return {
    board, turn: W ? 'b' : 'w', castle,
    ep: m.double ? (m.from + m.to) / 2 : -1,
    half: p.toUpperCase() === 'P' || captured ? 0 : S.half + 1,
    full: S.full + (W ? 0 : 1),
  };
}

export function legalMoves(S) {
  return pseudoMoves(S).filter(m => !inCheck(apply(S, m), S.turn));
}

export function perft(S, depth) {
  if (depth === 0) return 1;
  let n = 0;
  for (const m of legalMoves(S)) n += depth === 1 ? 1 : perft(apply(S, m), depth - 1);
  return n;
}

// Same position for repetition: pieces, side to move, castling rights and en passant square.
const posKey = S => S.board.map(p => p || '.').join('') + S.turn + ['K', 'Q', 'k', 'q'].filter(x => S.castle[x]).join('') + S.ep;

function insufficient(board) {
  const left = board.filter(p => p && p.toUpperCase() !== 'K');
  if (left.length === 0) return true;
  if (left.length === 1 && 'NB'.includes(left[0].toUpperCase())) return true;
  if (left.every(p => p.toUpperCase() === 'B')) {
    const colours = new Set(board.map((p, k) => (p && p.toUpperCase() === 'B' ? (Math.floor(k / 8) + k % 8) % 2 : -1)).filter(x => x >= 0));
    return colours.size === 1; // only bishops, all on the same colour squares
  }
  return false;
}

// Short algebraic notation, like Nf3, exd5, O-O, e8=Q+.
export function san(S, m) {
  const p = S.board[m.from], t = p.toUpperCase();
  let s;
  if (m.castle) s = m.castle === 'K' ? 'O-O' : 'O-O-O';
  else {
    const capture = !!S.board[m.to] || m.ep;
    if (t === 'P') s = (capture ? FILES[m.from % 8] + 'x' : '') + sqName(m.to) + (m.promo ? '=' + m.promo : '');
    else {
      const others = legalMoves(S).filter(o => o.to === m.to && o.from !== m.from && S.board[o.from] === p);
      let dis = '';
      if (others.length) {
        if (others.every(o => o.from % 8 !== m.from % 8)) dis = FILES[m.from % 8];
        else if (others.every(o => Math.floor(o.from / 8) !== Math.floor(m.from / 8))) dis = String(8 - Math.floor(m.from / 8));
        else dis = sqName(m.from);
      }
      s = t + dis + (capture ? 'x' : '') + sqName(m.to);
    }
  }
  const next = apply(S, m);
  if (inCheck(next)) s += legalMoves(next).length ? '+' : '#';
  return s;
}

// ---------- the game around the rules ----------
export function createGame(names, bots, level = 'hard') {
  return {
    players: names.map((name, i) => ({ name, bot: bots[i] })),
    level: level === 'easy' ? 'easy' : 'hard',
    scores: [0, 0], draws: 0, round: 0,
    pos: fromFen(START), history: [], moves: [], last: null, over: true, winner: -1, reason: '', drawOffer: -1,
  };
}

// Seat 0 plays white in odd games and black in even games.
export const colorOfSeat = (G, seat) => ((G.round % 2 === 1) === (seat === 0) ? 'w' : 'b');
export const seatToMove = G => (colorOfSeat(G, 0) === G.pos.turn ? 0 : 1);

export function newRound(G) {
  G.round++;
  Object.assign(G, { pos: fromFen(START), history: [], moves: [], last: null, over: false, winner: -1, reason: '', drawOffer: -1 });
  G.history.push(posKey(G.pos));
}

function finish(G, winner, reason) {
  G.over = true; G.winner = winner; G.reason = reason; G.drawOffer = -1;
  if (winner >= 0) G.scores[winner]++; else G.draws++;
}

// a: { t: 'move', from, to, promo } | { t: 'resign' } | { t: 'offer' } | { t: 'accept' } | { t: 'decline' }
export function act(G, i, a) {
  if (G.over) return { ok: false, err: 'The game is over' };
  if (a.t === 'resign') { finish(G, 1 - i, G.players[i].name + ' resigned.'); return { ok: true }; }
  if (a.t === 'offer') {
    if (G.drawOffer >= 0) return { ok: false, err: 'A draw offer is already waiting' };
    G.drawOffer = i; return { ok: true };
  }
  if (a.t === 'accept' || a.t === 'decline') {
    if (G.drawOffer < 0 || G.drawOffer === i) return { ok: false, err: 'There is no offer for you' };
    if (a.t === 'accept') finish(G, -1, 'Draw agreed.'); else G.drawOffer = -1;
    return { ok: true };
  }
  if (a.t !== 'move') return { ok: false, err: 'Unknown action' };
  if (seatToMove(G) !== i) return { ok: false, err: 'Not your turn' };
  const m = legalMoves(G.pos).find(x => x.from === a.from && x.to === a.to && (!x.promo || x.promo === (a.promo || 'Q')));
  if (!m) return { ok: false, err: 'That move is not allowed' };
  G.moves.push(san(G.pos, m));
  G.pos = apply(G.pos, m);
  G.last = { from: m.from, to: m.to };
  if (G.drawOffer === 1 - i) G.drawOffer = -1; // making a move declines the other player's offer
  const key = posKey(G.pos);
  G.history.push(key);
  const replies = legalMoves(G.pos);
  if (!replies.length) {
    if (inCheck(G.pos)) finish(G, i, 'Checkmate! ' + G.players[i].name + ' wins.');
    else finish(G, -1, 'Stalemate: no legal moves, so it is a draw.');
  } else if (G.history.filter(h => h === key).length >= 3) finish(G, -1, 'Draw: the same position came up three times.');
  else if (G.pos.half >= 100) finish(G, -1, 'Draw: 50 moves without a capture or a pawn move.');
  else if (insufficient(G.pos.board)) finish(G, -1, 'Draw: not enough pieces left to checkmate.');
  return { ok: true };
}

// ---------- bot ----------
const VALUE = { P: 100, N: 320, B: 330, R: 500, Q: 900, K: 0 };
// Small bonuses for good squares (white's view, row 0 = rank 8); mirrored for black.
const CENTER = [0, 1, 2, 3, 3, 2, 1, 0];
function evaluate(S) {
  let s = 0;
  for (let k = 0; k < 64; k++) {
    const p = S.board[k];
    if (!p) continue;
    const t = p.toUpperCase(), r = Math.floor(k / 8), c = k % 8, W = isWhite(p);
    let v = VALUE[t];
    if (t === 'P') v += (W ? 6 - r : r - 1) * 8 + (c >= 2 && c <= 5 ? 4 : 0);
    else if (t === 'N' || t === 'B') v += (CENTER[r] + CENTER[c]) * 5;
    else if (t === 'K') v += (W ? r === 7 : r === 0) && (c <= 2 || c >= 6) ? 20 : 0;
    s += W ? v : -v;
  }
  return S.turn === 'w' ? s : -s;
}

function search(S, depth, alpha, beta) {
  const moves = legalMoves(S);
  if (!moves.length) return inCheck(S) ? -100000 - depth : 0;
  if (depth === 0) return evaluate(S);
  // Captures first, so pruning works better.
  moves.sort((a, b) => (VALUE[(S.board[b.to] || 'P').toUpperCase()] * !!S.board[b.to]) - (VALUE[(S.board[a.to] || 'P').toUpperCase()] * !!S.board[a.to]));
  for (const m of moves) {
    const v = -search(apply(S, m), depth - 1, -beta, -alpha);
    if (v >= beta) return beta;
    if (v > alpha) alpha = v;
  }
  return alpha;
}

export function botMove(G) {
  const S = G.pos, moves = legalMoves(S);
  if (G.level === 'easy') {
    // Easy: takes a free capture or a mate in one, otherwise plays any move.
    const mate = moves.find(m => { const n = apply(S, m); return !legalMoves(n).length && inCheck(n); });
    if (mate) return mate;
    const caps = moves.filter(m => S.board[m.to]);
    const pool = caps.length && Math.random() < 0.6 ? caps : moves;
    return pool[Math.floor(Math.random() * pool.length)];
  }
  let best = -Infinity, choice = moves[0];
  for (const m of moves.sort(() => Math.random() - 0.5)) {
    const v = -search(apply(S, m), 2, -Infinity, -best);
    if (v > best) { best = v; choice = m; }
  }
  return choice;
}

export function view(G) {
  const moves = G.over ? [] : legalMoves(G.pos).map(m => [m.from, m.to, m.promo || '']);
  return {
    players: G.players.map((p, i) => ({ name: p.name, bot: p.bot, color: colorOfSeat(G, i) })),
    board: G.pos.board, turn: G.pos.turn, check: inCheck(G.pos), legal: moves,
    last: G.last, moves: G.moves, over: G.over, winner: G.winner, reason: G.reason, drawOffer: G.drawOffer,
    scores: G.scores, draws: G.draws, round: G.round,
  };
}
