import { describe, expect, it } from 'vitest';
import { fullDeck } from '../../shared/poker.js';
import { HiddenLayout, POSITION_TYPES } from '../../shared/xiangqi.js';
import { PokerGame } from '../../server/pokerGame.js';
import type { Room, Settlement } from '../../server/rooms.js';
import { XiangqiGame } from '../../server/xiangqiGame.js';

const settlement: Settlement = {
  settleScores: async () => new Map(),
  settleChips: async (c) => new Map(c.map((x) => [x.userId, 1000 + x.net])),
  balances: async (ids) => new Map(ids.map((i) => [i, 1000])),
};

describe('视图裁剪', () => {
  it('象棋：暗子不带身份，任何字段都不出现暗子真实身份', () => {
    const red: HiddenLayout = { ...POSITION_TYPES.red, b0: 'pawn', a3: 'horse' };
    const g = new XiangqiGame({ red, black: { ...POSITION_TYPES.black } });
    g.players.red = { userId: 1, username: 'r', isBot: false };
    g.players.black = { userId: 2, username: 'b', isBot: false };
    g.start();
    for (const side of ['red', 'black'] as const) {
      const v = g.toView(side);
      for (const p of v.pieces.filter((x) => !x.revealed)) {
        expect(Object.keys(p).sort()).toEqual(['pos', 'positionType', 'revealed', 'side']);
      }
      expect(v.pieces.find((p) => p.pos === 'b0')).toEqual({ pos: 'b0', side: 'red', revealed: false, positionType: 'horse' });
    }
    // 走一步后只公开被移动的那一枚
    g.move('red', { from: 'b0', to: 'c2' });
    const v = g.toView('black');
    expect(v.pieces.find((p) => p.pos === 'c2')).toMatchObject({ revealed: true, type: 'pawn' });
    expect(v.pieces.find((p) => p.pos === 'a3')).not.toHaveProperty('type');
  });

  it('德扑：他人手牌、牌堆与未发公共牌不出现；弃牌者手牌只给本人', async () => {
    const room = {
      id: 'r', seats: [
        { seat: 0, userId: 1, username: 'a', isBot: false },
        { seat: 1, userId: 2, username: 'b', isBot: false },
        { seat: 2, userId: 3, username: 'c', isBot: false },
      ], hostUserId: 1, capacity: 9,
    } as unknown as Room;
    const g = new PokerGame(room, { nextHandDelayMs: 100000, botDelayMs: 0, settlement, onChange: () => undefined });
    const deck = fullDeck();
    await g.start(1, [deck]);
    // 发牌从座位 1 起：座位1 deck[0],deck[3]；座位2 deck[1],deck[4]；座位0 deck[2],deck[5]
    const own: Record<number, string[]> = { 1: [deck[0], deck[3]], 2: [deck[1], deck[4]], 0: [deck[2], deck[5]] };
    const undealt = deck.slice(6);
    for (const uid of [1, 2, 3]) {
      const v = g.toView(uid);
      const raw = JSON.stringify(v);
      const mySeat = uid - 1;
      for (const [seat, cards] of Object.entries(own)) {
        for (const c of cards) {
          if (Number(seat) === mySeat) expect(raw).toContain(`"${c}"`);
          else expect(raw).not.toContain(`"${c}"`);
        }
      }
      for (const c of undealt) expect(raw).not.toContain(`"${c}"`);
    }
    // 座位 0（UTG）弃牌，其余两人打到摊牌
    g.act(1, 'fold');
    g.act(2, 'call');
    g.act(3, 'check');
    for (let i = 0; i < 3; i++) {
      g.act(2, 'check');
      g.act(3, 'check');
    }
    const v = g.toView(2);
    expect(v.handStatus).toBe('result');
    expect(v.lastHand!.showdown.map((x) => x.seat)).toEqual([1, 2]);
    expect(JSON.stringify(v)).not.toContain(`"${own[0][0]}"`);
    expect(JSON.stringify(v)).not.toContain(`"${own[0][1]}"`);
    g.dispose();
  });
});
