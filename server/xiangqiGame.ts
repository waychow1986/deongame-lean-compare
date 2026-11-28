import type { ScoreChange, XiangqiView } from '../shared/api.js';
import {
  applyMove, Board, HiddenLayout, initialBoard, isInCheck, isLegalMove, legalMoves, Move, movementType,
  opponent, PieceType, Side,
} from '../shared/xiangqi.js';
import { AppError } from './errors.js';

export interface XiangqiPlayer {
  userId: number | null; // 电脑为 null
  username: string;
  isBot: boolean;
}

type Reason = 'checkmate' | 'stalemate' | 'resign' | 'leave' | 'draw';

const VALUE: Record<PieceType, number> = {
  rook: 9, cannon: 4.5, horse: 4, elephant: 2, advisor: 2, pawn: 1, king: 100,
};

/** 一局象棋盲棋：服务端权威状态。toView 是唯一对外出口（TD-006） */
export class XiangqiGame {
  board: Board;
  status: 'waiting' | 'playing' | 'finished' = 'waiting';
  turn: Side = 'red';
  drawOffer: Side | null = null;
  botThinking = false;
  lastDrawDeclined = false;
  captured: { side: Side; type: PieceType; wasHidden: boolean }[] = [];
  lastMove: XiangqiView['lastMove'] = null;
  moveCount = 0;
  result: { winner: Side | null; reason: Reason; scoreChanges?: ScoreChange[] } | null = null;
  players: Record<Side, XiangqiPlayer | null> = { red: null, black: null };

  constructor(layouts: Record<Side, HiddenLayout>) {
    this.board = initialBoard(layouts);
  }

  sideOf(userId: number): Side | null {
    if (this.players.red?.userId === userId) return 'red';
    if (this.players.black?.userId === userId) return 'black';
    return null;
  }

  start(): void {
    this.status = 'playing';
  }

  private requirePlaying(): void {
    if (this.status !== 'playing') throw new AppError(409, 'GAME_NOT_ACTIVE', '对局未开始或已结束');
  }

  move(side: Side, move: Move): void {
    this.requirePlaying();
    if (this.drawOffer) throw new AppError(409, 'DRAW_OFFER_PENDING', '有待回应的求和');
    if (this.turn !== side || this.botThinking) throw new AppError(409, 'NOT_YOUR_TURN', '还没轮到你');
    if (!isLegalMove(this.board, side, move)) throw new AppError(422, 'ILLEGAL_MOVE', '不符合走法');
    const out = applyMove(this.board, move);
    this.board = out.board;
    if (out.captured) {
      this.captured.push({ side: out.captured.side, type: out.captured.trueType, wasHidden: !out.captured.revealed });
    }
    this.lastMove = {
      from: move.from, to: move.to, revealedType: out.revealedType, capturedType: out.captured?.trueType ?? null,
    };
    this.moveCount++;
    this.lastDrawDeclined = false;
    const opp = opponent(side);
    this.turn = opp;
    if (legalMoves(this.board, opp).length === 0) {
      this.finish(side, isInCheck(this.board, opp) ? 'checkmate' : 'stalemate');
    }
  }

  resign(side: Side, reason: 'resign' | 'leave' = 'resign'): void {
    this.requirePlaying();
    this.finish(opponent(side), reason);
  }

  offerDraw(side: Side): void {
    this.requirePlaying();
    if (this.drawOffer) throw new AppError(409, 'DRAW_OFFER_PENDING', '已有待回应的求和');
    if (this.players[opponent(side)]?.isBot) {
      // H-09：电脑总是拒绝求和
      this.lastDrawDeclined = true;
      return;
    }
    this.drawOffer = side;
    this.lastDrawDeclined = false;
  }

  respondDraw(side: Side, accept: boolean): void {
    this.requirePlaying();
    if (!this.drawOffer || this.drawOffer === side) throw new AppError(409, 'NO_DRAW_OFFER', '没有可回应的求和');
    this.drawOffer = null;
    if (accept) this.finish(null, 'draw');
    else this.lastDrawDeclined = true;
  }

  private finish(winner: Side | null, reason: Reason): void {
    this.status = 'finished';
    this.drawOffer = null;
    this.botThinking = false;
    this.result = { winner, reason };
  }

  /** 电脑选步：优先吃价值高的子（暗子按 3），否则随机（TD-011） */
  chooseBotMove(side: Side, randomInt: (n: number) => number): Move | null {
    const moves = legalMoves(this.board, side);
    if (moves.length === 0) return null;
    let best: Move[] = [];
    let bestValue = 0;
    for (const m of moves) {
      const target = this.board.get(m.to);
      if (!target) continue;
      const v = target.revealed ? VALUE[target.trueType] : 3;
      if (v > bestValue) {
        bestValue = v;
        best = [m];
      } else if (v === bestValue) best.push(m);
    }
    const pool = best.length ? best : moves;
    return pool[randomInt(pool.length)];
  }

  toView(viewerSide: Side): XiangqiView {
    const pieces: XiangqiView['pieces'] = [];
    for (const [pos, p] of this.board) {
      if (p.revealed) pieces.push({ pos, side: p.side, revealed: true, type: p.trueType });
      else pieces.push({ pos, side: p.side, revealed: false, positionType: movementType(p) });
    }
    pieces.sort((a, b) => a.pos.localeCompare(b.pos));
    const myTurn = this.status === 'playing' && this.turn === viewerSide && !this.drawOffer && !this.botThinking;
    const inCheck = this.status === 'playing'
      ? (isInCheck(this.board, 'red') ? 'red' : isInCheck(this.board, 'black') ? 'black' : null)
      : null;
    return {
      status: this.status,
      mySide: viewerSide,
      red: this.players.red ? { username: this.players.red.username, isBot: this.players.red.isBot } : null,
      black: this.players.black ? { username: this.players.black.username, isBot: this.players.black.isBot } : null,
      turn: this.turn,
      drawOffer: this.drawOffer,
      botThinking: this.botThinking,
      lastDrawDeclined: this.lastDrawDeclined,
      inCheck,
      pieces,
      captured: this.captured.map((c) => ({ ...c })),
      lastMove: this.lastMove ? { ...this.lastMove } : null,
      legalMoves: myTurn ? legalMoves(this.board, viewerSide) : [],
      moveCount: this.moveCount,
      result: this.result
        ? {
          winner: this.result.winner,
          reason: this.result.reason,
          ...(this.result.scoreChanges ? { scoreChanges: this.result.scoreChanges.map((s) => ({ ...s })) } : {}),
        }
        : null,
    };
  }
}
