'use client';

import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
} from 'react';
import { call } from './bridge';
import { EMPTY_SNAPSHOT, type Snapshot } from './types';

/** stale：曾經連上、現在斷線。頁面留著，打到一半的字才不會不見 */
type Status = 'loading' | 'ok' | 'stale' | 'disconnected';

type Store = {
  status: Status;
  data: Snapshot;
  error: string | null;
  refresh: () => Promise<void>;
  /** 呼叫擴充的 RPC，成功後自動重新載入。回傳有沒有成功，沒成功就不要清掉使用者填的內容 */
  act: (type: string, payload?: unknown, options?: { quiet?: boolean }) => Promise<boolean>;
};

const Ctx = createContext<Store | null>(null);

const POLL_MS = 5000;

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [data, setData] = useState<Snapshot>(EMPTY_SNAPSHOT);
  const [error, setError] = useState<string | null>(null);
  const running = useRef<Promise<void> | null>(null);
  const again = useRef(false);

  const refresh = useCallback((): Promise<void> => {
    // 正在讀的那份可能是寫入之前的，所以排一次重讀，等到最新的才算完成
    if (running.current) { again.current = true; return running.current; }
    running.current = (async () => {
      do {
        again.current = false;
        try {
          const snap = await call<Snapshot>('getAll');
          setData({ ...EMPTY_SNAPSHOT, ...snap });
          setStatus('ok');
          setError(null);
        } catch (e) {
          setStatus((s) => (s === 'ok' || s === 'stale' ? 'stale' : 'disconnected'));
          setError(e instanceof Error ? e.message : String(e));
        }
      } while (again.current);
      running.current = null;
    })();
    return running.current;
  }, []);

  const act = useCallback<Store['act']>(async (type, payload, { quiet = false } = {}) => {
    try {
      await call(type, payload);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(message);
      // 擴充拒絕了這次操作（例如專案掛成迴圈、備份檔格式不符），不能靜靜失敗
      if (!quiet) alert(`操作沒有成功：${message}`);
      return false;
    }
    await refresh();
    return true;
  }, [refresh]);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, POLL_MS);
    const onFocus = () => refresh();
    window.addEventListener('focus', onFocus);
    return () => { clearInterval(id); window.removeEventListener('focus', onFocus); };
  }, [refresh]);

  const value = useMemo(
    () => ({ status, data, error, refresh, act }),
    [status, data, error, refresh, act],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore(): Store {
  const c = useContext(Ctx);
  if (!c) throw new Error('useStore 必須放在 StoreProvider 裡面');
  return c;
}
