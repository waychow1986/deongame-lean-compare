import { useState } from 'react';
import type { RoomView, XiangqiPieceView } from '../../shared/api';
import type { PieceType, Side } from '../../shared/xiangqi';

const NAMES: Record<Side, Record<PieceType, string>> = {
  red: { king: '帅', rook: '车', horse: '马', elephant: '相', advisor: '仕', cannon: '炮', pawn: '兵' },
  black: { king: '将', rook: '车', horse: '马', elephant: '象', advisor: '士', cannon: '炮', pawn: '卒' },
};
const SIDE = { red: '红', black: '黑' } as const;
const REASON: Record<string, string> = {
  checkmate: '将死', stalemate: '无子可走', resign: '认输', leave: '离开房间', draw: '双方同意和棋',
};

interface Props {
  view: RoomView;
  call: (method: string, path: string, body?: unknown) => Promise<boolean>;
}

function describe(p: XiangqiPieceView | undefined): string {
  if (!p) return '空';
  if (!p.revealed) return `${SIDE[p.side]}方暗子`;
  return `${SIDE[p.side]}${NAMES[p.side][p.type!]}`;
}

export function XiangqiBoard({ view, call }: Props) {
  const x = view.xiangqi!;
  const [selected, setSelected] = useState<string | null>(null);
  const [iOffered, setIOffered] = useState(false);
  const byPos = new Map(x.pieces.map((p) => [p.pos, p]));
  const targets = new Set(selected ? x.legalMoves.filter((m) => m.from === selected).map((m) => m.to) : []);
  const movable = new Set(x.legalMoves.map((m) => m.from));
  const flip = x.mySide === 'black';
  const ranks = flip ? [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] : [9, 8, 7, 6, 5, 4, 3, 2, 1, 0];
  const files = flip ? [8, 7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7, 8];
  const opp = x.mySide === 'red' ? 'black' : 'red';

  const click = async (pos: string) => {
    if (selected && targets.has(pos)) {
      setSelected(null);
      await call('POST', '/xiangqi/move', { from: selected, to: pos });
      return;
    }
    const p = byPos.get(pos);
    if (p && p.side === x.mySide && x.status === 'playing') setSelected(selected === pos ? null : pos);
    else if (selected) {
      // 不在可走位置：交给服务端判定，显示“不符合走法”
      const from = selected;
      setSelected(null);
      await call('POST', '/xiangqi/move', { from, to: pos });
    }
  };

  let status: string;
  if (x.status === 'waiting') status = '等待对手加入';
  else if (x.status === 'finished' && x.result) {
    const r = x.result;
    status = r.winner ? `${r.winner === 'red' ? '红方胜' : '黑方胜'}（${REASON[r.reason]}）` : '和棋';
    const mine = r.scoreChanges?.find((c) => c.username === view.me.username);
    if (mine) status += `，积分 ${mine.delta > 0 ? '+' : ''}${mine.delta}（${mine.score}）`;
  } else if (x.drawOffer === opp) status = '对方提出求和';
  else if (x.drawOffer === x.mySide) status = '已提出求和，等待对方回应';
  else if (x.botThinking) status = '电脑思考中';
  else {
    status = x.turn === x.mySide ? '轮到你走棋' : '轮到对方走棋';
    if (x.lastDrawDeclined && iOffered) status = `对方拒绝了求和，${status}`;
  }
  if (x.status === 'playing' && x.inCheck === x.mySide && !x.drawOffer) status += '（将军！）';

  const lastFrom = x.lastMove?.from;
  const lastTo = x.lastMove?.to;
  const playerName = (s: Side) => (x[s] ? x[s]!.username : '等待加入');

  return (
    <div className="xq">
      <div className="players">
        <span className="red">红方：{playerName('red')}{x.mySide === 'red' ? '（你）' : ''}</span>
        <span className="black">黑方：{playerName('black')}{x.mySide === 'black' ? '（你）' : ''}</span>
      </div>
      <div role="status" aria-label="对局状态" className="status">{status}</div>
      <div role="grid" aria-label="棋盘" className="board">
        {ranks.map((r) => (
          <div role="row" key={r} className={`brow ${r === (flip ? 4 : 5) ? 'river' : ''}`}>
            {files.map((f) => {
              const pos = `${'abcdefghi'[f]}${r}`;
              const p = byPos.get(pos);
              const cls = [
                'cell',
                p ? `piece ${p.side}` : '',
                p && !p.revealed ? 'hidden' : '',
                selected === pos ? 'sel' : '',
                targets.has(pos) ? 'target' : '',
                pos === lastFrom || pos === lastTo ? 'last' : '',
                movable.has(pos) ? 'movable' : '',
              ].join(' ');
              return (
                <div role="gridcell" key={pos} className="gcell">
                  <button type="button" className={cls} aria-label={`${pos} ${describe(p)}`} aria-pressed={selected === pos} onClick={() => click(pos)}>
                    {p ? (p.revealed ? NAMES[p.side][p.type!] : '?') : targets.has(pos) ? '·' : ''}
                  </button>
                </div>
              );
            })}
          </div>
        ))}
      </div>
      {x.lastMove && (
        <p className="muted">
          上一步：{x.lastMove.from} → {x.lastMove.to}
          {x.lastMove.revealedType ? `，翻开为${NAMES[x.turn === 'red' ? 'black' : 'red'][x.lastMove.revealedType]}` : ''}
        </p>
      )}
      <div className="buttons">
        {x.status === 'playing' && x.drawOffer === opp ? (
          <>
            <button type="button" className="primary" onClick={() => call('POST', '/xiangqi/draw-response', { accept: true })}>同意求和</button>
            <button type="button" onClick={() => call('POST', '/xiangqi/draw-response', { accept: false })}>拒绝求和</button>
          </>
        ) : null}
        <button type="button" disabled={x.status !== 'playing' || !!x.drawOffer} onClick={async () => { setIOffered(true); await call('POST', '/xiangqi/draw-offer'); }}>提出求和</button>
        <button type="button" className="danger" disabled={x.status !== 'playing'} onClick={() => call('POST', '/xiangqi/resign')}>认输</button>
      </div>
      <section className="captured-wrap">
        <h2>被吃棋子</h2>
        <ul aria-label="被吃棋子" className="captured">
          {x.captured.map((c, i) => (
            <li key={i} className={c.side}>{NAMES[c.side][c.type]}{c.wasHidden ? '（暗）' : ''}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}
