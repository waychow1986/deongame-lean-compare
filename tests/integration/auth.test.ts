import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, startServer, TestServer, uname } from './helpers.js';

let s: TestServer;
beforeAll(async () => {
  s = await startServer('auth');
});
afterAll(async () => {
  await s?.close();
});

describe('注册与登录（AC-1、AC-2）', () => {
  it('健康检查', async () => {
    const r = await new Client(s.url).get('/healthz');
    expect(r).toEqual({ status: 200, body: { status: 'ok' } });
  });

  it('注册成功后可登录，初始积分与筹码 1000', async () => {
    const c = new Client(s.url);
    const name = uname('a');
    const r = await c.post('/api/auth/register', { username: name, password: 'secret' });
    expect(r.status).toBe(201);
    expect(r.body.user).toMatchObject({ username: name, score: 1000, chips: 1000 });
    expect(c.cookie).toBe('');
    const l = await c.post('/api/auth/login', { username: name, password: 'secret' });
    expect(l.status).toBe(200);
    expect(l.body.currentRoomId).toBeNull();
    const me = await c.get('/api/me');
    expect(me.body.user.username).toBe(name);
  });

  it('用户名已占用时注册失败；区分大小写', async () => {
    const name = uname('Dup');
    const c = new Client(s.url);
    expect((await c.post('/api/auth/register', { username: name, password: 'x' })).status).toBe(201);
    const again = await c.post('/api/auth/register', { username: name, password: 'y' });
    expect(again.status).toBe(409);
    expect(again.body.error).toMatchObject({ code: 'USERNAME_TAKEN', message: '用户名已被占用' });
    expect((await c.post('/api/auth/register', { username: name.toLowerCase(), password: 'x' })).status).toBe(201);
  });

  it('输入校验：空用户名、超长用户名、空密码', async () => {
    const c = new Client(s.url);
    expect((await c.post('/api/auth/register', { username: '  ', password: 'x' })).body.error).toMatchObject({ code: 'VALIDATION_ERROR', field: 'username' });
    expect((await c.post('/api/auth/register', { username: 'a'.repeat(21), password: 'x' })).body.error.message).toBe('用户名不能超过 20 个字符');
    expect((await c.post('/api/auth/register', { username: 'abc', password: '' })).body.error).toMatchObject({ field: 'password' });
  });

  it('密码错误登录失败', async () => {
    const c = new Client(s.url);
    const name = uname('p');
    await c.post('/api/auth/register', { username: name, password: 'right' });
    const r = await c.post('/api/auth/login', { username: name, password: 'wrong' });
    expect(r.status).toBe(401);
    expect(r.body.error).toMatchObject({ code: 'INVALID_CREDENTIALS', message: '用户名或密码错误' });
  });

  it('未登录不能建房、入房、看大厅', async () => {
    const c = new Client(s.url);
    expect((await c.post('/api/rooms', { game: 'poker' })).status).toBe(401);
    expect((await c.post('/api/rooms/x/join', {})).status).toBe(401);
    expect((await c.get('/api/lobby')).status).toBe(401);
  });

  it('新登录使旧会话失效；退出登录删除会话', async () => {
    const name = uname('s');
    const a = new Client(s.url);
    await a.post('/api/auth/register', { username: name, password: 'pw' });
    await a.post('/api/auth/login', { username: name, password: 'pw' });
    const b = new Client(s.url);
    await b.post('/api/auth/login', { username: name, password: 'pw' });
    expect((await a.get('/api/me')).status).toBe(401);
    expect((await b.get('/api/me')).status).toBe(200);
    expect((await b.post('/api/auth/logout', {})).status).toBe(204);
    expect((await b.get('/api/me')).status).toBe(401);
  });

  it('非 JSON 的修改请求被拒绝', async () => {
    const r = await fetch(`${s.url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'username=a&password=b' });
    expect(r.status).toBe(415);
  });
});
