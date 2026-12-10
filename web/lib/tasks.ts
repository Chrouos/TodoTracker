import { daysBetween, durationSec, fmtDate, fmtClock } from './time';
import type { Entry, Task } from './types';

/**
 * Todo 的衍生指標。跟 extension/src/lib/tasks.js 是同一套邏輯。
 *
 *   openedAt    開單時間戳：建立當下自動記，不可改
 *   dueDate     截止日（YYYY-MM-DD）：唯一可以手改的
 *   completedAt 結案時間戳：按下完成的當下自動記，重新打開就清掉
 */

export type TaskMetrics = {
  worked: number;
  leadMs: number | null;
  dueDelta: number | null;
  isOverdue: boolean;
  isLate: boolean;
};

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
    isOverdue: dueDelta !== null && dueDelta < 0,
    isLate: !done && dueDelta !== null && dueDelta < 0,
  };
}

/** 歷時講成人話：不到一天顯示小時，超過就顯示天 */
export function leadLabel(leadMs: number | null): string {
  if (leadMs === null) return '';
  const h = leadMs / 3600e3;
  if (h < 1) return `${Math.max(1, Math.round(leadMs / 60e3))} 分鐘`;
  if (h < 24) return `${Math.round(h)} 小時`;
  const d = Math.floor(h / 24);
  const rem = Math.round(h % 24);
  return rem ? `${d} 天 ${rem} 小時` : `${d} 天`;
}

export function dueLabel(m: TaskMetrics, done: boolean): string {
  if (m.dueDelta === null) return '';
  if (m.dueDelta === 0) return done ? '當天結案' : '今天到期';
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
