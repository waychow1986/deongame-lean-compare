// 德州扑克纯规则：牌型比较、主池/边池计算与分配。不访问随机源。
export const RANKS = '23456789TJQKA';
export const SUITS = 'shdc';

export type HandCategory =
  | 'high-card' | 'pair' | 'two-pair' | 'three-of-a-kind' | 'straight'
  | 'flush' | 'full-house' | 'four-of-a-kind' | 'straight-flush';

const CATEGORIES: HandCategory[] = [
  'high-card', 'pair', 'two-pair', 'three-of-a-kind', 'straight', 'flush', 'full-house', 'four-of-a-kind', 'straight-flush',
];

export function fullDeck(): string[] {
  const deck: string[] = [];
  for (const r of RANKS) for (const s of SUITS) deck.push(r + s);
  return deck;
}

export function isFullDeck(cards: string[]): boolean {
  if (cards.length !== 52) return false;
  const set = new Set(cards);
  return set.size === 52 && fullDeck().every((c) => set.has(c));
}

export interface HandValue {
  category: HandCategory;
  /** 比较用：[类别序号, 关键点数...]，逐项比较 */
  score: number[];
  bestFive: string[];
}

const rankValue = (card: string) => RANKS.indexOf(card[0]) + 2;

function evaluate5(cards: string[]): number[] {
  const values = cards.map(rankValue).sort((a, b) => b - a);
  const flush = cards.every((c) => c[1] === cards[0][1]);
  const unique = [...new Set(values)];
  let straightHigh = 0;
  if (unique.length === 5) {
    if (values[0] - values[4] === 4) straightHigh = values[0];
    else if (values[0] === 14 && values[1] === 5) straightHigh = 5; // A-2-3-4-5
  }
  if (straightHigh && flush) return [8, straightHigh];
  const counts = new Map<number, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  // 按（张数，点数）降序排列
  const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const ordered = groups.map((g) => g[0]);
  if (groups[0][1] === 4) return [7, ...ordered];
  if (groups[0][1] === 3 && groups[1][1] === 2) return [6, ...ordered];
  if (flush) return [5, ...values];
  if (straightHigh) return [4, straightHigh];
  if (groups[0][1] === 3) return [3, ...ordered];
  if (groups[0][1] === 2 && groups[1][1] === 2) return [2, ...ordered];
  if (groups[0][1] === 2) return [1, ...ordered];
  return [0, ...values];
}

export function compareScores(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** 从 5～7 张牌中选出最好的 5 张 */
export function evaluateHand(cards: string[]): HandValue {
  let best: { score: number[]; five: string[] } | null = null;
  const n = cards.length;
  const choose = (start: number, picked: string[]) => {
    if (picked.length === 5) {
      const score = evaluate5(picked);
      if (!best || compareScores(score, best.score) > 0) best = { score, five: [...picked] };
      return;
    }
    for (let i = start; i <= n - (5 - picked.length); i++) {
      picked.push(cards[i]);
      choose(i + 1, picked);
      picked.pop();
    }
  };
  choose(0, []);
  const b = best as unknown as { score: number[]; five: string[] };
  const five = [...b.five].sort((x, y) => rankValue(y) - rankValue(x));
  return { category: CATEGORIES[b.score[0]], score: b.score, bestFive: five };
}

export interface Pot {
  amount: number;
  eligibleSeats: number[];
}

export interface Contribution {
  seat: number;
  committed: number;
  folded: boolean;
}

/** 按投入计算主池与边池：主池在前。弃牌者的投入进入池中但无资格争夺 */
export function computePots(contribs: Contribution[]): Pot[] {
  const live = contribs.filter((c) => !c.folded && c.committed > 0);
  const levels = [...new Set(live.map((c) => c.committed))].sort((a, b) => a - b);
  const pots: Pot[] = [];
  let prev = 0;
  for (const level of levels) {
    let amount = 0;
    for (const c of contribs) amount += Math.max(0, Math.min(c.committed, level) - Math.min(c.committed, prev));
    const eligibleSeats = live.filter((c) => c.committed >= level).map((c) => c.seat).sort((a, b) => a - b);
    const last = pots[pots.length - 1];
    if (last && last.eligibleSeats.join(',') === eligibleSeats.join(',')) last.amount += amount;
    else if (amount > 0) pots.push({ amount, eligibleSeats });
    prev = level;
  }
  const total = contribs.reduce((s, c) => s + c.committed, 0);
  const distributed = pots.reduce((s, p) => s + p.amount, 0);
  if (total > distributed) {
    if (pots.length) pots[pots.length - 1].amount += total - distributed;
    else {
      // 未弃牌者都没有投入（例如两盲离开后）：未弃牌者仍有资格争夺
      const notFolded = contribs.filter((c) => !c.folded);
      const eligible = (notFolded.length ? notFolded : contribs).map((c) => c.seat).sort((a, b) => a - b);
      pots.push({ amount: total - distributed, eligibleSeats: eligible });
    }
  }
  return pots;
}

export interface PotResult {
  amount: number;
  winners: { seat: number; amount: number }[];
}

/**
 * 分配各池：每个池由有资格者中牌力最大者平分；不能整除时零头按庄家位顺时针最靠前的赢家依次给（H-12）。
 * @param scores 各座位的牌力（参与摊牌者）；只剩一名有资格者时可不提供
 * @param clockwiseFromDealer 从庄家下一位起顺时针的座位顺序
 */
export function distributePots(pots: Pot[], scores: Map<number, number[]>, clockwiseFromDealer: number[]): PotResult[] {
  return pots.map((pot) => {
    let winners: number[];
    if (pot.eligibleSeats.length === 1) winners = [...pot.eligibleSeats];
    else {
      let best: number[] | null = null;
      winners = [];
      for (const seat of pot.eligibleSeats) {
        const s = scores.get(seat);
        if (!s) continue;
        const cmp = best ? compareScores(s, best) : 1;
        if (cmp > 0) {
          best = s;
          winners = [seat];
        } else if (cmp === 0) winners.push(seat);
      }
    }
    const order = (seat: number) => {
      const i = clockwiseFromDealer.indexOf(seat);
      return i === -1 ? 99 : i;
    };
    winners.sort((a, b) => order(a) - order(b));
    const share = Math.floor(pot.amount / winners.length);
    let remainder = pot.amount - share * winners.length;
    return {
      amount: pot.amount,
      winners: winners.map((seat) => {
        const extra = remainder > 0 ? 1 : 0;
        remainder -= extra;
        return { seat, amount: share + extra };
      }),
    };
  });
}
