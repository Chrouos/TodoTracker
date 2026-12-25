/**
 * autosave.js — 邊打邊存。停止打字一小段時間後才寫入。
 *
 * pending 代表「畫面上有還沒存完的字」：這段期間不能用儲存區的值蓋掉輸入框；
 * 反過來，沒有 pending 就代表畫面不比儲存區新，不該拿畫面的舊字去覆寫。
 *
 * stash 每打一個字就叫一次，把目前的內容交給背景程式保管。
 * popup 隨時會被關掉，關閉那一刻才送出的東西會遺失，所以要先交出去。
 */
export function autosave(read, write, stash = () => {}, delay = 500) {
  let timer = null, version = 0, saved = 0, target = null;
  const api = {
    get pending() { return version !== saved; },
    /** key：這些字屬於哪一筆。先記住，之後畫面換到別筆也不會寫錯 */
    touch(key) {
      target = key;
      version += 1;
      stash(read(), key);
      clearTimeout(timer);
      timer = setTimeout(api.flush, delay);
    },
    /** 立刻存。停止、切換或關閉畫面之前都要叫；沒東西要存就什麼都不做 */
    async flush() {
      clearTimeout(timer);
      if (!api.pending) return;
      const at = version;
      await write(read(), target);
      saved = Math.max(saved, at); // 存的期間又打了字，pending 仍然成立
    },
  };
  return api;
}

/** 請背景程式把工作紀錄寫進某一筆 */
export async function saveNotes(entryId, notes) {
  const reply = await chrome.runtime.sendMessage({ type: 'saveNotes', entryId, notes });
  if (!reply?.ok) throw new Error(reply?.error || '沒有存到');
}

/** 先交給背景程式，過一下沒有新的內容它就會自己存 */
export function stashNotes(notes, entryId) {
  chrome.runtime.sendMessage({ type: 'stashNotes', entryId, notes }).catch(() => {}); // 頁面自己還會再存一次
}
