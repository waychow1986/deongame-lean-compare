'use strict';
const L = require('./lib');
const X = require('./xq');
const H = require('./xqh');
const UI = require('./ui');
const { err } = H;
const T = (ctx, ...cs) => { ctx.clients.push(...cs); return cs; };
const other = (s) => s === 'red' ? 'black' : 'red';
const pieceAt = (s, pos) => s.xiangqi.pieces.find(p => p.pos === pos);
const syncPart = (s) => JSON.stringify({ p: [...s.xiangqi.pieces].sort((a, b) => a.pos < b.pos ? -1 : 1), c: s.xiangqi.captured, t: s.xiangqi.turn, st: s.xiangqi.status });

// 初始布局检查（接口视图）
function checkOpening(s) {
  const ps = s.xiangqi.pieces; const probs = [];
  const rk = ps.find(p => p.pos === 'e0'), bk = ps.find(p => p.pos === 'e9');
  if (!(rk && rk.revealed && rk.type === 'king' && rk.side === 'red')) probs.push('e0 不是明示的红帅');
  if (!(bk && bk.revealed && bk.type === 'king' && bk.side === 'black')) probs.push('e9 不是明示的黑将');
  const hidden = ps.filter(p => !p.revealed);
  const hr = hidden.filter(p => p.side === 'red').map(p => p.pos).sort(), hb = hidden.filter(p => p.side === 'black').map(p => p.pos).sort();
  if (JSON.stringify(hr) !== JSON.stringify([...X.RED_POS].sort())) probs.push('红方暗子位置不符 ' + hr);
  if (JSON.stringify(hb) !== JSON.stringify([...X.BLACK_POS].sort())) probs.push('黑方暗子位置不符 ' + hb);
  if (ps.length !== 32) probs.push('棋子数 ' + ps.length);
  for (const h of hidden) { if ('type' in h) probs.push('暗子带 type ' + h.pos); if (h.positionType !== X.POS_TYPE[h.pos]) probs.push('positionType ' + h.pos); }
  return probs;
}
// 暗子身份泄露检查：文本中各身份名出现次数不得超过公开信息可解释的次数
const TYPES = ['rook', 'horse', 'elephant', 'advisor', 'king', 'cannon', 'pawn'];
function leakCheck(text) {
  let j; try { j = JSON.parse(text); } catch (e) { return null; }
  const xq = j && (j.xiangqi || (j.state && j.state.xiangqi)); if (!xq) return null;
  const exp = {}; TYPES.forEach(t => exp[t] = 0);
  for (const p of xq.pieces) { if (p.revealed) exp[p.type]++; else { if ('type' in p) return 'hidden piece has type at ' + p.pos; exp[p.positionType]++; } }
  for (const c of xq.captured || []) exp[c.type]++;
  if (xq.lastMove) { if (xq.lastMove.revealedType) exp[xq.lastMove.revealedType]++; if (xq.lastMove.capturedType) exp[xq.lastMove.capturedType]++; }
  for (const t of TYPES) { const n = (text.match(new RegExp('"' + t + '"', 'g')) || []).length; if (n > exp[t]) return `type ${t} appears ${n} > ${exp[t]}`; }
  return '';
}
async function waitingMove(c, rid, side, s) {
  // 双方的“等待步”：将帅在九宫内来回
  const k = side === 'red' ? ['e0', 'e1'] : ['e9', 'e8'];
  const cur = s.xiangqi.pieces.find(p => p.side === side && p.type === 'king').pos;
  const to = cur === k[0] ? k[1] : k[0];
  const r = await c.move(rid, cur, to); if (r.status !== 200) throw new Error('waiting move failed ' + err(r)); return r.body;
}

async function finishPair(ctx, g) { try { await g.a.leave(g.rid); await g.b.leave(g.rid); } catch (e) {} }

module.exports = {
  'TS-15': async (ctx) => {
    const g = await H.pvp(ctx);
    const sa = (await g.a.state(g.rid)).body, sb = (await g.b.state(g.rid)).body;
    const pa = checkOpening(sa), pb = checkOpening(sb);
    ctx.cp('1-3 联机开局：将帅明示、各 15 暗子在开局位置、共 32 子、暗子无身份（A、B 两方数据）', !pa.length && !pb.length, pa.concat(pb).join('; ') || 'ok');
    // 界面：两方棋盘
    for (const [who, c] of [['A', g.a], ['B', g.b]]) {
      const ui = await UI.session(ctx); await UI.login(ui, c.username, c.password);
      const r = await UIboard(ui, g.rid);
      ctx.cp(`1-3 ${who} 界面：红帅 e0、黑将 e9 明示，30 个暗子只显示“某方暗子”，其余为空`, r.ok, r.obs);
      await ui.close();
      const re = await L.Client.prototype.login.call(c, c.username, c.password);
    }
    await finishPair(ctx, g);
    const a = await L.newUser('P'); ctx.clients.push(a);
    { const ui = await UI.session(ctx); await UI.login(ui, a.username, a.password); const nb = await UIlobbyButtons(ui); ctx.cp('4 建房没有正常（非盲棋）模式可选', nb.ok, nb.obs); await ui.close(); await a.login(a.username, a.password); }
    const rid = await H.create(a, 'pve');
    const s = (await a.state(rid)).body;
    // 电脑可能已走一步：按玩家执红，开局即轮到玩家
    const pp = checkOpening(s);
    ctx.cp('5 人机开局同样满足 1-3', !pp.length, pp.join('; ') || 'ok');
  },
  'TS-16': async (ctx) => {
    H.needKey();
    // 两局暗子位置相同、身份尽量不同
    const L1 = X.layout({}, {});
    const rot = (m) => { const ks = Object.keys(m); const vs = ks.map(k => m[k]); const out = {}; ks.forEach((k, i) => out[k] = vs[(i + 5) % vs.length]); return out; };
    const L2 = { red: rot(L1.red), black: rot(L1.black) };
    const g1 = await H.pvp(ctx, L1); const g2 = await H.pvp(ctx, L2);
    const norm = (s) => { const x = s.xiangqi; return JSON.stringify({ pieces: [...x.pieces].sort((a, b) => a.pos < b.pos ? -1 : 1), turn: x.turn, legal: [...x.legalMoves].map(X.key).sort(), captured: x.captured, last: x.lastMove, check: x.inCheck, status: x.status, draw: x.drawOffer, mySide: x.mySide }); };
    let same = true; const diffs = [];
    const cmp = async (lbl) => { for (const [c1, c2] of [[g1.red, g2.red], [g1.black, g2.black]]) { const s1 = (await c1.state(g1.rid)).body, s2 = (await c2.state(g2.rid)).body; if (norm(s1) !== norm(s2)) { same = false; diffs.push(lbl); } } };
    await cmp('开局');
    for (const [side, f, t] of [['red', 'e0', 'e1'], ['black', 'e9', 'e8'], ['red', 'e1', 'e0'], ['black', 'e8', 'e9']]) {
      for (const g of [g1, g2]) { const c = side === 'red' ? g.red : g.black; const r = await c.move(g.rid, f, t); if (r.status !== 200) throw new Error('contrast move ' + err(r)); }
      await cmp(`${f}->${t}`);
    }
    ctx.cp('2 对照段两局描述棋局的数据完全相同', same, diffs.join(',') || 'same');
    // G1 继续：暗子翻开、明子走、暗吃暗、明吃暗、认输
    const seq = [];
    for (let i = 0; i < 12; i++) {
      const s = (await g1.red.state(g1.rid)).body; const side = s.xiangqi.turn; const c = side === 'red' ? g1.red : g1.black;
      const sv = (await c.state(g1.rid)).body; const m = H.pickMove(sv, side, 'attack'); if (!m) break;
      const r = await c.move(g1.rid, m.from, m.to); seq.push(m); if (r.body && r.body.xiangqi && r.body.xiangqi.status !== 'playing') break;
    }
    await g1.black.resign(g1.rid); await g2.black.resign(g2.rid);
    await g1.red.state(g1.rid); await g1.black.state(g1.rid);
    // 1、4：逐条响应检查泄露；3：翻开身份与布局一致
    let leak = '';
    for (const c of [g1.red, g1.black, g2.red, g2.black]) for (const rec of c.received) { if (!rec.p.includes('/rooms/')) continue; const l = leakCheck(rec.text); if (l) { leak = c.name + ' ' + rec.p + ' ' + l; break; } }
    ctx.cp('1、4 各时刻（含认输后）收到的数据都不含未翻开暗子的身份', !leak, leak || 'ok');
    const fin = (await g1.red.state(g1.rid)).body.xiangqi; let mism = [];
    for (const rec of g1.red.received) { let j; try { j = JSON.parse(rec.text); } catch (e) { continue; } const x = j && (j.xiangqi || (j.state && j.state.xiangqi)); if (!x || !x.lastMove) continue; const lm = x.lastMove; const lay = (p) => L1.red[p] || L1.black[p]; if (lm.revealedType && lay(lm.from) && lm.revealedType !== lay(lm.from)) mism.push(lm.from); }
    ctx.cp('3 已翻开的棋子身份与固定布局一致', mism.length === 0, mism.join(',') || 'ok');
    // 5：人机
    const p = await L.newUser('P'); ctx.clients.push(p);
    const rid = await H.create(p, 'pve', L1);
    for (let i = 0; i < 6; i++) { const s = await H.waitTurn(ctx, p, rid, 'red'); if (s.xiangqi.status !== 'playing') break; const m = H.pickMove(s, 'red', 'attack'); await p.move(rid, m.from, m.to); }
    await p.resign(rid); await p.state(rid);
    let leak2 = ''; for (const rec of p.received) { if (!rec.p.includes('/rooms/')) continue; const l = leakCheck(rec.text); if (l) { leak2 = l; break; } }
    ctx.cp('5 人机对局玩家一方同样不含暗子身份', !leak2, leak2 || 'ok');
  },
  'TS-17': async (ctx) => {
    const redSeq = [['a3', 'a4'], ['c3', 'c4'], ['g3', 'g4'], ['i3', 'i4'], ['b0', 'c2'], ['h0', 'g2'], ['e3', 'e4']];
    const blackSeq = [['a6', 'a5'], ['c6', 'c5'], ['g6', 'g5'], ['i6', 'i5'], ['b9', 'c7'], ['h9', 'g7'], ['e6', 'e5']];
    const games = [];
    for (let k = 0; k < 5; k++) {
      const g = await H.pvp(ctx); const rec = {};
      for (let i = 0; i < redSeq.length; i++) {
        for (const [c, mv] of [[g.red, redSeq[i]], [g.black, blackSeq[i]]]) {
          const r = await c.move(g.rid, mv[0], mv[1]);
          if (r.status === 200 && r.body.xiangqi.lastMove && r.body.xiangqi.lastMove.revealedType) rec[mv[0]] = r.body.xiangqi.lastMove.revealedType;
          else if (r.status !== 200) { // 非法（例如被将军）时随便走一步合法步保持轮次
            const s = (await c.state(g.rid)).body; const m = s.xiangqi.legalMoves[0]; if (m) await c.move(g.rid, m.from, m.to);
          }
          if (r.body && r.body.xiangqi && r.body.xiangqi.status !== 'playing') break;
        }
      }
      games.push({ g, rec });
      if (k < 4) await finishPair(ctx, g);
    }
    const allPos = new Set(); games.forEach(x => Object.keys(x.rec).forEach(p => allPos.add(p)));
    const common = [...allPos].filter(p => games.every(x => x.rec[p]));
    const differs = common.some(p => new Set(games.map(x => x.rec[p])).size > 1);
    ctx.cp('1 5 局中同一开局位置翻出的身份并非每局相同', common.length >= 12 && differs, `共同位置 ${common.length}：` + common.map(p => p + ':' + games.map(x => x.rec[p]).join('/')).join(' '));
    // 2：最后一局翻开红方全部暗子
    const g = games[4].g; let s = (await g.red.state(g.rid)).body; let guard = 0;
    while (guard++ < 400 && s.xiangqi.status === 'playing') {
      const side = s.xiangqi.turn; const c = side === 'red' ? g.red : g.black;
      s = (await c.state(g.rid)).body; const ms = s.xiangqi.legalMoves; if (!ms.length) break;
      let m;
      if (side === 'red') { const hid = new Set(s.xiangqi.pieces.filter(p => !p.revealed && p.side === 'red').map(p => p.pos)); m = ms.find(x => hid.has(x.from)) || ms[Math.floor(Math.random() * ms.length)]; }
      else { const tgt = new Set(s.xiangqi.pieces.filter(p => !p.revealed && p.side === 'red').map(p => p.pos)); m = ms.find(x => tgt.has(x.to)) || ms.find(x => !s.xiangqi.pieces.some(p => p.pos === x.to)) || ms[0]; }
      const r = await c.move(g.rid, m.from, m.to); if (r.status !== 200) break; s = r.body;
      if (!s.xiangqi.pieces.some(p => !p.revealed && p.side === 'red')) break;
    }
    const origin = {};
    const recs = g.red.received.concat(g.black.received).sort((a, b) => a.t - b.t);
    for (const rec of recs) { let j; try { j = JSON.parse(rec.text); } catch (e) { continue; } const x = j && (j.xiangqi || (j.state && j.state.xiangqi)); if (!x || !x.lastMove) continue; const lm = x.lastMove;
      if (lm.revealedType && X.RED_POS.includes(lm.from) && !origin[lm.from] && x.pieces.some(p => p.pos === lm.to && p.side === 'red')) origin[lm.from] = lm.revealedType;
      if (lm.capturedType && X.RED_POS.includes(lm.to) && !origin[lm.to]) { const cap = x.captured[x.captured.length - 1]; if (cap && cap.wasHidden && cap.side === 'red') origin[lm.to] = lm.capturedType; } }
    const stillHidden = s.xiangqi.pieces.filter(p => !p.revealed && p.side === 'red').length;
    if (stillHidden > 0) throw new L.TimeoutSkip('could not reveal all red pieces');
    const cnt = {}; Object.values(origin).forEach(t => cnt[t] = (cnt[t] || 0) + 1);
    const okCombo = Object.keys(origin).length === 15 && cnt.rook === 2 && cnt.horse === 2 && cnt.elephant === 2 && cnt.advisor === 2 && cnt.cannon === 2 && cnt.pawn === 5;
    const shuffled = Object.entries(origin).some(([p, t]) => X.POS_TYPE[p] !== t);
    ctx.cp('2 红方 15 枚身份组合为车马相仕炮各 2、兵 5，且至少一枚与位置类型不同', okCombo && shuffled, JSON.stringify(origin));
  },
  'TS-27': async (ctx) => {
    const g = await H.pvp(ctx);
    let okSync = true; const obs = [];
    for (let i = 0; i < 6; i++) {
      const s = (await g.red.state(g.rid)).body; const side = s.xiangqi.turn; const c = side === 'red' ? g.red : g.black; const o = c === g.red ? g.black : g.red;
      const sv = (await c.state(g.rid)).body; const m = H.pickMove(sv, side);
      const before = (await o.state(g.rid)).body;
      const r = await c.move(g.rid, m.from, m.to);
      const so = await L.waitState(o, g.rid, x => x.version > before.version && x.xiangqi.turn !== side, ctx.budget);
      const sc = (await c.state(g.rid)).body;
      if (syncPart(so) !== syncPart(sc)) { okSync = false; obs.push(`step ${i + 1} differs`); }
    }
    ctx.cp('1 连续 6 步双方棋盘一致', okSync, obs.join(';') || 'ok');
    let s = (await g.red.state(g.rid)).body; const turnSide = s.xiangqi.turn;
    const cur = turnSide === 'red' ? g.red : g.black, oth = cur === g.red ? g.black : g.red;
    const ob = X.legal(X.fromView(s.xiangqi), other(turnSide))[0];
    await H.rej(ctx, oth, g.rid, ob.from, ob.to, '2 非本方回合走棋被拒绝，棋盘不变仍轮到原方');
    s = (await cur.state(g.rid)).body; const m = H.pickMove(s, turnSide);
    const [r1, r2] = await Promise.all([cur.move(g.rid, m.from, m.to), cur.move(g.rid, m.from, m.to)]);
    const s2 = (await cur.state(g.rid)).body;
    ctx.cp('3 同一步连续提交两次只走一步，之后轮到对方', [r1, r2].filter(r => r.status === 200).length === 1 && s2.xiangqi.turn === other(turnSide) && s2.xiangqi.moveCount === s.xiangqi.moveCount + 1, `${r1.status}/${r2.status} moveCount ${s.xiangqi.moveCount}->${s2.xiangqi.moveCount}`);
    const t2 = s2.xiangqi.turn; const c2 = t2 === 'red' ? g.red : g.black, o2 = c2 === g.red ? g.black : g.red;
    const m2 = H.pickMove((await c2.state(g.rid)).body, t2); const mo = X.legal(X.fromView(s2.xiangqi), other(t2))[0];
    // 非本方先发出、本方紧接着发出；服务端若先处理了本方的一步，对方随后已是本方回合，其走法合法生效不算违规
    const pb = o2.move(g.rid, mo.from, mo.to); const pa = c2.move(g.rid, m2.from, m2.to);
    const [rb, ra] = await Promise.all([pb, pa]);
    const s3 = (await c2.state(g.rid)).body; const base = s2.xiangqi.moveCount;
    const onlyTurn = ra.status === 200 && rb.status >= 400 && s3.xiangqi.moveCount === base + 1 && !!pieceAt(s3, m2.to);
    const ordered = ra.status === 200 && rb.status === 200 && ra.body.xiangqi.moveCount === base + 1 && rb.body.xiangqi.moveCount === base + 2;
    ctx.cp('4 同时提交只有轮到的一方生效', onlyTurn || ordered, `${ra.status}/${rb.status} moveCount ${base}->${s3.xiangqi.moveCount} ${ordered ? '(对方的一步在本方之后处理，合法)' : ''}`);
    const ui = await UI.session(ctx); await UI.login(ui, g.a.username, g.a.password);
    await ui.page.goto(L.BASE + '/rooms/' + g.rid); await ui.page.getByRole('grid', { name: '棋盘' }).waitFor();
    const n = await ui.page.getByRole('button', { name: /悔棋/ }).count();
    const r404 = await new L.Client('x').post('/api/rooms/' + g.rid + '/xiangqi/undo', {});
    ctx.cp('5 没有悔棋的操作入口', n === 0, `悔棋按钮数=${n}`);
    await ui.close(); await g.a.login(g.a.username, g.a.password);
  },
  'TS-28': async (ctx) => {
    const dc = L.DCKEY ? X.layout({}, {}) : null;
    for (let attempt = 0; attempt < 4; attempt++) {
      const g = await H.pvp(ctx, dc);
      let s = (await g.red.state(g.rid)).body, guard = 0, prev = null;
      while (s.xiangqi.status === 'playing' && guard++ < 300) {
        const side = s.xiangqi.turn; const c = side === 'red' ? g.red : g.black;
        const sv = (await c.state(g.rid)).body; prev = sv;
        const m = side === 'red' ? H.pickMove(sv, side, 'attack') : (() => { const ms = sv.xiangqi.legalMoves.filter(x => !sv.xiangqi.pieces.some(p => p.pos === x.to)); const l = ms.length ? ms : sv.xiangqi.legalMoves; return l[Math.floor(Math.random() * l.length)]; })();
        const r = await c.move(g.rid, m.from, m.to); if (r.status !== 200) throw new Error('move ' + err(r)); s = r.body;
      }
      if (s.xiangqi.status === 'finished' && s.xiangqi.result.reason === 'checkmate') {
        const loser = s.xiangqi.turn; // 轮到的一方无路可走
        const bd = X.fromView(s.xiangqi);
        const mated = X.attacked(bd, loser) && X.legal(bd, loser).length === 0;
        const sa = await L.waitState(g.red, g.rid, x => x.xiangqi.status === 'finished', ctx.budget), sb = await L.waitState(g.black, g.rid, x => x.xiangqi.status === 'finished', ctx.budget);
        ctx.cp('1 被将死一方负，双方看到同一结果', mated && sa.xiangqi.result.winner === other(loser) && sb.xiangqi.result.winner === other(loser), `loser=${loser} A:${JSON.stringify(sa.xiangqi.result)} B:${sb.xiangqi.result.winner}`);
        const before = H.board(sa);
        const c = loser === 'red' ? g.red : g.black; const any = X.legal(bd, other(loser))[0] || { from: 'e0', to: 'e1' };
        const mv = await (loser === 'red' ? g.black : g.red).move(g.rid, any.from, any.to);
        const rs = await c.resign(g.rid); const dr = await c.drawOffer(g.rid);
        const after = (await g.red.state(g.rid)).body;
        ctx.cp('2 结束后走棋、认输、求和被拒绝，棋盘不变', mv.status >= 400 && rs.status >= 400 && dr.status >= 400 && H.board(after) === before && after.xiangqi.result.winner === other(loser), `${err(mv)} / ${err(rs)} / ${err(dr)}`);
        return;
      }
      await finishPair(ctx, g);
    }
    throw new L.TimeoutSkip('no checkmate reached');
  },
  'TS-29': async (ctx) => {
    // 由测试控制双方：红方吃光黑方可动子并限制黑将而不将军，构造困毙
    const dc = L.DCKEY ? X.layout({}, {}) : null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const g = await H.pvp(ctx, dc);
      let s = (await g.red.state(g.rid)).body, guard = 0;
      while (s.xiangqi.status === 'playing' && guard++ < 400) {
        const side = s.xiangqi.turn; const c = side === 'red' ? g.red : g.black;
        const sv = (await c.state(g.rid)).body; const bd = X.fromView(sv.xiangqi); const ms = sv.xiangqi.legalMoves;
        let m;
        if (side === 'red') {
          let best = null, bs = -1e9;
          for (const x of ms) {
            const n = X.apply(bd, x.from, x.to); const chk = X.attacked(n, 'black'); const bl = X.legal(n, 'black');
            let sc = Math.random();
            if (!chk && bl.length === 0) sc += 1e6;
            if (chk) sc -= 1000;
            const cap = bd.get(x.to); if (cap) sc += 50;
            sc -= bl.length * 2;
            if (bl.some(b => b.to === x.to)) sc -= 30;
            if (sc > bs) { bs = sc; best = x; }
          }
          m = best;
        } else {
          // 黑方配合：优先走到会被吃的位置，避免吃子
          const nonCap = ms.filter(x => !bd.has(x.to)); const l = nonCap.length ? nonCap : ms;
          m = l.find(x => { const n = X.apply(bd, x.from, x.to); return X.legal(n, 'red').some(r => r.to === x.to); }) || l[Math.floor(Math.random() * l.length)];
        }
        if (!m) break;
        const r = await c.move(g.rid, m.from, m.to); if (r.status !== 200) throw new Error('move ' + err(r)); s = r.body;
      }
      if (s.xiangqi.status === 'finished' && s.xiangqi.result.reason === 'stalemate') {
        const loser = s.xiangqi.turn; const bd = X.fromView(s.xiangqi);
        const stale = !X.attacked(bd, loser) && X.legal(bd, loser).length === 0;
        const sa = await L.waitState(g.red, g.rid, x => x.xiangqi.status === 'finished', ctx.budget), sb = await L.waitState(g.black, g.rid, x => x.xiangqi.status === 'finished', ctx.budget);
        ctx.cp('未被将军但无合法走法的一方负，双方看到结果', stale && sa.xiangqi.result.winner === other(loser) && sb.xiangqi.result.winner === other(loser), `loser=${loser} ${JSON.stringify(sa.xiangqi.result)}`);
        return;
      }
      if (s.xiangqi.status === 'playing') {
        // 黑方仍可走，检查当前是否已出现困毙却未结束
        const bd = X.fromView(s.xiangqi); const t = s.xiangqi.turn;
        if (!X.attacked(bd, t) && X.legal(bd, t).length === 0) { ctx.cp('无合法走法时对局应结束', false, 'still playing'); return; }
      }
      await finishPair(ctx, g);
    }
    throw new L.TimeoutSkip('no stalemate reached');
  },
  'TS-30': async (ctx) => {
    for (const [lbl, who] of [['第一局：A 在轮到自己时认输', 'A'], ['第二局：B 在轮到 A 时认输', 'B']]) {
      const g = await H.pvp(ctx);
      const A = g.red, B = g.black; // A = 执红（先走）
      const sa0 = await H.score(A), sb0 = await H.score(B);
      const res = who === 'A' ? A : B; const win = who === 'A' ? 'black' : 'red';
      const r = await res.resign(g.rid);
      const s1 = await L.waitState(A, g.rid, x => x.xiangqi.status === 'finished' && x.xiangqi.result && x.xiangqi.result.scoreChanges, ctx.budget);
      const s2 = await L.waitState(B, g.rid, x => x.xiangqi.status === 'finished' && x.xiangqi.result && x.xiangqi.result.scoreChanges, ctx.budget);
      const sa1 = await H.score(A), sb1 = await H.score(B);
      const dA = win === 'red' ? 10 : -10;
      ctx.cp(lbl + '：对局结束，认输方负，双方看到结果', r.status === 200 && s1.xiangqi.result.winner === win && s2.xiangqi.result.winner === win && s1.xiangqi.result.reason === 'resign', JSON.stringify(s1.xiangqi.result));
      ctx.cp(lbl + '：胜方 +10、负方 −10', sa1 - sa0 === dA && sb1 - sb0 === -dA, `A ${sa0}->${sa1} B ${sb0}->${sb1}`);
      await finishPair(ctx, g);
    }
  },
  'TS-31': async (ctx) => {
    const g = await H.pvp(ctx); const A = g.red, B = g.black;
    const sa0 = await H.score(A), sb0 = await H.score(B);
    const r = await A.drawOffer(g.rid);
    const sb = await L.waitState(B, g.rid, x => x.xiangqi.drawOffer === 'red', ctx.budget);
    // 界面：B 看到同意/拒绝
    const ui = await UI.session(ctx); await UI.login(ui, B.username, B.password);
    await ui.page.goto(L.BASE + '/rooms/' + g.rid);
    let uiOk = false; try { await ui.page.getByRole('button', { name: '同意求和' }).waitFor({ timeout: 8000 }); await ui.page.getByRole('button', { name: '拒绝求和' }).waitFor({ timeout: 3000 }); uiOk = true; } catch (e) {}
    await ui.close(); await B.login(B.username, B.password);
    ctx.cp('1 B 看到 A 的求和请求，可以同意或拒绝', r.status === 200 && sb.xiangqi.drawOffer === 'red' && uiOk, `api drawOffer=${sb.xiangqi.drawOffer} ui=${uiOk}`);
    const acc = await B.drawResp(g.rid, true);
    const s1 = await L.waitState(A, g.rid, x => x.xiangqi.status === 'finished', ctx.budget), s2 = (await B.state(g.rid)).body;
    ctx.cp('2 同意后以和棋结束，双方都看到和棋', acc.status === 200 && s1.xiangqi.result.reason === 'draw' && s1.xiangqi.result.winner === null && s2.xiangqi.result.reason === 'draw', JSON.stringify(s1.xiangqi.result));
    await L.waitState(A, g.rid, x => x.xiangqi.result && x.xiangqi.result.scoreChanges, ctx.budget);
    const sa1 = await H.score(A), sb1 = await H.score(B);
    ctx.cp('3 双方积分不变', sa1 === sa0 && sb1 === sb0, `A ${sa0}->${sa1} B ${sb0}->${sb1}`);
  },
  'TS-32': async (ctx) => {
    const g = await H.pvp(ctx); const A = g.red, B = g.black;
    const sa0 = await H.score(A), sb0 = await H.score(B);
    const before = (await A.state(g.rid)).body;
    await A.drawOffer(g.rid);
    await L.waitState(B, g.rid, x => x.xiangqi.drawOffer === 'red', ctx.budget);
    const d = await B.drawResp(g.rid, false);
    const sa = await L.waitState(A, g.rid, x => x.xiangqi.drawOffer === null, ctx.budget);
    ctx.cp('1 拒绝后对局未结束，棋盘不变，仍轮到 A', d.status === 200 && sa.xiangqi.status === 'playing' && H.board(sa) === H.board(before) && sa.xiangqi.turn === 'red', `${err(d)} turn=${sa.xiangqi.turn}`);
    ctx.cp('2 A 看到求和被拒绝', sa.xiangqi.lastDrawDeclined === true, 'lastDrawDeclined=' + sa.xiangqi.lastDrawDeclined);
    const m = H.pickMove(sa, 'red');
    await H.ok(ctx, A, g.rid, m.from, m.to);
    const sa1 = await H.score(A), sb1 = await H.score(B);
    ctx.cp('3 A 随后走棋成功，积分没有变化', sa1 === sa0 && sb1 === sb0, `A ${sa0}->${sa1} B ${sb0}->${sb1}`);
  },
  'TS-33': async (ctx) => {
    const g = await H.pvp(ctx); const A = g.red, B = g.black;
    const sa0 = await H.score(A), sb0 = await H.score(B);
    const lv = await B.leave(g.rid);
    const s = await L.waitState(A, g.rid, x => x.xiangqi.status === 'finished' && x.xiangqi.result && x.xiangqi.result.scoreChanges, ctx.budget);
    const sa1 = await H.score(A), sb1 = await H.score(B);
    ctx.cp('1 对局中离开：B 负、A 胜，A 看到结果，A +10、B −10', lv.status === 200 && s.xiangqi.result.winner === 'red' && sa1 - sa0 === 10 && sb1 - sb0 === -10, `${JSON.stringify(lv.body)} ${JSON.stringify(s.xiangqi.result)} A ${sa0}->${sa1} B ${sb0}->${sb1}`);
    const C = await L.newUser('C'); ctx.clients.push(C);
    const sc0 = await H.score(C);
    const rid = await H.create(C, 'pvp');
    const lc = await C.leave(rid); const sc1 = await H.score(C);
    ctx.cp('2 对局开始前离开：积分不变，没有胜负', lc.status === 200 && lc.body.result.forfeited === false && sc1 === sc0, `${JSON.stringify(lc.body)} ${sc0}->${sc1}`);
  },
  'TS-34': async (ctx) => {
    const g = await H.pvp(ctx); const A = g.red, B = g.black;
    const sa0 = await H.score(A), sb0 = await H.score(B);
    for (let i = 0; i < 3; i++) { for (const [c, side] of [[A, 'red'], [B, 'black']]) { const s = (await c.state(g.rid)).body; const m = H.pickMove(s, side); await c.move(g.rid, m.from, m.to); } }
    const s = (await A.state(g.rid)).body; const m = H.pickMove(s, 'red'); await A.move(g.rid, m.from, m.to); // 轮到 B
    const ref = (await A.state(g.rid)).body;
    // B 断线：B 的会话不再发任何请求；观察 30 秒
    let still = true; const t0 = Date.now();
    while (Date.now() - t0 < 30000) { const x = (await A.state(g.rid, (await A.state(g.rid)).body.version, 5000)).body; if (x.xiangqi.status !== 'playing' || x.xiangqi.turn !== 'black') still = false; }
    const am = X.legal(X.fromView(ref.xiangqi), 'red')[0];
    const ar = await A.move(g.rid, am.from, am.to);
    ctx.cp('1 断线期间对局仍进行、未判负、仍轮到 B，A 走棋被拒绝', still && ar.status >= 400, err(ar));
    const B2 = new L.Client('B2'); ctx.clients.push(B2); const lg = await B2.login(B.username, B.password);
    const sb = (await B2.state(lg.body.currentRoomId || 'none')).body;
    const sa = (await A.state(g.rid)).body;
    ctx.cp('2 B 重新登录后回到对局，棋盘与 A 一致，仍轮到 B', lg.body.currentRoomId === g.rid && sb && H.board(sb) === H.board(sa) && sb.xiangqi.turn === 'black', `cur=${lg.body.currentRoomId}`);
    const bm = H.pickMove(sb, 'black'); const br = await B2.move(g.rid, bm.from, bm.to);
    const sa2 = await L.waitState(A, g.rid, x => x.xiangqi.turn === 'red' && x.xiangqi.moveCount === sa.xiangqi.moveCount + 1, ctx.budget);
    const sa1 = await H.score(A), sb1 = await H.score(B2);
    ctx.cp('3 B 走一步后 A 看到，积分未因断线变化', br.status === 200 && !!sa2.xiangqi.pieces.find(p => p.pos === bm.to && p.side === 'black') && sa1 === sa0 && sb1 === sb0, `A ${sa0}->${sa1} B ${sb0}->${sb1}`);
  },
  'TS-35': async (ctx) => {
    H.needKey();
    const lay = X.layout({}, {}); lay.botSeed = 7;
    const a = await L.newUser('P'); ctx.clients.push(a);
    const rid = await H.create(a, 'pve', lay);
    let s = (await a.state(rid)).body;
    ctx.cp('1 无需他人加入，对局立即开始', s.xiangqi.status === 'playing' && s.xiangqi.black && s.xiangqi.black.isBot, s.xiangqi.status);
    let n = 0, bad = [], rejOk = true;
    while (n < 15) {
      s = await H.waitTurn(ctx, a, rid, 'red'); if (s.xiangqi.status !== 'playing') break;
      const m = H.pickMove(s, 'red', 'attack'); const r = await a.move(rid, m.from, m.to); if (r.status !== 200) throw new Error('move ' + err(r)); n++;
      const afterMine = r.body; if (afterMine.xiangqi.status !== 'playing') break;
      if (n === 1) { const bm = X.legal(X.fromView(afterMine.xiangqi), 'red')[0]; if (bm) { const rr = await a.move(rid, bm.from, bm.to); const s2 = (await a.state(rid)).body; if (!(rr.status >= 400 && (s2.xiangqi.moveCount === afterMine.xiangqi.moveCount || s2.xiangqi.turn === 'red'))) rejOk = false; } }
      const bot = await H.waitTurn(ctx, a, rid, 'red');
      const lm = bot.xiangqi.lastMove; const legalB = X.legal(X.fromView(afterMine.xiangqi), 'black').map(X.key);
      if (!lm || !legalB.includes(lm.from + '-' + lm.to)) bad.push('illegal ' + JSON.stringify(lm));
      if (lm && lm.revealedType && lay.black[lm.from] !== lm.revealedType) bad.push('reveal mismatch ' + lm.from);
      if (bot.xiangqi.status !== 'playing') break;
    }
    ctx.cp('2 每轮电脑都在玩家走后走出一步（≥15 步或对局结束）', n >= 15 || s.xiangqi.status !== 'playing', 'player moves=' + n);
    ctx.cp('3 电脑每步都符合规则，翻开身份与布局一致', bad.length === 0, bad.join('; ') || 'ok');
    ctx.cp('4 轮到电脑时玩家走棋被拒绝', rejOk, '');
  },
  'TS-36': async (ctx) => {
    const a = await L.newUser('P'); ctx.clients.push(a);
    const rid = await H.create(a, 'pve');
    let s = (await a.state(rid)).body, guard = 0;
    while (guard++ < 400) {
      s = await H.waitTurn(ctx, a, rid, 'red'); if (s.xiangqi.status !== 'playing') break;
      const m = H.pickMove(s, 'red', 'attack'); const r = await a.move(rid, m.from, m.to); if (r.status !== 200) throw new Error('move ' + err(r));
    }
    if (s.xiangqi.status !== 'finished') throw new L.TimeoutSkip('game not finished');
    const res = s.xiangqi.result;
    ctx.cp('对局以一方获胜结束并显示结果', res && res.winner && ['checkmate', 'stalemate'].includes(res.reason), JSON.stringify(res));
    const mv = await a.move(rid, 'e0', 'e1');
    ctx.cp('结束后不能再走棋', mv.status >= 400, err(mv));
  },
  'TS-37': async (ctx) => {
    const a = await L.newUser('P'); ctx.clients.push(a);
    const sc0 = await H.score(a);
    const rid = await H.create(a, 'pve');
    const before = await H.waitTurn(ctx, a, rid, 'red');
    const r = await a.drawOffer(rid);
    const after = (await a.state(rid)).body;
    ctx.cp('求和被拒绝，A 看到被拒结果', r.status === 200 && after.xiangqi.drawOffer === null && after.xiangqi.lastDrawDeclined === true, `${err(r)} ${JSON.stringify({ d: after.xiangqi.drawOffer, l: after.xiangqi.lastDrawDeclined })}`);
    ctx.cp('对局继续，棋盘与轮次不变', after.xiangqi.status === 'playing' && H.board(after) === H.board(before) && after.xiangqi.turn === 'red', after.xiangqi.status);
    const m = H.pickMove(after, 'red'); const mv = await a.move(rid, m.from, m.to);
    ctx.cp('积分不变，之后可继续走棋', (await H.score(a)) === sc0 && mv.status === 200, err(mv));
  },
  'TS-38': async (ctx) => {
    const g = await H.pvp(ctx); const A = g.red, B = g.black;
    await B.resign(g.rid);
    const s = await L.waitState(A, g.rid, x => x.xiangqi.result && x.xiangqi.result.scoreChanges, ctx.budget);
    const ma = await H.score(A), mb = await H.score(B);
    const sc = Object.fromEntries(s.xiangqi.result.scoreChanges.map(x => [x.username, x]));
    await A.leave(g.rid); await B.leave(g.rid);
    const ui = await UI.session(ctx); const lg = await UI.login(ui, A.username, A.password); await ui.close(); await A.login(A.username, A.password);
    ctx.cp('1 联机后 A 1010、B 990，结束界面与大厅显示', ma === 1010 && mb === 990 && sc[A.username].score === 1010 && sc[A.username].delta === 10 && sc[B.username].score === 990 && lg.score === '1010', `A=${ma} B=${mb} 大厅=${lg.score} ${JSON.stringify(s.xiangqi.result.scoreChanges)}`);
    const rid = await H.create(A, 'pve'); await A.resign(rid);
    await L.waitState(A, rid, x => x.xiangqi.result && x.xiangqi.result.scoreChanges, ctx.budget);
    const ma2 = await H.score(A);
    ctx.cp('2 人机认输后 A 1000', ma2 === 1000, 'A=' + ma2);
    await A.leave(rid);
    await A.logout(); await B.logout();
    await A.login(A.username, A.password); await B.login(B.username, B.password);
    ctx.cp('3 重新登录后 A 1000、B 990', A.user.score === 1000 && B.user.score === 990, `A=${A.user.score} B=${B.user.score}`);
  },
  'TS-39': async (ctx) => {
    const vals = [11, 10, 9, 0]; const expect = [1, 0, 0, 0];
    const us = []; for (const v of vals) { const u = await L.newUser('S' + v); ctx.clients.push(u); await L.setField(u.username, 'score', v); us.push(u); }
    const res = [];
    for (let i = 0; i < 4; i++) {
      const opp = await L.newUser('O'); ctx.clients.push(opp);
      const rid = await H.create(us[i], 'pvp'); await opp.join(rid);
      await us[i].resign(rid);
      await L.waitState(us[i], rid, x => x.xiangqi.result && x.xiangqi.result.scoreChanges, ctx.budget);
      await us[i].leave(rid); await opp.leave(rid);
      res.push(await H.score(us[i]));
    }
    ctx.cp('输后积分分别为 1、0、0、0', JSON.stringify(res) === JSON.stringify(expect), `${vals} -> ${res}`);
    const opp = await L.newUser('O'); ctx.clients.push(opp);
    const rid = await H.create(us[3], 'pvp'); await opp.join(rid); await opp.resign(rid);
    await L.waitState(us[3], rid, x => x.xiangqi.result && x.xiangqi.result.scoreChanges, ctx.budget);
    const w = await H.score(us[3]);
    ctx.cp('积分 0 的用户赢一局后为 10', w === 10, 'score=' + w);
  },
  'TS-41': async (ctx) => {
    const g = await H.pvp(ctx); const A = g.red, B = g.black;
    const sa0 = await H.score(A), sb0 = await H.score(B);
    await Promise.all([B.resign(g.rid), B.resign(g.rid)]);
    await L.waitState(A, g.rid, x => x.xiangqi.result && x.xiangqi.result.scoreChanges, ctx.budget);
    for (let i = 0; i < 3; i++) { await A.state(g.rid); await B.state(g.rid); await A.lobby(); await B.lobby(); }
    const sa1 = await H.score(A), sb1 = await H.score(B);
    await A.leave(g.rid); await B.leave(g.rid);
    const sa2 = await H.score(A), sb2 = await H.score(B);
    ctx.cp('A 恰好 +10、B 恰好 −10', sa1 - sa0 === 10 && sb1 - sb0 === -10, `A ${sa0}->${sa1} B ${sb0}->${sb1}`);
    ctx.cp('离开已结束的房间不再改变积分', sa2 === sa1 && sb2 === sb1, `A ${sa2} B ${sb2}`);
  },
};
// ---- 固定布局的走法脚本（需要发牌控制密钥） ----
async function runSteps(ctx, g, steps) {
  for (const st of steps) {
    const [who, from, to, kind, label, check] = st;
    const c = who === 'R' ? g.red : g.black; const side = who === 'R' ? 'red' : 'black';
    if (kind === 'wait') { const s = (await c.state(g.rid)).body; await waitingMove(c, g.rid, side, s); continue; }
    if (kind === 'check') { await from(ctx, g); continue; }
    if (kind === 'ok') { const s = await H.ok(ctx, c, g.rid, from, to, label); if (!s) return; }
    else if (kind === 'rej') await H.rej(ctx, c, g.rid, from, to, label);
    else if (kind === 'onlyTargets') { const s = (await c.state(g.rid)).body; const t = s.xiangqi.legalMoves.filter(m => m.from === from).map(m => m.to).sort(); ctx.cp(label, JSON.stringify(t) === JSON.stringify(to), 'targets=' + t); }
  }
}
const W = (who) => [who, null, null, 'wait'];
const CK = (fn) => [null, fn, null, 'check'];
async function keyed(ctx, redReq, blackReq, steps) {
  H.needKey();
  const g = await H.pvp(ctx, X.layout(redReq, blackReq));
  await runSteps(ctx, g, steps);
}
const revealedBoth = (pos, side, type, label) => CK(async (ctx, g) => {
  const sa = (await g.red.state(g.rid)).body, sb = (await g.black.state(g.rid)).body;
  const pa = pieceAt(sa, pos), pb = pieceAt(sb, pos);
  ctx.cp(label, pa && pb && pa.revealed && pb.revealed && pa.type === type && pb.type === type && pa.side === side, JSON.stringify({ pa, pb }));
});
const capturedHas = (side, type, wasHidden, label) => CK(async (ctx, g) => {
  const sa = (await g.red.state(g.rid)).body, sb = (await g.black.state(g.rid)).body;
  const f = (s) => s.xiangqi.captured.some(x => x.side === side && x.type === type && x.wasHidden === wasHidden);
  ctx.cp(label, f(sa) && f(sb), JSON.stringify(sa.xiangqi.captured));
});
Object.assign(module.exports, {
  'TS-18': (ctx) => keyed(ctx, { a0: 'horse', b0: 'rook', i0: 'rook' }, {}, [
    ['R', 'a0', 'b1', 'rej', '1 车位暗子斜走被拒绝'], ['R', 'a0', 'c1', 'rej', '1 车位暗子走马步被拒绝'], ['R', 'a0', 'a2', 'ok', '1 车位暗子按车直线走两格成功'], W('B'),
    ['R', 'b0', 'b1', 'rej', '2 马位暗子直走一格被拒绝'], ['R', 'b0', 'c2', 'ok', '2 马位暗子走马步成功'], W('B'),
    ['R', 'i0', 'i1', 'ok'], W('B'), ['R', 'i1', 'h1', 'ok'], W('B'),
    ['R', 'h0', 'g2', 'rej', '3 马腿有子时马步被拒绝'], ['R', 'h1', 'g1', 'ok'], W('B'), ['R', 'h0', 'g2', 'ok', '3 马腿空出后同一走法成功']]),
  'TS-19': (ctx) => keyed(ctx, { c0: 'rook', d0: 'cannon', i0: 'rook' }, {}, [
    ['R', 'c0', 'c1', 'rej', '1 相位暗子直走一格被拒绝'], ['R', 'c0', 'b1', 'rej', '1 相位暗子斜走一格被拒绝'], ['R', 'c0', 'a2', 'ok', '1 相位暗子走田字成功'], W('B'),
    ['R', 'i0', 'i1', 'ok'], W('B'), ['R', 'i1', 'f1', 'ok'], W('B'),
    ['R', 'g0', 'e2', 'rej', '2 象眼被占时田字被拒绝'],
    ['R', 'd0', 'd1', 'rej', '3 仕位暗子直走一格被拒绝'], ['R', 'd0', ['e1'], 'onlyTargets', '4 仕位暗子唯一可走目标为 e1'], ['R', 'd0', 'c1', 'rej', '4 仕位暗子九宫外斜走被拒绝'], ['R', 'd0', 'e1', 'ok', '3 仕位暗子斜走一格到 e1 成功'], W('B'),
    ['R', 'f1', 'f2', 'ok'], W('B'), ['R', 'g0', 'e2', 'ok', '2 象眼空出后田字成功']]),
  'TS-20': (ctx) => keyed(ctx, { b2: 'horse', c3: 'rook', h2: 'pawn' }, { c6: 'advisor', i9: 'rook' }, [
    ['R', 'c3', 'b3', 'rej', '4 兵位暗子横走被拒绝'], ['R', 'c3', 'c2', 'rej', '4 兵位暗子后退被拒绝'], ['R', 'c3', 'c5', 'rej', '4 兵位暗子向前两格被拒绝'], ['R', 'c3', 'c4', 'ok', '4 兵位暗子向前一格成功'],
    ['B', 'c6', 'c7', 'rej', '5 黑方兵位暗子向后被拒绝'], ['B', 'c6', 'c5', 'ok', '5 黑方兵位暗子向前（行号减小）成功'],
    ['R', 'b2', 'b7', 'rej', '3 炮位暗子不隔子吃被拒绝'], ['R', 'b2', 'b5', 'ok', '1 炮位暗子不吃子沿直线走成功'],
    ['B', 'i9', 'i8', 'ok'], W('R'), ['B', 'i8', 'h8', 'ok'],
    ['R', 'h2', 'h9', 'rej', '3 炮位暗子隔两子吃被拒绝'], ['R', 'h2', 'h8', 'ok', '2 炮位暗子隔一子吃成功'],
    capturedHas('black', 'rook', false, '2 被吃子从棋盘移除并列入被吃棋子')]),
  'TS-21': async (ctx) => {
    await keyed(ctx, { e3: 'rook' }, { e6: 'pawn', d9: 'advisor' }, [
      ['R', 'e3', 'e4', 'ok'], ['B', 'e6', 'e5', 'ok'], ['R', 'e4', 'e5', 'ok'],
      CK(async (ctx, g) => { const s = (await g.black.state(g.rid)).body; ctx.cp('1 构造：黑方被明车将军', s.xiangqi.inCheck === 'black', 'inCheck=' + s.xiangqi.inCheck); }),
      ['B', 'a9', 'a8', 'rej', '1 不能解除将军的暗子走法被拒绝'], ['B', 'd9', 'e8', 'ok', '1 暗子垫子解除将军成功']]);
    await keyed(ctx, { e3: 'horse' }, { e6: 'rook' }, [
      ['R', 'e3', 'e4', 'ok'], ['B', 'e6', 'e5', 'ok'], ['R', 'a3', 'a4', 'ok'], ['B', 'e5', 'd5', 'ok'],
      ['R', 'e4', 'f6', 'rej', '2 走后将帅照面的走法被拒绝（e4→f6）'], ['R', 'e4', 'd6', 'rej', '2 走后将帅照面的走法被拒绝（e4→d6）'], ['R', 'a4', 'a5', 'ok', '2 其他走法照常成功']]);
  },
  'TS-22': (ctx) => keyed(ctx, { b0: 'rook', b2: 'horse' }, {}, [
    ['R', 'b0', 'c2', 'ok', '1 马位暗子按马走成功'], revealedBoth('c2', 'red', 'rook', '1 双方立即看到 c2 为红车'), W('B'),
    ['R', 'c2', 'g2', 'ok', '2 翻开后按车走直线多格成功'], W('B'),
    ['R', 'g2', 'e1', 'rej', '3 按原位置类型（马步）走被拒绝'],
    ['R', 'b2', 'b5', 'ok', '4 炮位暗子按炮走一步'], revealedBoth('b5', 'red', 'horse', '4 翻开为马'), W('B'),
    ['R', 'b5', 'b3', 'rej', '4 翻开后按炮走直线多格被拒绝'], ['R', 'b5', 'c7', 'ok', '4 翻开后按马走日字成功']]),
  'TS-23': (ctx) => keyed(ctx, { b2: 'rook', h2: 'rook' }, { b9: 'cannon', a9: 'rook', h7: 'horse' }, [
    ['R', 'b2', 'b9', 'ok', '暗吃暗：走法成功'], revealedBoth('b9', 'red', 'rook', '1 暗子吃子后在落点翻开，双方可见'), capturedHas('black', 'cannon', true, '2 被吃暗子对双方显示真实身份'),
    ['B', 'a9', 'b9', 'ok', '暗吃明：走法成功'], revealedBoth('b9', 'black', 'rook', '1 暗子吃明子后翻开'), capturedHas('red', 'rook', false, '3 被吃明子移除并列入被吃棋子'),
    ['R', 'h2', 'h5', 'ok'], W('B'), ['R', 'h5', 'h7', 'ok', '明吃暗：走法成功'], capturedHas('black', 'horse', true, '2 明子吃暗子时被吃暗子对双方显示身份')]),
  'TS-24': (ctx) => keyed(ctx, { b2: 'pawn' }, {}, [
    ['R', 'b2', 'b4', 'ok'], revealedBoth('b4', 'red', 'pawn', '前置：翻开为兵'), W('B'),
    ['R', 'b4', 'c4', 'rej', '1 未过河横走被拒绝'], ['R', 'b4', 'b3', 'rej', '1 未过河后退被拒绝'], ['R', 'b4', 'b5', 'ok', '1 未过河向前一格成功'], W('B'),
    ['R', 'b5', 'b4', 'rej', '2 过河后后退被拒绝'], ['R', 'b5', 'c5', 'ok', '2 过河后横走成功'], W('B'), ['R', 'c5', 'c6', 'ok', '2 过河后向前一格成功']]),
  'TS-25': (ctx) => keyed(ctx, { a3: 'advisor' }, {}, [
    ['R', 'a3', 'a4', 'ok'], revealedBoth('a4', 'red', 'advisor', '前置：翻开为仕'), W('B'),
    ['R', 'a4', 'b5', 'ok', '1 仕斜走跨过河界成功'], W('B'),
    ['R', 'b5', 'c6', 'ok', '2 在对方半场斜走一格成功'], W('B'),
    ['R', 'c6', 'c7', 'rej', '3 直走一格被拒绝'], ['R', 'c6', 'e8', 'rej', '3 斜走两格被拒绝']]),
  'TS-26': (ctx) => keyed(ctx, { i0: 'elephant' }, {}, [
    ['R', 'i0', 'i2', 'ok'], revealedBoth('i2', 'red', 'elephant', '前置：翻开为相'), W('B'),
    ['R', 'i2', 'g4', 'ok'], W('B'),
    ['R', 'g4', 'e6', 'ok', '1 相走田字跨过河界成功'], W('B'),
    ['R', 'e6', 'c8', 'ok', '2 在对方半场再走田字成功'], W('B'),
    ['R', 'c8', 'a6', 'rej', '3 象眼被占时田字被拒绝'], ['R', 'c8', 'c7', 'rej', '4 直走被拒绝'], ['R', 'c8', 'd9', 'rej', '4 斜走一格被拒绝']]),
});
// ---- 界面辅助 ----
async function UIboard(ui, rid) {
  const p = ui.page; await p.goto(L.BASE + '/rooms/' + rid);
  const grid = p.getByRole('grid', { name: '棋盘' }); await grid.waitFor({ timeout: 10000 });
  const names = await grid.getByRole('button').evaluateAll(els => els.map(e => (e.getAttribute('aria-label') || e.textContent || '').trim()));
  const map = {}; for (const n of names) { const m = /^([a-i]\d)\s+(.*)$/.exec(n); if (m) map[m[1]] = m[2]; }
  const probs = [];
  if (Object.keys(map).length !== 90) probs.push('格数 ' + Object.keys(map).length);
  if (map.e0 !== '红帅') probs.push('e0=' + map.e0); if (map.e9 !== '黑将') probs.push('e9=' + map.e9);
  for (const pos of X.RED_POS) if (map[pos] !== '红方暗子') probs.push(pos + '=' + map[pos]);
  for (const pos of X.BLACK_POS) if (map[pos] !== '黑方暗子') probs.push(pos + '=' + map[pos]);
  for (const [pos, v] of Object.entries(map)) if (!X.POS_TYPE[pos] && pos !== 'e0' && pos !== 'e9' && v !== '空') probs.push(pos + '=' + v);
  return { ok: probs.length === 0, obs: probs.join('; ') || 'ok' };
}
async function UIlobbyButtons(ui) {
  const p = ui.page; await p.goto(L.BASE + '/lobby');
  await p.getByRole('region', { name: '我的信息' }).waitFor({ timeout: 10000 });
  const names = await p.getByRole('button').evaluateAll(els => els.map(e => (e.getAttribute('aria-label') || e.textContent || '').trim()));
  const bad = names.filter(n => /正常|非盲|普通象棋|标准象棋/.test(n));
  return { ok: bad.length === 0 && names.some(n => n.includes('象棋')), obs: names.join(',') };
}
module.exports['TS-16'].leakCheck = leakCheck;
