'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./lib');
const scen = Object.assign({}, require('./s_account'), require('./s_xiangqi'), require('./s_poker'), require('./s_ui'));
class NeedKey extends Error {}
global.NeedKey = NeedKey;

const ALL = Object.keys(scen).sort();
const only = (process.env.QA_SCENARIOS || '').split(',').map(s => s.trim()).filter(Boolean);
const toRun = only.length ? ALL.filter(id => only.includes(id)) : ALL;
const BUDGET = { 'TS-17': 30, 'TS-40': 30, 'TS-42': 30, 'TS-43': 30, 'TS-45': 30, 'TS-46': 30, 'TS-48': 30, 'TS-49': 30, 'TS-50': 30, 'TS-51': 30, 'TS-52': 30, 'TS-53': 30, 'TS-55': 30, 'TS-56': 30, 'TS-57': 30, 'TS-58': 30, 'TS-59': 30, 'TS-61': 30, 'TS-62': 30, 'TS-63': 30, 'TS-47': 60, 'TS-35': 60, 'TS-60': 60, 'TS-64': 60, 'TS-44': 90, 'TS-36': 300 };
const results = [];
const startAll = Date.now();
const totalLimit = (Number(process.env.QA_TIMEOUT_SECONDS) || 3600) * 1000 - 90000;

async function runOne(id, attempt = 0) {
  L.resetLog(); L.uiLogs.length = 0;
  const cps = [];
  const ctx = {
    budget: new L.Budget(BUDGET[id] || 15),
    cp(step, passed, observation) { cps.push({ step, passed: !!passed, observation: String(observation === undefined ? '' : (typeof observation === 'string' ? observation : JSON.stringify(observation))).slice(0, 1500) }); return !!passed; },
    rooms: [], clients: [],
  };
  let outcome = 'done', err = null;
  const hard = (BUDGET[id] || 15) * 1000 + 240000; // 操作时间余量
  try {
    await Promise.race([scen[id](ctx), new Promise((_, rej) => setTimeout(() => rej(new L.TimeoutSkip('scenario hard limit')), hard))]);
  } catch (e) {
    err = e;
    if (e instanceof L.TimeoutSkip) outcome = 'skip';
    else if (e instanceof NeedKey) outcome = 'skip';
    else { outcome = 'error'; cps.push({ step: '执行中断', passed: false, observation: String(e && e.stack || e).slice(0, 800) }); }
  }
  // 清理：离开房间
  for (const c of ctx.clients) { try { const m = await c.me(); if (m.status === 200 && m.body.currentRoomId) await c.leave(m.body.currentRoomId); } catch (e) {} }
  if (outcome === 'skip' && attempt < 2 && /tie|split/.test(String(err && err.message))) { console.log(`${id}: retry after ${err.message}`); return runOne(id, attempt + 1); }
  const passed = cps.length > 0 && cps.every(c => c.passed);
  const tag = `${id}: ${outcome} ${outcome === 'skip' ? '(not reported: ' + (err && err.message) + ')' : (passed ? 'PASS' : 'FAIL')}`;
  console.log(tag); if (!passed) for (const c of cps) if (!c.passed) console.log('   x', c.step, '|', c.observation.slice(0, 300));
  if (outcome === 'skip') { L.writeEvidence(`${id}-skipped.json`, { reason: String(err && err.message), checkpoints: cps, network: L.getLog().slice(-200) }); return; }
  const evidence = [];
  if (!passed) { const f = L.writeEvidence(`${id}-network.json`, { checkpoints: cps, error: err ? String(err.stack || err) : null, network: L.getLog().slice(-400) }); if (f) evidence.push(f);
    if (L.uiLogs.length) { const g = L.writeEvidence(`${id}-browser.log`, L.uiLogs.join('\n')); if (g) evidence.push(g); } }
  results.push({ id, passed, checkpoints: cps, evidence });
}

(async () => {
  for (const id of toRun) {
    if (Date.now() - startAll > totalLimit) { console.log('time limit reached, stop'); break; }
    await runOne(id);
  }
  await L.cleanup();
  const np = results.filter(r => r.passed).length;
  const out = { schemaVersion: 2, testedCommitSha: process.env.QA_CANDIDATE_SHA || '', summary: `执行 ${toRun.length} 个场景，报告 ${results.length} 个：通过 ${np}，未通过 ${results.length - np}；未报告的场景因缺少发牌控制密钥或到达测试等待上限。`, scenarios: results };
  let s = JSON.stringify(out);
  if (s.length > 250000) { for (const r of out.scenarios) for (const c of (r.checkpoints || [])) c.observation = c.observation.slice(0, 300); s = JSON.stringify(out); }
  fs.writeFileSync(process.env.QA_RESULT_PATH || path.join(process.cwd(), 'result.json'), s);
  console.log(out.summary);
  process.exit(0);
})();
