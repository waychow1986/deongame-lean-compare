import { useEffect, useState } from 'react';
import type { RoomView } from '../../shared/api';

const SUIT: Record<string, string> = { s: '♠', h: '♥', d: '♦', c: '♣' };
const RANK_TEXT: Record<string, string> = {
  'high-card': '高牌', pair: '一对', 'two-pair': '两对', 'three-of-a-kind': '三条', straight: '顺子',
  flush: '同花', 'full-house': '葫芦', 'four-of-a-kind': '四条', 'straight-flush': '同花顺',
};
const ACTION_TEXT: Record<string, string> = {
  fold: '弃牌', check: '过牌', call: '跟注', bet: '下注', raise: '加注', allin: '全下', sb: '小盲', bb: '大盲',
};
const STREET_TEXT: Record<string, string> = { preflop: '翻牌前', flop: '翻牌', turn: '转牌', river: '河牌', showdown: '摊牌' };

function cardText(c: string): string {
  return `${c[0] === 'T' ? '10' : c[0]}${SUIT[c[1]]}`;
}

function Card({ c }: { c: string | null }) {
  if (!c) return <span className="pcard back">暗牌</span>;
  const red = c[1] === 'h' || c[1] === 'd';
  return <span className={`pcard ${red ? 'redsuit' : ''}`}>{cardText(c)}</span>;
}

interface Props {
  view: RoomView;
  call: (method: string, path: string, body?: unknown) => Promise<boolean>;
}

export function PokerTable({ view, call }: Props) {
  const p = view.poker!;
  const a = p.myActions;
  const [amount, setAmount] = useState<number>(a?.minTo ?? p.bigBlind);
  useEffect(() => {
    if (a) setAmount(a.minTo);
  }, [a?.minTo, p.handNumber, p.street]);
  const isHost = view.hostUsername === view.me.username;
  const between = p.handStatus !== 'in-hand';
  const showdownBySeat = new Map((p.handStatus === 'result' ? p.lastHand?.showdown ?? [] : []).map((s) => [s.seat, s]));

  let status: string;
  if (p.handStatus === 'waiting') status = p.seats.length < 2 ? '等待开始（至少 2 名玩家）' : '等待开始';
  else if (p.handStatus === 'in-hand') {
    if (a) status = '轮到你行动';
    else {
      const who = p.seats.find((s) => s.seat === p.toActSeat);
      status = who ? `等待 ${who.username} 行动` : '发牌中';
    }
  } else {
    const lh = p.lastHand;
    const winners = lh?.potResults.flatMap((r) => r.winners.map((w) => `${w.username} 赢得 ${w.amount}`)).join('，') ?? '';
    const mine = lh?.net.find((n) => n.username === view.me.username);
    status = `本手结束：${winners}`;
    if (mine) status += `；你本手 ${mine.net >= 0 ? '+' : ''}${mine.net}${mine.balance !== null ? `，余额 ${mine.balance}` : ''}`;
  }

  const potTotal = p.pots.reduce((s, x) => s + x.amount, 0);

  return (
    <div className="poker">
      <div role="status" aria-label="牌局状态" className="status">{status}</div>
      <section aria-label="牌桌" className="table">
        <div className="boardcards">
          <div className="muted">
            第 {p.handNumber} 手{p.street ? ` · ${STREET_TEXT[p.street]}` : ''} · 盲注 {p.smallBlind}/{p.bigBlind} · 每手上桌 {p.buyIn}
          </div>
          <div className="cards">
            {(p.handStatus === 'result' ? p.lastHand?.board ?? [] : p.board).map((c) => <Card key={c} c={c} />)}
          </div>
          {p.handStatus === 'in-hand' && <div>底池：{potTotal}{p.pots.length > 1 ? `（主池 ${p.pots[0].amount}，边池 ${p.pots.slice(1).map((x) => x.amount).join('、')}）` : ''}</div>}
        </div>
        <div className="seats">
          {p.seats.map((s) => {
            const sd = showdownBySeat.get(s.seat);
            const net = p.handStatus === 'result' ? p.lastHand?.net.find((n) => n.seat === s.seat) : undefined;
            const cards = sd ? sd.holeCards : s.holeCards;
            return (
              <div role="group" aria-label={`座位 ${s.seat} ${s.username}`} key={s.seat}
                className={`seat ${p.toActSeat === s.seat ? 'toact' : ''} ${s.folded ? 'folded' : ''} ${s.username === view.me.username ? 'mine' : ''}`}>
                <div className="sname">
                  {s.username}{s.isBot ? '（电脑）' : ''}
                  {p.dealerSeat === s.seat && <span className="badge">庄</span>}
                  {p.smallBlindSeat === s.seat && <span className="badge">小盲</span>}
                  {p.bigBlindSeat === s.seat && <span className="badge">大盲</span>}
                </div>
                {s.balance !== null && <div className="muted">余额 <span className={s.balance < 0 ? 'neg' : ''}>{s.balance}</span></div>}
                {s.inHand ? (
                  <>
                    <div>筹码 {s.stack} · 本轮下注 {s.betThisStreet}</div>
                    <div className="cards">
                      {cards ? cards.map((c) => <Card key={c} c={c} />) : s.folded ? <span className="muted">已弃牌</span> : <><Card c={null} /><Card c={null} /></>}
                    </div>
                    <div className="muted">{s.lastAction ? ACTION_TEXT[s.lastAction] : ''}{s.allIn ? '（全下）' : ''}</div>
                  </>
                ) : (
                  <div className="muted">{p.handStatus === 'in-hand' ? '等待下一手' : ''}</div>
                )}
                {sd && <div>{RANK_TEXT[sd.handRank]}：{sd.holeCards.map(cardText).join(' ')}</div>}
                {net && <div className={net.net < 0 ? 'neg' : 'pos'}>本手 {net.net >= 0 ? '+' : ''}{net.net}</div>}
                {isHost && s.isBot && between && (
                  <button type="button" onClick={() => call('DELETE', `/poker/bots/${s.seat}`)}>移除电脑</button>
                )}
              </div>
            );
          })}
        </div>
      </section>
      {p.handStatus === 'in-hand' && p.seats.some((s) => s.username === view.me.username && s.inHand) && (
        <div className="buttons">
          <button type="button" disabled={!a?.canFold} onClick={() => call('POST', '/poker/action', { type: 'fold' })}>弃牌</button>
          <button type="button" disabled={!a?.canCheck} onClick={() => call('POST', '/poker/action', { type: 'check' })}>过牌</button>
          <button type="button" disabled={!a?.canCall} onClick={() => call('POST', '/poker/action', { type: 'call' })}>跟注 {a?.callAmount ?? 0}</button>
          <label className="amount">
            <span>金额</span>
            <input type="number" aria-label="金额" min={a?.minTo} max={a?.maxTo} step={1} value={amount}
              onChange={(e) => setAmount(Math.floor(Number(e.target.value)))} />
          </label>
          <button type="button" disabled={!a?.canBet} onClick={() => call('POST', '/poker/action', { type: 'bet', amount })}>下注</button>
          <button type="button" disabled={!a?.canRaise} onClick={() => call('POST', '/poker/action', { type: 'raise', amount })}>加注</button>
          <button type="button" className="danger" disabled={!a?.canAllIn} onClick={() => call('POST', '/poker/action', { type: 'allin' })}>全下</button>
        </div>
      )}
      {isHost && between && (
        <div className="buttons">
          <button type="button" className="primary" disabled={p.seats.length < 2} onClick={() => call('POST', '/poker/start')}>开始</button>
          <button type="button" disabled={p.seats.length >= view.capacity} onClick={() => call('POST', '/poker/bots')}>添加电脑</button>
        </div>
      )}
      {p.handStatus === 'result' && p.nextHandAt && <p className="muted">下一手即将自动开始…</p>}
    </div>
  );
}
