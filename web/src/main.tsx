import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { MeResponse } from '../../shared/api';
import { api, ApiFailure, navigate } from './api';
import { AuthPage } from './AuthPage';
import { Lobby } from './Lobby';
import { RoomPage } from './RoomPage';
import './style.css';

function App() {
  const [path, setPath] = useState(window.location.pathname);
  const [me, setMe] = useState<MeResponse | null | undefined>(undefined);
  const [flash, setFlash] = useState<string | null>(null);

  useEffect(() => {
    const on = () => setPath(window.location.pathname);
    window.addEventListener('popstate', on);
    return () => window.removeEventListener('popstate', on);
  }, []);

  const refreshMe = useCallback(async () => {
    try {
      setMe(await api<MeResponse>('GET', '/api/me'));
    } catch (e) {
      if (e instanceof ApiFailure && e.status === 401) setMe(null);
      else throw e;
    }
  }, []);

  useEffect(() => {
    void refreshMe();
  }, [refreshMe]);

  if (me === undefined) return <main className="center">加载中…</main>;

  const isAuthPage = path === '/login' || path === '/register';
  if (!me && !isAuthPage) {
    navigate('/login');
    return null;
  }
  if (me && (isAuthPage || path === '/')) {
    navigate(me.currentRoomId ? `/rooms/${me.currentRoomId}` : '/lobby');
    return null;
  }

  if (path === '/login' || path === '/register') {
    return (
      <AuthPage
        mode={path === '/login' ? 'login' : 'register'}
        flash={flash}
        onRegistered={() => {
          setFlash('注册成功，请登录');
          navigate('/login');
        }}
        onLoggedIn={(m) => {
          setFlash(null);
          setMe(m);
          navigate(m.currentRoomId ? `/rooms/${m.currentRoomId}` : '/lobby');
        }}
      />
    );
  }

  const roomMatch = path.match(/^\/rooms\/([0-9a-f-]+)$/);
  if (roomMatch && me) {
    return <RoomPage key={roomMatch[1]} roomId={roomMatch[1]} me={me} onLeft={async () => { await refreshMe(); navigate('/lobby'); }} refreshMe={refreshMe} />;
  }
  if (me && me.currentRoomId && path === '/lobby') {
    // 已在房间中：回到对局（断线重登，FR-R04）
    navigate(`/rooms/${me.currentRoomId}`);
    return null;
  }
  return (
    <Lobby
      me={me!}
      refreshMe={refreshMe}
      onLogout={async () => {
        await api('POST', '/api/auth/logout', {});
        setMe(null);
        navigate('/login');
      }}
      onEnterRoom={async (roomId) => {
        await refreshMe();
        navigate(`/rooms/${roomId}`);
      }}
    />
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
