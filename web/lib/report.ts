import type { Entry, Task } from './types';

type DateLike = Date | string;

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function dateKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function localDayStart(value: DateLike): Date {
  if (value instanceof Date) return new Date(value.getFullYear(), value.getMonth(), value.getDate());
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day);
}

// 不用 setDate：午夜切換夏令時間的那天從 01:00 開始，setDate 會把 01:00 帶到隔天
function nextDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
}

function validEntry(entry: Pick<Entry, 'startedAt' | 'endedAt' | 'deletedAt'>): { start: Date; end: Date } | null {
  if (!entry.endedAt || entry.deletedAt) return null;
  const start = new Date(entry.startedAt);
  const end = new Date(entry.endedAt);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) return null;
  return { start, end };
}

export type ReportFilters = {
  projectId?: string;
  taskId?: string;
  tagId?: string;
  query?: string;
};

export function filterReportEntries(entries: Entry[], filters: ReportFilters = {}): Entry[] {
  const query = filters.query?.trim().toLowerCase() || '';
  return entries.filter((entry) => {
    if (!validEntry(entry)) return false;
    if (filters.projectId && entry.projectId !== filters.projectId) return false;
    if (filters.taskId && entry.taskId !== filters.taskId) return false;
    if (filters.tagId && !entry.tagIds.includes(filters.tagId)) return false;
    if (query && !`${entry.description} ${entry.notes || ''}`.toLowerCase().includes(query)) return false;
    return true;
  });
}

export function splitEntryByDay(entry: Pick<Entry, 'startedAt' | 'endedAt'>): { date: string; seconds: number }[] {
  if (!entry.endedAt) return [];
  const start = new Date(entry.startedAt);
  const end = new Date(entry.endedAt);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) return [];

  const parts: { date: string; seconds: number }[] = [];
  let cursor = start;
  while (cursor < end) {
    const dayStart = localDayStart(cursor);
    const dayEnd = nextDay(dayStart);
    const clippedStart = Math.max(start.getTime(), dayStart.getTime());
    const clippedEnd = Math.min(end.getTime(), dayEnd.getTime());
    if (clippedEnd > clippedStart) {
      parts.push({ date: dateKey(dayStart), seconds: Math.round((clippedEnd - clippedStart) / 1000) });
    }
    cursor = dayEnd;
  }
  return parts;
}

export function overlapSeconds(entry: Pick<Entry, 'startedAt' | 'endedAt'>, fromDate: DateLike, toDate: DateLike = fromDate): number {
  return splitEntryByDay(entry)
    .filter((part) => part.date >= dateKey(localDayStart(fromDate)) && part.date <= dateKey(localDayStart(toDate)))
    .reduce((sum, part) => sum + part.seconds, 0);
}

export function compareSeconds(currentSeconds: number, previousSeconds: number) {
  const deltaSeconds = currentSeconds - previousSeconds;
  return {
    deltaSeconds,
    percent: previousSeconds ? Math.round((deltaSeconds / previousSeconds) * 100) : null,
  };
}

export function buildReportQuality(entries: Entry[], tasks: Task[], today: string) {
  let unclassifiedSeconds = 0;

  for (const entry of entries) {
    const valid = validEntry(entry);
    if (!valid) continue;
    const seconds = Math.max(0, Math.round((valid.end.getTime() - valid.start.getTime()) / 1000));
    if (!entry.projectId) unclassifiedSeconds += seconds;
  }

  return {
    unclassifiedSeconds,
    overdueTodoCount: tasks.filter((task) =>
      task.status !== 'done' && task.status !== 'archived' && Boolean(task.dueDate && task.dueDate < today),
    ).length,
  };
}

export function buildProjectTaskMetrics(tasks: Task[], entries: Entry[], today: string) {
  type Accumulator = {
    projectId: string | null;
    total: number;
    done: number;
    overdue: number;
    workedSeconds: number;
    leadTotalMs: number;
    leadCount: number;
  };
  const byProject = new Map<string | null, Accumulator>();
  const ensure = (projectId: string | null): Accumulator => {
    if (!byProject.has(projectId)) {
      byProject.set(projectId, {
        projectId, total: 0, done: 0, overdue: 0,
        workedSeconds: 0, leadTotalMs: 0, leadCount: 0,
      });
    }
    return byProject.get(projectId)!;
  };

  for (const task of tasks) {
    if (task.status === 'archived') continue;
    const row = ensure(task.projectId ?? null);
    row.total += 1;
    if (task.status === 'done') row.done += 1;
    if (task.status !== 'done' && task.dueDate && task.dueDate < today) row.overdue += 1;
    if (task.status === 'done' && task.openedAt && task.completedAt) {
      const leadMs = new Date(task.completedAt).getTime() - new Date(task.openedAt).getTime();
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
    const projectId = task?.projectId ?? entry.projectId ?? null;
    if (task || entry.projectId) ensure(projectId).workedSeconds += Math.round((valid.end.getTime() - valid.start.getTime()) / 1000);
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

const shiftDays = (date: Date, days: number) => {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
};

type Bounds = { from: Date; to: Date };

/**
 * 「對比前期」的兩段區間，和擴充 report-range.js 的 comparisonBounds 一致：
 * 進行中的期間只比到目前為止（週一早上不會拿 1 小時去比上週整週），
 * 月份跟上一個日曆月比，自訂區間往前推同樣天數。
 */
export function comparisonBounds(
  range: 'today' | 'week' | 'month' | 'all' | 'custom',
  bounds: { from: Date; to: Date | null },
  now = new Date(),
): { current: Bounds; previous: Bounds } | null {
  const { from, to } = bounds;
  if (range === 'all' || !to) return null;
  if (range === 'custom') {
    const days = Math.round((to.getTime() - from.getTime()) / 86400000);
    return { current: { from, to }, previous: { from: shiftDays(from, -days), to: from } };
  }
  const cutoff = now < to ? now : to;
  if (range === 'month') {
    const previousFrom = new Date(from.getFullYear(), from.getMonth() - 1, 1);
    if (cutoff >= to) return { current: { from, to }, previous: { from: previousFrom, to: from } };
    const elapsed = new Date(
      from.getFullYear(), from.getMonth() - 1, cutoff.getDate(),
      cutoff.getHours(), cutoff.getMinutes(), cutoff.getSeconds(),
    );
    // 3/31 對應的上個月沒有 31 號時，就算到上個月結束
    const previousTo = elapsed < from && elapsed.getMonth() === previousFrom.getMonth() ? elapsed : from;
    return { current: { from, to: cutoff }, previous: { from: previousFrom, to: previousTo } };
  }
  const days = range === 'today' ? 1 : 7;
  return { current: { from, to: cutoff }, previous: { from: shiftDays(from, -days), to: shiftDays(cutoff, -days) } };
}

/** 只留紀錄落在區間內的那一段；跨午夜或跨區間邊界的紀錄不會整段算進來 */
export function clipEntryToRange<T extends Pick<Entry, 'startedAt' | 'endedAt'>>(entry: T, from: Date, to: Date | null): T | null {
  if (!entry.endedAt) return null;
  const start = Math.max(new Date(entry.startedAt).getTime(), from.getTime());
  const end = to ? Math.min(new Date(entry.endedAt).getTime(), to.getTime()) : new Date(entry.endedAt).getTime();
  if (!(end > start)) return null;
  return { ...entry, startedAt: new Date(start).toISOString(), endedAt: new Date(end).toISOString() };
}
