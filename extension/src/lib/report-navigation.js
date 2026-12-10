const ENTRY_ACTIONS = new Set(['unclassified']);

function normalizedFocus(focus) {
  return {
    entryId: focus?.entryId || null,
    todoId: focus?.todoId || null,
  };
}

export function clearReportFocus(focus) {
  return { ...normalizedFocus(focus), entryId: null, todoId: null };
}

export function setReportFocus(focus, type, id) {
  if (type === 'entry') return { ...normalizedFocus(focus), entryId: id || null, todoId: null };
  if (type === 'todo') return { ...normalizedFocus(focus), entryId: null, todoId: id || null };
  return clearReportFocus(focus);
}

export function hasReportFocus(focus) {
  return Boolean(focus?.entryId || focus?.todoId);
}

export function reportActionTarget(kind) {
  if (ENTRY_ACTIONS.has(kind)) return { tab: 'entries', type: 'entry' };
  if (kind === 'overdue') return { tab: 'todos', type: 'todo' };
  return null;
}

export const OPTIONS_TABS = ['report', 'timer', 'calendar', 'projects', 'todos', 'entries', 'settings'];
export const OPTIONS_NAV_KEY = 'optionsNav';
export const OPTIONS_TAB_KEY = 'todotracker.optionsTab';

/** 通知 id 要打開管理頁的哪裡：Todo 通知直接對到那張 Todo，計時與閒置通知到計時分頁 */
export function notificationTarget(id) {
  const match = /^ts-(new|due|timer|idle|long|digest)-(.+)$/.exec(String(id || ''));
  if (!match) return null;
  if (match[1] === 'new' || match[1] === 'due') return { tab: 'todos', todoId: match[2] };
  if (match[1] === 'digest') return { tab: 'todos' };
  return { tab: 'timer' };
}

/** 開啟管理頁時的分頁：指定的導覽 > 網址 hash > 上次停留的分頁 > 報表 */
export function initialOptionsTab({ nav, hash, stored } = {}) {
  const valid = (name) => (OPTIONS_TABS.includes(name) ? name : null);
  return valid(nav?.tab) || valid(String(hash || '').replace(/^#/, '')) || valid(stored) || 'report';
}
