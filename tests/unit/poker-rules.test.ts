import { describe, expect, it } from 'vitest';
import { compareScores, computePots, distributePots, evaluateHand, isFullDeck, fullDeck } from '../../shared/poker.js';

const ev = (s: string) => evaluateHand(s.split(' '));

describe('牌型比较', () => {
  it.each([
    ['As Ks Qs Js Ts 2d 3c', 'straight-flush'],
    ['5h 4h 3h 2h Ah Kd Kc', 'straight-flush'],
    ['9s 9h 9d 9c 2s 3d 4c', 'four-of-a-kind'],
    ['9s 9h 9d 2c 2s 3d 4c', 'full-house'],
    ['2s 7s 9s Js Ks 3d 4c', 'flush'],
    ['5s 6h 7d 8c 9s 2d 2c', 'straight'],
    ['As 2h 3d 4c 5s 9d Kc', 'straight'],
    ['9s 9h 9d 2c 5s Td 4c', 'three-of-a-kind'],
    ['9s 9h 2d 2c 5s Td 4c', 'two-pair'],
    ['9s 9h 3d 2c 5s Td 4h', 'pair'],
    ['As Jh 9d 7c 5s 3d 2h', 'high-card'],
  ])('%s → %s', (cards, cat) => {
    expect(ev(cards).category).toBe(cat);
  });

  it('牌型大小顺序', () => {
    const order = [
      'As Jh 9d 7c 5s', '9s 9h 3d 2c 5s', '9s 9h 2d 2c 5s', '9s 9h 9d 2c 5s', '5s 6h 7d 8c 9s',
      '2s 7s 9s Js Ks', '9s 9h 9d 2c 2s', '9s 9h 9d 9c 2s', '5s 6s 7s 8s 9s',
    ].map(ev);
    for (let i = 1; i < order.length; i++) expect(compareScores(order[i].score, order[i - 1].score)).toBeGreaterThan(0);
  });

  it('同牌型比较踢脚，A-5 顺子最小', () => {
    expect(compareScores(ev('As Ah Kd 7c 5s').score, ev('Ad Ac Qd 7h 5h').score)).toBeGreaterThan(0);
    expect(compareScores(ev('As 2h 3d 4c 5s').score, ev('2s 3h 4d 5c 6s').score)).toBeLessThan(0);
  });

  it('牌力相同为平局（公共牌成牌）', () => {
    const board = 'As Ks Qs Js Ts';
    expect(compareScores(ev(`${board} 2d 3c`).score, ev(`${board} 4d 5c`).score)).toBe(0);
  });

  it('最好五张按点数排列', () => {
    expect(ev('As Ks Qs Js Ts 2d 3c').bestFive).toEqual(['As', 'Ks', 'Qs', 'Js', 'Ts']);
  });

  it('完整牌堆校验', () => {
    expect(isFullDeck(fullDeck())).toBe(true);
    expect(isFullDeck([...fullDeck().slice(1), 'As'])).toBe(false);
  });
});

describe('边池分配', () => {
  it('全下投入较少者只能赢主池', () => {
    const pots = computePots([
      { seat: 0, committed: 300, folded: false },
      { seat: 1, committed: 1000, folded: false },
      { seat: 2, committed: 1000, folded: false },
    ]);
    expect(pots).toEqual([
      { amount: 900, eligibleSeats: [0, 1, 2] },
      { amount: 1400, eligibleSeats: [1, 2] },
    ]);
    // 座位 0 牌最大，座位 1 次之
    const scores = new Map([[0, [9]], [1, [5]], [2, [3]]]);
    const res = distributePots(pots, scores, [1, 2, 0]);
    expect(res[0].winners).toEqual([{ seat: 0, amount: 900 }]);
    expect(res[1].winners).toEqual([{ seat: 1, amount: 1400 }]);
  });

  it('弃牌者投入进入池中但无资格', () => {
    const pots = computePots([
      { seat: 0, committed: 50, folded: true },
      { seat: 1, committed: 100, folded: false },
      { seat: 2, committed: 100, folded: false },
    ]);
    expect(pots).toEqual([{ amount: 250, eligibleSeats: [1, 2] }]);
  });

  it('平分零头给庄家位顺时针最靠前的赢家', () => {
    const pots = [{ amount: 45, eligibleSeats: [0, 1, 2] }];
    const scores = new Map([[0, [5]], [1, [5]], [2, [1]]]);
    // 庄家为座位 0：顺时针从座位 1 起
    const res = distributePots(pots, scores, [1, 2, 0]);
    expect(res[0].winners).toEqual([{ seat: 1, amount: 23 }, { seat: 0, amount: 22 }]);
  });

  it('只剩一名有资格者直接赢得', () => {
    const res = distributePots([{ amount: 30, eligibleSeats: [3] }], new Map(), [3]);
    expect(res[0].winners).toEqual([{ seat: 3, amount: 30 }]);
  });

  it('未弃牌者投入为 0 时仍有资格：两盲弃牌后剩下的玩家赢得全部底池', () => {
    const pots = computePots([
      { seat: 0, committed: 0, folded: false },
      { seat: 1, committed: 10, folded: true },
      { seat: 2, committed: 20, folded: true },
    ]);
    expect(pots).toEqual([{ amount: 30, eligibleSeats: [0] }]);
    const res = distributePots(pots, new Map(), [1, 2, 0]);
    expect(res[0].winners).toEqual([{ seat: 0, amount: 30 }]);
  });
});
