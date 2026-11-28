// 接口类型（与 design.md “Interface 与契约”一节同名）
import type { PieceType, Side } from './xiangqi.js';

export interface User {
  id: number;
  username: string;
  score: number;
  chips: number;
}

export interface MeResponse {
  user: User;
  currentRoomId: string | null;
}

export type GameKind = 'xiangqi' | 'poker';

export interface RoomSummary {
  roomId: string;
  game: GameKind;
  mode: 'pvp' | null;
  playerCount: number;
  capacity: number;
  status: string;
  hostUsername: string;
}

export interface LobbyResponse {
  version: number;
  rooms: RoomSummary[];
}

export interface ApiError {
  error: { code: string; message: string; field?: string; details?: Record<string, unknown> };
}

export interface XiangqiPieceView {
  pos: string;
  side: Side;
  revealed: boolean;
  type?: PieceType;
  positionType?: PieceType;
}

export interface ScoreChange {
  username: string;
  delta: number;
  score: number;
}

export interface XiangqiView {
  status: 'waiting' | 'playing' | 'finished';
  mySide: Side;
  red: { username: string; isBot: boolean } | null;
  black: { username: string; isBot: boolean } | null;
  turn: Side;
  drawOffer: Side | null;
  botThinking: boolean;
  lastDrawDeclined: boolean;
  inCheck: Side | null;
  pieces: XiangqiPieceView[];
  captured: { side: Side; type: PieceType; wasHidden: boolean }[];
  lastMove: { from: string; to: string; revealedType: PieceType | null; capturedType: PieceType | null } | null;
  legalMoves: { from: string; to: string }[];
  moveCount: number;
  result: {
    winner: Side | null;
    reason: 'checkmate' | 'stalemate' | 'resign' | 'leave' | 'draw';
    scoreChanges?: ScoreChange[];
  } | null;
}

export type PokerActionType = 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'allin';

export interface PokerSeatView {
  seat: number;
  username: string;
  isBot: boolean;
  inHand: boolean;
  folded: boolean;
  allIn: boolean;
  stack: number;
  betThisStreet: number;
  totalCommitted: number;
  lastAction: PokerActionType | 'sb' | 'bb' | null;
  holeCards: string[] | null;
  balance: number | null;
}

export interface PokerView {
  handStatus: 'waiting' | 'in-hand' | 'result';
  handNumber: number;
  smallBlind: number;
  bigBlind: number;
  buyIn: number;
  dealerSeat: number | null;
  smallBlindSeat: number | null;
  bigBlindSeat: number | null;
  street: 'preflop' | 'flop' | 'turn' | 'river' | 'showdown' | null;
  board: string[];
  seats: PokerSeatView[];
  pots: { amount: number; eligibleSeats: number[] }[];
  toActSeat: number | null;
  botThinking: boolean;
  myActions: {
    canFold: boolean; canCheck: boolean; canCall: boolean; callAmount: number;
    canBet: boolean; canRaise: boolean; minTo: number; maxTo: number; canAllIn: boolean;
  } | null;
  lastHand: {
    handNumber: number;
    board: string[];
    showdown: { seat: number; username: string; holeCards: string[]; handRank: string; bestFive: string[] }[];
    potResults: { amount: number; winners: { seat: number; username: string; amount: number }[] }[];
    net: { seat: number; username: string; isBot: boolean; net: number; balance: number | null }[];
  } | null;
  nextHandAt: string | null;
}

export interface RoomView {
  roomId: string;
  game: GameKind;
  mode: 'pvp' | 'pve' | null;
  version: number;
  hostUsername: string;
  capacity: number;
  players: { seat: number; username: string; isBot: boolean }[];
  me: { username: string; seat: number };
  xiangqi?: XiangqiView;
  poker?: PokerView;
}

export interface LeaveResult {
  forfeited: boolean;
  folded: boolean;
}
