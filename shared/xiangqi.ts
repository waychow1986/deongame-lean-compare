// 象棋盲棋（揭棋）规则：纯函数，不访问随机源（随机由调用方传入）。
export type Side = 'red' | 'black';
export type PieceType = 'rook' | 'horse' | 'elephant' | 'advisor' | 'king' | 'cannon' | 'pawn';

export interface Piece {
  side: Side;
  trueType: PieceType;
  revealed: boolean;
  originPos: string;
}

/** 棋盘：坐标（ICCS，如 e0）→ 棋子 */
export type Board = Map<string, Piece>;

export interface Move {
  from: string;
  to: string;
}

export const FILES = 'abcdefghi';

export function parsePos(pos: string): [number, number] {
  return [FILES.indexOf(pos[0]), Number(pos[1])];
}

export function toPos(file: number, rank: number): string {
  return `${FILES[file]}${rank}`;
}

export function onBoard(file: number, rank: number): boolean {
  return file >= 0 && file <= 8 && rank >= 0 && rank <= 9;
}

export function opponent(side: Side): Side {
  return side === 'red' ? 'black' : 'red';
}

const RED_POSITION_TYPES: Record<string, PieceType> = {
  a0: 'rook', i0: 'rook', b0: 'horse', h0: 'horse', c0: 'elephant', g0: 'elephant',
  d0: 'advisor', f0: 'advisor', b2: 'cannon', h2: 'cannon',
  a3: 'pawn', c3: 'pawn', e3: 'pawn', g3: 'pawn', i3: 'pawn',
};

function mirror(pos: string): string {
  const [f, r] = parsePos(pos);
  return toPos(f, 9 - r);
}

/** 每方 15 个暗子开局位置 → 位置类型（H-19） */
export const POSITION_TYPES: Record<Side, Record<string, PieceType>> = {
  red: RED_POSITION_TYPES,
  black: Object.fromEntries(Object.entries(RED_POSITION_TYPES).map(([p, t]) => [mirror(p), t])),
};

export const HIDDEN_POSITIONS: Record<Side, string[]> = {
  red: Object.keys(POSITION_TYPES.red),
  black: Object.keys(POSITION_TYPES.black),
};

export const KING_POS: Record<Side, string> = { red: 'e0', black: 'e9' };

/** 每方的 15 个暗子身份（与正常开局数量一致） */
export const HIDDEN_IDENTITIES: PieceType[] = [
  'rook', 'rook', 'horse', 'horse', 'elephant', 'elephant', 'advisor', 'advisor',
  'cannon', 'cannon', 'pawn', 'pawn', 'pawn', 'pawn', 'pawn',
];

export function positionTypeOf(side: Side, pos: string): PieceType | undefined {
  return POSITION_TYPES[side][pos];
}

/** 一方的暗子布局：开局位置 → 真实身份 */
export type HiddenLayout = Record<string, PieceType>;

/** 校验布局：键恰为该方 15 个暗子位置，身份数量与正常开局一致 */
export function isValidLayout(side: Side, layout: unknown): layout is HiddenLayout {
  if (!layout || typeof layout !== 'object') return false;
  const keys = Object.keys(layout);
  const expected = HIDDEN_POSITIONS[side];
  if (keys.length !== expected.length || !expected.every((p) => keys.includes(p))) return false;
  const values = Object.values(layout as Record<string, unknown>).map(String).sort();
  const want = [...HIDDEN_IDENTITIES].sort();
  return values.every((v, i) => v === want[i]);
}

/** 用给定的整数随机函数（返回 [0, n)）做 Fisher–Yates 打乱，生成一方的布局 */
export function randomLayout(side: Side, randomInt: (n: number) => number): HiddenLayout {
  const ids = [...HIDDEN_IDENTITIES];
  for (let i = ids.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  const layout: HiddenLayout = {};
  HIDDEN_POSITIONS[side].forEach((p, i) => (layout[p] = ids[i]));
  return layout;
}

export function initialBoard(layouts: Record<Side, HiddenLayout>): Board {
  const board: Board = new Map();
  for (const side of ['red', 'black'] as Side[]) {
    board.set(KING_POS[side], { side, trueType: 'king', revealed: true, originPos: KING_POS[side] });
    for (const [pos, type] of Object.entries(layouts[side])) {
      board.set(pos, { side, trueType: type, revealed: false, originPos: pos });
    }
  }
  return board;
}

/** 棋子当前按什么类型走：明子按真实身份，暗子按所在开局位置的类型 */
export function movementType(piece: Piece): PieceType {
  if (piece.revealed) return piece.trueType;
  return positionTypeOf(piece.side, piece.originPos) ?? piece.trueType;
}

function inPalace(side: Side, file: number, rank: number): boolean {
  if (file < 3 || file > 5) return false;
  return side === 'red' ? rank <= 2 : rank >= 7;
}

function onOwnHalf(side: Side, rank: number): boolean {
  return side === 'red' ? rank <= 4 : rank >= 5;
}

/** 伪合法走法（不考虑本方被将军），只依赖公开信息 */
export function pseudoMoves(board: Board, from: string): string[] {
  const piece = board.get(from);
  if (!piece) return [];
  const [f, r] = parsePos(from);
  const type = movementType(piece);
  const out: string[] = [];
  const canLand = (ff: number, rr: number): boolean => {
    if (!onBoard(ff, rr)) return false;
    const target = board.get(toPos(ff, rr));
    return !target || target.side !== piece.side;
  };
  const occupied = (ff: number, rr: number) => board.has(toPos(ff, rr));
  const push = (ff: number, rr: number) => {
    if (canLand(ff, rr)) out.push(toPos(ff, rr));
  };
  const orth: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const diag: [number, number][] = [[1, 1], [1, -1], [-1, 1], [-1, -1]];

  switch (type) {
    case 'king':
      for (const [df, dr] of orth) {
        if (inPalace(piece.side, f + df, r + dr)) push(f + df, r + dr);
      }
      break;
    case 'advisor':
      for (const [df, dr] of diag) {
        // 暗子按位置类型走，受九宫限制；翻开的士不受九宫限制（FR-C09）
        if (!piece.revealed && !inPalace(piece.side, f + df, r + dr)) continue;
        push(f + df, r + dr);
      }
      break;
    case 'elephant':
      for (const [df, dr] of diag) {
        if (!onBoard(f + df * 2, r + dr * 2)) continue;
        if (occupied(f + df, r + dr)) continue; // 塞象眼
        if (!piece.revealed && !onOwnHalf(piece.side, r + dr * 2)) continue;
        push(f + df * 2, r + dr * 2);
      }
      break;
    case 'horse':
      for (const [df, dr] of orth) {
        if (!onBoard(f + df, r + dr) || occupied(f + df, r + dr)) continue; // 蹩马腿
        const side1: [number, number] = df === 0 ? [1, 0] : [0, 1];
        for (const s of [1, -1]) {
          push(f + df * 2 + side1[0] * s, r + dr * 2 + side1[1] * s);
        }
      }
      break;
    case 'rook':
      for (const [df, dr] of orth) {
        let ff = f + df;
        let rr = r + dr;
        while (onBoard(ff, rr)) {
          if (occupied(ff, rr)) {
            push(ff, rr);
            break;
          }
          out.push(toPos(ff, rr));
          ff += df;
          rr += dr;
        }
      }
      break;
    case 'cannon':
      for (const [df, dr] of orth) {
        let ff = f + df;
        let rr = r + dr;
        let screened = false;
        while (onBoard(ff, rr)) {
          if (!screened) {
            if (occupied(ff, rr)) screened = true;
            else out.push(toPos(ff, rr));
          } else if (occupied(ff, rr)) {
            push(ff, rr);
            break;
          }
          ff += df;
          rr += dr;
        }
      }
      break;
    case 'pawn': {
      const fwd = piece.side === 'red' ? 1 : -1;
      push(f, r + fwd);
      if (!onOwnHalf(piece.side, r)) {
        push(f + 1, r);
        push(f - 1, r);
      }
      break;
    }
  }
  return out;
}

function findKing(board: Board, side: Side): string | undefined {
  for (const [pos, p] of board) if (p.side === side && p.trueType === 'king') return pos;
  return undefined;
}

function kingsFacing(board: Board): boolean {
  const rk = findKing(board, 'red');
  const bk = findKing(board, 'black');
  if (!rk || !bk) return false;
  const [rf, rr] = parsePos(rk);
  const [bf, br] = parsePos(bk);
  if (rf !== bf) return false;
  for (let r = rr + 1; r < br; r++) if (board.has(toPos(rf, r))) return false;
  return true;
}

export function isInCheck(board: Board, side: Side): boolean {
  const king = findKing(board, side);
  if (!king) return false;
  for (const [pos, p] of board) {
    if (p.side !== side && pseudoMoves(board, pos).includes(king)) return true;
  }
  return false;
}

/** 在棋盘副本上执行走法（不翻开，只用于合法性判断） */
function applyRaw(board: Board, move: Move): Board {
  const next = new Map(board);
  const piece = next.get(move.from)!;
  next.delete(move.from);
  next.set(move.to, piece);
  return next;
}

export function legalMoves(board: Board, side: Side): Move[] {
  const moves: Move[] = [];
  for (const [pos, p] of board) {
    if (p.side !== side) continue;
    for (const to of pseudoMoves(board, pos)) {
      const next = applyRaw(board, { from: pos, to });
      if (!isInCheck(next, side) && !kingsFacing(next)) moves.push({ from: pos, to });
    }
  }
  return moves;
}

export function isLegalMove(board: Board, side: Side, move: Move): boolean {
  const p = board.get(move.from);
  if (!p || p.side !== side) return false;
  return legalMoves(board, side).some((m) => m.from === move.from && m.to === move.to);
}

export interface MoveOutcome {
  board: Board;
  revealedType: PieceType | null;
  captured: Piece | null;
}

/** 执行合法走法：移动的暗子立即翻开；被吃的棋子以真实身份返回 */
export function applyMove(board: Board, move: Move): MoveOutcome {
  const next = new Map(board);
  const piece = next.get(move.from)!;
  const captured = next.get(move.to) ?? null;
  next.delete(move.from);
  const revealedType = piece.revealed ? null : piece.trueType;
  next.set(move.to, { ...piece, revealed: true });
  return { board: next, revealedType, captured };
}
