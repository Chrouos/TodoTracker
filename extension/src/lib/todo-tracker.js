function localDayStart(date) {
  return new Date(`${date}T00:00:00`);
}

function dateKey(date) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function datesBetween(start, end) {
  const first = localDayStart(dateKey(start));
  const last = localDayStart(dateKey(end));
  const dates = [];
  for (let cursor = first; cursor <= last; cursor = new Date(cursor.getTime() + 864e5)) {
    dates.push(dateKey(cursor));
  }
  return dates;
}

function isValidDate(date) {
  return date instanceof Date && !Number.isNaN(date.getTime());
}

export function syncTodoTrackerCollapseState(collapsedIds = new Set(), knownIds = new Set(), items = []) {
  const nextCollapsedIds = new Set(collapsedIds);
  const nextKnownIds = new Set(items.map((item) => item.id));

  for (const id of nextKnownIds) {
    if (!knownIds.has(id)) nextCollapsedIds.add(id);
  }
  for (const id of knownIds) {
    if (!nextKnownIds.has(id)) nextCollapsedIds.delete(id);
  }

  return { collapsedIds: nextCollapsedIds, knownIds: nextKnownIds };
}

export function countCompletedToday(tasks = [], now = new Date()) {
  const nowDate = new Date(now);
  if (!isValidDate(nowDate)) return 0;
  const today = dateKey(nowDate);
  return tasks.filter((task) => task.status === 'done'
    && task.status !== 'archived'
    && task.completedAt
    && dateKey(new Date(task.completedAt)) === today).length;
}

function clampStart(left, right) {
  return left > right ? left : right;
}

function clampEnd(left, right) {
  return left < right ? left : right;
}

function overlapSeconds(start, end, windowStart, windowEnd) {
  const clippedStart = clampStart(start, windowStart);
  const clippedEnd = clampEnd(end, windowEnd);
  if (clippedEnd <= clippedStart) return 0;
  return Math.max(0, Math.round((clippedEnd - clippedStart) / 1000));
}

const MIN_TRACKER_SECONDS = 30;

function rawEntrySeconds(entry, durationSec) {
  const startedAt = new Date(entry.startedAt);
  const endedAt = new Date(entry.endedAt);
  if (!isValidDate(startedAt) || !isValidDate(endedAt) || endedAt <= startedAt) return 0;
  if (durationSec) return Math.max(0, Number(durationSec(entry)) || 0);
  return Math.max(0, Math.round((endedAt - startedAt) / 1000));
}

function entryDetail(entry, windowStart, windowEnd, durationSec) {
  const startedAt = new Date(entry.startedAt);
  const endedAt = new Date(entry.endedAt);
  if (!isValidDate(startedAt) || !isValidDate(endedAt) || endedAt <= startedAt) return null;
  const clippedStart = clampStart(startedAt, windowStart);
  const clippedEnd = clampEnd(endedAt, windowEnd);
  const seconds = durationSec
    ? Math.max(0, Number(durationSec({
      startedAt: clippedStart.toISOString(), endedAt: clippedEnd.toISOString(),
    })) || 0)
    : overlapSeconds(startedAt, endedAt, windowStart, windowEnd);
  if (!seconds) return null;
  return {
    id: entry.id,
    startedAt: entry.startedAt,
    endedAt: entry.endedAt,
    visibleStart: clippedStart,
    visibleEnd: clippedEnd,
    seconds,
    notes: entry.notes || '',
    description: entry.description || '',
  };
}

/** 依 taskId 分組一次；逐張 Todo 篩全部紀錄在資料多時是 Todo 數 × 紀錄數 */
function groupByTask(entries) {
  const map = new Map();
  for (const entry of entries) {
    if (!entry.taskId) continue;
    if (!map.has(entry.taskId)) map.set(entry.taskId, []);
    map.get(entry.taskId).push(entry);
  }
  return map;
}

function deriveDates(tasks, entries, now, durationSec) {
  const validByTask = groupByTask(entries.filter((entry) => entry.taskId && entry.endedAt && !entry.deletedAt
    && rawEntrySeconds(entry, durationSec) >= MIN_TRACKER_SECONDS));
  let first = null;
  let last = null;
  for (const task of tasks) {
    if (task.status === 'archived') continue;
    const taskEntries = validByTask.get(task.id) || [];
    if (!taskEntries.length) continue;
    const firstEntryStart = taskEntries
      .map((entry) => new Date(entry.startedAt))
      .filter(isValidDate)
      .sort((left, right) => left - right)[0];
    const openedAt = new Date(task.openedAt || firstEntryStart);
    const endedAt = task.completedAt ? new Date(task.completedAt) : new Date(now);
    if (!isValidDate(openedAt) || !isValidDate(endedAt)) continue;
    if (!first || openedAt < first) first = openedAt;
    if (!last || endedAt > last) last = endedAt;
  }
  return first && last ? datesBetween(first, last) : [];
}

function calendarDays(start, end) {
  return Math.floor((localDayStart(dateKey(end)) - localDayStart(dateKey(start))) / 864e5) + 1;
}

/** 每天的工時；跨午夜的紀錄依實際時間拆到各天 */
function dailyWorkSeconds(entries) {
  const daily = {};
  for (const entry of entries) {
    const start = entry.visibleStart;
    const end = entry.visibleEnd;
    if (dateKey(start) === dateKey(new Date(end.getTime() - 1))) {
      daily[dateKey(start)] = (daily[dateKey(start)] || 0) + entry.seconds;
      continue;
    }
    for (let cursor = localDayStart(dateKey(start)); cursor < end; cursor = new Date(cursor.getTime() + 864e5)) {
      const seconds = overlapSeconds(start, end, cursor, new Date(cursor.getTime() + 864e5));
      if (seconds) daily[dateKey(cursor)] = (daily[dateKey(cursor)] || 0) + seconds;
    }
  }
  return daily;
}

/** 熱圖深淺：1 小時內、2 小時內、4 小時內、4 小時以上 */
export function trackerLevel(seconds) {
  if (!(seconds > 0)) return 0;
  if (seconds < 3600) return 1;
  if (seconds < 7200) return 2;
  if (seconds < 14400) return 3;
  return 4;
}

function workedDateKeys(entries) {
  const dates = new Set();
  for (const entry of entries) {
    const start = new Date(entry.startedAt);
    const end = new Date(entry.endedAt);
    if (!isValidDate(start) || !isValidDate(end) || end <= start) continue;
    for (let cursor = localDayStart(dateKey(start)); cursor < end; cursor = new Date(cursor.getTime() + 864e5)) {
      dates.add(dateKey(cursor));
    }
  }
  return dates;
}

function layoutWorkSegments(entries) {
  const laneEnds = [];
  const segments = [...entries]
    .sort((left, right) => left.visibleStart - right.visibleStart || left.visibleEnd - right.visibleEnd)
    .map((entry) => {
      const lane = laneEnds.findIndex((end) => end <= entry.visibleStart);
      const resolvedLane = lane === -1 ? laneEnds.length : lane;
      laneEnds[resolvedLane] = entry.visibleEnd;
      return { ...entry, lane: resolvedLane };
    });
  return segments.map((segment) => ({ ...segment, laneCount: laneEnds.length }));
}

export function buildTodoTrackerData({
  tasks = [],
  entries = [],
  dates = null,
  now = new Date(),
  durationSec = null,
  completedLimit = 5,
  untitled = '未命名 Todo',
}) {
  const nowDate = new Date(now);
  const completedTodayCount = countCompletedToday(tasks, nowDate);
  const safeDates = dates?.length ? [...dates] : deriveDates(tasks, entries, nowDate, durationSec);
  if (!safeDates.length) {
    return {
      dates: safeDates, windowStart: null, windowEnd: null, items: [], completedTodayCount,
    };
  }

  const windowStart = localDayStart(safeDates[0]);
  const windowEnd = new Date(localDayStart(safeDates[safeDates.length - 1]).getTime() + 864e5);
  const entriesByTask = groupByTask(entries);
  const items = tasks
    .filter((task) => task.status !== 'archived')
    .map((task) => {
      const openedAt = new Date(task.openedAt);
      const endedAt = task.completedAt ? new Date(task.completedAt) : nowDate;
      if (!isValidDate(openedAt) || !isValidDate(endedAt) || endedAt <= openedAt) return null;
      if (endedAt <= windowStart || openedAt >= windowEnd) return null;

      const itemEntries = (entriesByTask.get(task.id) || [])
        .filter((entry) => entry.endedAt && !entry.deletedAt)
        .map((entry) => entryDetail(entry, windowStart, windowEnd, durationSec))
        .filter((entry) => entry && entry.seconds >= MIN_TRACKER_SECONDS);
      if (!itemEntries.length) return null;
      const workSegments = layoutWorkSegments(itemEntries);
      const workedDates = workedDateKeys(itemEntries);
      const lastActivityAtMs = Math.max(
        ...itemEntries.map((entry) => new Date(entry.endedAt).getTime()).filter(Number.isFinite),
        -Infinity,
      );
      const completedAtMs = task.completedAt ? new Date(task.completedAt).getTime() : -Infinity;

      return {
        id: task.id,
        title: task.title || untitled,
        projectId: task.projectId || null,
        status: task.status || 'todo',
        notes: task.notes || '',
        openedAt: task.openedAt,
        endedAt: task.completedAt || null,
        visibleStart: clampStart(openedAt, windowStart),
        visibleEnd: clampEnd(endedAt, windowEnd),
        lifecycleSeconds: Math.max(0, Math.round((endedAt - openedAt) / 1000)),
        lifecycleDays: calendarDays(openedAt, endedAt),
        workedDays: workedDates.size,
        workedDates: [...workedDates].sort(),
        dailySeconds: dailyWorkSeconds(itemEntries),
        trackedSeconds: itemEntries.reduce((sum, entry) => sum + entry.seconds, 0),
        entries: itemEntries,
        workSegments,
        laneCount: workSegments[0].laneCount,
        openedAtMs: openedAt.getTime(),
        completedAtMs,
        lastActivityAtMs,
      };
    })
    .filter(Boolean)
    .sort((left, right) => {
      if (left.status === 'done' && right.status !== 'done') return -1;
      if (left.status !== 'done' && right.status === 'done') return 1;
      if (left.status === 'done') {
        return right.completedAtMs - left.completedAtMs
          || right.lastActivityAtMs - left.lastActivityAtMs
          || right.trackedSeconds - left.trackedSeconds
          || left.title.localeCompare(right.title);
      }
      return right.lastActivityAtMs - left.lastActivityAtMs
        || right.trackedSeconds - left.trackedSeconds
        || right.openedAtMs - left.openedAtMs
        || left.title.localeCompare(right.title);
    });

  const completedItems = items
    .filter((item) => item.status === 'done')
    .slice(0, Math.max(0, Number.isFinite(completedLimit) ? completedLimit : 5));
  const activeItems = items.filter((item) => item.status !== 'done');
  const visibleItems = [...completedItems, ...activeItems]
    .map(({ openedAtMs, completedAtMs, lastActivityAtMs, ...item }) => item);

  return { dates: safeDates, windowStart, windowEnd, items: visibleItems, completedTodayCount };
}
