'use strict';
// 象棋场景辅助
const L = require('./lib');
const X = require('./xq');
const err = (r) => r && r.body && r.body.error ? r.body.error.code + ' ' + r.body.error.message : (r ? r.status + ' ' + (r.text || '').slice(0, 200) : '');
function needKey() { if (!L.DCKEY) throw new global.NeedKey('AIDH_SECRET_DEAL_CONTROL_KEY not provided'); }
async function create(c, mode, dealControl) {
  const h = dealControl ? { 'X-Deal-Control-Key': L.DCKEY } : {};
  const body = { game: 'xiangqi', mode }; if (dealControl) body.dealControl = dealControl;
  const r = await c.createRoom(body, h);
  if (r.status === 403 && r.body && r.body.error && r.body.error.code === 'DEAL_CONTROL_FORBIDDEN') throw new global.NeedKey('deal control forbidden in test env');
  if (r.status !== 201) throw new Error('create room ' + err(r));
  return r.body.roomId;
}
// 联机对局：返回 red/black 客户端
async function pvp(ctx, dealControl) {
  const a = await L.newUser('A'), b = await L.newUser('B'); ctx.clients.push(a, b);
  const rid = await create(a, 'pvp', dealControl);
  const j = await b.join(rid); if (j.status !== 200) throw new Error('join ' + err(j));
  const sa = (await a.state(rid)).body;
  const red = sa.xiangqi.mySide === 'red' ? a : b; const black = red === a ? b : a;
  return { rid, a, b, red, black };
}
const board = (s) => JSON.stringify([...s.xiangqi.pieces].sort((p, q) => p.pos < q.pos ? -1 : 1));
// 走一步，期望成功：返回走后状态
async function ok(ctx, c, rid, from, to, label) {
  const before = (await c.state(rid)).body;
  const r = await c.move(rid, from, to);
  const s = r.body && r.body.xiangqi ? r.body : null;
  const moved = s && s.xiangqi.pieces.some(p => p.pos === to) && !s.xiangqi.pieces.some(p => p.pos === from);
  const turned = s && (s.xiangqi.status !== 'playing' || s.xiangqi.turn !== before.xiangqi.turn);
  const pass = r.status === 200 && moved && turned;
  if (label) ctx.cp(label, pass, `${from}->${to}: ${err(r)}`);
  else if (!pass) ctx.cp(`走法 ${from}->${to} 应成功`, false, err(r));
  return s;
}
// 走一步，期望被拒绝：棋盘与轮次不变
async function rej(ctx, c, rid, from, to, label) {
  const before = (await c.state(rid)).body;
  const r = await c.move(rid, from, to);
  const after = (await c.state(rid)).body;
  const pass = r.status >= 400 && board(before) === board(after) && before.xiangqi.turn === after.xiangqi.turn;
  ctx.cp(label || `走法 ${from}->${to} 被拒绝`, pass, `${from}->${to}: ${err(r)}`);
  return pass;
}
async function waitTurn(ctx, c, rid, side) {
  return L.waitState(c, rid, s => s.xiangqi.status !== 'playing' || (s.xiangqi.turn === side && !s.xiangqi.botThinking), ctx.budget);
}
async function score(c) { return (await c.me()).body.user.score; }
// 由引擎为一方挑一步（优先吃子/将死，避开已知不安全的）
function pickMove(view, side, prefer) {
  const b = X.fromView(view.xiangqi);
  const ms = X.legal(b, side);
  if (!ms.length) return null;
  const opp = side === 'red' ? 'black' : 'red';
  const val = { king: 100, rook: 9, cannon: 5, horse: 4, elephant: 2, advisor: 2, pawn: 1 };
  let best = null, bs = -1e9;
  for (const m of ms) {
    const n = X.apply(b, m.from, m.to);
    let s = Math.random();
    const cap = b.get(m.to); if (cap) s += 10 * (val[cap.mt] || 1);
    if (prefer === 'attack') {
      const oppMoves = X.legal(n, opp);
      if (oppMoves.length === 0) s += 10000;
      if (X.attacked(n, opp)) s += 5;
      // 避免被吃
      if (oppMoves.some(om => om.to === m.to)) s -= 3 * (val[b.get(m.from).mt] || 1);
      s -= oppMoves.length * 0.05;
    }
    if (s > bs) { bs = s; best = m; }
  }
  return best;
}
module.exports = { err, needKey, create, pvp, ok, rej, waitTurn, score, board, pickMove };
