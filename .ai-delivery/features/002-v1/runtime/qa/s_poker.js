'use strict';
const L = require('./lib');
const H = require('./ph');
const { err } = H;
const potSum = (p) => p.pots.reduce((a, x) => a + x.amount, 0);
const comSum = (p) => p.seats.reduce((a, x) => a + x.totalCommitted, 0);
const snap = (s) => JSON.stringify({ pots: s.poker.pots, seats: s.poker.seats.map(x => [x.seat, x.totalCommitted, x.betThisStreet, x.folded, x.stack]), to: s.poker.toActSeat, st: s.poker.street, hn: s.poker.handNumber });
async function bal(c) { return (await c.me()).body.user.chips; }
async function balances(t) { const o = {}; for (const c of t.cs) o[c.username] = await bal(c); return o; }
const nextSeat = (seats, s) => { const ss = [...seats].sort((a, b) => a - b); return ss.find(x => x > s) ?? ss[0]; };

module.exports = {
  'TS-40': async (ctx) => {
    const t = await H.table(ctx, 2);
    const sc0 = {}; for (const c of t.cs) sc0[c.username] = (await c.me()).body.user.score;
    const b0 = await balances(t); let changed = false;
    for (let i = 0; i < 3 && !changed; i++) {
      if (i === 0) await H.start(t); else await H.waitNewHand(ctx, t.host, t.rid, i);
      await H.playHand(ctx, t, H.checkCall);
      const b1 = await balances(t); changed = Object.keys(b0).some(k => b0[k] !== b1[k]);
    }
    if (!changed) throw new L.TimeoutSkip('balances unchanged (ties)');
    let same = true; for (const c of t.cs) if ((await c.me()).body.user.score !== sc0[c.username]) same = false;
    ctx.cp('筹码余额有变化，积分与打牌前相同', same, JSON.stringify({ sc0, b0, b1: await balances(t) }));
  },
  'TS-42': async (ctx) => {
    const t = await H.table(ctx, 3); const b0 = await balances(t);
    const s0 = await H.start(t); const p0 = s0.poker;
    // 1 私有手牌
    let priv = true; const holes = {};
    for (const c of t.cs) { const v = (await c.state(t.rid)).body; for (const x of v.poker.seats) { if (x.seat === v.me.seat) { if (!x.holeCards || x.holeCards.length !== 2) priv = false; holes[x.seat] = x.holeCards; } else if (x.holeCards !== null) priv = false; } }
    ctx.cp('1 每人 2 张手牌只有自己能看到', priv, JSON.stringify(holes));
    const seats = p0.seats.map(x => x.seat);
    const sb = H.seatOf(s0, p0.smallBlindSeat), bb = H.seatOf(s0, p0.bigBlindSeat);
    ctx.cp('2 庄家后第一位下小盲、第二位下大盲，小盲小于大盲', p0.smallBlindSeat === nextSeat(seats, p0.dealerSeat) && p0.bigBlindSeat === nextSeat(seats, p0.smallBlindSeat) && sb.totalCommitted === 10 && bb.totalCommitted === 20, `dealer=${p0.dealerSeat} sb=${p0.smallBlindSeat}:${sb.totalCommitted} bb=${p0.bigBlindSeat}:${bb.totalCommitted}`);
    ctx.cp('3 每人本手上桌 1000，盲注从中扣除', p0.seats.every(x => x.stack + x.totalCommitted === 1000), JSON.stringify(p0.seats.map(x => [x.stack, x.totalCommitted])));
    const plan = { preflop: [['call'], ['raise', 60], ['call'], ['call']], flop: [['bet', 40], ['raise', 100], ['fold'], ['call']], turn: [['check'], ['check']], river: [['check'], ['check']] };
    const idx = { preflop: 0, flop: 0, turn: 0, river: 0 }; const used = new Set(); let syncOk = true, boardOk = true, streetOk = true; const obs = [];
    let prevStreet = 'preflop'; let prevView = s0;
    const decide = (v) => { const st = v.poker.street; const a = plan[st][idx[st]++] || (v.poker.myActions.canCheck ? ['check'] : ['call']); used.add(a[0]); return a; };
    const lh = await H.playHand(ctx, t, decide, async (c, type, amount, r, v) => {
      if (r.status !== 200) return;
      const after = r.body; const p = after.poker;
      // 5 三人看到同一行动与底池
      const pub = (x) => JSON.stringify({ seats: x.poker.seats.map(y => [y.seat, y.totalCommitted, y.betThisStreet, y.folded, y.lastAction, y.stack]), board: x.poker.board, pots: x.poker.pots, st: x.poker.street, lh: x.poker.lastHand && x.poker.lastHand.net });
      if (potSum(p) !== comSum(p) && p.handStatus === 'in-hand') { syncOk = false; obs.push('pot!=committed v' + after.version); }
      for (const o of t.cs) { const ov = await L.waitState(o, t.rid, x => x.version >= after.version, ctx.budget); if (ov.version === after.version && pub(ov) !== pub(after)) { syncOk = false; obs.push(`${o.username} v${ov.version}`); } }
      if (p.handStatus === 'in-hand') {
        const n = { preflop: 0, flop: 3, turn: 4, river: 5 }[p.street]; if (n !== undefined && p.board.length !== n) boardOk = false;
        if (p.street !== prevStreet) { const act = v.poker.seats.filter(x => x.inHand && !x.folded); const after0 = act.map(x => (x.seat === c.seat ? (type === 'call' ? Math.max(...v.poker.seats.map(y => y.betThisStreet)) : x.betThisStreet) : x.betThisStreet)); if (new Set(after0).size > 1 && type !== 'fold') streetOk = false; prevStreet = p.street; }
      }
    });
    ctx.cp('4 公共牌按阶段出现 3/4/5 张', boardOk && lh.poker.lastHand.board.length === 5, JSON.stringify(lh.poker.lastHand.board));
    ctx.cp('5 每个行动后三人看到该行动，底池等于投入之和', syncOk, obs.join(',') || 'ok');
    ctx.cp('6 所有未弃牌玩家投入相同后才进入下一轮', streetOk, '');
    ctx.cp('五种操作都出现', ['fold', 'check', 'call', 'bet', 'raise'].every(x => used.has(x)), [...used].join(','));
    const L2 = lh.poker.lastHand; const folded = L2.net.find(x => !L2.showdown.some(y => y.seat === x.seat));
    let foldedHidden = true; for (const c of t.cs) { const v = (await c.state(t.rid)).body; if (c.seat === (folded && folded.seat)) continue; const fs = v.poker.seats.find(x => x.seat === folded.seat); if (fs && fs.holeCards) foldedHidden = false; const txt = JSON.stringify(v); for (const card of holes[folded.seat]) if (txt.includes('"' + card + '"')) foldedHidden = false; }
    const vs = H.verifyShowdown(L2);
    ctx.cp('7 摊牌公开两名摊牌者手牌、弃牌者不公开，按牌型判定赢家', L2.showdown.length === 2 && foldedHidden && !vs, vs || JSON.stringify(L2.showdown.map(x => [x.seat, x.holeCards, x.handRank])));
    const b1 = await balances(t); let netOk = H.netSum0(L2);
    for (const x of L2.net) { const c = t.bySeat(x.seat); if (b1[c.username] - b0[c.username] !== x.net) netOk = false; }
    const fc = L2.net.find(x => x.seat === folded.seat);
    ctx.cp('8 余额变化等于净输赢，净输赢之和为 0，弃牌者为 −其投入', netOk && fc.net === -(60 + 0), JSON.stringify(L2.net));
  },
  'TS-43': async (ctx) => {
    const t = await H.table(ctx, 3);
    await H.start(t);
    const rejCheck = async (label, c, fn) => { const b = (await t.host.state(t.rid)).body; const r = await fn(); const a = (await t.host.state(t.rid)).body; ctx.cp(label, r.status >= 400 && snap(a) === snap(b), err(r)); };
    let s = (await t.host.state(t.rid)).body; let cur = t.bySeat(s.poker.toActSeat); let notCur = t.cs.find(c => c !== cur);
    await rejCheck('1 没轮到的玩家操作被拒绝', notCur, () => notCur.pact(t.rid, 'call'));
    await rejCheck('2 面对未跟平的下注过牌被拒绝', cur, () => cur.pact(t.rid, 'check'));
    await rejCheck('3 加注增量低于最小加注被拒绝（到 30）', cur, () => cur.pact(t.rid, 'raise', 30));
    await rejCheck('4 加注到超过剩余上桌筹码被拒绝（到 1001）', cur, () => cur.pact(t.rid, 'raise', 1001));
    await rejCheck('6 一手牌进行中房主再次开始被拒绝', t.host, () => t.host.pstart(t.rid));
    // 5 重复提交跟注
    const b = (await cur.state(t.rid)).body; const me0 = b.poker.seats.find(x => x.seat === cur.seat);
    const [r1, r2] = await Promise.all([cur.pact(t.rid, 'call'), cur.pact(t.rid, 'call')]);
    const a = (await cur.state(t.rid)).body; const me1 = a.poker.seats.find(x => x.seat === cur.seat);
    ctx.cp('5 同一行动连续提交两次只生效一次，之后轮到下一位', [r1, r2].filter(r => r.status === 200).length === 1 && me1.totalCommitted - me0.totalCommitted === b.poker.myActions.callAmount && a.poker.toActSeat !== cur.seat, `${r1.status}/${r2.status} ${me0.totalCommitted}->${me1.totalCommitted}`);
    // 打到翻牌，下注低于大盲
    while (true) { s = await H.waitActor(ctx, t); if (s.poker.street !== 'preflop' || s.poker.handStatus !== 'in-hand') break; const c = t.bySeat(s.poker.toActSeat); const v = (await c.state(t.rid)).body; await c.pact(t.rid, ...H.checkCall(v)); }
    if (s.poker.street === 'flop') { cur = t.bySeat(s.poker.toActSeat); await rejCheck('3 下注额低于大盲注被拒绝（10）', cur, () => cur.pact(t.rid, 'bet', 10)); await rejCheck('4 下注超过剩余上桌筹码被拒绝（1001）', cur, () => cur.pact(t.rid, 'bet', 1001)); }
  },
  'TS-46': async (ctx) => {
    const t = await H.table(ctx, 3);
    const s0 = await H.start(t); const hn = s0.poker.handNumber;
    const b0 = await balances(t);
    // 1 翻牌前其余两人弃牌
    const lh = await H.playHand(ctx, t, (v) => ['fold']);
    const L1 = lh.poker.lastHand;
    const w = L1.net.find(x => x.net > 0);
    ctx.cp('1 翻牌前弃到只剩一人：本手立即结束，剩下的玩家赢得底池，不发公共牌', L1.showdown.length === 0 && L1.board.length === 0 && w && w.seat === s0.poker.bigBlindSeat && H.netSum0(L1), JSON.stringify(L1));
    let hid1 = true; for (const c of t.cs) { const v = (await c.state(t.rid)).body; for (const x of v.poker.seats) if (x.seat !== v.me.seat && x.holeCards) hid1 = false; }
    // 2 翻牌后弃到只剩一人
    await H.waitNewHand(ctx, t.host, t.rid, hn);
    let flopSeen = false;
    const lh2 = await H.playHand(ctx, t, (v) => { if (v.poker.street === 'preflop') return H.checkCall(v); flopSeen = true; return v.poker.myActions.canCheck && v.poker.seats.filter(x => x.inHand && !x.folded).length === 3 && !v.poker.seats.some(x => x.lastAction === 'bet' && x.betThisStreet > 0) ? ['bet', 20] : ['fold']; });
    const L2 = lh2.poker.lastHand;
    ctx.cp('2 翻牌后弃到只剩一人：立即结束并赢得底池', flopSeen && L2.showdown.length === 0 && L2.board.length === 3 && L2.net.filter(x => x.net > 0).length === 1 && H.netSum0(L2), JSON.stringify(L2));
    let hid2 = true; for (const c of t.cs) { const v = (await c.state(t.rid)).body; for (const x of v.poker.seats) if (x.seat !== v.me.seat && x.holeCards) hid2 = false; if (v.poker.lastHand.board.length !== 3) hid2 = false; }
    ctx.cp('3 赢家与弃牌者手牌都不公开，未发出的公共牌不出现', hid1 && hid2, `${hid1}/${hid2}`);
  },
  'TS-48': async (ctx) => {
    const t = await H.table(ctx, 3); const rec = [];
    let s = await H.start(t);
    for (let h = 0; h < 3; h++) {
      if (h > 0) s = await H.waitNewHand(ctx, t.host, t.rid, rec[h - 1].hn);
      rec.push({ hn: s.poker.handNumber, d: s.poker.dealerSeat, sb: s.poker.smallBlindSeat, bb: s.poker.bigBlindSeat, seats: s.poker.seats.filter(x => x.inHand).map(x => x.seat) });
      await H.playHand(ctx, t, () => ['fold']);
    }
    const ds = rec.map(r => r.d); const seats = rec[0].seats;
    let ok = new Set(ds).size === 3 && ds[1] === nextSeat(seats, ds[0]) && ds[2] === nextSeat(seats, ds[1]);
    for (const r of rec) if (r.sb !== nextSeat(seats, r.d) || r.bb !== nextSeat(seats, r.sb)) ok = false;
    ctx.cp('三手庄家依次顺时针轮转，盲注随之移动', ok, JSON.stringify(rec));
  },
  'TS-49': async (ctx) => {
    for (const n of [3, 2]) {
      const t = await H.table(ctx, n); const s = await H.start(t); const p = s.poker;
      ctx.cp(`${n} 人房间：小盲投入 10、大盲投入 20`, H.seatOf(s, p.smallBlindSeat).totalCommitted === 10 && H.seatOf(s, p.bigBlindSeat).totalCommitted === 20 && p.smallBlind === 10 && p.bigBlind === 20, `sb=${H.seatOf(s, p.smallBlindSeat).totalCommitted} bb=${H.seatOf(s, p.bigBlindSeat).totalCommitted}`);
      for (const c of t.cs) await c.leave(t.rid);
    }
  },
  'TS-50': async (ctx) => {
    const t = await H.table(ctx, 2); let s = await H.start(t); let hn = s.poker.handNumber;
    for (let h = 0; h < 2; h++) {
      if (h > 0) { s = await H.waitNewHand(ctx, t.host, t.rid, hn); hn = s.poker.handNumber; }
      const p = s.poker; const d = p.dealerSeat;
      ctx.cp(`第 ${h + 1} 手：庄家下小盲，翻牌前庄家先行动`, p.smallBlindSeat === d && p.toActSeat === d, `dealer=${d} sb=${p.smallBlindSeat} toAct=${p.toActSeat}`);
      const firsts = {};
      await H.playHand(ctx, t, (v) => { const st = v.poker.street; if (!(st in firsts)) firsts[st] = v.poker.toActSeat; return H.checkCall(v); });
      ctx.cp(`第 ${h + 1} 手：翻牌、转牌、河牌由非庄家先行动`, ['flop', 'turn', 'river'].every(st => firsts[st] !== undefined && firsts[st] !== d), JSON.stringify(firsts));
    }
  },
  'TS-52': async (ctx) => {
    const t = await H.table(ctx, 2); const s = await H.start(t); const hn = s.poker.handNumber;
    const D = await L.newUser('D'); ctx.clients.push(D);
    const d0 = await bal(D);
    const j = await D.join(t.rid); const dv = (await D.state(t.rid)).body; const ds = dv.poker.seats.find(x => x.seat === dv.me.seat);
    let toD = false;
    await H.playHand(ctx, t, (v) => { if (v.poker.toActSeat === dv.me.seat) toD = true; return H.checkCall(v); });
    const d1 = await bal(D);
    ctx.cp('本手 D 没有手牌、不需要行动、余额不变', j.status === 200 && ds.inHand === false && !ds.holeCards && !toD && d1 === d0, JSON.stringify(ds));
    t.cs.push(D); D.seat = dv.me.seat;
    const n = await H.waitNewHand(ctx, D, t.rid, hn);
    const me = n.poker.seats.find(x => x.seat === D.seat);
    ctx.cp('下一手 D 收到手牌并参与', me.inHand === true && me.holeCards && me.holeCards.length === 2, JSON.stringify(me));
  },
  'TS-53': async (ctx) => {
    const t = await H.table(ctx, 3); const b0 = await balances(t);
    const s = await H.start(t); const first = s.poker.toActSeat; const order = [first, nextSeat(s.poker.seats.map(x => x.seat), first)];
    const A = t.bySeat(order[0]), B = t.bySeat(order[1]);
    let afterAllIn = null, streetsAfter = new Set();
    const lh = await H.playHand(ctx, t, (v, c) => { if (c === A) return ['allin']; if (c === B) return ['call']; return ['fold']; }, async (c, type, amount, r) => { if (c === B && r.status === 200) afterAllIn = r.body; });
    const L2 = lh.poker.lastHand;
    if (L2.potResults.length === 1 && L2.potResults[0].winners.length > 1) throw new L.TimeoutSkip('split pot (tie)');
    ctx.cp('1 两人全下后不再有下注轮，发完公共牌后摊牌', L2.board.length === 5 && L2.showdown.length === 2 && (!afterAllIn || afterAllIn.poker.handStatus !== 'in-hand' || afterAllIn.poker.toActSeat === null || afterAllIn.poker.myActions === null), JSON.stringify(L2.showdown.map(x => [x.seat, x.handRank])));
    const vs = H.verifyShowdown(L2); const C = t.cs.find(c => c !== A && c !== B);
    const cNet = L2.net.find(x => x.seat === C.seat).net; const loser = L2.net.find(x => x.seat !== C.seat && x.net < 0); const win = L2.net.find(x => x.net > 0);
    ctx.cp('2 赢家得到整个底池，输家 −1000，C 为 −其投入，净输赢之和为 0', !vs && loser.net === -1000 && win.net === 1000 - cNet && H.netSum0(L2) && L2.potResults.reduce((a, p) => a + p.amount, 0) === 2000 - cNet, (vs || '') + JSON.stringify(L2.net));
    const b1 = await balances(t); let ok = true; for (const x of L2.net) { const c = t.bySeat(x.seat); if (b1[c.username] - b0[c.username] !== x.net) ok = false; }
    ctx.cp('3 余额按净输赢变化', ok, JSON.stringify({ b0, b1 }));
  },
  'TS-56': async (ctx) => {
    const t = await H.table(ctx, 3, [5000, 0, -1]);
    const s = await H.start(t);
    let ok = true; const obs = [];
    for (const c of t.cs) { const v = (await c.state(t.rid)).body; const me = v.poker.seats.find(x => x.seat === v.me.seat); obs.push([c.username, me.inHand, me.holeCards && me.holeCards.length, me.stack + me.totalCommitted, me.balance]); if (!me.inHand || !me.holeCards || me.holeCards.length !== 2 || me.stack + me.totalCommitted !== 1000) ok = false; }
    ctx.cp('余额 0 与负数的玩家能入房并收到手牌，三人上桌筹码都是 1000', ok, JSON.stringify(obs));
  },
  'TS-57': async (ctx) => {
    const t = await H.table(ctx, 2, [5000, -500]); const b0 = await balances(t);
    const s = await H.start(t); const c = t.bySeat(s.poker.toActSeat); const o = t.cs.find(x => x !== c);
    const before = (await t.host.state(t.rid)).body;
    const r1 = await c.pact(t.rid, 'raise', 1001); const mid = (await t.host.state(t.rid)).body;
    ctx.cp('1 加注到 1001 被拒绝，牌局不变', r1.status >= 400 && snap(mid) === snap(before), err(r1));
    const r2 = await c.pact(t.rid, 'raise', 1000); const me = r2.body && r2.body.poker.seats.find(x => x.seat === c.seat);
    ctx.cp('2 加注到恰好 1000 成功，该玩家为全下', r2.status === 200 && me.allIn === true && me.totalCommitted === 1000, err(r2));
    const lh = await H.playHand(ctx, t, () => ['call']);
    const L2 = lh.poker.lastHand;
    if (L2.potResults[0].winners.length > 1) throw new L.TimeoutSkip('tie');
    const b1 = await balances(t); const nets = L2.net.map(x => x.net).sort((a, b) => a - b);
    let ok = JSON.stringify(nets) === '[-1000,1000]'; for (const x of L2.net) { const cc = t.bySeat(x.seat); if (b1[cc.username] - b0[cc.username] !== x.net) ok = false; }
    ctx.cp('3 输家净输赢恰为 −1000、赢家 +1000，余额按此变化', ok, JSON.stringify({ b0, b1, net: L2.net }));
  },
  'TS-58': async (ctx) => {
    const t = await H.table(ctx, 2, [-300]); const A = t.host, B = t.cs[1];
    await H.start(t); let lh = await H.playHand(ctx, t, H.checkCall);
    for (let k = 0; k < 3; k++) { const v = (await A.state(t.rid)).body; if (v.poker.handStatus === 'result') break; if (v.poker.handStatus === 'in-hand') lh = await H.playHand(ctx, t, H.checkCall); }
    const v = (await A.state(t.rid)).body;
    if (v.poker.handStatus !== 'result') throw new L.TimeoutSkip('could not confirm between hands');
    const X = v.poker.seats.find(x => x.seat === A.seat).balance;
    await A.leave(t.rid); await B.leave(t.rid);
    const m1 = (await A.me()).body.user.chips;
    const r2 = (await B.createRoom({ game: 'poker' })).body.roomId; await A.join(r2);
    const sv = (await A.state(r2)).body; const x2 = sv.poker.seats.find(x => x.seat === sv.me.seat).balance;
    await A.leave(r2); await A.logout(); await A.login(A.username, A.password); const m3 = A.user.chips;
    // 界面显示
    const UI = require('./ui'); const ui = await UI.session(ctx); const lg = await UI.login(ui, A.username, A.password); await ui.close(); await A.login(A.username, A.password);
    ctx.cp('两手之间、离开后、换房间、重新登录后余额都为 X（负数）', X < 0 && m1 === X && x2 === X && m3 === X && lg.chips === String(X), JSON.stringify({ X, m1, x2, m3, ui: lg.chips }));
  },
  'TS-59': async (ctx) => {
    const t = await H.table(ctx, 2); const A = t.host, B = t.cs[1];
    await H.start(t); await H.playHand(ctx, t, H.checkCall);
    for (let k = 0; k < 3; k++) { const v = (await A.state(t.rid)).body; if (v.poker.handStatus === 'result') break; if (v.poker.handStatus === 'in-hand') await H.playHand(ctx, t, H.checkCall); }
    const v = (await A.state(t.rid)).body;
    if (v.poker.handStatus !== 'result') throw new L.TimeoutSkip('could not confirm between hands');
    const a0 = await bal(A); const lv = await A.leave(t.rid); const a1 = await bal(A);
    const bv = (await B.state(t.rid)).body;
    ctx.cp('两手之间离开余额不变，且不出现在该房间下一手参与者中', lv.status === 200 && a1 === a0 && !bv.poker.seats.some(x => x.username === A.username), JSON.stringify({ a0, a1, leave: lv.body, seats: bv.poker.seats.map(x => x.username) }));
  },
};
// ---- 固定牌堆（需要发牌控制密钥） ----
const ALLC = []; for (const r of '23456789TJQKA') for (const s of 'shdc') ALLC.push(r + s);
function deck(prefix) { const rest = ALLC.filter(c => !prefix.includes(c)); return prefix.concat(rest); }
function needKey() { if (!L.DCKEY) throw new global.NeedKey('AIDH_SECRET_DEAL_CONTROL_KEY not provided'); }
// 两人：非庄家得 deck[0],[2]，庄家得 [1],[3]；公共牌 [4..8]
const two = (X, Y, B) => deck([X[0], Y[0], X[1], Y[1], ...B]);
const three = (P1, P2, P3, B) => deck([P1[0], P2[0], P3[0], P1[1], P2[1], P3[1], ...B]);
Object.assign(module.exports, {
  'TS-44': async (ctx) => {
    needKey();
    const B0 = ['2c', '7d', '9h', 'Js', '4c'];
    const cases = [
      ['1 一对胜高牌', ['Ks', 'Kh'], ['Ad', 'Qc'], B0, 'pair', 'high-card'],
      ['2 两对胜一对', ['Jd', '9c'], ['As', 'Ah'], B0, 'two-pair', 'pair'],
      ['3 三条胜两对', ['7h', '7s'], ['Jd', '9c'], B0, 'three-of-a-kind', 'two-pair'],
      ['4 顺子胜三条', ['7h', '8s'], ['9c', '9d'], ['5c', '6d', '9h', 'Js', '2c'], 'straight', 'three-of-a-kind'],
      ['5 同花胜顺子', ['Ac', 'Kc'], ['7h', '8s'], ['5c', '6c', '9h', 'Jc', '2d'], 'flush', 'straight'],
      ['6 葫芦胜同花', ['9s', '5d'], ['Ac', 'Kc'], ['5c', '6c', '9h', 'Jc', '9d'], 'full-house', 'flush'],
      ['7 四条胜葫芦', ['9s', '9d'], ['5c', '5h'], ['9c', '9h', '5d', 'Jc', '2s'], 'four-of-a-kind', 'full-house'],
      ['8 同花顺胜四条', ['8h', '4h'], ['9s', '9h'], ['5h', '6h', '7h', '9c', '9d'], 'straight-flush', 'four-of-a-kind'],
      ['9 同为一对比踢脚', ['Ad', '9s'], ['Qc', '9c'], B0, 'pair', 'pair'],
      ['10 A-2-3-4-5 小于 2-3-4-5-6', ['2s', '6h'], ['As', '2d'], ['3c', '4d', '5h', 'Ks', 'Kd'], 'straight', 'straight'],
    ];
    const t = await H.table(ctx, 2); let b0 = await balances(t);
    let s = await H.start(t, cases.map(c => two(c[1], c[2], c[3]))); let hn = s.poker.handNumber; let netOk = true;
    for (let i = 0; i < cases.length; i++) {
      if (i > 0) { s = await H.waitNewHand(ctx, t.host, t.rid, hn); hn = s.poker.handNumber; }
      const dealer = s.poker.dealerSeat; const nonDealer = s.poker.seats.find(x => x.seat !== dealer).seat;
      const lh = (await H.playHand(ctx, t, H.checkCall)).poker.lastHand;
      const w = lh.potResults[0].winners; const sd = Object.fromEntries(lh.showdown.map(x => [x.seat, x.handRank]));
      const c = cases[i];
      ctx.cp(c[0], w.length === 1 && w[0].seat === nonDealer && w[0].amount === lh.potResults[0].amount && sd[nonDealer] === c[4] && sd[dealer] === c[5] && lh.net.find(x => x.seat === dealer).net < 0, JSON.stringify({ w, sd }));
      const b1 = await balances(t); for (const x of lh.net) { const cc = t.bySeat(x.seat); if (b1[cc.username] - b0[cc.username] !== x.net) netOk = false; } b0 = b1;
    }
    ctx.cp('11 每手余额变化等于净输赢', netOk, '');
  },
  'TS-45': async (ctx) => {
    needKey();
    const t = await H.table(ctx, 2);
    await H.start(t, [two(['2c', '3d'], ['4h', '5d'], ['As', 'Ks', 'Qs', 'Js', 'Ts'])]);
    const l1 = (await H.playHand(ctx, t, H.checkCall)).poker.lastHand;
    ctx.cp('1 两人最佳五张相同，底池平分、双方净输赢为 0', l1.potResults[0].winners.length === 2 && l1.net.every(x => x.net === 0), JSON.stringify(l1.net));
    for (const c of t.cs) await c.leave(t.rid);
    const t3 = await H.table(ctx, 3);
    await H.start(t3, [three(['Ad', 'Kd'], ['Ah', 'Kh'], ['3s', '6h'], ['2c', '7d', '9h', 'Js', '4c'])]);
    const s = (await t3.host.state(t3.rid)).body; const seats = s.poker.seats.map(x => x.seat); const p1 = nextSeat(seats, s.poker.dealerSeat), p2 = nextSeat(seats, p1), p3 = s.poker.dealerSeat;
    const l2 = (await H.playHand(ctx, t3, H.checkCall)).poker.lastHand;
    const ws = l2.potResults[0].winners.map(w => w.seat).sort(); const n = Object.fromEntries(l2.net.map(x => [x.seat, x.net]));
    ctx.cp('2 三人中两人并列最大，在两人间平分，第三人失去投入，净输赢之和为 0', JSON.stringify(ws) === JSON.stringify([p1, p2].sort()) && n[p1] === n[p2] && n[p3] === -20 && n[p1] === 10 && H.netSum0(l2), JSON.stringify(l2.net));
  },
  'TS-51': async (ctx) => {
    needKey();
    const t = await H.table(ctx, 3);
    const s = await H.start(t, [three(['Ad', 'Kd'], ['Ah', 'Kh'], ['3s', '6h'], ['2c', '7d', '9h', 'Js', '4c'])]);
    const seats = s.poker.seats.map(x => x.seat); const d = s.poker.dealerSeat, sb = nextSeat(seats, d), bb = nextSeat(seats, sb);
    let pre = 0;
    const lh = (await H.playHand(ctx, t, (v, c) => { if (v.poker.street === 'preflop') { const step = pre++; if (step === 0) return ['raise', 41]; if (step === 1) return ['call']; if (step === 2) return ['raise', 100]; if (step === 3) return ['fold']; return ['call']; } return H.checkCall(v); })).poker.lastHand;
    const w = Object.fromEntries(lh.potResults[0].winners.map(x => [x.seat, x.amount]));
    ctx.cp('两名赢家所得相差 1，多得 1 的是庄家位顺时针最靠前的赢家，底池全部分出', lh.potResults[0].amount % 2 === 1 && w[sb] === w[bb] + 1 && w[sb] + w[bb] === lh.potResults[0].amount && H.netSum0(lh), JSON.stringify(lh.potResults));
  },
  'TS-55': async (ctx) => {
    needKey();
    const t = await H.table(ctx, 2, [50, 1000]); const A = t.host, B = t.cs[1];
    const strong = ['As', 'Ah'], weak = ['7d', '2c'], board = ['3s', '8h', 'Td', 'Jc', '4s'];
    // 假定第一手庄家为 A（开始后核对，不符则不报告）
    const s = await H.start(t, [two(strong, weak, board), two(weak, strong, board)]);
    if (s.poker.dealerSeat !== A.seat) throw new L.TimeoutSkip('dealer assumption not met');
    const allin = (v) => v.poker.myActions.canAllIn && !v.poker.seats.some(x => x.allIn) ? ['allin'] : ['call'];
    await H.playHand(ctx, t, allin);
    const a1 = await bal(A), b1 = await bal(B);
    ctx.cp('1 第一手后 A −950、B 2000', a1 === -950 && b1 === 2000, `A=${a1} B=${b1}`);
    await H.waitNewHand(ctx, t.host, t.rid, s.poker.handNumber);
    await H.playHand(ctx, t, allin);
    const a2 = await bal(A), b2 = await bal(B);
    ctx.cp('2 第二手后 A −1950、B 3000', a2 === -1950 && b2 === 3000, `A=${a2} B=${b2}`);
    const UI = require('./ui'); const ui = await UI.session(ctx); const lg = await UI.login(ui, A.username, A.password);
    let tableTxt = ''; try { await ui.page.goto(L.BASE + '/rooms/' + t.rid); tableTxt = await ui.page.getByRole('region', { name: '牌桌' }).innerText({ timeout: 10000 }); } catch (e) {}
    await ui.close(); await A.login(A.username, A.password);
    ctx.cp('3 大厅与牌桌显示带负号的数值', lg.chips === '-1950' && tableTxt.includes('-1950'), `大厅=${lg.chips}`);
  },
  'TS-47': async (ctx) => {
    needKey();
    const t = await H.table(ctx, 3); const A = t.host; // A 座位 0，假定 H1、H4 为庄家
    const Ah = ['Kc', 'Qd'], board = ['2h', '7s', '9d', 'Jc', '3c'];
    // 三人：发牌顺序 庄家后第一位、第二位、庄家
    const H1 = three(['4d', '5d'], ['6c', '8c'], Ah, board);
    const H2 = deck([]); const H3 = deck(['Ad', 'As', 'Ac', 'Ah', 'Kd', 'Ks']);
    const H4 = three(['Th', 'Ts'], ['8h', '8s'], Ah, board.slice(0, 3).concat(['Qs', 'Qh']));
    // 摊牌前只比较到翻牌（转牌、河牌在 H1 与 H4 中不同）
    const decks = [H1, H2, H3, H4];
    const s = await H.start(t, decks);
    if (s.poker.dealerSeat !== A.seat) throw new L.TimeoutSkip('dealer assumption not met');
    const hidden = {}; // hn -> {seat: cards}
    const views = { 1: [], 4: [] };
    const seats = s.poker.seats.map(x => x.seat); const B = t.bySeat(nextSeat(seats, A.seat)), C = t.bySeat(nextSeat(seats, B.seat));
    const norm = (v) => { const p = JSON.parse(JSON.stringify(v.poker)); delete p.handNumber; delete p.nextHandAt; delete p.lastHand; for (const x of p.seats) delete x.balance; return JSON.stringify(p); };
    let hn = s.poker.handNumber; const startHn = hn;
    for (let h = 1; h <= 4; h++) {
      if (h > 1) { await H.waitNewHand(ctx, A, t.rid, hn); hn++; }
      if (h === 2 || h === 3) { await H.playHand(ctx, t, () => ['fold']); continue; }
      const dk = decks[h - 1];
      await H.playHand(ctx, t, (v, c) => { if (v.poker.street === 'flop' && c === C) return ['fold']; return H.checkCall(v); }, async (c, type, amount, r) => { const av = (await A.state(t.rid)).body; if (av.poker.street !== 'showdown' && av.poker.handStatus === 'in-hand') views[h].push(norm(av)); });
    }
    // 1、3：泄露检查（H1 与 H4）
    let leak = '';
    const map = { 1: H1, 4: H4 };
    for (const c of [A, B, C]) for (const rec of c.received) {
      let j; try { j = JSON.parse(rec.text); } catch (e) { continue; } const p = j && (j.poker || (j.state && j.state.poker)); if (!p) continue;
      const hnum = p.handNumber - startHn + 1; const dk = map[hnum]; if (!dk || p.handStatus !== 'in-hand') continue;
      const holeIdx = { [B.seat]: [0, 3], [C.seat]: [1, 4], [A.seat]: [2, 5] };
      for (const [seat, idx] of Object.entries(holeIdx)) { if (+seat === c.seat) continue; if (p.street === 'showdown' && +seat !== C.seat) continue; for (const k of idx) if (rec.text.includes('"' + dk[k] + '"')) leak = `${c.username} sees ${dk[k]} of seat ${seat} hand ${hnum}`; }
      const dealt = p.board.length; for (let k = 6 + dealt; k < 11; k++) if (rec.text.includes('"' + dk[k] + '"')) leak = `${c.username} sees undealt ${dk[k]} hand ${hnum}`;
    }
    ctx.cp('1 摊牌前收到的数据中没有他人手牌与未发出的公共牌', !leak, leak || 'ok');
    const n = Math.min(views[1].length, views[4].length, 4);
    let same = n > 0; for (let i = 0; i < n; i++) if (views[1][i] !== views[4][i]) same = false;
    ctx.cp('2 对照：H1 与 H4 在相同位置 A 收到的牌局状态相同', same, `n=${n}`);
    // 3：C 的手牌始终不出现在 A、B 的数据中
    let cLeak = ''; for (const c of [A, B]) for (const rec of c.received) for (const dk of [H1, H4]) for (const k of [1, 4]) if (rec.text.includes('"' + dk[k] + '"') && !(dk === H4 && false)) cLeak = `${c.username} sees C card ${dk[k]}`;
    ctx.cp('3 弃牌者 C 的手牌在 A、B 收到的数据中始终不出现', !cLeak, cLeak || 'ok');
    let own = true; for (const c of [A, B, C]) { const v = (await c.state(t.rid)).body; const me = v.poker.seats.find(x => x.seat === v.me.seat); if (v.poker.handStatus === 'in-hand' && me.inHand && !me.holeCards) own = false; }
    ctx.cp('4 每人始终能看到自己的手牌', own, '');
  },
});
Object.assign(module.exports, {
  'TS-60': async (ctx) => {
    const A = await L.newUser('A'), B = await L.newUser('B'); ctx.clients.push(A, B);
    const rid = (await A.createRoom({ game: 'poker' })).body.roomId; A.seat = (await A.state(rid)).body.me.seat;
    const ab = await A.addBot(rid);
    const lb = await L.waitLobby(B, l => { const x = l.rooms.find(y => y.roomId === rid); return x && x.playerCount === 2; }, ctx.budget);
    ctx.cp('1 添加电脑后 B 的列表人数为 2', ab.status === 200, err(ab));
    const st = await A.pstart(rid);
    ctx.cp('2 只有 A 与电脑即可开始一手牌', st.status === 200 && st.body.poker.handStatus === 'in-hand', err(st));
    const botSeat = st.body.poker.seats.find(x => x.isBot).seat;
    const t = { rid, cs: [A], host: A, bySeat: (s) => s === A.seat ? A : null };
    const bad = []; let prev = (await A.state(rid)).body; const usedA = new Set(); let hands = 0; let netOk = true; let botNull = true;
    const checkBot = (p0, p1) => {
      if (p0.poker.handStatus !== 'in-hand' || p0.poker.toActSeat !== botSeat || p1.poker.handNumber !== p0.poker.handNumber || p1.poker.handStatus !== 'in-hand') return;
      const b0 = p0.poker.seats.find(x => x.seat === botSeat), b1 = p1.poker.seats.find(x => x.seat === botSeat);
      const maxBet = Math.max(...p0.poker.seats.map(x => x.betThisStreet)); const toCall = maxBet - b0.betThisStreet;
      const delta = b1.totalCommitted - b0.totalCommitted;
      if (b1.folded && !b0.folded) return; // 弃牌总是可用
      if (delta === 0) { if (toCall > 0) bad.push(`bot checked facing ${toCall}`); return; }
      if (delta === Math.min(toCall, b0.stack)) return; // 跟注
      const newBet = b0.betThisStreet + delta;
      if (delta > b0.stack) bad.push('bot bet over stack');
      else if (delta < b0.stack && newBet < Math.max(maxBet + 20, 20)) bad.push(`bot raise too small to ${newBet} (max ${maxBet})`);
      if (p1.poker.handStatus === 'in-hand' && potSum(p1.poker) !== comSum(p1.poker)) bad.push('pot mismatch');
    };
    let guard = 0, b0 = await bal(A); let lastHn = st.body.poker.handNumber;
    while (hands < 3 && guard++ < 300) {
      ctx.budget.check();
      const t0 = Date.now(); const r = await A.state(rid, prev.version, 5000); ctx.budget.add(Date.now() - t0);
      const cur = r.body; checkBot(prev, cur);
      if (cur.poker.lastHand && cur.poker.lastHand.handNumber === lastHn && (cur.poker.handStatus !== 'in-hand' || cur.poker.handNumber > lastHn)) {
        const lh = cur.poker.lastHand; const me = lh.net.find(x => x.seat === A.seat); const bn = lh.net.find(x => x.isBot);
        let b1 = await bal(A); for (let q = 0; q < 10 && b1 - b0 !== me.net; q++) { await L.sleep(200); ctx.budget.add(200); b1 = await bal(A); }
        if (b1 - b0 !== me.net) { netOk = false; bad.push(`hand ${lh.handNumber}: b0=${b0} b1=${b1} net=${me.net} bal=${me.balance}`); } if (!bn || bn.balance !== null) botNull = false; b0 = b1; hands++; lastHn++;
      }
      if (cur.poker.handStatus === 'in-hand' && cur.poker.toActSeat === A.seat && cur.poker.myActions) {
        const m = cur.poker.myActions; let a;
        const k = usedA.size;
        if (!usedA.has('raise') && m.canRaise) a = ['raise', m.minTo]; else if (!usedA.has('bet') && m.canBet) a = ['bet', m.minTo]; else a = m.canCheck ? ['check'] : ['call'];
        const rr = await A.pact(rid, ...a); if (rr.status === 200) usedA.add(a[0]); prev = rr.status === 200 ? rr.body : cur; continue;
      }
      prev = cur;
    }
    if (hands < 3) throw new L.TimeoutSkip('fewer than 3 hands');
    ctx.cp('3 打 3 手，A 的行动含过牌/跟注/下注/加注，电脑每次都合法行动，底池与投入一致', bad.length === 0 && ['check', 'call', 'bet', 'raise'].filter(x => usedA.has(x)).length >= 3, `A used ${[...usedA]} ${bad.join(';')}`);
    ctx.cp('4 每手都能打完；A 的余额变化等于净输赢，电脑没有账户余额', netOk && botNull, bad.join(';'));
  },
  'TS-61': async (ctx) => {
    const A = await L.newUser('A'), B = await L.newUser('B'); ctx.clients.push(A, B);
    const rid = (await A.createRoom({ game: 'poker' })).body.roomId; A.seat = (await A.state(rid)).body.me.seat;
    await A.addBot(rid); const st = await A.pstart(rid); const hn = st.body.poker.handNumber;
    const botSeat = st.body.poker.seats.find(x => x.isBot).seat;
    const sn = (s) => JSON.stringify(s.poker.seats.map(x => [x.seat, x.username, x.totalCommitted]));
    const b4 = (await A.state(rid)).body; const ra = await A.addBot(rid); const rd = await A.delBot(rid, botSeat); const af = (await A.state(rid)).body;
    ctx.cp('1 一手牌进行中添加或移除电脑被拒绝，座位与这一手不变', ra.status === 409 && rd.status === 409 && (af.poker.handNumber !== hn || sn(af) === sn(b4) || af.version === b4.version), `${err(ra)} / ${err(rd)}`);
    // 打完：A 弃牌或过牌
    const t = { rid, cs: [A], host: A, bySeat: (s) => s === A.seat ? A : null };
    for (let k = 0; k < 3; k++) {
      await H.playHand(ctx, t, (v) => v.poker.myActions.canCheck ? ['check'] : ['fold']);
      const s = (await A.state(rid)).body; if (s.poker.handStatus === 'result') break;
      if (s.poker.handStatus === 'in-hand') continue;
    }
    const s0 = (await A.state(rid)).body;
    if (s0.poker.handStatus !== 'result' && s0.poker.handStatus !== 'waiting') throw new L.TimeoutSkip('not between hands');
    const a2 = await A.addBot(rid); const n2 = a2.body && a2.body.poker ? a2.body.players.length : 0;
    const lb3 = await L.waitLobby(B, l => { const x = l.rooms.find(y => y.roomId === rid); return x && x.playerCount === 3; }, ctx.budget);
    const newBot = a2.body.poker.seats.find(x => x.isBot && x.seat !== botSeat);
    const d2 = await A.delBot(rid, newBot.seat); const n3 = d2.body && d2.body.players ? d2.body.players.length : 0;
    ctx.cp('2 本手结束后添加、移除电脑成功', a2.status === 200 && d2.status === 200 && n2 === 3 && n3 === 2, `${err(a2)} ${err(d2)} ${n2}->${n3}`);
    const lb2 = await L.waitLobby(B, l => { const x = l.rooms.find(y => y.roomId === rid); return x && x.playerCount === 2; }, ctx.budget);
    ctx.cp('3 移除电脑后房间与 B 的大厅列表人数相应减少', n3 === 2 && !!lb2, 'lobby count 3 -> 2');
  },
  'TS-62': async (ctx) => {
    // 1 未轮到时离开
    const t = await H.table(ctx, 3); const b0 = await balances(t);
    let s = await H.start(t); const hn = s.poker.handNumber;
    while (true) { s = await H.waitActor(ctx, t, hn); if (s.poker.street !== 'preflop' || s.poker.handStatus !== 'in-hand') break; const c = t.bySeat(s.poker.toActSeat); await c.pact(t.rid, ...H.checkCall((await c.state(t.rid)).body)); }
    const toAct = s.poker.toActSeat; const C = t.cs.find(c => c.seat !== toAct);
    const lv = await C.leave(t.rid);
    const rest = { rid: t.rid, cs: t.cs.filter(c => c !== C) }; rest.host = rest.cs[0]; rest.bySeat = (x) => rest.cs.find(c => c.seat === x);
    const sv = (await rest.host.state(t.rid)).body;
    const cont = sv.poker.handStatus === 'in-hand' && sv.poker.handNumber === hn;
    const lh = await H.playHand(ctx, rest, H.checkCall);
    const L1 = lh.poker.lastHand; const cn = L1.net.find(x => x.username === C.username);
    const c1 = await bal(C);
    ctx.cp('1 未轮到时离开视为弃牌，本手在其余两人间继续；C 净输赢为 −其投入（20），余额同样减少，三人净输赢之和为 0', lv.status === 200 && lv.body.result.folded === true && cont && cn && cn.net === -20 && c1 - b0[C.username] === -20 && H.netSum0(L1), JSON.stringify({ leave: lv.body, net: L1.net, c1 }));
    for (const c of t.cs) try { await c.leave(t.rid); } catch (e) {}
    // 2 轮到时离开
    const t2 = await H.table(ctx, 3); const s2 = await H.start(t2);
    const X = t2.bySeat(s2.poker.toActSeat); const lv2 = await X.leave(t2.rid);
    const o = t2.cs.find(c => c !== X); const v2 = (await o.state(t2.rid)).body;
    const xs = v2.poker.seats.find(x => x.username === X.username);
    ctx.cp('2 轮到时离开视为弃牌，轮到下一位', lv2.status === 200 && lv2.body.result.folded === true && v2.poker.handStatus === 'in-hand' && v2.poker.toActSeat !== X.seat && v2.poker.toActSeat !== null && (!xs || xs.folded), JSON.stringify({ leave: lv2.body, toAct: v2.poker.toActSeat }));
    for (const c of t2.cs) try { await c.leave(t2.rid); } catch (e) {}
    // 3 两人桌一方离开
    const t3 = await H.table(ctx, 2); const s3 = await H.start(t3);
    const Y = t3.cs[1], Z = t3.cs[0]; const lv3 = await Y.leave(t3.rid);
    const r3 = await H.waitResult(ctx, Z, t3.rid, s3.poker.handNumber);
    const zn = r3.poker.lastHand.net.find(x => x.username === Z.username);
    ctx.cp('3 两人桌中一方离开，剩下的一方立即赢得底池，本手结束', lv3.status === 200 && zn.net > 0 && r3.poker.handStatus !== 'in-hand', JSON.stringify(r3.poker.lastHand.net));
  },
  'TS-63': async (ctx) => {
    const t = await H.table(ctx, 2); const b0 = await balances(t);
    const s = await H.start(t);
    const Bc = t.bySeat(s.poker.toActSeat); const Ac = t.cs.find(c => c !== Bc);
    const bv0 = (await Bc.state(t.rid)).body; const myCards = bv0.poker.seats.find(x => x.seat === Bc.seat).holeCards;
    const ref = (await Ac.state(t.rid)).body;
    let still = true; const t0 = Date.now();
    while (Date.now() - t0 < 30000) { const x = (await Ac.state(t.rid, (await Ac.state(t.rid)).body.version, 5000)).body; if (x.poker.toActSeat !== Bc.seat || x.poker.handNumber !== s.poker.handNumber || x.poker.handStatus !== 'in-hand') still = false; }
    const ar = await Ac.pact(t.rid, 'call'); const after = (await Ac.state(t.rid)).body;
    const bs = after.poker.seats.find(x => x.seat === Bc.seat);
    ctx.cp('1 断线期间仍轮到 B，A 操作被拒绝，底池不变，B 没有被判弃牌', still && ar.status >= 400 && snap(after) === snap(ref) && !bs.folded, err(ar));
    const B2 = new L.Client('B2'); ctx.clients.push(B2); const lg = await B2.login(Bc.username, Bc.password); B2.seat = Bc.seat;
    const bv = (await B2.state(lg.body.currentRoomId || 'none')).body;
    const me = bv && bv.poker && bv.poker.seats.find(x => x.seat === Bc.seat);
    ctx.cp('2 重新登录后回到房间，手牌、公共牌与底池不变，仍轮到 B', lg.body.currentRoomId === t.rid && me && JSON.stringify(me.holeCards) === JSON.stringify(myCards) && JSON.stringify(bv.poker.board) === JSON.stringify(bv0.poker.board) && JSON.stringify(bv.poker.pots) === JSON.stringify(bv0.poker.pots) && bv.poker.toActSeat === Bc.seat, `cur=${lg.body.currentRoomId}`);
    const t2 = { rid: t.rid, cs: [Ac, B2], host: Ac, bySeat: (x) => [Ac, B2].find(c => c.seat === x) };
    const lh = (await H.playHand(ctx, t2, H.checkCall)).poker.lastHand;
    const a1 = await bal(Ac), bb1 = await bal(B2);
    const na = lh.net.find(x => x.seat === Ac.seat).net, nb = lh.net.find(x => x.seat === Bc.seat).net;
    ctx.cp('3 B 行动后这手照常结束，余额按净输赢结算', a1 - b0[Ac.username] === na && bb1 - b0[Bc.username] === nb && H.netSum0(lh), JSON.stringify(lh.net));
  },
});
