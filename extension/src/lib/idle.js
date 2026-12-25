/**
 * idle.js — 計時中離開電腦的時間，只算區間、不碰 storage。
 *
 * idleSince：正在離開，從什麼時候開始；人回來就清成 null。
 * idlePeriods：已經回來、還沒決定要不要扣掉的 [{ since, until }]。
 * 兩個分開記，扣除時才不會把回來之後的工作也算進去。
 */

const ms = (value) => new Date(value).getTime();
const closed = (timer) => timer?.idlePeriods || [];

/** 不能早於計時開始，也不能跟上一段重疊 */
const clampStart = (timer, since) => Math.max(ms(timer.startedAt), ms(since), ...closed(timer).map((p) => ms(p.until)));

/** 使用者離開。已經在離開狀態就不重複記（idle 之後常會再來一次 locked） */
export function markIdle(timer, since) {
  return timer.idleSince ? null : { idleSince: new Date(clampStart(timer, since)).toISOString() };
}

/** 使用者回來，把這段收起來 */
export function markActive(timer, until = Date.now()) {
  if (!timer.idleSince) return null;
  return {
    idleSince: null,
    idlePeriods: [...closed(timer), { since: timer.idleSince, until: new Date(until).toISOString() }],
  };
}

/** 補上一段沒有收到事件的離開（電腦睡著、Chrome 被關掉）。太短或已經記過就回傳 null */
export function fillGap(timer, from, to, minMs) {
  if (timer.idleSince) return null; // 還開著，等回來的事件收尾
  const since = clampStart(timer, from);
  if (to - since <= minMs) return null;
  return { idlePeriods: [...closed(timer), { since: new Date(since).toISOString(), until: new Date(to).toISOString() }] };
}

/** 開始時間往後改時，丟掉落在新開始時間之前的部分 */
export function trimIdle(timer, startedAt) {
  const start = ms(startedAt);
  return {
    idleSince: timer.idleSince && ms(timer.idleSince) > start ? timer.idleSince : null,
    idlePeriods: closed(timer).filter((p) => ms(p.until) > start),
  };
}

/** 還沒決定的離開時間，總共幾秒 */
export function idleSeconds(timer, now = Date.now()) {
  if (!timer) return 0;
  const start = ms(timer.startedAt);
  const periods = timer.idleSince ? [...closed(timer), { since: timer.idleSince, until: now }] : closed(timer);
  return periods.reduce((sum, p) => sum + Math.max(0, ms(p.until) - Math.max(start, ms(p.since))) / 1000, 0);
}
