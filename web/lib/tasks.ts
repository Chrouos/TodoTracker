import { addDays, daysBetween, durationSec, fmtDate, fmtClock, startOfWeek } from './time';
import type { Entry, Task } from './types';

/**
 * Todo 的衍生指標。跟 extension/src/lib/tasks.js 是同一套邏輯。
 *
 *   openedAt    開單時間戳：建立當下自動記，不可改
 *   dueDate     截止日（YYYY-MM-DD）：唯一可以手改的
 *   completedAt 結案時間戳：按下完成的當下自動記，重新打開就清掉
 */

const TODO_PRIORITY_ORDER = { urgent: 0, high: 1, normal: 2, low: 3 };

export const priorityRank = (task: Task): number =>
  TODO_PRIORITY_ORDER[task.priority ?? 'normal'] ?? TODO_PRIORITY_ORDER.normal;

export type DueScope = 'overdue' | 'today' | 'week';

/**
 * 未完成的 Todo 是否落在某個到期範圍。
 * overdue：截止日已過；today：今天到期；week：今天起到本週最後一天到期（含今天）。
 */
export function isDueIn(task: Task, scope: DueScope, now: Date = new Date(), weekStartsOn = 1): boolean {
  if (task.status === 'done' || task.status === 'archived') return false;
  const due = String(task.dueDate || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return false;
  const today = fmtDate(now);
  if (scope === 'overdue') return due < today;
  if (scope === 'today') return due === today;
  return due >= today && due <= fmtDate(addDays(startOfWeek(now, weekStartsOn), 6));
}

export function dueCounts(tasks: Task[], now: Date = new Date(), weekStartsOn = 1): Record<DueScope, number> {
  const count = (scope: DueScope) => tasks.filter((task) => isDueIn(task, scope, now, weekStartsOn)).length;
  return { today: count('today'), overdue: count('overdue'), week: count('week') };
}

export type DueAlert = Task & { dueDelta: number; alertKind: 'overdue' | 'today' | 'upcoming' };

/** 逾期、今天及未來 horizonDays 天內到期的未完成 Todo；排序跟擴充報表的截止提醒相同。 */
export function dueTodoAlerts(
  tasks: Task[], today: string = fmtDate(new Date()), limit = 3, horizonDays = 3,
): DueAlert[] {
  const max = Number.isFinite(Number(limit)) ? Math.max(0, Math.floor(Number(limit))) : 3;
  const horizon = Number.isFinite(Number(horizonDays)) ? Math.max(0, Number(horizonDays)) : 3;
  const dueSortTime = (task: Task) => task.dueTime || '99:99';
  const rank = (task: DueAlert) => (task.dueDelta < 0 ? 0 : task.dueDelta === 0 ? 1 : 2);
  return tasks
    .filter((task) => task.status !== 'done' && task.status !== 'archived'
      && /^\d{4}-\d{2}-\d{2}$/.test(String(task.dueDate || '')))
    .map((task): DueAlert => {
      const dueDelta = daysBetween(today, task.dueDate)!;
      return { ...task, dueDelta, alertKind: dueDelta < 0 ? 'overdue' : dueDelta === 0 ? 'today' : 'upcoming' };
    })
    .filter((task) => task.dueDelta <= horizon)
    .sort((a, b) => {
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
      const dueOrder = rank(a) === 0
        ? String(b.dueDate).localeCompare(String(a.dueDate))
        : String(a.dueDate).localeCompare(String(b.dueDate));
      return dueOrder
        || dueSortTime(a).localeCompare(dueSortTime(b))
        || priorityRank(a) - priorityRank(b)
        || String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
        || ((a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    })
    .slice(0, max);
}

export type TaskMetrics = {
  worked: number;
  leadMs: number | null;
  dueDelta: number | null;
  dueTime: string | null;
  isOverdue: boolean;
  isLate: boolean;
};

/** 一次把紀錄按 todo 分好，清單逐列算工時時用，免得每列都掃一遍全部紀錄 */
export function entriesByTask(entries: Entry[]): Map<string, Entry[]> {
  const byTask = new Map<string, Entry[]>();
  for (const e of entries) {
    if (!e.taskId) continue;
    const list = byTask.get(e.taskId);
    if (list) list.push(e);
    else byTask.set(e.taskId, [e]);
  }
  return byTask;
}

export function taskMetrics(task: Task, entries: Entry[]): TaskMetrics {
  const worked = entries
    .filter((e) => e.taskId === task.id && e.endedAt && !e.deletedAt)
    .reduce((s, e) => s + durationSec(e), 0);

  const done = task.status === 'done';
  const endMs = task.completedAt ? +new Date(task.completedAt) : Date.now();
  const leadMs = task.openedAt ? Math.max(0, endMs - +new Date(task.openedAt)) : null;

  // 截止差距用日期精度（截止日本身只到日）
  const endDate = task.completedAt ? fmtDate(task.completedAt) : fmtDate(new Date());
  const dueDelta = task.dueDate ? daysBetween(endDate, task.dueDate) : null;

  return {
    worked,
    leadMs,
    dueDelta,
    dueTime: task.dueTime || null,
    isOverdue: dueDelta !== null && dueDelta < 0,
    isLate: !done && dueDelta !== null && dueDelta < 0,
  };
}

/** 歷時講成人話：不到一天顯示小時，超過就顯示天。先四捨五入再換單位，才不會出現 60 分鐘或 24 小時 */
export function leadLabel(leadMs: number | null): string {
  if (leadMs === null) return '';
  const minutes = Math.max(1, Math.round(leadMs / 60e3));
  if (minutes < 60) return `${minutes} 分鐘`;
  const totalHours = Math.round(leadMs / 3600e3);
  if (totalHours < 24) return `${totalHours} 小時`;
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return hours ? `${days} 天 ${hours} 小時` : `${days} 天`;
}

export function dueLabel(m: TaskMetrics, done: boolean): string {
  if (m.dueDelta === null) return '';
  if (m.dueDelta === 0) return done ? '當天結案' : m.dueTime ? `今天 ${m.dueTime}` : '今天到期';
  if (m.dueDelta > 0) return done ? `提前 ${m.dueDelta} 天` : `還有 ${m.dueDelta} 天`;
  return `逾期 ${-m.dueDelta} 天`;
}

/** 時間戳顯示成 2026-07-30 09:12；沒值回 — */
export function stampLabel(iso: string | null): string {
  return iso ? `${fmtDate(iso)} ${fmtClock(iso)}` : '—';
}

/* ---------------- 預估工時：跟 extension/src/lib/tasks.js 同一套規則 ---------------- */

export const MAX_ESTIMATE_MINUTES = 1000 * 60;

export type EstimateProgress = {
  estimateSeconds: number;
  workedSeconds: number;
  ratio: number;
  percent: number;
  over: boolean;
  remainingSeconds: number;
  overSeconds: number;
};

/** 預估工時一律存成正整數分鐘；空值、0、負數或不是數字都代表沒有預估 */
export function normalizeEstimateMinutes(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const minutes = Number(value);
  if (!Number.isFinite(minutes) || minutes <= 0) return null;
  return Math.min(MAX_ESTIMATE_MINUTES, Math.max(1, Math.round(minutes)));
}

/** 表單輸入的是小時（可以有小數），存成分鐘 */
export function estimateMinutesFromHours(hours: string | number | null | undefined): number | null {
  if (hours === null || hours === undefined || String(hours).trim() === '') return null;
  return normalizeEstimateMinutes(Number(hours) * 60);
}

/** 分鐘轉回表單顯示的小時，最多兩位小數 */
export function estimateHoursInput(minutes: number | null | undefined): string {
  const normalized = normalizeEstimateMinutes(minutes);
  return normalized ? String(Math.round((normalized / 60) * 100) / 100) : '';
}

/** 已投入的時間相對於預估的進度；沒有預估就回傳 null */
export function estimateProgress(estimateMinutes: number | null | undefined, workedSeconds: number): EstimateProgress | null {
  const minutes = normalizeEstimateMinutes(estimateMinutes);
  if (!minutes) return null;
  const estimateSeconds = minutes * 60;
  const worked = Math.max(0, Number(workedSeconds) || 0);
  const ratio = worked / estimateSeconds;
  return {
    estimateSeconds,
    workedSeconds: worked,
    ratio,
    percent: Math.round(ratio * 100),
    over: worked > estimateSeconds,
    remainingSeconds: Math.max(0, estimateSeconds - worked),
    overSeconds: Math.max(0, worked - estimateSeconds),
  };
}
