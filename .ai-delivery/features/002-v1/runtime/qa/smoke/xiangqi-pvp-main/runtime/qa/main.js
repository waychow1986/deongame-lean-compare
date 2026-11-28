'use strict';
// 冒烟：注册登录 → 建象棋联机房间 → 另一玩家在大厅看到并加入 → 各走一步 → 认输结算积分
const fs = require('fs'); const path = require('path'); const L = require('./lib');
(async () => {
  const cps = []; const cp = (step, passed, observation) => cps.push({ step, passed: !!passed, observation: String(observation).slice(0, 500) });
  const budget = new L.Budget(Math.min(60, Math.max(10, (Number(process.env.QA_TIMEOUT_SECONDS) || 120) - 30)));
  let A, B, rid;
  try {
    A = await L.newUser('A'); B = await L.newUser('B');
    cp('注册并登录', A.user && B.user, 'ok');
    const cr = await A.createRoom({ game: 'xiangqi', mode: 'pvp' }); rid = cr.body && cr.body.roomId;
    cp('创建象棋联机房间', cr.status === 201, cr.status);
    const lb = await L.waitLobby(B, l => l.rooms.some(x => x.roomId === rid), budget);
    const j = await B.join(rid);
    cp('另一玩家在大厅看到房间并加入，对局开始', j.status === 200 && j.body.state.xiangqi.status === 'playing', j.status);
    const sa = (await A.state(rid)).body; const red = sa.xiangqi.mySide === 'red' ? A : B, black = red === A ? B : A;
    const m1 = await red.move(rid, 'a0', 'a1'); const sb = await L.waitState(black, rid, s => s.xiangqi.turn === 'black', budget);
    const m2 = await black.move(rid, 'a9', 'a8'); const sr = await L.waitState(red, rid, s => s.xiangqi.turn === 'red', budget);
    cp('双方各走一步并同步', m1.status === 200 && m2.status === 200 && sb.xiangqi.pieces.some(p => p.pos === 'a1' && p.revealed) && sr.xiangqi.pieces.some(p => p.pos === 'a8' && p.revealed), `${m1.status}/${m2.status}`);
    const s0r = (await red.me()).body.user.score, s0b = (await black.me()).body.user.score;
    await black.resign(rid);
    await L.waitState(red, rid, s => s.xiangqi.result && s.xiangqi.result.scoreChanges, budget);
    const s1r = (await red.me()).body.user.score, s1b = (await black.me()).body.user.score;
    cp('认输结束，胜方 +10、负方 −10', s1r - s0r === 10 && s1b - s0b === -10, `${s0r}->${s1r} ${s0b}->${s1b}`);
  } catch (e) { cp('执行中断', false, e && e.message); }
  try { if (rid) { await A.leave(rid); await B.leave(rid); } } catch (e) {}
  await L.cleanup();
  const out = { schemaVersion: 2, testedCommitSha: process.env.QA_CANDIDATE_SHA || '', summary: '冒烟：象棋联机主路径', scenarios: [{ id: 'TS-08', passed: cps.length > 0 && cps.every(c => c.passed), checkpoints: cps, evidence: [] }] };
  fs.writeFileSync(process.env.QA_RESULT_PATH || path.join(process.cwd(), 'result.json'), JSON.stringify(out));
  console.log(JSON.stringify(out.scenarios[0].passed)); process.exit(0);
})();
