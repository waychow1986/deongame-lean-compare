'use strict';
// 驱动层：HTTP 客户端、造数、等待、证据
const fs = require('fs');
const path = require('path');
const BASE = (process.env.AIDH_SERVICE_WEB_URL || '').replace(/\/$/, '');
const EVID = process.env.QA_EVIDENCE_DIR || path.join(process.cwd(), 'evidence');
const DCKEY = process.env.AIDH_SECRET_DEAL_CONTROL_KEY || '';
const RUN = (Date.now().toString(36).slice(-4) + Math.random().toString(36).slice(2, 4));
const PREFIX = 'q' + RUN;           // 7 chars
let seq = 0;
function uname() { seq++; return PREFIX + '_' + seq; }   // <= 12 chars
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
class TimeoutSkip extends Error {}
class Precondition extends Error {}

let netlog = [];      // 当前场景的网络记录（证据）
function resetLog() { netlog = []; }
function getLog() { return netlog; }

class Client {
  constructor(name) { this.name = name; this.cookie = ''; this.received = []; this.user = null; this.password = null; }
  async req(method, p, body, headers = {}) {
    const h = { ...headers };
    if (this.cookie) h['Cookie'] = this.cookie;
    let payload;
    if (method !== 'GET') { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body === undefined ? {} : body); }
    let res, text;
    for (let i = 0; ; i++) {
      try { res = await fetch(BASE + p, { method, headers: h, body: payload }); text = await res.text(); break; }
      catch (e) { if (i >= 2) throw e; await sleep(500); }
    }
    const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of sc) {
      const m = /^dg_session=([^;]*)/.exec(c);
      if (m) this.cookie = m[1] ? 'dg_session=' + m[1] : '';
    }
    let json = null; try { json = JSON.parse(text); } catch (e) {}
    this.received.push({ t: Date.now(), p, text });
    netlog.push({ who: this.name, method, path: p, req: body === undefined ? null : body, status: res.status, body: text.length > 4000 ? text.slice(0, 4000) + '…' : text });
    return { status: res.status, body: json, text };
  }
  get(p) { return this.req('GET', p); }
  post(p, b, h) { return this.req('POST', p, b, h); }
  del(p, b) { return this.req('DELETE', p, b); }
  async register(u, pw) { return this.post('/api/auth/register', { username: u, password: pw }); }
  async login(u, pw) {
    const r = await this.post('/api/auth/login', { username: u, password: pw });
    if (r.status === 200) { this.user = r.body.user; this.username = u; this.password = pw; }
    return r;
  }
  async me() { return this.get('/api/me'); }
  async state(roomId, sinceVersion, waitMs) {
    let q = '';
    if (sinceVersion !== undefined) q = `?sinceVersion=${sinceVersion}&waitMs=${waitMs || 0}`;
    return this.get(`/api/rooms/${roomId}/state${q}`);
  }
  async lobby(sinceVersion, waitMs) {
    let q = sinceVersion !== undefined ? `?sinceVersion=${sinceVersion}&waitMs=${waitMs || 0}` : '';
    return this.get('/api/lobby' + q);
  }
  async createRoom(body, headers) { return this.post('/api/rooms', body, headers); }
  async join(roomId) { return this.post(`/api/rooms/${roomId}/join`, {}); }
  async leave(roomId) { return this.post(`/api/rooms/${roomId}/leave`, {}); }
  async move(roomId, from, to) { return this.post(`/api/rooms/${roomId}/xiangqi/move`, { from, to }); }
  async resign(roomId) { return this.post(`/api/rooms/${roomId}/xiangqi/resign`, {}); }
  async drawOffer(roomId) { return this.post(`/api/rooms/${roomId}/xiangqi/draw-offer`, {}); }
  async drawResp(roomId, accept) { return this.post(`/api/rooms/${roomId}/xiangqi/draw-response`, { accept }); }
  async pstart(roomId, dealControl) { return this.post(`/api/rooms/${roomId}/poker/start`, dealControl ? { dealControl } : {}, dealControl ? { 'X-Deal-Control-Key': DCKEY } : {}); }
  async pact(roomId, type, amount) { const b = { type }; if (amount !== undefined) b.amount = amount; return this.post(`/api/rooms/${roomId}/poker/action`, b); }
  async addBot(roomId) { return this.post(`/api/rooms/${roomId}/poker/bots`, {}); }
  async delBot(roomId, seat) { return this.del(`/api/rooms/${roomId}/poker/bots/${seat}`, {}); }
  async logout() { const r = await this.post('/api/auth/logout', {}); this.cookie = ''; return r; }
}

// 场景计时器：总测试等待上限
// 总测试等待上限：只累计等待（长轮询与观察等待）的时长
class Budget {
  constructor(sec) { this.limit = sec * 1000; this.spent = 0; }
  left() { return this.limit - this.spent; }
  add(ms) { this.spent += ms; }
  check() { if (this.left() <= 0) throw new TimeoutSkip('wait budget exhausted'); }
}

const users = [];  // 本次创建的全部用户
async function newUser(tag) {
  const c = new Client(tag || 'u');
  const u = uname(); const pw = 'Pw-' + Math.random().toString(36).slice(2, 10);
  const r = await c.register(u, pw);
  if (r.status !== 201) throw new Precondition('register failed ' + r.status + ' ' + r.text);
  users.push(u);
  const l = await c.login(u, pw);
  if (l.status !== 200) throw new Precondition('login failed ' + l.status);
  return c;
}

// 长轮询等待房间状态满足条件
async function waitState(c, roomId, pred, budget) {
  let r = await c.state(roomId);
  while (true) {
    if (r.status !== 200) throw new Precondition('state ' + r.status + ' ' + r.text);
    if (pred(r.body)) return r.body;
    budget.check();
    const w = Math.max(100, Math.min(5000, budget.left()));
    const t0 = Date.now();
    r = await c.state(roomId, r.body.version, w);
    budget.add(Date.now() - t0);
  }
}
async function waitLobby(c, pred, budget) {
  let r = await c.lobby();
  while (true) {
    if (pred(r.body)) return r.body;
    budget.check();
    const t0 = Date.now();
    r = await c.lobby(r.body.version, Math.max(100, Math.min(5000, budget.left())));
    budget.add(Date.now() - t0);
  }
}

// 数据库（只改本次前缀用户的 score/chips 与清理）
let pgClient = null;
async function db() {
  if (pgClient) return pgClient;
  let pg;
  try { pg = require(path.join(process.cwd(), 'node_modules', 'pg')); } catch (e) { throw new Precondition('pg module unavailable'); }
  const [host, port] = (process.env.AIDH_DEP_GAME_DB_ADDRESS || '').split(':');
  pgClient = new pg.Client({ host, port: Number(port || 5432), database: process.env.AIDH_DEP_GAME_DB_DATABASE, user: process.env.AIDH_DEP_GAME_DB_USERNAME, password: process.env.AIDH_DEP_GAME_DB_PASSWORD });
  await pgClient.connect();
  return pgClient;
}
async function setField(username, field, value) {
  if (!username.startsWith(PREFIX)) throw new Error('refuse to modify non-test user');
  if (!['score', 'chips'].includes(field)) throw new Error('field not allowed');
  const c = await db();
  const r = await c.query(`update users set ${field} = $1 where username = $2`, [value, username]);
  if (r.rowCount !== 1) throw new Precondition('db update failed');
}
async function cleanup() {
  try { const c = await db(); await c.query('delete from users where username like $1 or username = any($2::text[])', [PREFIX + '\\_%', users.filter(u => u.startsWith(PREFIX))]); await c.end(); } catch (e) {}
}

function writeEvidence(name, obj) {
  try { fs.mkdirSync(EVID, { recursive: true }); fs.writeFileSync(path.join(EVID, name), typeof obj === 'string' ? obj : JSON.stringify(obj, null, 1)); return name; } catch (e) { return null; }
}

const uiLogs = [];
module.exports = { uiLogs, BASE, DCKEY, PREFIX, uname, sleep, Client, Budget, TimeoutSkip, Precondition, newUser, waitState, waitLobby, setField, cleanup, writeEvidence, resetLog, getLog, users, db };
