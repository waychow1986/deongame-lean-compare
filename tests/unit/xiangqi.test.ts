import { describe, expect, it } from 'vitest';
import {
  applyMove, Board, HiddenLayout, initialBoard, isInCheck, isLegalMove, isValidLayout, legalMoves,
  Piece, PieceType, pseudoMoves, randomLayout, Side,
} from '../../shared/xiangqi.js';

const standard = (side: Side): HiddenLayout => {
  const l = randomLayout(side, () => 0);
  // 按位置类型摆成正常开局
  const types: Record<string, PieceType> = {
    a: 'rook', i: 'rook', b: 'horse', h: 'horse', c: 'elephant', g: 'elephant', d: 'advisor', f: 'advisor',
  };
  for (const pos of Object.keys(l)) {
    const rank = Number(pos[1]);
    l[pos] = rank === 3 || rank === 6 ? 'pawn' : rank === 2 || rank === 7 ? 'cannon' : types[pos[0]];
  }
  return l;
};

function board(pieces: Record<string, Partial<Piece> & { side: Side; trueType: PieceType }>): Board {
  const b: Board = new Map();
  for (const [pos, p] of Object.entries(pieces)) {
    b.set(pos, { revealed: true, originPos: pos, ...p });
  }
  return b;
}

const kings = {
  e0: { side: 'red' as Side, trueType: 'king' as PieceType },
  d9: { side: 'black' as Side, trueType: 'king' as PieceType },
};

describe('揭棋开局', () => {
  it('将帅明示，其余 30 子为暗子', () => {
    const b = initialBoard({ red: randomLayout('red', (n) => n - 1), black: randomLayout('black', () => 0) });
    expect(b.size).toBe(32);
    expect(b.get('e0')).toMatchObject({ trueType: 'king', revealed: true });
    expect(b.get('e9')).toMatchObject({ trueType: 'king', revealed: true });
    expect([...b.values()].filter((p) => !p.revealed)).toHaveLength(30);
  });

  it('随机布局身份数量正确，且不同随机源产生不同布局', () => {
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    const a = randomLayout('red', rnd);
    const b = randomLayout('red', rnd);
    expect(isValidLayout('red', a)).toBe(true);
    expect(a).not.toEqual(b);
  });

  it('布局校验拒绝数量不符', () => {
    const l = standard('red');
    l.a0 = 'horse';
    expect(isValidLayout('red', l)).toBe(false);
    expect(isValidLayout('black', standard('red'))).toBe(false);
  });
});

describe('暗子按位置类型走（AC-5）', () => {
  // 红方全部是“炮”身份，用于确认走法只看位置
  const allCannon: HiddenLayout = Object.fromEntries(Object.keys(standard('red')).map((p) => [p, 'cannon']));
  const b = initialBoard({ red: allCannon as HiddenLayout, black: standard('black') });

  it('马位暗子走马步', () => {
    expect(pseudoMoves(b, 'b0').sort()).toEqual(['a2', 'c2']);
  });
  it('马位暗子受蹩马腿限制', () => {
    const b2 = new Map(b);
    b2.set('b1', { side: 'red', trueType: 'rook', revealed: true, originPos: 'b1' });
    expect(pseudoMoves(b2, 'b0')).toEqual([]);
  });
  it('炮位暗子按炮走：隔子吃', () => {
    const moves = pseudoMoves(b, 'b2');
    expect(moves).toContain('b9'); // 隔 b7 吃 b9
    expect(moves).not.toContain('b7');
    expect(moves).toContain('b6');
  });
  it('车位暗子直线走，不能越子', () => {
    expect(pseudoMoves(b, 'a0').sort()).toEqual(['a1', 'a2']);
  });
  it('相位暗子走田字且不过河', () => {
    expect(pseudoMoves(b, 'c0').sort()).toEqual(['a2', 'e2']);
  });
  it('仕位暗子只在九宫内斜走', () => {
    expect(pseudoMoves(b, 'd0')).toEqual(['e1']);
  });
  it('兵位暗子只能向前一格', () => {
    expect(pseudoMoves(b, 'c3')).toEqual(['c4']);
    expect(pseudoMoves(b, 'c6')).toEqual(['c5']);
  });
  it('不符合走法的移动不合法', () => {
    expect(isLegalMove(b, 'red', { from: 'b0', to: 'b1' })).toBe(false);
    expect(isLegalMove(b, 'red', { from: 'b0', to: 'c2' })).toBe(true);
  });
});

describe('翻开后按真实身份走（AC-6、AC-7）', () => {
  it('暗子走一步后翻开，并按真实身份移动', () => {
    const red = standard('red');
    red.b0 = 'rook';
    red.a0 = 'horse';
    const b = initialBoard({ red, black: standard('black') });
    const out = applyMove(b, { from: 'b0', to: 'c2' });
    expect(out.revealedType).toBe('rook');
    expect(out.board.get('c2')).toMatchObject({ revealed: true, trueType: 'rook' });
    expect(pseudoMoves(out.board, 'c2')).toContain('d2'); // 车横走
  });

  it('吃掉暗子时返回其真实身份', () => {
    const b = board({
      ...kings,
      a5: { side: 'red', trueType: 'rook' },
      a6: { side: 'black', trueType: 'cannon', revealed: false, originPos: 'a6' },
    });
    const out = applyMove(b, { from: 'a5', to: 'a6' });
    expect(out.captured?.trueType).toBe('cannon');
  });

  it('翻开的士在对方半场斜走一格、不受九宫限制', () => {
    const b = board({ ...kings, a7: { side: 'red', trueType: 'advisor' } });
    expect(pseudoMoves(b, 'a7').sort()).toEqual(['b6', 'b8']);
  });

  it('翻开的象可过河走田字，受塞象眼限制', () => {
    const b = board({ ...kings, c4: { side: 'red', trueType: 'elephant' }, b5: { side: 'black', trueType: 'pawn' } });
    expect(pseudoMoves(b, 'c4').sort()).toEqual(['a2', 'e2', 'e6']);
  });

  it('翻开的兵过河后可横走，不能后退', () => {
    const b = board({ ...kings, c5: { side: 'red', trueType: 'pawn' } });
    expect(pseudoMoves(b, 'c5').sort()).toEqual(['b5', 'c6', 'd5']);
  });
});

describe('将军与终局', () => {
  it('将帅不能照面', () => {
    const b = board({
      e0: { side: 'red', trueType: 'king' }, e9: { side: 'black', trueType: 'king' },
      e5: { side: 'red', trueType: 'rook' },
    });
    expect(isLegalMove(b, 'red', { from: 'e5', to: 'a5' })).toBe(false);
    expect(isLegalMove(b, 'red', { from: 'e5', to: 'e6' })).toBe(true);
  });

  it('暗子按位置类型计算将军', () => {
    // 黑方 b7 炮位暗子隔 b2... 构造：红帅 e0，黑方炮位暗子 h7? 使用车位暗子 a9 与红帅同列不可能，改用自定义
    const b = board({
      d0: { side: 'red', trueType: 'king' },
      e9: { side: 'black', trueType: 'king' },
      d9: { side: 'black', trueType: 'pawn', revealed: false, originPos: 'a9' }, // 不可能但用于测试“按位置类型车”
    });
    // originPos a9 => 车位，按车计算将军
    expect(isInCheck(b, 'red')).toBe(true);
  });

  it('将死时无合法走法', () => {
    const b = board({
      e0: { side: 'red', trueType: 'king' },
      d9: { side: 'black', trueType: 'king' },
      a0: { side: 'black', trueType: 'rook' },
      a1: { side: 'black', trueType: 'rook' },
    });
    expect(isInCheck(b, 'red')).toBe(true);
    expect(legalMoves(b, 'red')).toEqual([]);
  });

  it('困毙：未被将军且无合法走法', () => {
    const b = board({
      d0: { side: 'red', trueType: 'king' },
      f9: { side: 'black', trueType: 'king' },
      e5: { side: 'black', trueType: 'rook' },
      a1: { side: 'black', trueType: 'rook' },
    });
    expect(isInCheck(b, 'red')).toBe(false);
    expect(legalMoves(b, 'red')).toEqual([]);
  });
});
