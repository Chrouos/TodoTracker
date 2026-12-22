function pad(value) {
  return String(value).padStart(2, '0');
}

function dateKey(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function localDayStart(value) {
  if (value instanceof Date) {
    return new Date(value.getFullYear(), value.getMonth(), value.getDate());
  }
  const [year, month, day] = String(value).split('-').map(Number);
  return new Date(year, month - 1, day);
}

// 不用 setDate：午夜切換夏令時間的那天從 01:00 開始，setDate 會把 01:00 帶到隔天
function nextDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
}

function validEntry(entry) {
  if (!entry?.endedAt || entry.deletedAt) return null;
  const start = new Date(entry.startedAt);
  const end = new Date(entry.endedAt);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) return null;
  return { start, end };
}

/** 今日目標進度；目標是 0 代表使用者關掉了這個功能 */
export function dailyGoalProgress(seconds, goalHours) {
  const goalSeconds = Number(goalHours) * 3600;
  if (!(goalSeconds > 0)) return null;
  const ratio = Math.max(0, Number(seconds) || 0) / goalSeconds;
  return { goalSeconds, percent: Math.round(ratio * 100), width: Math.min(100, ratio * 100), reached: ratio >= 1 };
}

export function overlapSeconds(entry, fromDate, toDate = fromDate) {
  const valid = validEntry(entry);
  if (!valid) return 0;
  const from = localDayStart(fromDate);
  const to = nextDay(localDayStart(toDate));
  const start = Math.max(valid.start.getTime(), from.getTime());
  const end = Math.min(valid.end.getTime(), to.getTime());
  return end > start ? Math.round((end - start) / 1000) : 0;
}

export function buildReportQuality(entries, tasks, today) {
  let unclassifiedSeconds = 0;
  const unclassifiedEntryIds = [];

  for (const entry of entries) {
    const valid = validEntry(entry);
    if (!valid) continue;
    const seconds = Math.max(0, Math.round((valid.end - valid.start) / 1000));
    if (!entry.projectId) {
      unclassifiedSeconds += seconds;
      unclassifiedEntryIds.push(entry.id);
    }
  }

  const overdueTodoCount = tasks
    .filter((task) => task.status !== 'done' && task.status !== 'archived' && task.dueDate && task.dueDate < today).length;

  return {
    unclassifiedSeconds,
    overdueTodoCount,
    unclassifiedEntryIds,
  };
}

export function buildWorkspaceTodoProgress(metrics) {
  return metrics.reduce((summary, metric) => ({
    done: summary.done + Math.max(0, Number(metric.done) || 0),
    total: summary.total + Math.max(0, Number(metric.total) || 0),
  }), { done: 0, total: 0 });
}

/** 專案狀況：還有未完成 Todo 的專案（逾期多的在前），和已全部完成的專案；沒有 Todo 的不列 */
export function buildProjectStatus(metrics) {
  const weekMs = 7 * 86400000;
  const remaining = (metric) => metric.total - metric.done;
  return {
    open: metrics.filter((metric) => remaining(metric) > 0)
      .map((metric) => ({ ...metric, longCycle: (metric.averageLeadMs ?? 0) >= weekMs }))
      .sort((a, b) => b.overdue - a.overdue || remaining(b) - remaining(a)),
    completed: metrics.filter((metric) => metric.total > 0 && remaining(metric) === 0),
  };
}

export function buildProjectTaskMetrics(tasks, entries, today) {
  const byProject = new Map();
  const ensure = (projectId) => {
    if (!byProject.has(projectId)) byProject.set(projectId, {
      projectId,
      total: 0,
      done: 0,
      overdue: 0,
      workedSeconds: 0,
      leadTotalMs: 0,
      leadCount: 0,
    });
    return byProject.get(projectId);
  };

  for (const task of tasks) {
    if (task.status === 'archived') continue;
    const row = ensure(task.projectId || null);
    row.total += 1;
    if (task.status === 'done') row.done += 1;
    if (task.status !== 'done' && task.dueDate && task.dueDate < today) row.overdue += 1;
    if (task.status === 'done' && task.openedAt && task.completedAt) {
      const leadMs = new Date(task.completedAt) - new Date(task.openedAt);
      if (leadMs >= 0) {
        row.leadTotalMs += leadMs;
        row.leadCount += 1;
      }
    }
  }

  const taskById = new Map(tasks.map((task) => [task.id, task]));
  for (const entry of entries) {
    const valid = validEntry(entry);
    if (!valid) continue;
    const task = entry.taskId ? taskById.get(entry.taskId) ?? null : null;
    const projectId = task?.projectId || entry.projectId || null;
    if (task || entry.projectId) ensure(projectId).workedSeconds += Math.round((valid.end - valid.start) / 1000);
  }

  return [...byProject.values()]
    .map((row) => ({
      projectId: row.projectId,
      total: row.total,
      done: row.done,
      completionRate: row.total ? row.done / row.total : 0,
      overdue: row.overdue,
      workedSeconds: row.workedSeconds,
      averageLeadMs: row.leadCount ? Math.round(row.leadTotalMs / row.leadCount) : null,
    }))
    .sort((a, b) => b.workedSeconds - a.workedSeconds || b.total - a.total);
}

/**
 * 報表篩選。projectScope 是已含子專案的 id 集合（null = 不限）；
 * projectScope 裡放 '' 代表「未分類」。tagId = '__none' 代表沒有標籤。
 */
export const NO_TAG = '__none';
export function matchesReportFilter(item, { projectScope = null, tagId = '' } = {}) {
  if (!item) return false;
  if (projectScope && !projectScope.has(item.projectId || '')) return false;
  if (!tagId) return true;
  const tagIds = item.tagIds || [];
  return tagId === NO_TAG ? tagIds.length === 0 : tagIds.includes(tagId);
}

/**
 * 標籤時數分布。一筆紀錄有多個標籤時，每個標籤都算整段時間，
 * 所以 share 是「佔總時數的比例」，加總可能超過 100%。
 */
export function buildTagShare({ items, tags, untaggedLabel = '' }) {
  const total = items.reduce((sum, item) => sum + Math.max(0, item.seconds || 0), 0);
  if (!total) return { total: 0, rows: [] };
  const known = new Map(tags.map((tag) => [tag.id, tag]));
  const byTag = new Map();
  for (const item of items) {
    const seconds = Math.max(0, item.seconds || 0);
    if (!seconds) continue;
    const ids = [...new Set((item.tagIds || []).filter((id) => known.has(id)))];
    for (const id of ids.length ? ids : [NO_TAG]) byTag.set(id, (byTag.get(id) || 0) + seconds);
  }
  const rows = [...byTag.entries()].map(([id, seconds]) => ({
    id,
    name: id === NO_TAG ? untaggedLabel : known.get(id).name,
    color: id === NO_TAG ? null : known.get(id).color || null,
    seconds,
    share: seconds / total,
  })).sort((a, b) => (a.id === NO_TAG) - (b.id === NO_TAG) || b.seconds - a.seconds || a.name.localeCompare(b.name));
  return { total, rows };
}

/**
 * 一天裡沒有紀錄的空檔：只看第一筆開始到最後一筆結束（或計時中到現在）之間，
 * 短於 minMinutes 的不算，避免切換工作的零碎間隔也來提醒。
 */
export function findUntrackedGaps(entries, day, { minMinutes = 30, now = new Date(), timer = null } = {}) {
  const dayStart = localDayStart(day).getTime();
  const dayEnd = Math.min(nextDay(localDayStart(day)).getTime(), now.getTime());
  const spans = entries.map(validEntry).filter(Boolean)
    .map(({ start, end }) => [Math.max(start.getTime(), dayStart), Math.min(end.getTime(), dayEnd)]);
  if (timer?.startedAt) {
    const start = new Date(timer.startedAt).getTime();
    if (!Number.isNaN(start)) spans.push([Math.max(start, dayStart), dayEnd]);
  }
  const sorted = spans.filter(([start, end]) => end > start).sort((a, b) => a[0] - b[0]);
  const gaps = [];
  let coveredUntil = null;
  for (const [start, end] of sorted) {
    if (coveredUntil !== null && start - coveredUntil >= minMinutes * 60000) {
      gaps.push({ startedAt: new Date(coveredUntil).toISOString(), endedAt: new Date(start).toISOString(), seconds: Math.round((start - coveredUntil) / 1000) });
    }
    coveredUntil = coveredUntil === null ? end : Math.max(coveredUntil, end);
  }
  return gaps;
}
