import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fullDeck } from '../../shared/poker.js';
import { Client, DEAL_KEY, registerAndLogin, startServer, TestServer, uname, waitState } from './helpers.js';

let s: TestServer;
beforeAll(async () => {
  s = await startServer('pk', { pokerNextHandDelayMs: 600000, botDelayMs: 0 });
});
afterAll(async () => {
  await s?.close();
});

const H = { 'x-deal-control-key': DEAL_KEY };

/** 指定牌堆前若干张，其余按顺序补齐 */
function deck(first: string): string[] {
  const head = first.split(' ');
  return [...head, ...fullDeck().filter((c) => !head.includes(c))];
}

async function table(n = 2) {
  const clients: Client[] = [];
  for (let i = 0; i < n; i++) clients.push(await registerAndLogin(s.url, uname('p')));
  const r = await clients[0].post('/api/rooms', { game: 'poker' });
  const roomId = r.body.roomId as string;
  for (const c of clients.slice(1)) expect((await c.post(`/api/rooms/${roomId}/join`, {})).status).toBe(200);
  return { clients, roomId };
}

const act = (c: Client, roomId: string, type: string, amount?: number) =>
  c.post(`/api/rooms/${roomId}/poker/action`, amount === undefined ? { type } : { type, amount });

async function chips(c: Client): Promise<number> {
  return (await c.get('/api/me')).body.user.chips;
}

async function leaveAll(clients: Client[], roomId: string) {
  for (const c of clients) await c.post(`/api/rooms/${roomId}/leave`, {});
}

describe('德州扑克一手牌（AC-11）', () => {
  it('盲注、私有手牌、四轮下注到摊牌，赢家得池', async () => {
    const { clients: [a, b], roomId } = await table();
    // 两人：座位 0 为庄家兼小盲；发牌从座位 1 起
    const start = await a.post(`/api/rooms/${roomId}/poker/start`, { dealControl: { decks: [deck('As 2c Ah 7d Kd 9s 5h 3c Jd')] } }, H);
    expect(start.status).toBe(200);
    const p = start.body.poker;
    expect(p).toMatchObject({ handStatus: 'in-hand', street: 'preflop', dealerSeat: 0, smallBlindSeat: 0, bigBlindSeat: 1, toActSeat: 0 });
    expect(p.seats[0]).toMatchObject({ holeCards: ['2c', '7d'], betThisStreet: 10, stack: 990, lastAction: 'sb' });
    expect(p.seats[1]).toMatchObject({ holeCards: null, betThisStreet: 20, lastAction: 'bb' });
    expect(p.myActions).toMatchObject({ canCall: true, callAmount: 10, canCheck: false, canRaise: true, minTo: 40, maxTo: 1000 });
    // AC-15：对方与未发公共牌不在数据中
    const bv = (await b.get(`/api/rooms/${roomId}/state`)).body;
    const raw = JSON.stringify(bv);
    for (const c of ['2c', '7d', 'Kd', '9s', '5h', '3c', 'Jd']) expect(raw).not.toContain(`"${c}"`);
    expect(bv.poker.seats[1].holeCards).toEqual(['As', 'Ah']);

    expect((await act(a, roomId, 'check')).body.error.code).toBe('ILLEGAL_ACTION');
    expect((await act(b, roomId, 'check')).body.error.code).toBe('NOT_YOUR_TURN');
    expect((await act(a, roomId, 'raise', 30)).body.error.code).toBe('INVALID_AMOUNT');
    await act(a, roomId, 'call');
    let st = (await act(b, roomId, 'check')).body.poker;
    expect(st).toMatchObject({ street: 'flop', board: ['Kd', '9s', '5h'], toActSeat: 1 });
    expect(JSON.stringify(st)).not.toContain('"3c"');
    await act(b, roomId, 'check');
    await act(a, roomId, 'check');
    st = (await act(b, roomId, 'bet', 40)).body.poker;
    expect(st.street).toBe('turn');
    await act(a, roomId, 'call');
    st = (await b.get(`/api/rooms/${roomId}/state`)).body.poker;
    expect(st).toMatchObject({ street: 'river', board: ['Kd', '9s', '5h', '3c', 'Jd'] });
    await act(b, roomId, 'check');
    await act(a, roomId, 'check');
    const fin = await waitState(a, roomId, (x) => x.poker.handStatus === 'result' && x.poker.lastHand?.net[0]?.balance !== null);
    const lh = fin.poker.lastHand;
    expect(lh.showdown.map((x: { seat: number; handRank: string }) => [x.seat, x.handRank])).toEqual([[0, 'high-card'], [1, 'pair']]);
    expect(lh.potResults).toEqual([{ amount: 120, winners: [{ seat: 1, username: expect.any(String), amount: 120 }] }]);
    expect(lh.net.map((x: { net: number }) => x.net)).toEqual([-60, 60]);
    expect(await chips(a)).toBe(940);
    expect(await chips(b)).toBe(1060);
    await leaveAll([a, b], roomId);
  });

  it('牌力相同平分底池；只剩一人直接赢', async () => {
    const { clients: [a, b], roomId } = await table();
    await a.post(`/api/rooms/${roomId}/poker/start`, {
      dealControl: { decks: [deck('2c 3d 4h 5d As Ks Qs Js Ts'), deck('2c 3d 4h 5d As Ks Qs Js Ts')] },
    }, H);
    await act(a, roomId, 'call');
    await act(b, roomId, 'check');
    for (let i = 0; i < 3; i++) {
      await act(b, roomId, 'check');
      await act(a, roomId, 'check');
    }
    let fin = await waitState(a, roomId, (x) => x.poker.handStatus === 'result');
    expect(fin.poker.lastHand.potResults[0].winners.map((w: { amount: number }) => w.amount)).toEqual([20, 20]);
    expect(fin.poker.lastHand.net.map((x: { net: number }) => x.net)).toEqual([0, 0]);
    await waitState(a, roomId, (x) => x.poker.lastHand.net[0].balance !== null);
    // 第二手：庄家轮到座位 1；座位 1 小盲先行动并弃牌
    const st = (await a.post(`/api/rooms/${roomId}/poker/start`, {}, H)).body.poker;
    expect(st).toMatchObject({ handNumber: 2, dealerSeat: 1, toActSeat: 1 });
    await act(b, roomId, 'fold');
    fin = await waitState(a, roomId, (x) => x.poker.handStatus === 'result' && x.poker.lastHand.handNumber === 2);
    expect(fin.poker.lastHand.showdown).toEqual([]);
    expect(fin.poker.lastHand.net.map((x: { net: number }) => x.net)).toEqual([10, -10]);
    await leaveAll([a, b], roomId);
  });
});

describe('全下、边池与负余额（AC-12、AC-13、AC-16）', () => {
  it('全下输光后余额为 0，再输为负，仍可上桌；换房间与重登保持', async () => {
    const { clients: [a, b], roomId } = await table();
    const hand = deck('As 2c Ah 7d Kd 9s 5h 3c Jd');
    await a.post(`/api/rooms/${roomId}/poker/start`, { dealControl: { decks: [hand, deck('2c As 7d Ah Kd 9s 5h 3c Jd')] } }, H);
    const allin = await act(a, roomId, 'allin');
    expect(allin.body.poker.seats[0]).toMatchObject({ allIn: true, stack: 0, totalCommitted: 1000 });
    await act(b, roomId, 'call');
    let fin = await waitState(a, roomId, (x) => x.poker.handStatus === 'result' && x.poker.lastHand.net[0].balance !== null);
    expect(fin.poker.lastHand.board).toHaveLength(5);
    expect(fin.poker.lastHand.net.map((x: { net: number; balance: number }) => [x.net, x.balance])).toEqual([[-1000, 0], [1000, 2000]]);
    // 第二手：庄家为座位 1，发牌从座位 0 起：座位 0 得 2c 7d
    await a.post(`/api/rooms/${roomId}/poker/start`, {}, H);
    await act(b, roomId, 'allin');
    await act(a, roomId, 'call');
    fin = await waitState(a, roomId, (x) => x.poker.handStatus === 'result' && x.poker.lastHand.handNumber === 2 && x.poker.lastHand.net[0].balance !== null);
    expect(await chips(a)).toBe(-1000);
    expect(fin.poker.seats[0].balance).toBe(-1000);
    // 负余额仍能开始下一手，上桌 1000
    const third = (await a.post(`/api/rooms/${roomId}/poker/start`, {}, H)).body.poker;
    expect(third.handStatus).toBe('in-hand');
    expect(third.seats[0].stack + third.seats[0].betThisStreet).toBe(1000);
    // 离开（一手中 = 弃牌）
    const left = await a.post(`/api/rooms/${roomId}/leave`, {});
    expect(left.body.result).toEqual({ forfeited: false, folded: true });
    await waitState(b, roomId, (x) => x.poker.handStatus !== 'in-hand' && x.poker.lastHand.handNumber === 3 && x.poker.lastHand.net[0]?.balance !== null);
    const after = await chips(a);
    expect(after).toBeLessThan(-1000);
    // 重新登录后保持；加入新房间可参与
    const name = (await a.get('/api/me')).body.user.username;
    const a2 = new Client(s.url);
    await a2.post('/api/auth/login', { username: name, password: 'pw-123' });
    expect(await chips(a2)).toBe(after);
    const c = await registerAndLogin(s.url, uname('n'));
    const r2 = await c.post('/api/rooms', { game: 'poker' });
    const joined = await a2.post(`/api/rooms/${r2.body.roomId}/join`, {});
    expect(joined.status).toBe(200);
    await waitState(a2, r2.body.roomId, (x) => x.poker.seats.some((s2: { balance: number | null }) => s2.balance === after));
    await leaveAll([b], roomId);
    await leaveAll([a2, c], r2.body.roomId);
  });

  it('三人：短全下只能赢主池（边池）', async () => {
    const { clients: [a, b, c], roomId } = await table(3);
    // 庄家座位 0，小盲 1，大盲 2；发牌从座位 1 起：座位1 Ks Kh，座位2 Qs Qh，座位0 As Ah
    await a.post(`/api/rooms/${roomId}/poker/start`, {
      dealControl: { decks: [deck('Ks Qs As Kh Qh Ah 2c 7d 9h 3s 4d')] },
    }, H);
    // 让座位 0 只投入 300 无法在固定上桌下自然出现；用服务内状态模拟短筹码（G2 I17：规则由单元测试“边池分配”覆盖）
    const room = s.rooms.getRoom(roomId, { id: (await a.get('/api/me')).body.user.id, username: '' });
    const hand = (room.poker as unknown as { hand: { players: { seat: number; stack: number }[] } }).hand;
    hand.players.find((p) => p.seat === 0)!.stack = 300;
    await act(a, roomId, 'allin');
    await act(b, roomId, 'allin');
    await act(c, roomId, 'call');
    const fin = await waitState(a, roomId, (x) => x.poker.handStatus === 'result');
    expect(fin.poker.lastHand.potResults).toEqual([
      { amount: 900, winners: [expect.objectContaining({ seat: 0, amount: 900 })] },
      { amount: 1400, winners: [expect.objectContaining({ seat: 1, amount: 1400 })] },
    ]);
    expect(fin.poker.lastHand.net.reduce((sum: number, x: { net: number }) => sum + x.net, 0)).toBe(0);
    await leaveAll([a, b, c], roomId);
  });
});

describe('电脑玩家与中途加入（AC-18）', () => {
  it('一名真人加一名电脑可开局，电脑合法行动直到结束；一手中不能增删电脑', async () => {
    const a = await registerAndLogin(s.url, uname('x'));
    const r = await a.post('/api/rooms', { game: 'poker' });
    const roomId = r.body.roomId;
    expect((await a.post(`/api/rooms/${roomId}/poker/start`, {})).body.error.code).toBe('NOT_ENOUGH_PLAYERS');
    const added = await a.post(`/api/rooms/${roomId}/poker/bots`, {});
    expect(added.body.players).toEqual([expect.objectContaining({ seat: 0 }), { seat: 1, username: '电脑1', isBot: true }]);
    expect((await a.get('/api/lobby')).body.rooms.find((x: { roomId: string }) => x.roomId === roomId).playerCount).toBe(2);
    await a.post(`/api/rooms/${roomId}/poker/start`, {});
    expect((await a.post(`/api/rooms/${roomId}/poker/bots`, {})).body.error.code).toBe('HAND_IN_PROGRESS');
    // 中途加入的玩家等待下一手
    const j = await registerAndLogin(s.url, uname('y'));
    const jv = (await j.post(`/api/rooms/${roomId}/join`, {})).body.state.poker;
    expect(jv.seats.find((x: { seat: number }) => x.seat === 2)).toMatchObject({ inHand: false });
    for (let i = 0; i < 20; i++) {
      const st = await waitState(a, roomId, (x) => x.poker.handStatus === 'result' || x.poker.myActions !== null);
      if (st.poker.handStatus === 'result') break;
      await act(a, roomId, st.poker.myActions.canCheck ? 'check' : 'call');
    }
    const fin = await waitState(a, roomId, (x) => x.poker.handStatus === 'result' && x.poker.lastHand.net[0].balance !== null);
    expect(fin.poker.lastHand.net).toHaveLength(2);
    expect(fin.poker.lastHand.net[1]).toMatchObject({ isBot: true, balance: null });
    expect((await j.post(`/api/rooms/${roomId}/poker/start`, {})).body.error.code).toBe('NOT_HOST');
    const removed = await a.req('DELETE', `/api/rooms/${roomId}/poker/bots/1`, {});
    expect(removed.status).toBe(200);
    const next = (await a.post(`/api/rooms/${roomId}/poker/start`, {})).body.poker;
    expect(next.seats.map((x: { seat: number; inHand: boolean }) => [x.seat, x.inHand])).toEqual([[0, true], [2, true]]);
    await leaveAll([a, j], roomId);
  });

  it('结算后自动开始下一手', async () => {
    const t = await startServer('pkauto', { pokerNextHandDelayMs: 50, botDelayMs: 0 });
    try {
      const a = await registerAndLogin(t.url, uname('g'));
      const r = await a.post('/api/rooms', { game: 'poker' });
      await a.post(`/api/rooms/${r.body.roomId}/poker/bots`, {});
      await a.post(`/api/rooms/${r.body.roomId}/poker/start`, {});
      await act(a, r.body.roomId, 'fold');
      await waitState(a, r.body.roomId, (x) => x.poker.handNumber === 2 && x.poker.handStatus === 'in-hand');
      await a.post(`/api/rooms/${r.body.roomId}/leave`, {});
    } finally {
      await t.close();
    }
  });
});

describe('离开房间的结算（FR-R02、H-15）', () => {
  async function chipsEventually(c: Client, expected: number) {
    const end = Date.now() + 10000;
    let v = await chips(c);
    while (v !== expected && Date.now() < end) {
      await new Promise((r) => setTimeout(r, 100));
      v = await chips(c);
    }
    return v;
  }

  it('一名真人加两名电脑：投入后离开，余额减少投入额', async () => {
    const a = await registerAndLogin(s.url, uname('lv'));
    const roomId = (await a.post('/api/rooms', { game: 'poker' })).body.roomId;
    await a.post(`/api/rooms/${roomId}/poker/bots`, {});
    await a.post(`/api/rooms/${roomId}/poker/bots`, {});
    const st = (await a.post(`/api/rooms/${roomId}/poker/start`, {})).body.poker;
    // 三人：座位 0 庄家，翻牌前先行动
    expect(st.toActSeat).toBe(0);
    expect((await act(a, roomId, 'raise', 100)).status).toBe(200);
    const left = await a.post(`/api/rooms/${roomId}/leave`, {});
    expect(left.body.result.folded).toBe(true);
    expect(await chipsEventually(a, 900)).toBe(900);
  });

  it('小盲与大盲都离开后，剩下未投入的玩家赢得全部底池', async () => {
    const { clients: [a, b, c], roomId } = await table(3);
    const st = (await a.post(`/api/rooms/${roomId}/poker/start`, {})).body.poker;
    expect(st).toMatchObject({ dealerSeat: 0, smallBlindSeat: 1, bigBlindSeat: 2, toActSeat: 0 });
    await b.post(`/api/rooms/${roomId}/leave`, {});
    await c.post(`/api/rooms/${roomId}/leave`, {});
    // 结算后只剩一人，房间回到等待状态，上一手结果仍可见
    const fin = await waitState(a, roomId, (x) => x.poker.lastHand?.handNumber === 1 && x.poker.lastHand.net[0].balance !== null);
    expect(fin.poker.lastHand.potResults).toEqual([{ amount: 30, winners: [{ seat: 0, username: expect.any(String), amount: 30 }] }]);
    expect(fin.poker.lastHand.net.reduce((sum: number, x: { net: number }) => sum + x.net, 0)).toBe(0);
    expect(await chips(a)).toBe(1030);
    expect(await chips(b)).toBe(990);
    expect(await chips(c)).toBe(980);
    await leaveAll([a], roomId);
  });
});
