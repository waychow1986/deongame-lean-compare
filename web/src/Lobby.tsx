import { useState } from 'react';
import type { LobbyResponse, MeResponse, RoomView } from '../../shared/api';
import { api, ApiFailure } from './api';
import { usePoll } from './usePoll';

interface Props {
  me: MeResponse;
  refreshMe: () => Promise<void>;
  onLogout: () => void;
  onEnterRoom: (roomId: string) => void;
}

export function Lobby({ me, refreshMe, onLogout, onEnterRoom }: Props) {
  const [lobby, setLobby] = useState<LobbyResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  usePoll<LobbyResponse>('/api/lobby', setLobby, (e) => {
    if (e.status === 401) void refreshMe();
  });

  const run = async (fn: () => Promise<string>) => {
    setError(null);
    try {
      onEnterRoom(await fn());
    } catch (e) {
      setError(e instanceof ApiFailure ? e.message : '网络错误，请重试');
      if (e instanceof ApiFailure && e.code === 'ALREADY_IN_ROOM') void refreshMe();
    }
  };
  const create = (body: object) => run(async () => (await api<{ roomId: string }>('POST', '/api/rooms', body)).roomId);
  const join = (roomId: string) => run(async () => {
    await api<{ state: RoomView }>('POST', `/api/rooms/${roomId}/join`, {});
    return roomId;
  });

  return (
    <main className="page">
      <header className="topbar">
        <h1>对战游戏大厅</h1>
        <button type="button" onClick={onLogout}>退出登录</button>
      </header>
      <section aria-label="我的信息" className="card me">
        <div>用户名：{me.user.username}</div>
        <div>积分：<span role="status" aria-label="我的积分">{me.user.score}</span></div>
        <div>筹码：<span role="status" aria-label="我的筹码" className={me.user.chips < 0 ? 'neg' : ''}>{me.user.chips}</span></div>
      </section>
      <section className="card actions">
        <button type="button" className="primary" onClick={() => create({ game: 'xiangqi', mode: 'pvp' })}>创建象棋联机房间</button>
        <button type="button" className="primary" onClick={() => create({ game: 'xiangqi', mode: 'pve' })}>创建象棋人机房间</button>
        <button type="button" className="primary" onClick={() => create({ game: 'poker' })}>创建德州扑克房间</button>
      </section>
      {error && <div role="alert" className="alert error">{error}</div>}
      <section className="card">
        <h2>可加入的房间</h2>
        <ul aria-label="房间列表" className="rooms">
          {lobby?.rooms.map((r) => (
            <li key={r.roomId}>
              <span className="tag">{r.game === 'xiangqi' ? '中国象棋盲棋' : '德州扑克'}</span>
              <span>{r.playerCount}/{r.capacity} 人</span>
              <span>房主：{r.hostUsername}</span>
              <button type="button" onClick={() => join(r.roomId)}>加入</button>
            </li>
          ))}
        </ul>
        {lobby && lobby.rooms.length === 0 && <p className="muted">暂时没有可加入的房间，创建一个吧。</p>}
      </section>
    </main>
  );
}
