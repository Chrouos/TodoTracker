/**
 * idle.js — 閒置區間的純函式。
 *
 * 計時中每離開一次就記一段 { since, until }；人還沒回來時 until 是 null。
 * 這裡只算區間，不碰 storage。要不要扣掉由使用者在 popup 或管理頁決定。
 */

/** 讀出所有閒置區間。0.3.x 只存一個 idleSince，一併相容 */
export function idlePeriods(timer) {
  if (!timer) return [];
  if (Array.isArray(timer.idlePeriods)) return timer.idlePeriods;
  return timer.idleSince ? [{ since: timer.idleSince, until: null }] : [];
}

/** 不能早於計時開始，也不能跟上一段重疊 */
const clampStart = (timer, since) => Math.max(
  new Date(timer.startedAt).getTime(),
  new Date(since).getTime(),
  ...idlePeriods(timer).map((p) => new Date(p.until).getTime()),
);

/** 使用者離開。已經有還沒結束的區間就不重複記（idle 之後常會再來一次 locked） */
export function markIdle(timer, since) {
  const periods = idlePeriods(timer);
  if (periods.some((p) => !p.until)) return periods;
  const at = clampStart(timer, since);
  const last = periods[periods.length - 1];
  // 緊接著上一段就接起來，畫面才會顯示真正離開的時間
  if (last && new Date(last.until).getTime() === at) return [...periods.slice(0, -1), { ...last, until: null }];
  return [...periods, { since: new Date(at).toISOString(), until: null }];
}

/** 使用者回來，把還開著的那段關起來 */
export function markActive(timer, until) {
  return idlePeriods(timer).map((p) => (p.until ? p : { ...p, until: new Date(until).toISOString() }));
}

/** 補上一段沒有事件的離開。已經記過、或扣掉記過的部分後太短，就回傳 null */
export function fillGap(timer, from, to, minMs) {
  if (idlePeriods(timer).some((p) => !p.until)) return null; // 還開著，等回來的事件收尾
  if (to - clampStart(timer, from) <= minMs) return null;
  return { idlePeriods: markActive({ ...timer, idlePeriods: markIdle(timer, from) }, to), idleSince: null };
}

export function idleSeconds(timer, now = new Date()) {
  return idlePeriods(timer).reduce((sum, p) =>
    sum + Math.max(0, (new Date(p.until || now) - new Date(p.since)) / 1000), 0);
}

/**
 * 扣掉閒置之後，實際工作的區間，以及要從哪個時間點接著計時。
 * @returns {{ worked: {startedAt: string, endedAt: string}[], resumeAt: string }}
 */
export function splitByIdle(timer, now = new Date()) {
  const worked = [];
  let cursor = new Date(timer.startedAt).getTime();
  for (const p of idlePeriods(timer)) {
    const since = new Date(p.since).getTime();
    if (since - cursor >= 1000) {
      worked.push({ startedAt: new Date(cursor).toISOString(), endedAt: new Date(since).toISOString() });
    }
    cursor = Math.max(cursor, new Date(p.until || now).getTime());
  }
  return { worked, resumeAt: new Date(cursor).toISOString() };
}
