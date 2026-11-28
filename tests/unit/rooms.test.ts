import { afterEach, describe, expect, it } from 'vitest';
import { RoomManager, Settlement } from '../../server/rooms.js';

const fakeSettlement: Settlement = {
  settleScores: async () => new Map(),
  settleChips: async () => new Map(),
  balances: async () => new Map(),
};

const user = (id: number) => ({ id, username: `u${id}` });

let rm: RoomManager;
afterEach(() => {
  // 释放挂起的长轮询
  rm?.createPoker(user(999));
});

describe('德扑房主转移（H-07）', () => {
  it('房主离开后，最早加入的真人成为新房主（不是座位号最小的）', () => {
    rm = new RoomManager(fakeSettlement, { botDelayMs: 0, pokerNextHandDelayMs: 0 });
    const [a, b, c, d] = [user(1), user(2), user(3), user(4)];
    const roomId = rm.createPoker(a).roomId;
    rm.join(roomId, b); // 座位 1
    rm.join(roomId, c); // 座位 2
    rm.leave(roomId, b);
    const dv = rm.join(roomId, d); // 分到座位 1
    expect(dv.me.seat).toBe(1);
    rm.leave(roomId, a);
    expect(rm.getRoom(roomId, c).hostUsername).toBe('u3');
    expect(rm.getRoom(roomId, c).hostUserId).toBe(3);
  });
});

describe('长轮询每用户上限（设计“SLO、限制”）', () => {
  it('同一用户第 5 个挂起请求使最早的一个立即答复', async () => {
    rm = new RoomManager(fakeSettlement, { botDelayMs: 0, pokerNextHandDelayMs: 0 });
    const u = user(1);
    const since = rm.lobby().version;
    const done: number[] = [];
    const ps = [0, 1, 2, 3].map((i) => rm.waitLobby(u.id, since, 20000).then(() => done.push(i)));
    await new Promise((r) => setTimeout(r, 30));
    expect(done).toEqual([]);
    const p5 = rm.waitLobby(u.id, since, 20000).then(() => done.push(4));
    await new Promise((r) => setTimeout(r, 30));
    expect(done).toEqual([0]);
    // 其他用户不受影响
    const other = rm.waitLobby(2, since, 20000).then(() => done.push(9));
    await new Promise((r) => setTimeout(r, 30));
    expect(done).toEqual([0]);
    rm.createPoker(user(50));
    await Promise.all([...ps, p5, other]);
    expect(done.sort((x, y) => x - y)).toEqual([0, 1, 2, 3, 4, 9]);
  });

  it('房间状态与大厅的挂起请求合计计数', async () => {
    rm = new RoomManager(fakeSettlement, { botDelayMs: 0, pokerNextHandDelayMs: 0 });
    const u = user(1);
    const room = rm.createPoker(u);
    // 建房后异步读取余额会再触发一次变化，等它完成
    await new Promise((r) => setTimeout(r, 20));
    const since = rm.lobby().version;
    const done: string[] = [];
    const r1 = rm.waitState(room.roomId, u, rm.getRoom(room.roomId, u).version, 20000).then(() => done.push('room'));
    const ls = [0, 1, 2].map((i) => rm.waitLobby(u.id, since, 20000).then(() => done.push(`l${i}`)));
    await new Promise((r) => setTimeout(r, 30));
    expect(done).toEqual([]);
    const l4 = rm.waitLobby(u.id, since, 20000).then(() => done.push('l3'));
    await new Promise((r) => setTimeout(r, 30));
    expect(done).toEqual(['room']);
    rm.createPoker(user(51));
    await Promise.all([r1, ...ls, l4]);
  });
});
