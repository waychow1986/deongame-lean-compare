/* eslint-disable @typescript-eslint/no-explicit-any -- 测试：接口响应按 JSON 动态读取 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, registerAndLogin, startServer, TestServer, uname, waitState } from './helpers.js';

/**
 * 缺陷复现（G3 TS-44 检查点 11）：连续多手牌，每手在接口中出现本手结果后立即读取 /api/me，
 * 余额变化必须等于 lastHand.net（FR-P10；设计“可测性约定”：结算完成后才出现在 lastHand.net 中）。
 */
let s: TestServer;
beforeAll(async () => {
  s = await startServer('pks', { pokerNextHandDelayMs: 600000, botDelayMs: 0 });
});
afterAll(async () => {
  await s?.close();
});

const chips = async (c: Client): Promise<number> => (await c.get('/api/me')).body.user.chips;

describe('德扑每手结果出现时余额已计入（FR-P10）', () => {
  it('连续 10 手，结果一出现就读余额，余额变化等于净输赢', async () => {
    const a = await registerAndLogin(s.url, uname('q'));
    const b = await registerAndLogin(s.url, uname('q'));
    const roomId = (await a.post('/api/rooms', { game: 'poker' })).body.roomId as string;
    expect((await b.post(`/api/rooms/${roomId}/join`, {})).status).toBe(200);
    const bySeat: Record<number, Client> = { 0: a, 1: b };
    let before = { 0: await chips(a), 1: await chips(b) } as Record<number, number>;
    const mismatches: unknown[] = [];

    for (let hand = 1; hand <= 10; hand++) {
      const start = await a.post(`/api/rooms/${roomId}/poker/start`, {});
      expect(start.status).toBe(200);
      let view = start.body;
      let lastHand: any = null;
      for (let guard = 0; guard < 20 && !lastHand; guard++) {
        const p = view.poker;
        if (p.handStatus !== 'in-hand') {
          view = await waitState(a, roomId, (x) => x.poker.lastHand?.handNumber === p.handNumber || x.poker.handStatus !== 'in-hand');
          lastHand = view.poker.lastHand;
          break;
        }
        const c = bySeat[p.toActSeat];
        const mine = (await c.get(`/api/rooms/${roomId}/state`)).body.poker.myActions;
        const r = await c.post(`/api/rooms/${roomId}/poker/action`, { type: mine.canCheck ? 'check' : 'call' });
        expect(r.status).toBe(200);
        view = r.body;
        if (view.poker.lastHand?.handNumber === hand) lastHand = view.poker.lastHand;
      }
      expect(lastHand?.handNumber).toBe(hand);
      // 结果一出现，立即读取余额
      const after = { 0: await chips(a), 1: await chips(b) } as Record<number, number>;
      for (const n of lastHand.net) {
        if (after[n.seat] - before[n.seat] !== n.net || n.balance !== after[n.seat]) {
          mismatches.push({ hand, seat: n.seat, before: before[n.seat], after: after[n.seat], net: n.net, balance: n.balance });
        }
      }
      before = after;
      // 下一手开始前确保本手结算已结束
      await waitState(a, roomId, (x) => x.poker.handStatus === 'result' && x.poker.lastHand?.net[0]?.balance !== null);
    }
    expect(mismatches).toEqual([]);
  });
});
