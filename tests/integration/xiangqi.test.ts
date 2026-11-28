import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HIDDEN_POSITIONS, HiddenLayout, POSITION_TYPES, PieceType, Side } from '../../shared/xiangqi.js';
import { Client, DEAL_KEY, registerAndLogin, startServer, TestServer, uname, waitState } from './helpers.js';

let s: TestServer;
beforeAll(async () => {
  s = await startServer('xq');
});
afterAll(async () => {
  await s?.close();
});

const standard = (side: Side): HiddenLayout => ({ ...POSITION_TYPES[side] });
const dealHeaders = { 'x-deal-control-key': DEAL_KEY };

async function pvpRoom(deal?: { red: HiddenLayout; black: HiddenLayout }) {
  const a = await registerAndLogin(s.url, uname('r'));
  const b = await registerAndLogin(s.url, uname('b'));
  const created = await a.post('/api/rooms', { game: 'xiangqi', mode: 'pvp', ...(deal ? { dealControl: deal } : {}) }, deal ? dealHeaders : {});
  expect(created.status).toBe(201);
  const roomId = created.body.roomId as string;
  const joined = await b.post(`/api/rooms/${roomId}/join`, {});
  expect(joined.status).toBe(200);
  return { a, b, roomId };
}

async function score(c: Client): Promise<number> {
  return (await c.get('/api/me')).body.user.score;
}

describe('大厅与房间（AC-3）', () => {
  it('创建的房间在另一会话大厅可见并可加入，满员后不可加入', async () => {
    const a = await registerAndLogin(s.url, uname('h'));
    const b = await registerAndLogin(s.url, uname('j'));
    const c = await registerAndLogin(s.url, uname('k'));
    const created = await a.post('/api/rooms', { game: 'xiangqi', mode: 'pvp' });
    const roomId = created.body.roomId;
    expect(created.body.state.xiangqi.status).toBe('waiting');
    const lobby = await b.get('/api/lobby');
    const item = lobby.body.rooms.find((r: { roomId: string }) => r.roomId === roomId);
    expect(item).toMatchObject({ game: 'xiangqi', playerCount: 1, capacity: 2, hostUsername: created.body.state.hostUsername });
    expect((await b.post(`/api/rooms/${roomId}/join`, {})).body.state.xiangqi.status).toBe('playing');
    expect((await b.get('/api/lobby')).body.rooms.some((r: { roomId: string }) => r.roomId === roomId)).toBe(false);
    const full = await c.post(`/api/rooms/${roomId}/join`, {});
    expect(full.status).toBe(409);
    expect(full.body.error.code).toBe('ROOM_FULL');
    const poker = await c.post('/api/rooms', { game: 'poker' });
    expect((await a.get('/api/lobby')).body.rooms.find((r: { roomId: string }) => r.roomId === poker.body.roomId))
      .toMatchObject({ game: 'poker', playerCount: 1, capacity: 9 });
    await c.post(`/api/rooms/${poker.body.roomId}/leave`, {});
  });

  it('大厅长轮询在变化时立即返回', async () => {
    const a = await registerAndLogin(s.url, uname('l'));
    const v = (await a.get('/api/lobby')).body.version;
    const p = a.get(`/api/lobby?sinceVersion=${v}&waitMs=10000`);
    const b = await registerAndLogin(s.url, uname('m'));
    const t = Date.now();
    const r = await b.post('/api/rooms', { game: 'poker' });
    const res = await p;
    expect(Date.now() - t).toBeLessThan(5000);
    expect(res.body.version).toBeGreaterThan(v);
    await b.post(`/api/rooms/${r.body.roomId}/leave`, {});
  });

  it('同一时间只能在一个房间；唯一玩家离开后房间关闭', async () => {
    const a = await registerAndLogin(s.url, uname('o'));
    const r = await a.post('/api/rooms', { game: 'poker' });
    const again = await a.post('/api/rooms', { game: 'xiangqi', mode: 'pvp' });
    expect(again.status).toBe(409);
    expect(again.body.error).toMatchObject({ code: 'ALREADY_IN_ROOM', details: { roomId: r.body.roomId } });
    expect((await a.post(`/api/rooms/${r.body.roomId}/leave`, {})).status).toBe(200);
    const b = await registerAndLogin(s.url, uname('q'));
    expect((await b.post(`/api/rooms/${r.body.roomId}/join`, {})).status).toBe(404);
  });
});

describe('象棋盲棋对局', () => {
  it('开局将帅明示，暗子不带身份（AC-4、AC-15）', async () => {
    const { a, b, roomId } = await pvpRoom();
    for (const c of [a, b]) {
      const st = (await c.get(`/api/rooms/${roomId}/state`)).body;
      const pieces = st.xiangqi.pieces;
      expect(pieces).toHaveLength(32);
      expect(pieces.filter((p: { revealed: boolean }) => p.revealed).map((p: { pos: string }) => p.pos).sort()).toEqual(['e0', 'e9']);
      for (const p of pieces.filter((x: { revealed: boolean }) => !x.revealed)) {
        expect(p.type).toBeUndefined();
        expect(p.positionType).toBe(POSITION_TYPES[p.side as Side][p.pos]);
      }
    }
    await a.post(`/api/rooms/${roomId}/leave`, {});
    await b.post(`/api/rooms/${roomId}/leave`, {});
  });

  it('连续 5 局暗子分布不全相同（通过结果比对，不泄露）', async () => {
    // 通过公开接口无法看到暗子身份，此处用服务内状态比对随机性
    const layouts: string[] = [];
    for (let i = 0; i < 5; i++) {
      const a = await registerAndLogin(s.url, uname('z'));
      const r = await a.post('/api/rooms', { game: 'xiangqi', mode: 'pvp' });
      const room = s.rooms.getRoom(r.body.roomId, { id: (await a.get('/api/me')).body.user.id, username: '' });
      layouts.push(HIDDEN_POSITIONS.red.map((p) => room.xiangqi!.board.get(p)!.trueType).join(','));
      await a.post(`/api/rooms/${r.body.roomId}/leave`, {});
    }
    expect(new Set(layouts).size).toBeGreaterThan(1);
  });

  it('暗子按位置走，不合法被拒棋盘不变；走后翻开并同步给对方（AC-5、AC-6、AC-8）', async () => {
    const red = standard('red');
    red.b0 = 'rook';
    red.a0 = 'horse';
    const { a, b, roomId } = await pvpRoom({ red, black: standard('black') });
    const before = (await a.get(`/api/rooms/${roomId}/state`)).body;
    const bad = await a.post(`/api/rooms/${roomId}/xiangqi/move`, { from: 'b0', to: 'b1' });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('ILLEGAL_MOVE');
    expect((await a.get(`/api/rooms/${roomId}/state`)).body.xiangqi.pieces).toEqual(before.xiangqi.pieces);
    expect((await b.post(`/api/rooms/${roomId}/xiangqi/move`, { from: 'b9', to: 'c7' })).body.error.code).toBe('NOT_YOUR_TURN');
    const ok = await a.post(`/api/rooms/${roomId}/xiangqi/move`, { from: 'b0', to: 'c2' });
    expect(ok.status).toBe(200);
    const seen = await waitState(b, roomId, (st) => st.xiangqi.moveCount === 1);
    expect(seen.xiangqi.pieces.find((p: { pos: string }) => p.pos === 'c2')).toMatchObject({ revealed: true, type: 'rook' });
    expect(seen.xiangqi.lastMove).toMatchObject({ from: 'b0', to: 'c2', revealedType: 'rook' });
    expect(seen.xiangqi.turn).toBe('black');
    await b.post(`/api/rooms/${roomId}/xiangqi/move`, { from: 'a6', to: 'a5' });
    // 翻开后按车走（横走）
    expect((await a.post(`/api/rooms/${roomId}/xiangqi/move`, { from: 'c2', to: 'd2' })).status).toBe(200);
    await a.post(`/api/rooms/${roomId}/leave`, {});
    await b.post(`/api/rooms/${roomId}/leave`, {});
  });

  it('翻开的士可过河（AC-7）', async () => {
    const red = standard('red');
    // 车位 a0 放士：a0 车走到 a2... 需要多步。用炮位 b2 放仕：炮走 b2→b9? 走到对方半场后翻开为仕
    red.b2 = 'advisor';
    red.d0 = 'cannon';
    const { a, b, roomId } = await pvpRoom({ red, black: standard('black') });
    // b2 炮位暗子隔 b7 吃 b9（黑马位）
    expect((await a.post(`/api/rooms/${roomId}/xiangqi/move`, { from: 'b2', to: 'b9' })).status).toBe(200);
    await b.post(`/api/rooms/${roomId}/xiangqi/move`, { from: 'i6', to: 'i5' });
    const st = (await a.get(`/api/rooms/${roomId}/state`)).body;
    expect(st.xiangqi.pieces.find((p: { pos: string }) => p.pos === 'b9')).toMatchObject({ type: 'advisor', revealed: true });
    expect(st.xiangqi.captured[0]).toMatchObject({ side: 'black', type: 'horse', wasHidden: true });
    const moves = st.xiangqi.legalMoves.filter((m: { from: string }) => m.from === 'b9').map((m: { to: string }) => m.to).sort();
    expect(moves).toEqual(['a8', 'c8']);
    expect((await a.post(`/api/rooms/${roomId}/xiangqi/move`, { from: 'b9', to: 'c8' })).status).toBe(200);
    await a.post(`/api/rooms/${roomId}/leave`, {});
    await b.post(`/api/rooms/${roomId}/leave`, {});
  });

  it('认输结束，积分 +10/-10（AC-8、AC-10）', async () => {
    const { a, b, roomId } = await pvpRoom();
    const r = await b.post(`/api/rooms/${roomId}/xiangqi/resign`, {});
    expect(r.body.xiangqi).toMatchObject({ status: 'finished', result: { winner: 'red', reason: 'resign' } });
    const fin = await waitState(a, roomId, (st) => !!st.xiangqi.result?.scoreChanges);
    expect(fin.xiangqi.result.scoreChanges).toEqual(expect.arrayContaining([
      expect.objectContaining({ delta: 10, score: 1010 }), expect.objectContaining({ delta: -10, score: 990 }),
    ]));
    expect(await score(a)).toBe(1010);
    expect(await score(b)).toBe(990);
    expect((await a.post(`/api/rooms/${roomId}/xiangqi/move`, { from: 'a3', to: 'a4' })).body.error.code).toBe('GAME_NOT_ACTIVE');
    await a.post(`/api/rooms/${roomId}/leave`, {});
    await b.post(`/api/rooms/${roomId}/leave`, {});
  });

  it('积分最低为 0', async () => {
    const { a, b, roomId } = await pvpRoom();
    const bid = (await b.get('/api/me')).body.user.id;
    s.rooms.getRoom(roomId, { id: bid, username: '' });
    await s.db.query('update users set score = 5 where id = $1', [bid]);
    await b.post(`/api/rooms/${roomId}/xiangqi/resign`, {});
    await waitState(a, roomId, (st) => !!st.xiangqi.result?.scoreChanges);
    expect(await score(b)).toBe(0);
    await a.post(`/api/rooms/${roomId}/leave`, {});
    await b.post(`/api/rooms/${roomId}/leave`, {});
  });

  it('求和：拒绝继续、同意和棋积分不变（AC-14）', async () => {
    const { a, b, roomId } = await pvpRoom();
    const offer = await a.post(`/api/rooms/${roomId}/xiangqi/draw-offer`, {});
    expect(offer.body.xiangqi.drawOffer).toBe('red');
    expect((await a.post(`/api/rooms/${roomId}/xiangqi/move`, { from: 'a3', to: 'a4' })).body.error.code).toBe('DRAW_OFFER_PENDING');
    expect((await a.post(`/api/rooms/${roomId}/xiangqi/draw-response`, { accept: true })).body.error.code).toBe('NO_DRAW_OFFER');
    const dec = await b.post(`/api/rooms/${roomId}/xiangqi/draw-response`, { accept: false });
    expect(dec.body.xiangqi).toMatchObject({ drawOffer: null, turn: 'red', status: 'playing', lastDrawDeclined: true });
    await a.post(`/api/rooms/${roomId}/xiangqi/move`, { from: 'a3', to: 'a4' });
    await b.post(`/api/rooms/${roomId}/xiangqi/draw-offer`, {});
    const acc = await a.post(`/api/rooms/${roomId}/xiangqi/draw-response`, { accept: true });
    expect(acc.body.xiangqi).toMatchObject({ status: 'finished', result: { winner: null, reason: 'draw' } });
    await waitState(a, roomId, (st) => !!st.xiangqi.result?.scoreChanges);
    expect(await score(a)).toBe(1000);
    expect(await score(b)).toBe(1000);
    await a.post(`/api/rooms/${roomId}/leave`, {});
    await b.post(`/api/rooms/${roomId}/leave`, {});
  });

  it('对局中离开判负；断线重登回到对局（AC-17）', async () => {
    const { a, b, roomId } = await pvpRoom();
    const bname = (await b.get('/api/me')).body.user.username;
    // b 断线后在新会话登录
    const b2 = new Client(s.url);
    const login = await b2.post('/api/auth/login', { username: bname, password: 'pw-123' });
    expect(login.body.currentRoomId).toBe(roomId);
    expect((await b2.get(`/api/rooms/${roomId}/state`)).body.xiangqi.status).toBe('playing');
    const left = await a.post(`/api/rooms/${roomId}/leave`, {});
    expect(left.body.result).toEqual({ forfeited: true, folded: false });
    const fin = await waitState(b2, roomId, (st) => !!st.xiangqi.result?.scoreChanges);
    expect(fin.xiangqi.result).toMatchObject({ winner: 'black', reason: 'leave' });
    expect(await score(b2)).toBe(1010);
    expect((await a.get('/api/me')).body.currentRoomId).toBeNull();
    await b2.post(`/api/rooms/${roomId}/leave`, {});
  });

  it('将死结束并结算（AC-8）', async () => {
    // 红方炮位放车：b2 车 → b9 吃马后... 使用局面构造：直接在服务端设置局面后走一步将死
    const { a, b, roomId } = await pvpRoom();
    const aid = (await a.get('/api/me')).body.user.id;
    const room = s.rooms.getRoom(roomId, { id: aid, username: '' });
    const g = room.xiangqi!;
    g.board = new Map([
      ['e0', { side: 'red', trueType: 'king', revealed: true, originPos: 'e0' }],
      ['d9', { side: 'black', trueType: 'king', revealed: true, originPos: 'e9' }],
      ['a8', { side: 'red', trueType: 'rook', revealed: true, originPos: 'a0' }],
      ['b0', { side: 'red', trueType: 'rook', revealed: true, originPos: 'i0' }],
    ] as [string, { side: Side; trueType: PieceType; revealed: boolean; originPos: string }][]);
    const r = await a.post(`/api/rooms/${roomId}/xiangqi/move`, { from: 'b0', to: 'b9' });
    expect(r.body.xiangqi).toMatchObject({ status: 'finished', result: { winner: 'red', reason: 'checkmate' } });
    const fin = await waitState(b, roomId, (st) => !!st.xiangqi.result?.scoreChanges);
    expect(fin.xiangqi.result.winner).toBe('red');
    await a.post(`/api/rooms/${roomId}/leave`, {});
    await b.post(`/api/rooms/${roomId}/leave`, {});
  });

  it('发牌控制需要密钥', async () => {
    const a = await registerAndLogin(s.url, uname('d'));
    const r = await a.post('/api/rooms', { game: 'xiangqi', mode: 'pvp', dealControl: { red: standard('red'), black: standard('black') } });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('DEAL_CONTROL_FORBIDDEN');
    const bad = await a.post('/api/rooms', { game: 'xiangqi', mode: 'pvp', dealControl: { red: { ...standard('red'), a0: 'king' }, black: standard('black') } }, dealHeaders);
    expect(bad.status).toBe(400);
  });
});

describe('和电脑对战（AC-9）', () => {
  it('人机房间立即开局，电脑走合法步，电脑拒绝求和，可下到结束', async () => {
    const a = await registerAndLogin(s.url, uname('v'));
    const r = await a.post('/api/rooms', { game: 'xiangqi', mode: 'pve' });
    const roomId = r.body.roomId;
    expect(r.body.state.xiangqi).toMatchObject({ status: 'playing', mySide: 'red', black: { isBot: true } });
    const offer = await a.post(`/api/rooms/${roomId}/xiangqi/draw-offer`, {});
    expect(offer.body.xiangqi).toMatchObject({ drawOffer: null, lastDrawDeclined: true, status: 'playing' });
    const b = await registerAndLogin(s.url, uname('w'));
    expect((await b.post(`/api/rooms/${roomId}/join`, {})).body.error.code).toBe('ROOM_NOT_JOINABLE');
    let st = r.body.state;
    for (let i = 0; i < 60 && st.xiangqi.status === 'playing'; i++) {
      st = await waitState(a, roomId, (x) => x.xiangqi.status !== 'playing' || x.xiangqi.legalMoves.length > 0);
      if (st.xiangqi.status !== 'playing') break;
      // 优先吃子，加快结束
      const moves = st.xiangqi.legalMoves as { from: string; to: string }[];
      const occupied = new Set(st.xiangqi.pieces.map((p: { pos: string }) => p.pos));
      const m = moves.find((x) => occupied.has(x.to)) ?? moves[0];
      const res = await a.post(`/api/rooms/${roomId}/xiangqi/move`, m);
      expect(res.status).toBe(200);
      st = res.body;
      if (st.xiangqi.status === 'playing') {
        st = await waitState(a, roomId, (x) => x.xiangqi.status !== 'playing' || (x.xiangqi.turn === 'red' && !x.xiangqi.botThinking));
        expect(st.xiangqi.lastMove).not.toBeNull();
      }
    }
    if (st.xiangqi.status === 'playing') await a.post(`/api/rooms/${roomId}/xiangqi/resign`, {});
    const fin = await waitState(a, roomId, (x) => !!x.xiangqi.result?.scoreChanges);
    expect(fin.xiangqi.result.scoreChanges).toHaveLength(1);
    await a.post(`/api/rooms/${roomId}/leave`, {});
  });
});
