/** time.js — 時間格式化與區間計算。全部用本機時區。 */

export function fmtHMS(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return [h, m, s].map((n) => String(n).padStart(2, '0')).join(':');
}

export function fmtHM(sec) {
  // 先進位成分鐘再拆，否則 59 分 40 秒會變成 60m、1h 60m
  const total = Math.round(Math.max(0, sec) / 60);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m}m`;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

/** badge 只有 4 個字元，所以 <1h 顯示 45m、>=1h 顯示 2.5h */
export function fmtBadge(sec) {
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m`;
  const h = m / 60;
  // 無條件捨去：9.99 小時不能進位成 10.0h，badge 塞不下
  return h < 10 ? `${(Math.floor(h * 10) / 10).toFixed(1)}h` : `${Math.floor(h)}h`;
}

export function fmtClock(iso) {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function fmtDate(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function startOfDay(d = new Date()) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

export function startOfWeek(d = new Date(), weekStartsOn = 1) {
  const x = startOfDay(d);
  const diff = (x.getDay() - weekStartsOn + 7) % 7;
  x.setDate(x.getDate() - diff);
  return x;
}

export function startOfMonth(d = new Date()) {
  const x = startOfDay(d);
  x.setDate(1);
  return x;
}

export function localDateRange(fromDate, toDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate || '') || !/^\d{4}-\d{2}-\d{2}$/.test(toDate || '')) {
    return null;
  }
  const [fromYear, fromMonth, fromDay] = fromDate.split('-').map(Number);
  const [toYear, toMonth, toDay] = toDate.split('-').map(Number);
  const from = new Date(fromYear, fromMonth - 1, fromDay);
  const to = new Date(toYear, toMonth - 1, toDay);
  if (from.getFullYear() !== fromYear || from.getMonth() !== fromMonth - 1 || from.getDate() !== fromDay
    || to.getFullYear() !== toYear || to.getMonth() !== toMonth - 1 || to.getDate() !== toDay
    || from > to) {
    return null;
  }
  to.setDate(to.getDate() + 1);
  return { from, to };
}

export function activeRange(range, customOpen) {
  return customOpen ? 'custom' : range;
}

export function rangeControlState(customOpen) {
  return { quick: !customOpen, custom: customOpen, back: customOpen };
}

export function currentWeekDateRange(d = new Date()) {
  const from = startOfWeek(d, 1);
  const to = new Date(from);
  to.setDate(to.getDate() + 6);
  return { from: fmtDate(from), to: fmtDate(to) };
}

/** 連續每日序列（沒紀錄的日子補 0），每日趨勢圖才不會漏掉日期。durationOf 用來取秒數 */
export function dailySeries(entries, from, to, durationOf) {
  const bucket = new Map();
  for (const d = startOfDay(from); d <= to; d.setDate(d.getDate() + 1)) {
    bucket.set(fmtDate(d), 0);
  }
  for (const e of entries) {
    const k = fmtDate(e.startedAt);
    if (bucket.has(k)) bucket.set(k, bucket.get(k) + durationOf(e));
  }
  return [...bucket.entries()].map(([date, seconds]) => ({ date, seconds }));
}

export function dailyReviewData(entries, dates) {
  const byDate = new Map(dates.map((date) => [date, []]));
  for (const entry of entries) {
    if (!entry.endedAt || entry.deletedAt) continue;
    const date = fmtDate(entry.startedAt);
    if (byDate.has(date)) byDate.get(date).push(entry);
  }
  return [...byDate.entries()].map(([date, items]) => ({
    date,
    entries: items.sort((a, b) => new Date(a.startedAt) - new Date(b.startedAt)),
  }));
}

/** 把一筆紀錄依日期切成 [{ date, start, end }]，單位是當天的分鐘數 */
export function daySegments(entry) {
  const end = new Date(entry.endedAt);
  const segments = [];
  let cursor = new Date(entry.startedAt);
  while (cursor < end && segments.length < 400) {
    const midnight = new Date(cursor);
    midnight.setHours(24, 0, 0, 0);
    const start = cursor.getHours() * 60 + cursor.getMinutes();
    const stop = end < midnight ? end.getHours() * 60 + end.getMinutes() : 1440;
    segments.push({ date: fmtDate(cursor), start, end: Math.max(stop, start + 1) });
    cursor = midnight;
  }
  return segments;
}

export function calendarReviewData(entries, dates, defaultFrom = 8 * 60, defaultTo = 18 * 60) {
  const byDate = new Map(dates.map((date) => [date, []]));
  for (const entry of entries) {
    if (!entry.endedAt || entry.deletedAt) continue;
    // 跨午夜的紀錄切成兩段，各自畫在當天
    for (const segment of daySegments(entry)) {
      byDate.get(segment.date)?.push({ entry, id: entry.id, start: segment.start, end: segment.end });
    }
  }

  let axisFrom = defaultFrom;
  let axisTo = defaultTo;
  for (const items of byDate.values()) {
    for (const item of items) {
      axisFrom = Math.min(axisFrom, Math.floor(item.start / 60) * 60);
      axisTo = Math.max(axisTo, Math.ceil(item.end / 60) * 60);
    }
  }

  const days = [...byDate.entries()].map(([date, items]) => {
    const laneEnds = [];
    const sorted = items.sort((a, b) => a.start - b.start || a.end - b.end);
    for (const item of sorted) {
      let lane = laneEnds.findIndex((end) => end <= item.start);
      if (lane === -1) {
        lane = laneEnds.length;
        laneEnds.push(0);
      }
      laneEnds[lane] = item.end;
      item.lane = lane;
    }
    const lanes = Math.max(1, laneEnds.length);
    return { date, entries: sorted.map((item) => ({ ...item, lanes })) };
  });
  return { axis: { from: axisFrom, to: axisTo }, days };
}

export function calendarEntryTooltip(title, entry, projectName) {
  const note = String(entry.notes || '')
    .replace(/[\n\r]+/g, ' ')
    .replace(/[`*_#[\]()>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
  return [title, `${fmtClock(entry.startedAt)}–${fmtClock(entry.endedAt)}`, projectName, note]
    .filter(Boolean)
    .join('\n');
}

/** 兩個 YYYY-MM-DD 之間相差幾天（b - a）。用 UTC 算避免日光節約時間誤差 */
export function daysBetween(a, b) {
  if (!a || !b) return null;
  const d = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
  return Math.round((d(b) - d(a)) / 864e5);
}

/** 一筆紀錄的長度（秒）。db.js 也有一份，這裡避免循環相依 */
export function durationOfEntry(e) {
  if (!e.endedAt) return 0;
  return Math.max(0, Math.round((new Date(e.endedAt) - new Date(e.startedAt)) / 1000));
}

export function addDays(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

/** 從 datetime-local input 值轉 ISO，反之亦然 */
export function toLocalInput(iso) {
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
export function fromLocalInput(v) {
  return new Date(v).toISOString();
}
