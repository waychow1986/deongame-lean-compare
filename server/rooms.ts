import { randomInt as cryptoRandomInt, randomUUID } from 'node:crypto';
import type { LeaveResult, LobbyResponse, RoomSummary, RoomView } from '../shared/api.js';
import { HiddenLayout, isValidLayout, randomLayout, Side } from '../shared/xiangqi.js';
import { AppError } from './errors.js';
import { logger } from './log.js';
import { PokerGame } from './pokerGame.js';
import { XiangqiGame } from './xiangqiGame.js';

export interface SessionUser {
  id: number;
  username: string;
}

export interface Seat {
  seat: number;
  userId: number | null;
  username: string;
  isBot: boolean;
}

export interface Room {
  id: string;
  game: 'xiangqi' | 'poker';
  mode: 'pvp' | 'pve' | null;
  hostUserId: number;
  hostUsername: string;
  seats: Seat[];
  capacity: number;
  version: number;
  createdAt: number;
  xiangqi?: XiangqiGame;
  poker?: PokerGame;
  botRandom?: (n: number) => number;
  waiters: Set<() => void>;
}

/** 结算出口：对局结束时一次事务写库 */
export interface Settlement {
  settleScores(changes: { userId: number; delta: number }[]): Promise<Map<number, number>>;
  settleChips(changes: { userId: number; net: number }[]): Promise<Map<number, number>>;
  balances(userIds: number[]): Promise<Map<number, number>>;
}

export interface RoomOptions {
  botDelayMs: number;
  pokerNextHandDelayMs: number;
}

export type XiangqiDealControl = { red: HiddenLayout; black: HiddenLayout; botSeed?: number };

const LONG_POLL_MAX_MS = 20000;
/** 每个用户同时挂起的长轮询上限；超出时最早的一个立即答复（技术方案“SLO、限制”） */
export const LONG_POLL_PER_USER = 4;

/** 可复现的随机（只用于发牌控制给出 botSeed 时） */
export function seededRandom(seed: number): (n: number) => number {
  let s = seed >>> 0 || 1;
  return (n: number) => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s % n;
  };
}

const secureRandom = (n: number) => cryptoRandomInt(n);

export class RoomManager {
  private rooms = new Map<string, Room>();
  private userRoom = new Map<number, string>();
  private lobbyVersion = 1;
  private lobbyWaiters = new Set<() => void>();
  /** 每个用户挂起中的长轮询，按挂起先后排列 */
  private userWaiters = new Map<number, (() => void)[]>();

  constructor(private readonly settlement: Settlement, private readonly opts: RoomOptions) {}

  currentRoomId(userId: number): string | null {
    return this.userRoom.get(userId) ?? null;
  }

  // ---------- 大厅 ----------

  lobby(): LobbyResponse {
    const rooms: RoomSummary[] = [];
    for (const r of this.rooms.values()) {
      const playerCount = r.seats.length;
      if (r.game === 'xiangqi') {
        if (r.mode !== 'pvp' || r.xiangqi?.status !== 'waiting') continue;
      } else if (playerCount >= r.capacity) continue;
      rooms.push({
        roomId: r.id,
        game: r.game,
        mode: r.game === 'xiangqi' ? 'pvp' : null,
        playerCount,
        capacity: r.capacity,
        status: r.game === 'xiangqi' ? r.xiangqi!.status : r.poker!.handStatus,
        hostUsername: r.hostUsername,
      });
    }
    rooms.sort((a, b) => (this.rooms.get(b.roomId)!.createdAt - this.rooms.get(a.roomId)!.createdAt));
    return { version: this.lobbyVersion, rooms };
  }

  async waitLobby(userId: number, sinceVersion: number | undefined, waitMs: number): Promise<LobbyResponse> {
    if (sinceVersion === undefined || waitMs <= 0 || this.lobbyVersion > sinceVersion) return this.lobby();
    await this.wait(userId, this.lobbyWaiters, Math.min(waitMs, LONG_POLL_MAX_MS));
    return this.lobby();
  }

  private wait(userId: number, set: Set<() => void>, ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        set.delete(done);
        const list = this.userWaiters.get(userId);
        if (list) {
          const i = list.indexOf(done);
          if (i !== -1) list.splice(i, 1);
          if (!list.length) this.userWaiters.delete(userId);
        }
        resolve();
      };
      const timer = setTimeout(done, ms);
      set.add(done);
      const list = this.userWaiters.get(userId) ?? [];
      list.push(done);
      this.userWaiters.set(userId, list);
      if (list.length > LONG_POLL_PER_USER) list[0]();
    });
  }

  private bumpLobby(): void {
    this.lobbyVersion++;
    for (const w of [...this.lobbyWaiters]) w();
  }

  /** 房间可见变化：版本加 1，答复挂起的长轮询 */
  bump(room: Room): void {
    room.version++;
    for (const w of [...room.waiters]) w();
    this.bumpLobby();
  }

  // ---------- 房间 ----------

  private requireRoom(roomId: string): Room {
    const room = this.rooms.get(roomId);
    if (!room) throw new AppError(404, 'ROOM_NOT_FOUND', '房间不存在或已关闭');
    return room;
  }

  private requireMember(roomId: string, user: SessionUser): Room {
    const room = this.requireRoom(roomId);
    if (!room.seats.some((s) => s.userId === user.id)) throw new AppError(403, 'NOT_IN_ROOM', '你不在该房间');
    return room;
  }

  private ensureFree(user: SessionUser, exceptRoom?: string): void {
    const cur = this.userRoom.get(user.id);
    if (cur && cur !== exceptRoom) {
      throw new AppError(409, 'ALREADY_IN_ROOM', '请先离开当前房间', undefined, { roomId: cur });
    }
  }

  createXiangqi(user: SessionUser, mode: 'pvp' | 'pve', deal?: XiangqiDealControl): RoomView {
    this.ensureFree(user);
    if (deal && (!isValidLayout('red', deal.red) || !isValidLayout('black', deal.black))) {
      throw new AppError(400, 'VALIDATION_ERROR', '暗子布局不合法', 'dealControl');
    }
    const layouts = deal
      ? { red: deal.red, black: deal.black }
      : { red: randomLayout('red', secureRandom), black: randomLayout('black', secureRandom) };
    const game = new XiangqiGame(layouts);
    const room = this.newRoom(user, 'xiangqi', mode, 2);
    room.xiangqi = game;
    room.botRandom = deal?.botSeed !== undefined ? seededRandom(deal.botSeed) : secureRandom;
    game.players.red = { userId: user.id, username: user.username, isBot: false };
    if (mode === 'pve') {
      room.seats.push({ seat: 1, userId: null, username: '电脑', isBot: true });
      game.players.black = { userId: null, username: '电脑', isBot: true };
      game.start();
    }
    this.bump(room);
    return this.view(room, user.id);
  }

  createPoker(user: SessionUser): RoomView {
    this.ensureFree(user);
    const room = this.newRoom(user, 'poker', null, 9);
    room.poker = new PokerGame(room, {
      nextHandDelayMs: this.opts.pokerNextHandDelayMs,
      botDelayMs: this.opts.botDelayMs,
      settlement: this.settlement,
      onChange: () => this.bump(room),
    });
    this.bump(room);
    return this.view(room, user.id);
  }

  private newRoom(user: SessionUser, game: Room['game'], mode: Room['mode'], capacity: number): Room {
    const room: Room = {
      id: randomUUID(),
      game,
      mode,
      hostUserId: user.id,
      hostUsername: user.username,
      seats: [{ seat: 0, userId: user.id, username: user.username, isBot: false }],
      capacity,
      version: 0,
      createdAt: Date.now(),
      waiters: new Set(),
    };
    this.rooms.set(room.id, room);
    this.userRoom.set(user.id, room.id);
    return room;
  }

  join(roomId: string, user: SessionUser): RoomView {
    const room = this.requireRoom(roomId);
    if (room.seats.some((s) => s.userId === user.id)) return this.view(room, user.id);
    this.ensureFree(user);
    if (room.game === 'xiangqi') {
      if (room.mode === 'pve') throw new AppError(403, 'ROOM_NOT_JOINABLE', '人机房间不能加入');
      if (room.seats.length >= 2 || room.xiangqi!.status !== 'waiting') throw new AppError(409, 'ROOM_FULL', '房间已满');
      room.seats.push({ seat: 1, userId: user.id, username: user.username, isBot: false });
      room.xiangqi!.players.black = { userId: user.id, username: user.username, isBot: false };
      room.xiangqi!.start();
    } else {
      if (room.seats.length >= room.capacity) throw new AppError(409, 'ROOM_FULL', '房间已满');
      room.poker!.addPlayer({ seat: this.freeSeat(room), userId: user.id, username: user.username, isBot: false });
    }
    this.userRoom.set(user.id, room.id);
    this.bump(room);
    return this.view(room, user.id);
  }

  freeSeat(room: Room): number {
    for (let i = 0; i < room.capacity; i++) if (!room.seats.some((s) => s.seat === i)) return i;
    throw new AppError(409, 'ROOM_FULL', '房间已满');
  }

  leave(roomId: string, user: SessionUser): LeaveResult {
    const room = this.requireMember(roomId, user);
    const result: LeaveResult = { forfeited: false, folded: false };
    if (room.game === 'xiangqi') {
      const game = room.xiangqi!;
      const side = game.sideOf(user.id)!;
      if (game.status === 'playing') {
        game.resign(side, 'leave');
        result.forfeited = true;
        this.afterXiangqiChange(room);
      }
      room.seats = room.seats.filter((s) => s.userId !== user.id);
    } else {
      result.folded = room.poker!.removePlayer(user.id);
    }
    this.userRoom.delete(user.id);
    if (!room.seats.some((s) => !s.isBot)) {
      // H-07：房间里没有真人时关闭
      room.poker?.dispose();
      this.rooms.delete(room.id);
    }
    this.bump(room);
    return result;
  }

  async waitState(roomId: string, user: SessionUser, sinceVersion: number | undefined, waitMs: number): Promise<RoomView> {
    const room = this.requireMember(roomId, user);
    if (sinceVersion !== undefined && waitMs > 0 && room.version <= sinceVersion) {
      await this.wait(user.id, room.waiters, Math.min(waitMs, LONG_POLL_MAX_MS));
    }
    // 一手德扑刚结束时，等筹码结算写库完成再返回结果，保证客户端看到结果时余额已计入（FR-P10）
    await this.requireMember(roomId, user).poker?.settled();
    return this.view(this.requireMember(roomId, user), user.id);
  }

  getRoom(roomId: string, user: SessionUser): Room {
    return this.requireMember(roomId, user);
  }

  // ---------- 象棋 ----------

  private xiangqiOf(roomId: string, user: SessionUser): { room: Room; game: XiangqiGame; side: Side } {
    const room = this.requireMember(roomId, user);
    if (!room.xiangqi) throw new AppError(409, 'GAME_NOT_ACTIVE', '不是象棋房间');
    return { room, game: room.xiangqi, side: room.xiangqi.sideOf(user.id)! };
  }

  xiangqiMove(roomId: string, user: SessionUser, from: string, to: string): RoomView {
    const { room, game, side } = this.xiangqiOf(roomId, user);
    game.move(side, { from, to });
    this.afterXiangqiChange(room);
    return this.view(room, user.id);
  }

  xiangqiResign(roomId: string, user: SessionUser): RoomView {
    const { room, game, side } = this.xiangqiOf(roomId, user);
    game.resign(side);
    this.afterXiangqiChange(room);
    return this.view(room, user.id);
  }

  xiangqiOfferDraw(roomId: string, user: SessionUser): RoomView {
    const { room, game, side } = this.xiangqiOf(roomId, user);
    game.offerDraw(side);
    this.bump(room);
    return this.view(room, user.id);
  }

  xiangqiRespondDraw(roomId: string, user: SessionUser, accept: boolean): RoomView {
    const { room, game, side } = this.xiangqiOf(roomId, user);
    game.respondDraw(side, accept);
    this.afterXiangqiChange(room);
    return this.view(room, user.id);
  }

  /** 状态变化后：结束则结算，轮到电脑则安排电脑走棋 */
  private afterXiangqiChange(room: Room): void {
    const game = room.xiangqi!;
    this.bump(room);
    if (game.status === 'finished') {
      void this.settleXiangqi(room);
      return;
    }
    const botSide = (['red', 'black'] as Side[]).find((s) => game.players[s]?.isBot);
    if (botSide && game.turn === botSide && !game.botThinking) {
      game.botThinking = true;
      this.bump(room);
      setTimeout(() => {
        game.botThinking = false;
        if (game.status !== 'playing' || !this.rooms.has(room.id)) return;
        const move = game.chooseBotMove(botSide, room.botRandom ?? secureRandom);
        if (move) game.move(botSide, move);
        this.afterXiangqiChange(room);
      }, this.opts.botDelayMs);
    }
  }

  private async settleXiangqi(room: Room): Promise<void> {
    const game = room.xiangqi!;
    if (!game.result || game.result.scoreChanges) return;
    const winner = game.result.winner;
    const changes: { userId: number; delta: number; username: string }[] = [];
    for (const side of ['red', 'black'] as Side[]) {
      const p = game.players[side];
      if (!p || p.isBot || p.userId === null) continue;
      const delta = winner === null ? 0 : winner === side ? 10 : -10;
      changes.push({ userId: p.userId, delta, username: p.username });
    }
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        const scores = await this.settlement.settleScores(changes);
        game.result.scoreChanges = changes.map((c) => ({
          username: c.username, delta: c.delta, score: scores.get(c.userId) ?? 0,
        }));
        this.bump(room);
        return;
      } catch (err) {
        logger.error({ err, roomId: room.id, attempt }, 'xiangqi settlement failed');
        if (attempt < 4) await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }

  // ---------- 视图 ----------

  view(room: Room, userId: number): RoomView {
    const mine = room.seats.find((s) => s.userId === userId);
    const base: RoomView = {
      roomId: room.id,
      game: room.game,
      mode: room.mode,
      version: room.version,
      hostUsername: room.hostUsername,
      capacity: room.capacity,
      players: room.seats.map((s) => ({ seat: s.seat, username: s.username, isBot: s.isBot })),
      me: { username: mine?.username ?? '', seat: mine?.seat ?? -1 },
    };
    if (room.xiangqi) {
      const side = room.xiangqi.sideOf(userId) ?? (mine?.seat === 1 ? 'black' : 'red');
      base.xiangqi = room.xiangqi.toView(side);
    }
    if (room.poker) base.poker = room.poker.toView(userId);
    return base;
  }
}

