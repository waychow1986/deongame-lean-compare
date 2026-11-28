/* eslint-disable @typescript-eslint/no-explicit-any -- 测试辅助：接口响应按 JSON 动态读取 */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from '../../server/app.js';
import { createPool, Db, migrate } from '../../server/db.js';
import type { RoomManager } from '../../server/rooms.js';

export const RUN_ID = (process.env.TEST_RUN_ID ?? `${Date.now().toString(36)}${randomBytes(2).toString('hex')}`)
  .toLowerCase().replace(/[^a-z0-9]/g, '').slice(-10);

export const DEAL_KEY = 'it-deal-control-key-0123456789abcdef';

export interface TestServer {
  app: FastifyInstance;
  rooms: RoomManager;
  db: Db;
  url: string;
  schema: string;
  close(): Promise<void>;
}

/** 进程内启动服务；每个测试文件使用自己的 schema（it_<运行号>_<文件标签>） */
export async function startServer(label: string, opts: { botDelayMs?: number; pokerNextHandDelayMs?: number } = {}): Promise<TestServer> {
  const schema = `it_${RUN_ID}_${label}`.toLowerCase();
  const db = createPool({ ...process.env, DB_SCHEMA: schema });
  await migrate(db, schema);
  const { app, rooms } = await buildApp({
    db,
    botDelayMs: opts.botDelayMs ?? 0,
    pokerNextHandDelayMs: opts.pokerNextHandDelayMs ?? 0,
    dealControlKey: DEAL_KEY,
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const addr = app.server.address() as { port: number };
  return {
    app, rooms, db, schema, url: `http://127.0.0.1:${addr.port}`,
    async close() {
      await app.close();
      await db.query(`drop schema if exists ${schema} cascade`);
      await db.end();
    },
  };
}

export interface Resp<T = Record<string, unknown>> {
  status: number;
  body: T;
}

/** 带 Cookie 的简易客户端，模拟一个浏览器会话 */
export class Client {
  cookie = '';
  constructor(private readonly base: string) {}

  async req<T = Record<string, any>>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Resp<T>> {
    const h: Record<string, string> = { ...headers };
    if (this.cookie) h.cookie = this.cookie;
    if (method !== 'GET') h['content-type'] = 'application/json';
    const res = await fetch(this.base + path, { method, headers: h, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : {}) as T };
  }

  get<T = Record<string, any>>(path: string) {
    return this.req<T>('GET', path);
  }

  post<T = Record<string, any>>(path: string, body?: unknown, headers?: Record<string, string>) {
    return this.req<T>('POST', path, body, headers);
  }
}

let seq = 0;
export function uname(prefix = 'u'): string {
  seq++;
  return `${prefix}${RUN_ID.slice(-6)}${seq}`.slice(0, 20);
}

export async function registerAndLogin(base: string, username = uname()): Promise<Client> {
  const c = new Client(base);
  const r = await c.post('/api/auth/register', { username, password: 'pw-123' });
  if (r.status !== 201) throw new Error(`register failed ${r.status}`);
  const l = await c.post('/api/auth/login', { username, password: 'pw-123' });
  if (l.status !== 200) throw new Error(`login failed ${l.status}`);
  return c;
}

/** 等待房间状态满足条件（长轮询） */
export async function waitState(c: Client, roomId: string, pred: (s: any) => boolean, timeoutMs = 10000): Promise<any> {
  const end = Date.now() + timeoutMs;
  let s = (await c.get(`/api/rooms/${roomId}/state`)).body;
  while (!pred(s)) {
    if (Date.now() > end) throw new Error(`timeout waiting for state: ${JSON.stringify(s).slice(0, 500)}`);
    s = (await c.get(`/api/rooms/${roomId}/state?sinceVersion=${s.version}&waitMs=2000`)).body;
  }
  return s;
}

export type { pg };
