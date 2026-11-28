import { afterEach, describe, expect, it } from 'vitest';
import { RoomManager, Settlement } from '../../server/rooms.js';

/**
 * 缺陷复现（G3 TS-44 检查点 11）：一手牌的结果（lastHand）在筹码结算事务提交之前就经接口发出，
 * 客户端看到结果后立即读取余额，读到的是结算前的旧值。设计“可测性约定”：结算完成后才出现在 lastHand.net 中。
 */
const user = (id: number) => ({ id, username: `u${id}` });

let rm: RoomManager | undefined;
afterEach(() => {
  rm?.createPoker(user(999));
  rm = undefined;
});

function deferredSettlement() {
  const pending: (() => void)[] = [];
  let committed = 0;
  const settlement: Settlement = {
    settleScores: async () => new Map(),
    settleChips: (changes) => new Promise((resolve) => {
      pending.push(() => {
        committed++;
        resolve(new Map(changes.map((c) => [c.userId, 1000 + c.net])));
      });
    }),
    balances: async (ids) => new Map(ids.map((i) => [i, 1000])),
  };
  return { settlement, pending, committed: () => committed };
}

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

describe('德扑结果在结算完成后才对外发布（FR-P10）', () => {
  it('结算事务未提交时，房间状态接口不返回本手结果；提交后返回带余额的结果', async () => {
    const d = deferredSettlement();
    rm = new RoomManager(d.settlement, { botDelayMs: 0, pokerNextHandDelayMs: 600000 });
    const [a, b] = [user(1), user(2)];
    const roomId = rm.createPoker(a).roomId;
    rm.join(roomId, b);
    await tick();
    const game = rm.getRoom(roomId, a).poker!;
    await game.start(a.id);
    // 两人：座位 0（a）为庄家兼小盲，先行动；之后弃牌结束本手
    game.act(a.id, 'fold');

    let seen: Awaited<ReturnType<RoomManager['waitState']>> | null = null;
    const p = rm.waitState(roomId, a, undefined, 0).then((v) => { seen = v; });
    await tick();
    // 结算未提交：不得已经把本手结果发给客户端
    expect(d.committed()).toBe(0);
    expect(seen).toBeNull();

    d.pending.shift()!();
    await p;
    const lh = seen!.poker!.lastHand!;
    expect(lh.handNumber).toBe(1);
    expect(lh.net.map((n) => [n.net, n.balance])).toEqual([[-10, 990], [10, 1010]]);
  });

  it('结算失败重试用尽后仍返回结果（余额为 null），不会一直挂起', async () => {
    let calls = 0;
    const settlement: Settlement = {
      settleScores: async () => new Map(),
      settleChips: async () => { calls++; throw new Error('db down'); },
      balances: async (ids) => new Map(ids.map((i) => [i, 1000])),
    };
    rm = new RoomManager(settlement, { botDelayMs: 0, pokerNextHandDelayMs: 600000 });
    const [a, b] = [user(1), user(2)];
    const roomId = rm.createPoker(a).roomId;
    rm.join(roomId, b);
    await tick();
    const game = rm.getRoom(roomId, a).poker!;
    await game.start(a.id);
    game.act(a.id, 'fold');
    const v = await rm.waitState(roomId, a, undefined, 0);
    expect(calls).toBe(4);
    expect(v.poker!.lastHand!.net.map((n) => n.balance)).toEqual([null, null]);
  }, 10000);
});
