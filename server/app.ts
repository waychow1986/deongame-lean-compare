import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import Fastify, { FastifyBaseLogger, LogController, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { User } from '../shared/api.js';
import type { Db } from './db.js';
import { AppError } from './errors.js';
import { logger } from './log.js';
import { hashPassword, verifyPassword } from './password.js';
import { RoomManager, SessionUser, Settlement } from './rooms.js';

export interface AppOptions {
  db: Db;
  botDelayMs?: number;
  pokerNextHandDelayMs?: number;
  dealControlKey?: string;
}

const COOKIE = 'dg_session';
const POS = '^[a-i][0-9]$';
const CARD = '^[2-9TJQKA][shdc]$';

declare module 'fastify' {
  interface FastifyRequest {
    user?: SessionUser;
  }
}

function tokenHash(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

function readCookie(req: FastifyRequest, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

function toUser(row: { id: string | number; username: string; score: number; chips: string | number }): User {
  return { id: Number(row.id), username: row.username, score: Number(row.score), chips: Number(row.chips) };
}

export function createSettlement(db: Db): Settlement {
  return {
    async settleScores(changes) {
      const client = await db.connect();
      try {
        await client.query('begin');
        const out = new Map<number, number>();
        for (const c of changes) {
          const r = await client.query(
            'update users set score = greatest(score + $1, 0) where id = $2 returning score', [c.delta, c.userId],
          );
          if (r.rows[0]) out.set(c.userId, Number(r.rows[0].score));
        }
        await client.query('commit');
        return out;
      } catch (err) {
        await client.query('rollback').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },
    async settleChips(changes) {
      const client = await db.connect();
      try {
        await client.query('begin');
        const out = new Map<number, number>();
        for (const c of changes) {
          const r = await client.query('update users set chips = chips + $1 where id = $2 returning chips', [c.net, c.userId]);
          if (r.rows[0]) out.set(c.userId, Number(r.rows[0].chips));
        }
        await client.query('commit');
        return out;
      } catch (err) {
        await client.query('rollback').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },
    async balances(userIds) {
      const out = new Map<number, number>();
      if (userIds.length === 0) return out;
      const r = await db.query('select id, chips from users where id = any($1::bigint[])', [userIds]);
      for (const row of r.rows) out.set(Number(row.id), Number(row.chips));
      return out;
    },
  };
}

export async function buildApp(opts: AppOptions): Promise<{ app: FastifyInstance; rooms: RoomManager }> {
  const { db } = opts;
  const app = Fastify({
    loggerInstance: logger as unknown as FastifyBaseLogger,
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 64 * 1024,
    ajv: { customOptions: { removeAdditional: false, allErrors: false } },
  });
  const rooms = new RoomManager(createSettlement(db), {
    botDelayMs: opts.botDelayMs ?? 600,
    pokerNextHandDelayMs: opts.pokerNextHandDelayMs ?? 5000,
  });

  // 请求日志：只写方法、路由模板、状态码、用时与用户编号（TD-013）
  app.addHook('onResponse', async (req, reply) => {
    req.log.info({
      method: req.method, route: req.routeOptions.url, status: reply.statusCode,
      ms: Math.round(reply.elapsedTime), userId: req.user?.id,
    }, 'request');
  });

  // 修改状态的请求必须是 application/json（防跨站表单）
  app.addHook('onRequest', async (req) => {
    if ((req.method === 'POST' || req.method === 'DELETE') && req.url.startsWith('/api/')) {
      const ct = req.headers['content-type'] ?? '';
      if (!ct.toLowerCase().startsWith('application/json')) {
        throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', '请求必须是 JSON');
      }
    }
  });

  app.setErrorHandler((err: unknown, req, reply) => {
    if (err instanceof AppError) {
      return reply.status(err.status).send({
        error: { code: err.code, message: err.message, ...(err.field ? { field: err.field } : {}), ...(err.details ? { details: err.details } : {}) },
      });
    }
    const e = err as { validation?: { instancePath?: string; params?: { missingProperty?: string; additionalProperty?: string } }[]; statusCode?: number };
    if (e.validation) {
      const v = e.validation[0];
      const field = (v?.params?.missingProperty ?? v?.params?.additionalProperty ?? v?.instancePath?.replace(/^\//, '').split('/')[0]) || undefined;
      return reply.status(400).send({ error: { code: 'VALIDATION_ERROR', message: '输入不合法', ...(field ? { field } : {}) } });
    }
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
      return reply.status(e.statusCode).send({ error: { code: 'BAD_REQUEST', message: '请求不合法' } });
    }
    req.log.error({ err }, 'unhandled request error');
    return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: '服务出错，请稍后再试' } });
  });

  const requireAuth = async (req: FastifyRequest) => {
    const token = readCookie(req, COOKIE);
    if (token) {
      const r = await db.query(
        'select u.id, u.username from sessions s join users u on u.id = s.user_id where s.token_hash = $1',
        [tokenHash(token)],
      );
      if (r.rows[0]) {
        req.user = { id: Number(r.rows[0].id), username: r.rows[0].username };
        return;
      }
    }
    throw new AppError(401, 'UNAUTHENTICATED', '请先登录');
  };

  const dealAllowed = (req: FastifyRequest): boolean => {
    const key = opts.dealControlKey;
    const given = req.headers['x-deal-control-key'];
    if (!key || typeof given !== 'string') return false;
    const a = Buffer.from(key);
    const b = Buffer.from(given);
    return a.length === b.length && timingSafeEqual(a, b);
  };

  const credentialsSchema = {
    body: {
      type: 'object', required: ['username', 'password'], additionalProperties: false,
      properties: { username: { type: 'string' }, password: { type: 'string' } },
    },
  };

  const checkCredentials = (body: { username: string; password: string }) => {
    const username = body.username.trim();
    if (!username) throw new AppError(400, 'VALIDATION_ERROR', '请输入用户名', 'username');
    if ([...username].length > 20) throw new AppError(400, 'VALIDATION_ERROR', '用户名不能超过 20 个字符', 'username');
    if (!body.password) throw new AppError(400, 'VALIDATION_ERROR', '请输入密码', 'password');
    if (body.password.length > 128) throw new AppError(400, 'VALIDATION_ERROR', '密码不能超过 128 个字符', 'password');
    return username;
  };

  app.get('/healthz', async (_req, reply) => {
    try {
      await Promise.race([
        db.query('select 1'),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 2000)),
      ]);
      return { status: 'ok' };
    } catch {
      return reply.status(503).send({ status: 'unavailable' });
    }
  });

  app.post<{ Body: { username: string; password: string } }>('/api/auth/register', { schema: credentialsSchema }, async (req, reply) => {
    const username = checkCredentials(req.body);
    const hash = await hashPassword(req.body.password);
    const r = await db.query(
      'insert into users(username, password_hash) values ($1, $2) on conflict (username) do nothing returning id, username, score, chips',
      [username, hash],
    );
    if (!r.rows[0]) throw new AppError(409, 'USERNAME_TAKEN', '用户名已被占用', 'username');
    return reply.status(201).send({ user: toUser(r.rows[0]) });
  });

  app.post<{ Body: { username: string; password: string } }>('/api/auth/login', { schema: credentialsSchema }, async (req, reply) => {
    const username = checkCredentials(req.body);
    const r = await db.query('select id, username, score, chips, password_hash from users where username = $1', [username]);
    const row = r.rows[0];
    if (!row || !(await verifyPassword(req.body.password, row.password_hash))) {
      throw new AppError(401, 'INVALID_CREDENTIALS', '用户名或密码错误');
    }
    const token = randomBytes(32).toString('base64url');
    // H-16：每个用户只保留一个会话
    await db.query(
      'insert into sessions(token_hash, user_id) values ($1, $2) on conflict (user_id) do update set token_hash = excluded.token_hash, created_at = now()',
      [tokenHash(token), row.id],
    );
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    reply.header('set-cookie', `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/${secure}`);
    req.user = { id: Number(row.id), username: row.username };
    return { user: toUser(row), currentRoomId: rooms.currentRoomId(Number(row.id)) };
  });

  app.post('/api/auth/logout', { preHandler: requireAuth }, async (req, reply) => {
    await db.query('delete from sessions where user_id = $1', [req.user!.id]);
    reply.header('set-cookie', `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
    return reply.status(204).send();
  });

  app.get('/api/me', { preHandler: requireAuth }, async (req) => {
    const r = await db.query('select id, username, score, chips from users where id = $1', [req.user!.id]);
    return { user: toUser(r.rows[0]), currentRoomId: rooms.currentRoomId(req.user!.id) };
  });

  const pollSchema = {
    querystring: {
      type: 'object', additionalProperties: false,
      properties: { sinceVersion: { type: 'integer', minimum: 0 }, waitMs: { type: 'integer', minimum: 0, maximum: 20000 } },
    },
  };

  app.get<{ Querystring: { sinceVersion?: number; waitMs?: number } }>('/api/lobby', { preHandler: requireAuth, schema: pollSchema }, async (req) =>
    rooms.waitLobby(req.user!.id, req.query.sinceVersion, req.query.waitMs ?? 0));

  const layoutSchema = { type: 'object', additionalProperties: { type: 'string' } };
  app.post<{ Body: { game: 'xiangqi' | 'poker'; mode?: 'pvp' | 'pve'; dealControl?: { red: Record<string, string>; black: Record<string, string>; botSeed?: number } } }>(
    '/api/rooms',
    {
      preHandler: requireAuth,
      schema: {
        body: {
          type: 'object', required: ['game'], additionalProperties: false,
          properties: {
            game: { enum: ['xiangqi', 'poker'] },
            mode: { enum: ['pvp', 'pve'] },
            dealControl: {
              type: 'object', required: ['red', 'black'], additionalProperties: false,
              properties: { red: layoutSchema, black: layoutSchema, botSeed: { type: 'integer', minimum: 0 } },
            },
          },
        },
      },
    },
    async (req, reply) => {
      const { game, mode, dealControl } = req.body;
      if (dealControl && !dealAllowed(req)) throw new AppError(403, 'DEAL_CONTROL_FORBIDDEN', '发牌控制未开启');
      let state;
      if (game === 'xiangqi') {
        if (!mode) throw new AppError(400, 'VALIDATION_ERROR', '请选择对战方式', 'mode');
        state = rooms.createXiangqi(req.user!, mode, dealControl as never);
      } else {
        if (mode || dealControl) throw new AppError(400, 'VALIDATION_ERROR', '德州扑克房间不支持该参数', mode ? 'mode' : 'dealControl');
        state = rooms.createPoker(req.user!);
      }
      return reply.status(201).send({ roomId: state.roomId, state });
    },
  );

  type RoomParams = { Params: { roomId: string } };
  const emptyBody = { body: { type: 'object', additionalProperties: false, properties: {} } };

  app.post<RoomParams>('/api/rooms/:roomId/join', { preHandler: requireAuth, schema: emptyBody }, async (req) =>
    ({ state: rooms.join(req.params.roomId, req.user!) }));

  app.post<RoomParams>('/api/rooms/:roomId/leave', { preHandler: requireAuth, schema: emptyBody }, async (req) =>
    ({ result: rooms.leave(req.params.roomId, req.user!) }));

  app.get<RoomParams & { Querystring: { sinceVersion?: number; waitMs?: number } }>(
    '/api/rooms/:roomId/state', { preHandler: requireAuth, schema: pollSchema },
    async (req) => rooms.waitState(req.params.roomId, req.user!, req.query.sinceVersion, req.query.waitMs ?? 0),
  );

  app.post<RoomParams & { Body: { from: string; to: string } }>('/api/rooms/:roomId/xiangqi/move', {
    preHandler: requireAuth,
    schema: {
      body: {
        type: 'object', required: ['from', 'to'], additionalProperties: false,
        properties: { from: { type: 'string', pattern: POS }, to: { type: 'string', pattern: POS } },
      },
    },
  }, async (req) => rooms.xiangqiMove(req.params.roomId, req.user!, req.body.from, req.body.to));

  app.post<RoomParams>('/api/rooms/:roomId/xiangqi/resign', { preHandler: requireAuth, schema: emptyBody }, async (req) =>
    rooms.xiangqiResign(req.params.roomId, req.user!));

  app.post<RoomParams>('/api/rooms/:roomId/xiangqi/draw-offer', { preHandler: requireAuth, schema: emptyBody }, async (req) =>
    rooms.xiangqiOfferDraw(req.params.roomId, req.user!));

  app.post<RoomParams & { Body: { accept: boolean } }>('/api/rooms/:roomId/xiangqi/draw-response', {
    preHandler: requireAuth,
    schema: { body: { type: 'object', required: ['accept'], additionalProperties: false, properties: { accept: { type: 'boolean' } } } },
  }, async (req) => rooms.xiangqiRespondDraw(req.params.roomId, req.user!, req.body.accept));

  app.post<RoomParams & { Body: { dealControl?: { decks: string[][] } } }>('/api/rooms/:roomId/poker/start', {
    preHandler: requireAuth,
    schema: {
      body: {
        type: 'object', additionalProperties: false,
        properties: {
          dealControl: {
            type: 'object', required: ['decks'], additionalProperties: false,
            properties: {
              decks: {
                type: 'array', minItems: 1, maxItems: 50,
                items: { type: 'array', minItems: 52, maxItems: 52, uniqueItems: true, items: { type: 'string', pattern: CARD } },
              },
            },
          },
        },
      },
    },
  }, async (req) => {
    if (req.body.dealControl && !dealAllowed(req)) throw new AppError(403, 'DEAL_CONTROL_FORBIDDEN', '发牌控制未开启');
    const room = rooms.getRoom(req.params.roomId, req.user!);
    if (!room.poker) throw new AppError(409, 'GAME_NOT_ACTIVE', '不是德州扑克房间');
    await room.poker.start(req.user!.id, req.body.dealControl?.decks);
    return rooms.view(room, req.user!.id);
  });

  app.post<RoomParams & { Body: { type: 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'allin'; amount?: number } }>('/api/rooms/:roomId/poker/action', {
    preHandler: requireAuth,
    schema: {
      body: {
        type: 'object', required: ['type'], additionalProperties: false,
        properties: {
          type: { enum: ['fold', 'check', 'call', 'bet', 'raise', 'allin'] },
          amount: { type: 'integer', minimum: 0 },
        },
      },
    },
  }, async (req) => {
    const room = rooms.getRoom(req.params.roomId, req.user!);
    if (!room.poker) throw new AppError(409, 'GAME_NOT_ACTIVE', '不是德州扑克房间');
    if ((req.body.type === 'bet' || req.body.type === 'raise') && req.body.amount === undefined) {
      throw new AppError(400, 'VALIDATION_ERROR', '请输入金额', 'amount');
    }
    room.poker.act(req.user!.id, req.body.type, req.body.amount);
    // 这一步结束了本手时，等筹码结算写库完成再返回结果（FR-P10）
    await room.poker.settled();
    return rooms.view(room, req.user!.id);
  });

  app.post<RoomParams>('/api/rooms/:roomId/poker/bots', { preHandler: requireAuth, schema: emptyBody }, async (req) => {
    const room = rooms.getRoom(req.params.roomId, req.user!);
    if (!room.poker) throw new AppError(409, 'GAME_NOT_ACTIVE', '不是德州扑克房间');
    room.poker.addBot(req.user!.id, rooms.freeSeat(room));
    return rooms.view(room, req.user!.id);
  });

  app.delete<{ Params: { roomId: string; seat: string } }>('/api/rooms/:roomId/poker/bots/:seat', { preHandler: requireAuth }, async (req) => {
    const room = rooms.getRoom(req.params.roomId, req.user!);
    if (!room.poker) throw new AppError(409, 'GAME_NOT_ACTIVE', '不是德州扑克房间');
    const seat = Number(req.params.seat);
    if (!Number.isInteger(seat)) throw new AppError(400, 'VALIDATION_ERROR', '座位不合法', 'seat');
    room.poker.removeBot(req.user!.id, seat);
    return rooms.view(room, req.user!.id);
  });

  app.all('/api/*', async () => {
    throw new AppError(404, 'NOT_FOUND', '接口不存在');
  });

  // 静态网页（构建后的 SPA）
  const webDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
  if (existsSync(join(webDir, 'index.html'))) {
    await app.register(fastifyStatic, { root: webDir, wildcard: false });
    app.setNotFoundHandler((req, reply: FastifyReply) => {
      if (req.url.startsWith('/api/')) {
        return reply.status(404).send({ error: { code: 'NOT_FOUND', message: '接口不存在' } });
      }
      return reply.type('text/html').sendFile('index.html');
    });
  }

  return { app, rooms };
}
