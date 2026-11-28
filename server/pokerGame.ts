import { randomInt } from 'node:crypto';
import type { PokerActionType, PokerSeatView, PokerView } from '../shared/api.js';
import { computePots, distributePots, evaluateHand, fullDeck, isFullDeck } from '../shared/poker.js';
import { AppError } from './errors.js';
import { logger } from './log.js';
import type { Room, Seat, Settlement } from './rooms.js';

export const SMALL_BLIND = 10;
export const BIG_BLIND = 20;
export const BUY_IN = 1000;

export interface PokerOptions {
  nextHandDelayMs: number;
  botDelayMs: number;
  settlement: Settlement;
  onChange: () => void;
}

interface Player {
  seat: number;
  userId: number | null;
  username: string;
  isBot: boolean;
  hole: string[];
  stack: number;
  bet: number;
  committed: number;
  folded: boolean;
  allIn: boolean;
  lastAction: PokerSeatView['lastAction'];
  needsAction: boolean;
  raiseRight: boolean;
}

interface Hand {
  number: number;
  players: Player[]; // 按座位号排序
  dealerSeat: number;
  sbSeat: number;
  bbSeat: number;
  deck: string[];
  board: string[];
  street: 'preflop' | 'flop' | 'turn' | 'river' | 'showdown';
  currentBet: number;
  minRaise: number;
  toActSeat: number | null;
}

type LastHand = NonNullable<PokerView['lastHand']>;

function shuffle(cards: string[]): string[] {
  const d = [...cards];
  for (let i = d.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

/** 德州扑克牌局：服务端权威状态。toView 是唯一对外出口（TD-006） */
export class PokerGame {
  handStatus: PokerView['handStatus'] = 'waiting';
  private handNumber = 0;
  private hand: Hand | null = null;
  private lastDealer: number | null = null;
  private lastHand: LastHand | null = null;
  private nextHandAt: number | null = null;
  private nextTimer: NodeJS.Timeout | null = null;
  private botTimer: NodeJS.Timeout | null = null;
  private botThinking = false;
  private settling = false;
  /** 进行中的本手结算；对外发布本手结果前等待它完成（设计“可测性约定”：结算完成后才出现在 lastHand.net 中） */
  private settlement: Promise<void> = Promise.resolve();
  private decks: string[][] = [];
  private balances = new Map<number, number>();
  private disposed = false;
  /** 真人加入顺序（H-07：房主离开后最早加入的真人成为新房主） */
  private joinOrder = new Map<number, number>();
  private joinSeq = 0;

  constructor(private readonly room: Room, private readonly opts: PokerOptions) {
    for (const s of room.seats) if (s.userId !== null) this.joinOrder.set(s.userId, this.joinSeq++);
    this.refreshBalances();
  }

  // ---------- 座位 ----------

  addPlayer(seat: Seat): void {
    if (seat.userId !== null) this.joinOrder.set(seat.userId, this.joinSeq++);
    this.room.seats.push(seat);
    this.room.seats.sort((a, b) => a.seat - b.seat);
    this.refreshBalances();
    // 结果展示阶段、等待阶段加入后，满足人数时自动下一手
    if (this.handStatus === 'result' && !this.nextTimer && !this.settling) this.scheduleNext();
  }

  private refreshBalances(): void {
    const ids = this.room.seats.filter((s) => s.userId !== null).map((s) => s.userId as number);
    this.opts.settlement.balances(ids).then((m) => {
      for (const [k, v] of m) this.balances.set(k, v);
      if (!this.disposed) this.opts.onChange();
    }).catch((err) => logger.error({ err, roomId: this.room.id }, 'load balances failed'));
  }

  /** 离开房间：一手中按弃牌处理（FR-R02）；返回是否弃牌 */
  removePlayer(userId: number): boolean {
    let folded = false;
    const p = this.hand?.players.find((x) => x.userId === userId);
    if (this.handStatus === 'in-hand' && this.hand && p && !p.folded) {
      p.folded = true;
      p.needsAction = false;
      p.lastAction = 'fold';
      folded = true;
    }
    this.room.seats = this.room.seats.filter((s) => s.userId !== userId);
    this.joinOrder.delete(userId);
    if (this.room.hostUserId === userId) {
      const order = (s: Seat) => this.joinOrder.get(s.userId as number) ?? Number.MAX_SAFE_INTEGER;
      const next = this.room.seats.filter((s) => !s.isBot).sort((a, b) => order(a) - order(b))[0];
      if (next) {
        this.room.hostUserId = next.userId as number;
        this.room.hostUsername = next.username;
      }
    }
    if (folded) this.advance();
    else if (this.handStatus === 'result' && this.room.seats.length < 2) this.toWaiting();
    return folded;
  }

  addBot(userId: number, seat: number): void {
    this.requireHost(userId);
    this.requireBetweenHands();
    if (this.room.seats.length >= this.room.capacity) throw new AppError(409, 'ROOM_FULL', '房间已满');
    const used = new Set(this.room.seats.filter((s) => s.isBot).map((s) => s.username));
    let n = 1;
    while (used.has(`电脑${n}`)) n++;
    this.addPlayer({ seat, userId: null, username: `电脑${n}`, isBot: true });
  }

  removeBot(userId: number, seat: number): void {
    this.requireHost(userId);
    this.requireBetweenHands();
    const s = this.room.seats.find((x) => x.seat === seat);
    if (!s || !s.isBot) throw new AppError(400, 'VALIDATION_ERROR', '该座位不是电脑', 'seat');
    this.room.seats = this.room.seats.filter((x) => x.seat !== seat);
    if (this.handStatus === 'result' && this.room.seats.length < 2) this.toWaiting();
  }

  private requireHost(userId: number): void {
    if (this.room.hostUserId !== userId) throw new AppError(403, 'NOT_HOST', '只有房主可以执行');
  }

  private requireBetweenHands(): void {
    if (this.handStatus === 'in-hand' || this.settling) throw new AppError(409, 'HAND_IN_PROGRESS', '一手牌进行中');
  }

  /**
   * 关闭房间（已没有真人）。一手牌还在进行时（只剩电脑未弃牌），这手牌不会再打完：
   * 离开的真人都已按弃牌处理，其净输赢就是负的已投入额，在此结算（FR-R02、H-15）。
   */
  dispose(): void {
    this.disposed = true;
    if (this.nextTimer) clearTimeout(this.nextTimer);
    if (this.botTimer) clearTimeout(this.botTimer);
    const h = this.hand;
    if (this.handStatus === 'in-hand' && h) {
      this.handStatus = 'waiting';
      const changes = h.players
        .filter((p) => p.userId !== null && p.committed > 0)
        .map((p) => ({ userId: p.userId as number, net: -p.committed, seat: p.seat }));
      if (changes.length) void this.settle(changes, false);
    }
  }

  // ---------- 一手牌 ----------

  async start(userId: number, decks?: string[][]): Promise<void> {
    this.requireHost(userId);
    this.requireBetweenHands();
    if (this.room.seats.length < 2) throw new AppError(409, 'NOT_ENOUGH_PLAYERS', '至少需要 2 名玩家');
    if (decks) {
      if (!decks.every(isFullDeck)) throw new AppError(400, 'VALIDATION_ERROR', '牌堆不合法', 'dealControl');
      this.decks = decks.map((d) => [...d]);
    }
    this.startHand();
  }

  private startHand(): void {
    if (this.nextTimer) clearTimeout(this.nextTimer);
    this.nextTimer = null;
    this.nextHandAt = null;
    const seats = [...this.room.seats].sort((a, b) => a.seat - b.seat);
    if (seats.length < 2) {
      this.toWaiting();
      return;
    }
    const order = seats.map((s) => s.seat);
    const dealerSeat = this.lastDealer === null
      ? order[0]
      : order.find((s) => s > (this.lastDealer as number)) ?? order[0];
    this.lastDealer = dealerSeat;
    const players: Player[] = seats.map((s) => ({
      seat: s.seat, userId: s.userId, username: s.username, isBot: s.isBot, hole: [], stack: BUY_IN, bet: 0,
      committed: 0, folded: false, allIn: false, lastAction: null, needsAction: true, raiseRight: true,
    }));
    const n = players.length;
    const di = order.indexOf(dealerSeat);
    const at = (k: number) => players[(di + k) % n];
    // H-18：两人时庄家下小盲
    const sb = n === 2 ? at(0) : at(1);
    const bb = n === 2 ? at(1) : at(2);
    const deck = this.decks.shift() ?? shuffle(fullDeck());
    // 发牌：从庄家后第一位起顺时针每人一张，发两轮
    for (let round = 0; round < 2; round++) {
      for (let k = 1; k <= n; k++) at(k).hole.push(deck[round * n + (k - 1)]);
    }
    this.handNumber++;
    this.hand = {
      number: this.handNumber, players, dealerSeat, sbSeat: sb.seat, bbSeat: bb.seat, deck,
      board: [], street: 'preflop', currentBet: BIG_BLIND, minRaise: BIG_BLIND, toActSeat: null,
    };
    this.post(sb, SMALL_BLIND, 'sb');
    this.post(bb, BIG_BLIND, 'bb');
    this.handStatus = 'in-hand';
    // 翻牌前从大盲下一位开始
    this.setNextToAct(bb.seat);
    this.afterChange();
  }

  private post(p: Player, amount: number, action: 'sb' | 'bb'): void {
    const a = Math.min(amount, p.stack);
    p.stack -= a;
    p.bet += a;
    p.committed += a;
    p.lastAction = action;
    if (p.stack === 0) p.allIn = true;
  }

  private playerBySeat(seat: number): Player {
    return this.hand!.players.find((p) => p.seat === seat)!;
  }

  /** 从 afterSeat 的下一位起顺时针找第一个需要行动的玩家 */
  private setNextToAct(afterSeat: number): void {
    const h = this.hand!;
    const n = h.players.length;
    const start = h.players.findIndex((p) => p.seat === afterSeat);
    for (let k = 1; k <= n; k++) {
      const p = h.players[(start + k) % n];
      if (!p.folded && !p.allIn && p.needsAction) {
        h.toActSeat = p.seat;
        return;
      }
    }
    h.toActSeat = null;
  }

  private actions(p: Player) {
    const h = this.hand!;
    const toCall = Math.max(0, h.currentBet - p.bet);
    const maxTo = p.bet + p.stack;
    const minTo = h.currentBet === 0 ? Math.min(BIG_BLIND, maxTo) : Math.min(h.currentBet + h.minRaise, maxTo);
    return {
      canFold: true,
      canCheck: toCall === 0,
      canCall: toCall > 0,
      callAmount: Math.min(toCall, p.stack),
      canBet: h.currentBet === 0 && p.stack > 0,
      canRaise: h.currentBet > 0 && p.raiseRight && maxTo > h.currentBet,
      minTo,
      maxTo,
      canAllIn: p.stack > 0 && (maxTo <= h.currentBet || p.raiseRight),
    };
  }

  act(userId: number, type: PokerActionType, amount?: number): void {
    if (this.handStatus !== 'in-hand' || !this.hand) throw new AppError(409, 'GAME_NOT_ACTIVE', '当前没有进行中的牌局');
    const p = this.hand.players.find((x) => x.userId === userId);
    if (!p || p.folded) throw new AppError(409, 'NOT_YOUR_TURN', '还没轮到你');
    if (this.hand.toActSeat !== p.seat || this.botThinking) throw new AppError(409, 'NOT_YOUR_TURN', '还没轮到你');
    this.apply(p, type, amount);
  }

  private apply(p: Player, type: PokerActionType, amount?: number): void {
    const h = this.hand!;
    const a = this.actions(p);
    const putTo = (to: number) => {
      const add = to - p.bet;
      p.stack -= add;
      p.committed += add;
      p.bet = to;
      if (p.stack === 0) p.allIn = true;
    };
    const raiseTo = (to: number) => {
      const increment = to - h.currentBet;
      const full = increment >= h.minRaise;
      if (full) h.minRaise = increment;
      h.currentBet = to;
      for (const o of h.players) {
        if (o === p || o.folded || o.allIn) continue;
        o.needsAction = true;
        if (full) o.raiseRight = true;
      }
    };
    switch (type) {
      case 'fold':
        p.folded = true;
        break;
      case 'check':
        if (!a.canCheck) throw new AppError(422, 'ILLEGAL_ACTION', '当前不能过牌');
        break;
      case 'call':
        if (!a.canCall) throw new AppError(422, 'ILLEGAL_ACTION', '当前不能跟注');
        putTo(p.bet + a.callAmount);
        break;
      case 'bet':
      case 'raise': {
        if (type === 'bet' ? !a.canBet : !a.canRaise) throw new AppError(422, 'ILLEGAL_ACTION', type === 'bet' ? '当前不能下注' : '当前不能加注');
        const to = amount as number;
        if (to > a.maxTo || (to < a.minTo && to !== a.maxTo) || to <= h.currentBet) {
          throw new AppError(422, 'INVALID_AMOUNT', `金额需在 ${a.minTo} 到 ${a.maxTo} 之间`);
        }
        putTo(to);
        raiseTo(to);
        break;
      }
      case 'allin': {
        if (!a.canAllIn) throw new AppError(422, 'ILLEGAL_ACTION', '当前不能全下');
        const to = a.maxTo;
        putTo(to);
        if (to > h.currentBet) raiseTo(to);
        break;
      }
    }
    p.lastAction = p.allIn && type !== 'fold' ? 'allin' : type;
    p.needsAction = false;
    p.raiseRight = false;
    this.setNextToAct(p.seat);
    this.advance();
  }

  /** 行动后推进：只剩一人、下注轮结束、需要直接摊牌 */
  private advance(): void {
    const h = this.hand;
    if (!h || this.handStatus !== 'in-hand') return;
    const live = h.players.filter((p) => !p.folded);
    if (live.length === 1) {
      this.endHand(false);
      return;
    }
    if (h.toActSeat !== null && !this.playerBySeat(h.toActSeat).folded && this.playerBySeat(h.toActSeat).needsAction) {
      this.afterChange();
      return;
    }
    this.setNextToAct(h.toActSeat ?? h.dealerSeat);
    if (h.toActSeat !== null) {
      this.afterChange();
      return;
    }
    // 本轮下注结束
    const canAct = live.filter((p) => !p.allIn);
    if (canAct.length <= 1 || h.street === 'river') {
      while (h.board.length < 5 && canAct.length <= 1) this.dealStreet();
      if (h.street === 'river' || h.board.length === 5) {
        this.endHand(true);
        return;
      }
    }
    this.dealStreet();
    for (const p of h.players) {
      p.bet = 0;
      if (!p.folded && !p.allIn) {
        p.needsAction = true;
        p.raiseRight = true;
        p.lastAction = null;
      }
    }
    h.currentBet = 0;
    h.minRaise = BIG_BLIND;
    this.setNextToAct(h.dealerSeat);
    this.afterChange();
  }

  private dealStreet(): void {
    const h = this.hand!;
    const n = h.players.length;
    if (h.board.length === 0) {
      h.board.push(...h.deck.slice(2 * n, 2 * n + 3));
      h.street = 'flop';
    } else if (h.board.length === 3) {
      h.board.push(h.deck[2 * n + 3]);
      h.street = 'turn';
    } else if (h.board.length === 4) {
      h.board.push(h.deck[2 * n + 4]);
      h.street = 'river';
    }
  }

  private endHand(showdown: boolean): void {
    const h = this.hand!;
    h.toActSeat = null;
    for (const p of h.players) p.bet = 0;
    const pots = computePots(h.players.map((p) => ({ seat: p.seat, committed: p.committed, folded: p.folded })));
    const scores = new Map<number, number[]>();
    const showdownList: LastHand['showdown'] = [];
    if (showdown) {
      h.street = 'showdown';
      for (const p of h.players.filter((x) => !x.folded)) {
        const v = evaluateHand([...p.hole, ...h.board]);
        scores.set(p.seat, v.score);
        showdownList.push({ seat: p.seat, username: p.username, holeCards: [...p.hole], handRank: v.category, bestFive: v.bestFive });
      }
    }
    const order = h.players.map((p) => p.seat);
    const di = order.indexOf(h.dealerSeat);
    const clockwise = order.map((_, k) => order[(di + 1 + k) % order.length]);
    const results = distributePots(pots, scores, clockwise);
    const won = new Map<number, number>();
    for (const r of results) for (const w of r.winners) won.set(w.seat, (won.get(w.seat) ?? 0) + w.amount);
    const net = h.players.map((p) => ({
      seat: p.seat, username: p.username, isBot: p.isBot, userId: p.userId,
      net: (won.get(p.seat) ?? 0) - p.committed,
    }));
    for (const p of h.players) p.stack += won.get(p.seat) ?? 0;
    const name = (seat: number) => this.playerBySeat(seat).username;
    this.lastHand = {
      handNumber: h.number,
      board: [...h.board],
      showdown: showdownList,
      potResults: results.map((r) => ({
        amount: r.amount, winners: r.winners.map((w) => ({ seat: w.seat, username: name(w.seat), amount: w.amount })),
      })),
      net: net.map((x) => ({ seat: x.seat, username: x.username, isBot: x.isBot, net: x.net, balance: null })),
    };
    this.handStatus = 'result';
    this.settling = true;
    this.opts.onChange();
    this.settlement = this.settle(net.filter((x) => x.userId !== null).map((x) => ({ userId: x.userId as number, net: x.net, seat: x.seat })));
  }

  /** 本手结算（含重试）结束后兑现；没有进行中的结算时立即兑现 */
  settled(): Promise<void> {
    return this.settlement;
  }

  private async settle(changes: { userId: number; net: number; seat: number }[], updateLastHand = true): Promise<void> {
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        const balances = await this.opts.settlement.settleChips(changes.map((c) => ({ userId: c.userId, net: c.net })));
        for (const [k, v] of balances) this.balances.set(k, v);
        if (updateLastHand && this.lastHand) {
          for (const n of this.lastHand.net) {
            const c = changes.find((x) => x.seat === n.seat);
            if (c) n.balance = balances.get(c.userId) ?? null;
          }
        }
        break;
      } catch (err) {
        logger.error({ err, roomId: this.room.id, attempt }, 'poker settlement failed');
        if (attempt < 4) await new Promise((r) => setTimeout(r, 1000));
      }
    }
    this.settling = false;
    if (this.disposed) return;
    this.scheduleNext();
    this.opts.onChange();
  }

  private scheduleNext(): void {
    if (this.room.seats.length < 2) {
      this.toWaiting();
      return;
    }
    // H-11：结算完成后延迟自动开始下一手
    this.nextHandAt = Date.now() + this.opts.nextHandDelayMs;
    this.nextTimer = setTimeout(() => {
      this.nextTimer = null;
      if (this.disposed || this.handStatus !== 'result') return;
      this.startHand();
    }, this.opts.nextHandDelayMs);
  }

  private toWaiting(): void {
    if (this.nextTimer) clearTimeout(this.nextTimer);
    this.nextTimer = null;
    this.nextHandAt = null;
    this.handStatus = 'waiting';
  }

  /** 变化后通知，并在轮到电脑时安排电脑行动（TD-011：能过则过，否则跟注） */
  private afterChange(): void {
    this.opts.onChange();
    const h = this.hand;
    if (!h || this.handStatus !== 'in-hand' || h.toActSeat === null || this.botThinking) return;
    const p = this.playerBySeat(h.toActSeat);
    if (!p.isBot) return;
    this.botThinking = true;
    this.opts.onChange();
    this.botTimer = setTimeout(() => {
      this.botThinking = false;
      if (this.disposed || this.hand !== h || this.handStatus !== 'in-hand' || h.toActSeat !== p.seat) {
        this.opts.onChange();
        return;
      }
      const a = this.actions(p);
      this.apply(p, a.canCheck ? 'check' : 'call');
    }, this.opts.botDelayMs);
  }

  // ---------- 视图 ----------

  toView(userId: number): PokerView {
    const h = this.hand;
    const inHand = this.handStatus === 'in-hand' && h !== null;
    const seats: PokerSeatView[] = this.room.seats.map((s) => {
      const p = inHand ? h!.players.find((x) => x.seat === s.seat && x.userId === s.userId && x.username === s.username) : undefined;
      const mine = s.userId !== null && s.userId === userId;
      return {
        seat: s.seat,
        username: s.username,
        isBot: s.isBot,
        inHand: !!p,
        folded: p?.folded ?? false,
        allIn: p?.allIn ?? false,
        stack: p?.stack ?? BUY_IN,
        betThisStreet: p?.bet ?? 0,
        totalCommitted: p?.committed ?? 0,
        lastAction: p?.lastAction ?? null,
        // 只给本人手牌；摊牌信息在 lastHand.showdown 中
        holeCards: p && mine ? [...p.hole] : null,
        balance: s.userId !== null ? this.balances.get(s.userId) ?? null : null,
      };
    });
    const me = inHand ? h!.players.find((x) => x.userId === userId) : undefined;
    const myTurn = inHand && me && !me.folded && h!.toActSeat === me.seat && !this.botThinking;
    return {
      handStatus: this.handStatus,
      handNumber: this.handNumber,
      smallBlind: SMALL_BLIND,
      bigBlind: BIG_BLIND,
      buyIn: BUY_IN,
      dealerSeat: inHand ? h!.dealerSeat : null,
      smallBlindSeat: inHand ? h!.sbSeat : null,
      bigBlindSeat: inHand ? h!.bbSeat : null,
      street: inHand ? h!.street : null,
      board: inHand ? [...h!.board] : [],
      seats,
      pots: inHand
        ? computePots(h!.players.map((p) => ({ seat: p.seat, committed: p.committed, folded: p.folded })))
        : [],
      toActSeat: inHand ? h!.toActSeat : null,
      botThinking: this.botThinking,
      myActions: myTurn ? this.actions(me!) : null,
      lastHand: this.lastHand
        ? {
          ...this.lastHand,
          board: [...this.lastHand.board],
          showdown: this.lastHand.showdown.map((s) => ({ ...s, holeCards: [...s.holeCards], bestFive: [...s.bestFive] })),
          potResults: this.lastHand.potResults.map((r) => ({ ...r, winners: r.winners.map((w) => ({ ...w })) })),
          net: this.lastHand.net.map((n) => ({ ...n })),
        }
        : null,
      nextHandAt: this.handStatus === 'result' && this.nextHandAt ? new Date(this.nextHandAt).toISOString() : null,
    };
  }
}
