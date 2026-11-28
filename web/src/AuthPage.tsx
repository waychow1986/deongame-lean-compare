import { FormEvent, useState } from 'react';
import type { MeResponse } from '../../shared/api';
import { api, ApiFailure, navigate } from './api';

interface Props {
  mode: 'login' | 'register';
  flash: string | null;
  onRegistered: () => void;
  onLoggedIn: (me: MeResponse) => void;
}

export function AuthPage({ mode, flash, onRegistered, onLoggedIn }: Props) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isLogin = mode === 'login';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (isLogin) onLoggedIn(await api<MeResponse>('POST', '/api/auth/login', { username, password }));
      else {
        await api('POST', '/api/auth/register', { username, password });
        onRegistered();
      }
    } catch (err) {
      setError(err instanceof ApiFailure ? err.message : '网络错误，请重试');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="auth">
      <h1>对战游戏大厅</h1>
      <form className="card" onSubmit={submit} noValidate>
        <h2>{isLogin ? '登录' : '注册新账号'}</h2>
        {(error || (isLogin && flash)) && (
          <div role="alert" className={error ? 'alert error' : 'alert ok'}>{error ?? flash}</div>
        )}
        <label htmlFor="username">用户名</label>
        <input id="username" autoComplete="username" value={username} maxLength={40} onChange={(e) => setUsername(e.target.value)} />
        <label htmlFor="password">密码</label>
        <input id="password" type="password" autoComplete={isLogin ? 'current-password' : 'new-password'} value={password} onChange={(e) => setPassword(e.target.value)} />
        <button type="submit" className="primary" disabled={busy}>{isLogin ? '登录' : '注册'}</button>
        {isLogin ? (
          <a href="/register" onClick={(e) => { e.preventDefault(); navigate('/register'); }}>注册新账号</a>
        ) : (
          <a href="/login" onClick={(e) => { e.preventDefault(); navigate('/login'); }}>已有账号，去登录</a>
        )}
      </form>
    </main>
  );
}
