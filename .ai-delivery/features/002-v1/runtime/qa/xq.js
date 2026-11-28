'use strict';
// 盲棋规则模型（只用于测试判定与选步）：暗子按位置类型，明子按真实身份
const COLS = 'abcdefghi';
const POS_TYPE = { a0: 'rook', i0: 'rook', b0: 'horse', h0: 'horse', c0: 'elephant', g0: 'elephant', d0: 'advisor', f0: 'advisor', b2: 'cannon', h2: 'cannon', a3: 'pawn', c3: 'pawn', e3: 'pawn', g3: 'pawn', i3: 'pawn',
  a9: 'rook', i9: 'rook', b9: 'horse', h9: 'horse', c9: 'elephant', g9: 'elephant', d9: 'advisor', f9: 'advisor', b7: 'cannon', h7: 'cannon', a6: 'pawn', c6: 'pawn', e6: 'pawn', g6: 'pawn', i6: 'pawn' };
const RED_POS = Object.keys(POS_TYPE).filter(p => +p[1] <= 4);
const BLACK_POS = Object.keys(POS_TYPE).filter(p => +p[1] >= 5);
const xy = (p) => [COLS.indexOf(p[0]), +p[1]];
const ps = (x, y) => COLS[x] + y;
const inB = (x, y) => x >= 0 && x < 9 && y >= 0 && y < 10;
const inPalace = (side, x, y) => x >= 3 && x <= 5 && (side === 'red' ? y <= 2 : y >= 7);
// board: Map pos -> {side, mt (movement type), hidden}
function fromView(xq) {
  const b = new Map();
  for (const p of xq.pieces) b.set(p.pos, { side: p.side, mt: p.revealed ? p.type : p.positionType, hidden: !p.revealed, type: p.type });
  return b;
}
function pseudo(b, from) {
  const pc = b.get(from); const [x, y] = xy(from); const out = [];
  const side = pc.side; const fwd = side === 'red' ? 1 : -1;
  const can = (tx, ty) => { if (!inB(tx, ty)) return false; const t = b.get(ps(tx, ty)); return !t || t.side !== side; };
  const occ = (tx, ty) => b.has(ps(tx, ty));
  switch (pc.mt) {
    case 'king': for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const tx = x + dx, ty = y + dy; if (inPalace(side, tx, ty) && can(tx, ty)) out.push(ps(tx, ty)); } break;
    case 'advisor': for (const [dx, dy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) { const tx = x + dx, ty = y + dy; if (pc.hidden && !inPalace(side, tx, ty)) continue; if (can(tx, ty)) out.push(ps(tx, ty)); } break;
    case 'elephant': for (const [dx, dy] of [[2, 2], [2, -2], [-2, 2], [-2, -2]]) { const tx = x + dx, ty = y + dy; if (!inB(tx, ty)) continue; if (pc.hidden && (side === 'red' ? ty > 4 : ty < 5)) continue; if (occ(x + dx / 2, y + dy / 2)) continue; if (can(tx, ty)) out.push(ps(tx, ty)); } break;
    case 'horse': for (const [dx, dy, lx, ly] of [[1, 2, 0, 1], [-1, 2, 0, 1], [1, -2, 0, -1], [-1, -2, 0, -1], [2, 1, 1, 0], [2, -1, 1, 0], [-2, 1, -1, 0], [-2, -1, -1, 0]]) { const tx = x + dx, ty = y + dy; if (!inB(tx, ty)) continue; if (occ(x + lx, y + ly)) continue; if (can(tx, ty)) out.push(ps(tx, ty)); } break;
    case 'rook': for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { let tx = x + dx, ty = y + dy; while (inB(tx, ty)) { if (occ(tx, ty)) { if (can(tx, ty)) out.push(ps(tx, ty)); break; } out.push(ps(tx, ty)); tx += dx; ty += dy; } } break;
    case 'cannon': for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { let tx = x + dx, ty = y + dy, screen = false; while (inB(tx, ty)) { if (!screen) { if (occ(tx, ty)) screen = true; else out.push(ps(tx, ty)); } else if (occ(tx, ty)) { if (can(tx, ty)) out.push(ps(tx, ty)); break; } tx += dx; ty += dy; } } break;
    case 'pawn': { const crossed = side === 'red' ? y >= 5 : y <= 4; if (can(x, y + fwd)) out.push(ps(x, y + fwd)); if (crossed) { if (can(x + 1, y)) out.push(ps(x + 1, y)); if (can(x - 1, y)) out.push(ps(x - 1, y)); } break; }
  }
  return out;
}
function kingPos(b, side) { for (const [p, v] of b) if (v.side === side && v.mt === 'king') return p; return null; }
function attacked(b, side) { // side's king attacked?
  const k = kingPos(b, side); if (!k) return true;
  for (const [p, v] of b) if (v.side !== side && pseudo(b, p).includes(k)) return true;
  const ok = kingPos(b, side === 'red' ? 'black' : 'red');
  if (ok && ok[0] === k[0]) { const [x, y1] = xy(k); const y2 = +ok[1]; let blocked = false; for (let y = Math.min(y1, y2) + 1; y < Math.max(y1, y2); y++) if (b.has(ps(x, y))) blocked = true; if (!blocked) return true; }
  return false;
}
function apply(b, from, to) { const n = new Map(b); const pc = n.get(from); n.delete(from); n.set(to, { ...pc }); return n; }
function legal(b, side) {
  const out = [];
  for (const [p, v] of b) { if (v.side !== side) continue; for (const t of pseudo(b, p)) { const n = apply(b, p, t); if (!attacked(n, side)) out.push({ from: p, to: t }); } }
  return out;
}
const key = (m) => m.from + '-' + m.to;
// 布局：req 为必须的位置→身份，其余按“尽量不同于位置类型”分配
function buildSide(side, req) {
  const pos = side === 'red' ? RED_POS : BLACK_POS;
  const bag = { rook: 2, horse: 2, elephant: 2, advisor: 2, cannon: 2, pawn: 5 };
  const out = {};
  for (const [p, t] of Object.entries(req || {})) { out[p] = t; bag[t]--; }
  const rest = pos.filter(p => !out[p]);
  for (const p of rest) {
    const avail = Object.keys(bag).filter(t => bag[t] > 0);
    let t = avail.find(t => t !== POS_TYPE[p] && t !== 'pawn') || avail.find(t => t !== POS_TYPE[p]) || avail[0];
    out[p] = t; bag[t]--;
  }
  for (const t in bag) if (bag[t] !== 0) throw new Error('bad layout ' + side);
  return out;
}
function layout(redReq, blackReq) { return { red: buildSide('red', redReq), black: buildSide('black', blackReq) }; }
module.exports = { POS_TYPE, RED_POS, BLACK_POS, fromView, legal, attacked, apply, key, layout, pseudo, xy, ps };
