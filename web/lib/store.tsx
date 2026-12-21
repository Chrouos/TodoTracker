'use client';

import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
} from 'react';
import { call } from './bridge';
import { EMPTY_SNAPSHOT, type Snapshot } from './types';

type Status = 'loading' | 'ok' | 'disconnected';

type Store = {
  status: Status;
  data: Snapshot;
  error: string | null;
  refresh: () => Promise<void>;
  /** 呼叫擴充的 RPC，成功後自動重新載入；失敗時顯示錯誤並回傳 null */
  act: <T = unknown>(type: string, payload?: unknown) => Promise<T | null>;
  /**
   * 跟 act 一樣，但失敗時丟出錯誤。表單送出用這個：失敗就停在原地，
   * 不清空使用者輸入、也不顯示「已儲存」。（RPC 成功時也可能回傳 null，不能拿 null 判斷失敗）
   */
  actOrThrow: <T = unknown>(type: string, payload?: unknown) => Promise<T>;
  /** 底部短暫提示；帶 action 時多一顆按鈕（例如「復原」） */
  notify: (message: string, action?: ToastAction) => void;
  /** 刪除紀錄並提供復原，跟擴充一樣不先跳確認 */
  removeEntry: (id: string) => Promise<void>;
};

type ToastAction = { label: string; run: () => unknown };
type Toast = { id: number; message: string; action?: ToastAction };

const TOAST_MS = 1500;
const TOAST_ACTION_MS = 6000;

const Ctx = createContext<Store | null>(null);

const POLL_MS = 5000;

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [data, setData] = useState<Snapshot>(EMPTY_SNAPSHOT);
  const [error, setError] = useState<string | null>(null);
  // 寫入失敗的訊息要一直留著，不能被下一次輪詢成功清掉
  const [actionError, setActionError] = useState<string | null>(null);
  const busy = useRef(false);
  // 輪詢中又有人要求重新載入（例如寫入後），等這輪結束再抓一次，免得讀到寫入前的資料
  const again = useRef(false);
  // 內容沒變就不換 data，免得每 5 秒整頁重算
  const lastSnap = useRef('');
  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = useCallback(async () => {
    if (busy.current) {
      again.current = true;
      return;
    }
    busy.current = true;
    try {
      do {
        again.current = false;
        try {
          const snap = await call<Snapshot>('getAll');
          const json = JSON.stringify(snap);
          if (json !== lastSnap.current) {
            lastSnap.current = json;
            setData({ ...EMPTY_SNAPSHOT, ...snap });
          }
          setStatus('ok');
          setError(null);
        } catch (e) {
          setStatus('disconnected');
          setError(e instanceof Error ? e.message : String(e));
        }
      } while (again.current);
    } finally {
      busy.current = false;
    }
  }, []);

  const actOrThrow = useCallback(
    async <T,>(type: string, payload?: unknown): Promise<T> => {
      try {
        const r = await call<T>(type, payload);
        await refresh();
        return r;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        setError(message);
        setActionError(message);
        throw e;
      }
    },
    [refresh],
  );

  const act = useCallback(
    async <T,>(type: string, payload?: unknown): Promise<T | null> => {
      try {
        return await actOrThrow<T>(type, payload);
      } catch {
        return null;
      }
    },
    [actOrThrow],
  );

  const notify = useCallback((message: string, action?: ToastAction) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    const id = Date.now();
    setToast({ id, message, action });
    toastTimer.current = setTimeout(
      () => setToast((current) => (current?.id === id ? null : current)),
      action ? TOAST_ACTION_MS : TOAST_MS,
    );
  }, []);

  const removeEntry = useCallback(async (id: string) => {
    try { await actOrThrow('deleteEntry', { id }); } catch { return; }
    notify('已刪除紀錄', { label: '復原', run: () => act('restoreEntry', { id }) });
  }, [act, actOrThrow, notify]);

  useEffect(() => {
    refresh();
    // 分頁在背景時不輪詢，切回來立刻補抓
    const id = setInterval(() => { if (!document.hidden) refresh(); }, POLL_MS);
    const onFocus = () => refresh();
    const onVisible = () => { if (!document.hidden) refresh(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(id);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  const value = useMemo(
    () => ({ status, data, error, refresh, act, actOrThrow, notify, removeEntry }),
    [status, data, error, refresh, act, actOrThrow, notify, removeEntry],
  );

  return (
    <Ctx.Provider value={value}>
      {children}
      {toast && !actionError && (
        <div className="app-toast" role="status">
          <span>{toast.message}</span>
          {toast.action && (
            <button type="button" className="btn-sm" onClick={() => {
              const { run } = toast.action!;
              setToast(null);
              void run();
            }}>{toast.action.label}</button>
          )}
        </div>
      )}
      {actionError && (
        <div className="action-error" role="alert">
          <span>沒有儲存成功：{actionError}</span>
          <button type="button" className="btn-sm" onClick={() => setActionError(null)}>關閉</button>
        </div>
      )}
    </Ctx.Provider>
  );
}

export function useStore(): Store {
  const c = useContext(Ctx);
  if (!c) throw new Error('useStore 必須放在 StoreProvider 裡面');
  return c;
}
