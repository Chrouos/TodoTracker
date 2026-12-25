'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * 計時中邊打邊存的欄位：先留在本地，停 500ms 才寫回擴充。
 * 還有字沒存完之前不吃遠端的值，否則 5 秒輪詢會把打到一半的字蓋掉。
 */
export function useLiveField(remote: string, entryId: string | undefined, save: (value: string) => Promise<boolean>) {
  const [value, setValue] = useState(remote);
  const [flag, setFlag] = useState('');
  const pending = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);
  const saveRef = useRef(save);
  saveRef.current = save;

  // 換了一筆計時：上一筆沒存完的字不能寫進新的這筆
  useEffect(() => {
    clearTimeout(timer.current);
    pending.current = null;
    setFlag('');
  }, [entryId]);

  useEffect(() => {
    if (pending.current === null) setValue(remote);
  }, [remote, entryId]);

  /** 立刻存。成功或沒東西要存回 true */
  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    const text = pending.current;
    if (text === null) return true;
    const ok = await saveRef.current(text);
    if (ok && pending.current === text) pending.current = null; // 存的期間又打了字，就留給下一次
    if (!ok && mounted.current) timer.current = setTimeout(flush, 3000);
    setFlag(!ok ? '還沒存到，連上後會再試' : pending.current === null ? '已存' : '…');
    return ok;
  }, []);

  const set = (text: string) => {
    setValue(text);
    pending.current = text;
    setFlag('…');
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 500);
  };

  // 切到別頁時元件會卸載，把最後幾個字送出去
  useEffect(() => {
    mounted.current = true;
    // 重新整理或關掉分頁時 React 不會卸載元件，改聽頁面隱藏
    const onHide = () => { if (document.hidden) flush(); };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      mounted.current = false;
      flush();
    };
  }, [flush]);

  return { value, set, flush, flag };
}
