'use strict';
const L = require('./lib');
const UI = require('./ui');
const CJK = /[一-龥]/;
async function press(loc, mobile) { if (mobile) await loc.tap(); else await loc.click(); }
async function regLogin(ctx, opts, mobile) {
  const ui = await UI.session(ctx, opts); const u = L.uname(), pw = 'Pw-' + Date.now(); L.users.push(u);
  const r = await UI.register(ui, u, pw); const l = await UI.login(ui, u, pw);
  return { ui, u, pw, ok: r.ok && l.ok, obs: r.obs + ' | ' + l.obs, l };
}
async function buttonsChinese(p) {
  const names = await p.getByRole('button').evaluateAll(els => els.filter(e => e.offsetParent !== null).map(e => (e.getAttribute('aria-label') || e.textContent || '').trim()));
  const bad = names.filter(n => n && !/[一-龥]/.test(n));
  return { ok: bad.length === 0, bad };
}
async function flow(ctx, label, opts, mobile) {
  const p1 = await regLogin(ctx, opts, mobile); const p = p1.ui.page;
  ctx.cp(`${label}：注册并登录进入大厅`, p1.ok, p1.obs);
  let cn = await buttonsChinese(p); let allCn = cn.ok; const badTxt = [...cn.bad];
  // 大厅积分与筹码与接口一致
  const api = await UI.cookieClient(p1.ui); const me = (await api.me()).body.user;
  ctx.cp(`${label}：大厅积分、筹码与接口一致`, p1.l.score === String(me.score) && p1.l.chips === String(me.chips), `ui ${p1.l.score}/${p1.l.chips} api ${me.score}/${me.chips}`);
  // 象棋联机房间
  await press(p.getByRole('button', { name: '创建象棋联机房间' }), mobile);
  await p.getByRole('grid', { name: '棋盘' }).waitFor({ timeout: 15000 });
  const p2 = await regLogin(ctx, opts, mobile); const q = p2.ui.page;
  const item = q.getByRole('list', { name: '房间列表' }).getByRole('listitem').filter({ hasText: '房主：' + p1.u });
  await item.waitFor({ timeout: 15000 });
  await press(item.getByRole('button', { name: '加入' }), mobile);
  await q.getByRole('grid', { name: '棋盘' }).waitFor({ timeout: 15000 });
  await p.getByRole('status', { name: '对局状态' }).filter({ hasText: '轮到你走棋' }).waitFor({ timeout: 15000 });
  await press(p.getByRole('button', { name: 'a0 红方暗子' }), mobile); await press(p.getByRole('button', { name: 'a1 空' }), mobile);
  await q.getByRole('status', { name: '对局状态' }).filter({ hasText: '轮到你走棋' }).waitFor({ timeout: 15000 });
  const a1q = await q.getByRole('button', { name: /^a1 红/ }).count();
  await press(q.getByRole('button', { name: 'a9 黑方暗子' }), mobile); await press(q.getByRole('button', { name: 'a8 空' }), mobile);
  await p.getByRole('status', { name: '对局状态' }).filter({ hasText: '轮到你走棋' }).waitFor({ timeout: 15000 });
  const a8p = await p.getByRole('button', { name: /^a8 黑/ }).count();
  ctx.cp(`${label}：另一会话从列表加入，双方各走一步并看到对方的一步`, a1q === 1 && a8p === 1, `a1@B=${a1q} a8@A=${a8p}`);
  cn = await buttonsChinese(p); allCn = allCn && cn.ok; badTxt.push(...cn.bad);
  await press(q.getByRole('button', { name: '离开房间' }), mobile); await q.waitForURL(/\/lobby/, { timeout: 15000 });
  await press(p.getByRole('button', { name: '离开房间' }), mobile); await p.waitForURL(/\/lobby/, { timeout: 15000 });
  // 德州扑克 + 电脑
  await press(p.getByRole('button', { name: '创建德州扑克房间' }), mobile);
  await p.getByRole('region', { name: '牌桌' }).waitFor({ timeout: 15000 });
  await press(p.getByRole('button', { name: '添加电脑' }), mobile);
  await p.getByRole('group', { name: /^座位 \d+ 电脑/ }).first().waitFor({ timeout: 15000 });
  await press(p.getByRole('button', { name: '开始' }), mobile);
  await p.getByRole('status', { name: '牌局状态' }).filter({ hasText: '轮到你行动' }).waitFor({ timeout: 20000 });
  const opts2 = [p.getByRole('button', { name: /^跟注/ }), p.getByRole('button', { name: '过牌' }), p.getByRole('button', { name: '弃牌' })];
  let acted = false; for (const b of opts2) { if ((await b.count()) && await b.first().isEnabled()) { await press(b.first(), mobile); acted = true; break; } }
  await p.waitForTimeout(500);
  const st = await p.getByRole('status', { name: '牌局状态' }).innerText();
  ctx.cp(`${label}：德州扑克房间加入电脑、开始一手并做出一个行动`, acted, 'status=' + st);
  cn = await buttonsChinese(p); allCn = allCn && cn.ok; badTxt.push(...cn.bad);
  await press(p.getByRole('button', { name: '离开房间' }), mobile); await p.waitForURL(/\/lobby/, { timeout: 15000 });
  const lo = await UI.logout(p1.ui);
  ctx.cp(`${label}：退出登录`, lo.ok, lo.obs);
  ctx.cp(`${label}：按钮等界面文字为中文`, allCn, badTxt.join(','));
  await p1.ui.close(); await p2.ui.close();
}
module.exports = {
  'TS-64': async (ctx) => {
    let devices; try { devices = require(require('path').join(process.cwd(), 'node_modules', 'playwright')).devices; } catch (e) { throw new L.Precondition('playwright unavailable'); }
    await flow(ctx, '电脑浏览器', { viewport: { width: 1366, height: 800 } }, false);
    const pd = devices['Pixel 7']; const mob = { viewport: pd.viewport, userAgent: pd.userAgent, deviceScaleFactor: pd.deviceScaleFactor, isMobile: pd.isMobile, hasTouch: pd.hasTouch };
    await flow(ctx, '手机浏览器', mob, true);
  },
};
