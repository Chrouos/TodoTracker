/**
 * tabs.js — popup 與管理頁共用的分頁列無障礙行為。
 * 目前分頁 aria-selected="true" 且可以 Tab 進去；其他分頁用方向鍵、Home、End 切換。
 */

export function syncTabs(tablist, name) {
  tablist.querySelectorAll('[role="tab"]').forEach((tab) => {
    const selected = tab.dataset.tab === name;
    tab.classList.toggle('active', selected);
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
  });
}

/** 依按鍵算出下一個分頁的索引；不是導覽鍵就回傳 null */
export function nextTabIndex(key, index, count) {
  if (!count) return null;
  if (key === 'ArrowRight' || key === 'ArrowDown') return (index + 1) % count;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return (index - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

export function bindTabKeys(tablist, onSelect) {
  tablist.addEventListener('keydown', (event) => {
    const tabs = [...tablist.querySelectorAll('[role="tab"]')].filter((tab) => !tab.hidden);
    const index = tabs.indexOf(event.target.closest('[role="tab"]'));
    if (index < 0) return;
    const next = nextTabIndex(event.key, index, tabs.length);
    if (next === null) return;
    event.preventDefault();
    tabs[next].focus();
    onSelect(tabs[next].dataset.tab);
  });
}
