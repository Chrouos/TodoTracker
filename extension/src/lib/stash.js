/**
 * stash.js — 每打一個字就把內容交給背景程式保管。
 *
 * popup 隨時會被關掉，關閉那一刻才開始的寫入會遺失。背景程式等一下沒收到新的內容就自己存，
 * 比頁面自己的 500ms 晚；頁面還開著時只是把同樣的內容再存一次。value 給 null 代表取消。
 */
export const STASH_DELAY = 700;

export function stash(slot, entryId, value) {
  chrome.runtime.sendMessage?.({ type: 'stash', slot, entryId: entryId || null, value })?.catch?.(() => {});
}
