'use strict';
// 德州扑克辅助：牌桌、行动循环、牌型评估
const L = require('./lib');
const err = (r) => r && r.body && r.body.error ? r.body.error.code + ' ' + r.body.error.message : (r ? r.status + ' ' + (r.text || '').slice(0, 200) : '');
async function table(ctx, n, setBalances) {
  const cs = []; for (let i = 0; i < n; i++) { const c = await L.newUser('P' + i); cs.push(c); ctx.clients.push(c); }
  if (setBalances) for (let i = 0; i < n; i++) if (setBalances[i] !== undefined) await L.setField(cs[i].username, 'chips', setBalances[i]);
  const cr = await cs[0].createRoom({ game: 'poker' }); if (cr.status !== 201) throw new Error('create ' + err(cr));
  const rid = cr.body.roomId;
  for (let i = 1; i < n; i++) { const j = await cs[i].join(rid); if (j.status !== 200) throw new Error('join ' + err(j)); }
  for (const c of cs) { c.seat = (await c.state(rid)).body.me.seat; }
  return { rid, cs, host: cs[0], bySeat: (s) => cs.find(c => c.seat === s) };
}
async function start(t, decks) {
  const r = await t.host.pstart(t.rid, decks ? { decks } : undefined);
  if (r.status === 403 && r.body && r.body.error && r.body.error.code === 'DEAL_CONTROL_FORBIDDEN') throw new global.NeedKey('deal control forbidden');
  if (r.status !== 200) throw new Error('start ' + err(r));
  return r.body;
}
const P = (s) => s.poker;
const seatOf = (s, n) => s.poker.seats.find(x => x.seat === n);
// 等待轮到某个真人行动或本手结束
async function waitActor(ctx, t, hn) {
  return L.waitState(t.host, t.rid, s => { const p = s.poker; if (hn !== undefined && p.handNumber !== hn) return true; if (p.handStatus !== 'in-hand') return true; if (p.toActSeat === null) return false; const c = t.bySeat(p.toActSeat); return !!c && !p.botThinking; }, ctx.budget);
}
// 打完当前这手：decide(view, client) 返回 [type, amount]
async function playHand(ctx, t, decide, onAction) {
  let s = (await t.host.state(t.rid)).body; const hn = s.poker.handNumber; let guard = 0;
  while (guard++ < 200) {
    s = await waitActor(ctx, t, hn);
    if (s.poker.handNumber !== hn || s.poker.handStatus !== 'in-hand') break;
    const c = t.bySeat(s.poker.toActSeat); const v = (await c.state(t.rid)).body;
    if (!v.poker.myActions) continue;
    const [type, amount] = decide(v, c);
    const r = await c.pact(t.rid, type, amount);
    if (onAction) await onAction(c, type, amount, r, v);
    if (r.status !== 200) throw new Error(`action ${type} ${amount} ${err(r)}`);
  }
  return waitResult(ctx, t.host, t.rid, hn);
}
async function waitResult(ctx, c, rid, hn) {
  return L.waitState(c, rid, s => s.poker.lastHand && s.poker.lastHand.handNumber === hn && (s.poker.handStatus === 'result' || s.poker.handNumber > hn || s.poker.handStatus === 'waiting'), ctx.budget);
}
async function waitNewHand(ctx, c, rid, hn) {
  return L.waitState(c, rid, s => s.poker.handNumber > hn && s.poker.handStatus === 'in-hand', ctx.budget);
}
const checkCall = (v) => { const m = v.poker.myActions; return m.canCheck ? ['check'] : ['call']; };
const foldOrCheck = (v) => { const m = v.poker.myActions; return m.canCheck ? ['check'] : ['fold']; };
// ---- 牌型评估 ----
const RANKS = '23456789TJQKA';
function eval5(cs) {
  const r = cs.map(c => RANKS.indexOf(c[0]) + 2).sort((a, b) => b - a); const su = cs.map(c => c[1]);
  const flush = su.every(x => x === su[0]);
  const u = [...new Set(r)]; let straight = 0;
  if (u.length === 5) { if (r[0] - r[4] === 4) straight = r[0]; else if (r[0] === 14 && r[1] === 5) straight = 5; }
  const cnt = {}; r.forEach(x => cnt[x] = (cnt[x] || 0) + 1);
  const g = Object.entries(cnt).map(([k, v]) => [v, +k]).sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  const ks = g.map(x => x[1]);
  if (straight && flush) return [8, straight];
  if (g[0][0] === 4) return [7, ...ks];
  if (g[0][0] === 3 && g[1][0] === 2) return [6, ...ks];
  if (flush) return [5, ...r];
  if (straight) return [4, straight];
  if (g[0][0] === 3) return [3, ...ks];
  if (g[0][0] === 2 && g[1][0] === 2) return [2, ...ks];
  if (g[0][0] === 2) return [1, ...ks];
  return [0, ...r];
}
const cmp = (a, b) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] || 0) - (b[i] || 0); if (d) return d; } return 0; };
function best7(cards) { let best = null; for (let i = 0; i < 7; i++) for (let j = i + 1; j < 7; j++) { const five = cards.filter((_, k) => k !== i && k !== j); const e = eval5(five); if (!best || cmp(e, best) > 0) best = e; } return best; }
const RANK_NAMES = ['high-card', 'pair', 'two-pair', 'three-of-a-kind', 'straight', 'flush', 'full-house', 'four-of-a-kind', 'straight-flush'];
// 校验摊牌结果：底池给评估最大的玩家（并列平分）
function verifyShowdown(lh) {
  const sd = lh.showdown; if (!sd || sd.length < 2) return 'no showdown';
  const ev = sd.map(x => ({ seat: x.seat, e: best7(x.holeCards.concat(lh.board)), rank: x.handRank }));
  for (const x of ev) if (RANK_NAMES[x.e[0]] !== x.rank) return `handRank ${x.rank} != ${RANK_NAMES[x.e[0]]} seat ${x.seat}`;
  let top = ev[0].e; for (const x of ev) if (cmp(x.e, top) > 0) top = x.e;
  const winners = ev.filter(x => cmp(x.e, top) === 0).map(x => x.seat).sort();
  const pr = lh.potResults; if (!pr || pr.length !== 1) return pr && pr.length > 1 ? 'multi-pot' : 'no pot';
  const got = pr[0].winners.map(w => w.seat).sort();
  if (JSON.stringify(got) !== JSON.stringify(winners)) return `winners ${got} expected ${winners}`;
  const sum = pr[0].winners.reduce((a, w) => a + w.amount, 0); if (sum !== pr[0].amount) return 'pot not fully distributed';
  return '';
}
const netSum0 = (lh) => lh.net.reduce((a, x) => a + x.net, 0) === 0;
module.exports = { err, table, start, P, seatOf, waitActor, playHand, waitResult, waitNewHand, checkCall, foldOrCheck, best7, eval5, cmp, verifyShowdown, netSum0, RANK_NAMES };
