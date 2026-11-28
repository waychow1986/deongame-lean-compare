'use strict';
// 冒烟：建德州扑克房间 → 添加电脑 → 开始并打完一手 → 余额按净输赢结算
const fs = require('fs'); const path = require('path'); const L = require('./lib');
(async () => {
  const cps = []; const cp = (step, passed, observation) => cps.push({ step, passed: !!passed, observation: String(observation).slice(0, 500) });
  const budget = new L.Budget(Math.min(60, Math.max(10, (Number(process.env.QA_TIMEOUT_SECONDS) || 120) - 30)));
  let A, rid;
  try {
    A = await L.newUser('A'); const b0 = A.user.chips;
    const cr = await A.createRoom({ game: 'poker' }); rid = cr.body.roomId;
    const ab = await A.addBot(rid); const st = await A.pstart(rid);
    cp('建房、添加电脑并开始一手', cr.status === 201 && ab.status === 200 && st.status === 200 && st.body.poker.handStatus === 'in-hand', `${cr.status}/${ab.status}/${st.status}`);
    const me = st.body.poker.seats.find(x => x.seat === st.body.me.seat);
    cp('自己的 2 张手牌可见，上桌 1000', me.holeCards && me.holeCards.length === 2 && me.stack + me.totalCommitted === 1000, JSON.stringify(me));
    const hn = st.body.poker.handNumber; let s = st.body; let guard = 0;
    while (guard++ < 100) {
      s = await L.waitState(A, rid, x => x.poker.handNumber !== hn || x.poker.handStatus !== 'in-hand' || (x.poker.myActions && !x.poker.botThinking), budget);
      if (s.poker.handNumber !== hn || s.poker.handStatus !== 'in-hand') break;
      const m = s.poker.myActions; await A.pact(rid, m.canCheck ? 'check' : 'call');
    }
    s = await L.waitState(A, rid, x => x.poker.lastHand && x.poker.lastHand.handNumber === hn, budget);
    const lh = s.poker.lastHand; const net = lh.net.find(x => !x.isBot).net;
    let b1 = (await A.me()).body.user.chips; for (let q = 0; q < 10 && b1 - b0 !== net; q++) { await L.sleep(200); b1 = (await A.me()).body.user.chips; }
    cp('这手打完，净输赢之和为 0，余额按净输赢变化', lh.net.reduce((a, x) => a + x.net, 0) === 0 && b1 - b0 === net, `${b0}->${b1} net=${net}`);
  } catch (e) { cp('执行中断', false, e && e.message); }
  try { if (rid) await A.leave(rid); } catch (e) {}
  await L.cleanup();
  const out = { schemaVersion: 2, testedCommitSha: process.env.QA_CANDIDATE_SHA || '', summary: '冒烟：德州扑克与电脑打完一手', scenarios: [{ id: 'TS-60', passed: cps.length > 0 && cps.every(c => c.passed), checkpoints: cps, evidence: [] }] };
  fs.writeFileSync(process.env.QA_RESULT_PATH || path.join(process.cwd(), 'result.json'), JSON.stringify(out));
  console.log(JSON.stringify(out.scenarios[0].passed)); process.exit(0);
})();
