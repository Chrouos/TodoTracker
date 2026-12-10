/**
 * reminders.js — 通知要不要發、發什麼。只放純邏輯，background.js 負責真的呼叫 chrome.notifications。
 */

export const SNOOZE_MINUTES = 10;

function pad(value) {
  return String(value).padStart(2, '0');
}

export function localDateKey(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** HH:MM 轉成當天的分鐘數；格式不對就回傳 null（代表關閉） */
export function clockMinutes(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || ''));
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/**
 * 每日摘要：到了設定時間、今天還沒發過就發。Chrome 晚開也會補發當天的摘要。
 * 時間留空代表關閉。
 */
export function shouldSendDigest(digestTime, lastDigestDate, now = new Date()) {
  const at = clockMinutes(digestTime);
  if (at === null) return false;
  if (lastDigestDate === localDateKey(now)) return false;
  return now.getHours() * 60 + now.getMinutes() >= at;
}

/** 摘要內容：已逾期與今天到期的未完成 Todo，含沒有截止時間的 */
export function buildDigest(tasks, now = new Date()) {
  const today = localDateKey(now);
  const open = tasks.filter((task) => task.dueDate && !['done', 'archived'].includes(task.status));
  const byDue = (a, b) => a.dueDate.localeCompare(b.dueDate) || (a.dueTime || '99:99').localeCompare(b.dueTime || '99:99');
  return {
    overdue: open.filter((task) => task.dueDate < today).sort(byDue),
    today: open.filter((task) => task.dueDate === today).sort(byDue),
  };
}

/**
 * Todo 的截止提醒。延後過的就等延後的時間到；否則今天到期、有截止時間、
 * 到了「截止時間 − 提前分鐘數」才提醒，而且只提醒一次。
 */
export function isReminderDue(task, { now = new Date(), leadMinutes = 0 } = {}) {
  if (!task || ['done', 'archived'].includes(task.status)) return false;
  if (task.snoozeUntil) return new Date(task.snoozeUntil).getTime() <= now.getTime();
  if (task.remindedAt) return false;
  const due = dueMoment(task);
  if (!due) return false;
  const remindAt = due.getTime() - (Number(leadMinutes) || 0) * 60000;
  // 只在提醒時間到截止當天結束之間提醒；提前量可以跨過午夜（00:05 截止、提前 10 分 → 前一天 23:55）
  const dayAfterDue = new Date(due.getFullYear(), due.getMonth(), due.getDate() + 1).getTime();
  return now.getTime() >= remindAt && now.getTime() < dayAfterDue;
}

/** 截止日期＋時間組成本地時間；沒有截止時間就回傳 null */
function dueMoment(task) {
  const minutes = clockMinutes(task.dueTime);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(task.dueDate || ''));
  if (minutes === null || !match) return null;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Math.floor(minutes / 60), minutes % 60);
}

/** 計時超過設定時數、這筆還沒提醒過就提醒一次；0 代表關閉 */
export function shouldWarnLongTimer(timer, longTimerHours, now = new Date()) {
  const hours = Number(longTimerHours) || 0;
  if (!timer?.startedAt || hours <= 0 || timer.longNotifiedAt) return false;
  return now.getTime() - new Date(timer.startedAt).getTime() >= hours * 3600e3;
}
