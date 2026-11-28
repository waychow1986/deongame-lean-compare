import { useEffect, useRef } from 'react';
import { api, ApiFailure } from './api';

/** 长轮询：带上已知版本等待变化，出错 1 秒后重试（TD-004） */
export function usePoll<T extends { version: number }>(
  path: string | null,
  onData: (d: T) => void,
  onError?: (e: ApiFailure) => void,
): void {
  const cb = useRef(onData);
  const ecb = useRef(onError);
  cb.current = onData;
  ecb.current = onError;
  useEffect(() => {
    if (!path) return;
    const ctrl = new AbortController();
    let version: number | undefined;
    let stopped = false;
    (async () => {
      while (!stopped) {
        try {
          const q = version === undefined ? '' : `${path.includes('?') ? '&' : '?'}sinceVersion=${version}&waitMs=20000`;
          const d = await api<T>('GET', path + q, undefined, ctrl.signal);
          version = d.version;
          cb.current(d);
        } catch (e) {
          if (stopped) return;
          if (e instanceof ApiFailure) {
            ecb.current?.(e);
            if (e.status === 401 || e.status === 403 || e.status === 404) return;
          }
          await new Promise((r) => setTimeout(r, 1000));
        }
      }
    })();
    return () => {
      stopped = true;
      ctrl.abort();
    };
  }, [path]);
}
