import { useState } from 'react';
import type { MeResponse, RoomView } from '../../shared/api';
import { api, ApiFailure } from './api';
import { PokerTable } from './PokerTable';
import { usePoll } from './usePoll';
import { XiangqiBoard } from './XiangqiBoard';

interface Props {
  roomId: string;
  me: MeResponse;
  onLeft: () => void;
  refreshMe: () => Promise<void>;
}

export function RoomPage({ roomId, onLeft, refreshMe }: Props) {
  const [view, setView] = useState<RoomView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [gone, setGone] = useState(false);

  usePoll<RoomView>(`/api/rooms/${roomId}/state`, (v) => setView((old) => (old && old.version > v.version ? old : v)), (e) => {
    if (e.status === 404 || e.status === 403) setGone(true);
    if (e.status === 401) void refreshMe();
  });

  /** 执行操作：响应中带最新视图 */
  const call = async (method: string, path: string, body?: unknown) => {
    setError(null);
    try {
      const v = await api<RoomView>(method, `/api/rooms/${roomId}${path}`, body ?? {});
      setView((old) => (old && old.version > v.version ? old : v));
      return true;
    } catch (e) {
      setError(e instanceof ApiFailure ? e.message : '网络错误，请重试');
      return false;
    }
  };

  const leave = async () => {
    try {
      await api('POST', `/api/rooms/${roomId}/leave`, {});
    } catch (e) {
      if (!(e instanceof ApiFailure) || (e.code !== 'ROOM_NOT_FOUND' && e.code !== 'NOT_IN_ROOM')) {
        setError(e instanceof ApiFailure ? e.message : '网络错误，请重试');
        return;
      }
    }
    onLeft();
  };

  if (gone) {
    return (
      <main className="page">
        <div role="alert" className="alert error">房间不存在或已关闭</div>
        <button type="button" onClick={onLeft}>返回大厅</button>
      </main>
    );
  }
  if (!view) return <main className="center">加载中…</main>;

  return (
    <main className="page">
      <header className="topbar">
        <h1>{view.game === 'xiangqi' ? `中国象棋盲棋${view.mode === 'pve' ? '（人机）' : ''}` : '德州扑克'}</h1>
        <button type="button" onClick={leave}>离开房间</button>
      </header>
      {error && <div role="alert" className="alert error">{error}</div>}
      {view.xiangqi && <XiangqiBoard view={view} call={call} />}
      {view.poker && <PokerTable view={view} call={call} />}
    </main>
  );
}
