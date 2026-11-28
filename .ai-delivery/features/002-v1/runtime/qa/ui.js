'use strict';
// 页面操作（按无障碍角色与可见名称定位）
const L = require('./lib');
let browser = null;
async function getBrowser() {
  if (browser) return browser;
  let pw;
  try { pw = require(require('path').join(process.cwd(), 'node_modules', 'playwright')); } catch (e) { throw new L.Precondition('playwright unavailable'); }
  browser = await pw.chromium.launch();
  return browser;
}
async function session(ctx, opts) {
  const b = await getBrowser();
  const context = await b.newContext(opts || {});
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const logs = L.uiLogs;
  page.on('console', m => logs.push('console ' + m.type() + ' ' + m.text()));
  page.on('response', r => { if (r.url().includes('/api/')) logs.push(`resp ${r.status()} ${r.request().method()} ${r.url()}`); });
  return { context, page, logs, async close() { try { await context.close(); } catch (e) {} } };
}
const base = () => L.BASE;
async function register(ui, u, pw) {
  const p = ui.page;
  await p.goto(base() + '/register');
  await p.getByRole('textbox', { name: '用户名' }).fill(u);
  await p.getByLabel('密码').fill(pw);
  await p.getByRole('button', { name: '注册' }).click();
  try {
    await p.getByRole('alert').filter({ hasText: '注册成功' }).waitFor({ timeout: 10000 });
    return { ok: true, obs: 'url=' + p.url() };
  } catch (e) {
    let t = ''; try { t = await p.getByRole('alert').first().innerText({ timeout: 1000 }); } catch (e2) {}
    return { ok: false, obs: 'alert=' + t + ' url=' + p.url() };
  }
}
async function readLobby(p) {
  const region = p.getByRole('region', { name: '我的信息' });
  await region.waitFor({ timeout: 10000 });
  const lobbyText = await region.innerText();
  const score = (await p.getByRole('status', { name: '我的积分' }).innerText()).trim();
  const chips = (await p.getByRole('status', { name: '我的筹码' }).innerText()).trim();
  return { lobbyText, score, chips };
}
async function login(ui, u, pw) {
  const p = ui.page;
  if (!/\/login/.test(p.url())) await p.goto(base() + '/login');
  await p.getByRole('textbox', { name: '用户名' }).fill(u);
  await p.getByLabel('密码').fill(pw);
  await p.getByRole('button', { name: '登录' }).click();
  try {
    await p.waitForURL(/\/lobby/, { timeout: 10000 });
    const l = await readLobby(p);
    return { ok: true, ...l, obs: `url=${p.url()} ${l.lobbyText.replace(/\s+/g, ' ')} 积分=${l.score} 筹码=${l.chips}` };
  } catch (e) { return { ok: false, lobbyText: '', obs: 'url=' + p.url() + ' ' + String(e.message).slice(0, 200) }; }
}
async function loginFail(ui, u, pw) {
  const p = ui.page;
  await p.goto(base() + '/login');
  await p.getByRole('textbox', { name: '用户名' }).fill(u);
  await p.getByLabel('密码').fill(pw);
  await p.getByRole('button', { name: '登录' }).click();
  let alert = '';
  try { await p.getByRole('alert').first().waitFor({ timeout: 8000 }); alert = await p.getByRole('alert').first().innerText(); } catch (e) {}
  await p.waitForTimeout(300);
  const onLogin = /\/login/.test(p.url());
  await p.goto(base() + '/lobby');
  let lobbyRedirect = false;
  try { await p.waitForURL(/\/login/, { timeout: 8000 }); lobbyRedirect = true; } catch (e) {}
  return { alert: !!alert.trim(), onLogin, lobbyRedirect, obs: `alert=${alert} onLogin=${onLogin} lobbyRedirect=${lobbyRedirect}` };
}
async function gotoExpectLogin(ui, paths) {
  const p = ui.page; const obs = []; let ok = true;
  for (const x of paths) {
    await p.goto(base() + x);
    let r = false;
    try { await p.waitForURL(/\/login/, { timeout: 8000 }); await p.getByRole('button', { name: '登录' }).waitFor({ timeout: 5000 }); r = true; } catch (e) {}
    obs.push(`${x}->${p.url()}`); ok = ok && r;
  }
  return { ok, obs: obs.join(' ') };
}
async function logout(ui) {
  const p = ui.page;
  await p.getByRole('button', { name: '退出登录' }).click();
  try { await p.waitForURL(/\/login/, { timeout: 8000 }); return { ok: true, obs: 'logout->' + p.url() }; } catch (e) { return { ok: false, obs: 'logout url=' + p.url() }; }
}
async function cookieClient(ui) {
  const c = new L.Client('ui-cookies');
  const ck = (await ui.context.cookies()).find(x => x.name === 'dg_session');
  if (ck && ck.value) c.cookie = 'dg_session=' + ck.value;
  return c;
}
module.exports = { session, register, login, loginFail, gotoExpectLogin, logout, cookieClient, readLobby, getBrowser, async closeAll() { if (browser) await browser.close(); } };
