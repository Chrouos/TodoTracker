import { clipEntryToRange } from './report';
import { dueCounts, dueTodoAlerts, estimateProgress, priorityRank, type DueAlert, type DueScope, type EstimateProgress } from './tasks';
import { addDays, durationSec, fmtDate, startOfDay, startOfWeek } from './time';
import { flattenTree, rollup, secondsByProject } from './tree';
import type { Entry, Project, Snapshot, Task } from './types';

export type AttentionTask = { task: Task; progress: EstimateProgress | null };

export type ProjectProgress = {
  project: Project;
  open: number;
  done: number;
  /** 0–100；沒有 Todo 時是 null */
  percent: number | null;
  overdue: number;
  weekSeconds: number;
  /** 只加總有填預估的 Todo；都沒填就是 null */
  estimate: { estimateSeconds: number; workedSeconds: number } | null;
};

export type Dashboard = {
  counts: Record<DueScope, number>;
  /** 逾期 → 今天到期 → 其他進行中 */
  focus: Task[];
  /** 未完成，而且超出預估或被重新打開過 */
  attention: AttentionTask[];
  /** 明天起 7 天內到期 */
  upcoming: DueAlert[];
  /** 最近 7 天每天完成幾項，最後一格是今天 */
  completed: { date: string; count: number }[];
  /** 最上層專案，數字含子專案；只列還有未完成 Todo 或本週有紀錄的 */
  projects: ProjectProgress[];
  workedByTask: Map<string, number>;
  todaySeconds: number;
  weekSeconds: number;
  weekEntries: Entry[];
};

const UPCOMING_DAYS = 7;

type Input = Pick<Snapshot, 'projects' | 'tasks' | 'entries' | 'settings' | 'timer'>;

export function buildDashboard(
  { projects, tasks, entries, settings, timer }: Input, now: Date = new Date(),
): Dashboard {
  const today = fmtDate(now);
  const weekStartsOn = settings.weekStartsOn;
  const ended = entries.filter((entry) => entry.endedAt && !entry.deletedAt);

  // 跨午夜／跨週的紀錄只算落在今天、本週的那一段，和 popup、報表一致
  const clipFrom = (from: Date) => ended
    .map((entry) => clipEntryToRange(entry, from, null))
    .filter((entry): entry is Entry => entry !== null);
  const sum = (list: Entry[]) => list.reduce((total, entry) => total + durationSec(entry), 0);
  const weekEntries = clipFrom(startOfWeek(now, weekStartsOn));

  const workedByTask = new Map<string, number>();
  const addWorked = (taskId: string | null, seconds: number) => {
    if (taskId) workedByTask.set(taskId, (workedByTask.get(taskId) ?? 0) + seconds);
  };
  for (const entry of ended) addWorked(entry.taskId, durationSec(entry));
  // 正在計時的也算進 Todo 的累積工時，跟 popup 的預估進度一致
  if (timer?.taskId) addWorked(timer.taskId, Math.max(0, Math.round((+now - +new Date(timer.startedAt)) / 1000) || 0));

  const open = tasks.filter((task) => task.status !== 'done' && task.status !== 'archived');
  const due = dueTodoAlerts(tasks, today, Number.MAX_SAFE_INTEGER, 0);
  const dueIds = new Set(due.map((task) => task.id));
  const doing = open
    .filter((task) => task.status === 'doing' && !dueIds.has(task.id))
    .sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999')
      || priorityRank(a) - priorityRank(b)
      || (a.sortOrder ?? 0) - (b.sortOrder ?? 0));

  const attention = open
    .map((task) => ({ task, progress: estimateProgress(task.estimateMinutes, workedByTask.get(task.id) ?? 0) }))
    .filter(({ task, progress }) => progress?.over || task.reopenCount > 0)
    .sort((a, b) => (b.progress?.overSeconds ?? 0) - (a.progress?.overSeconds ?? 0)
      || (b.task.reopenCount || 0) - (a.task.reopenCount || 0));

  const completedByDate = new Map<string, number>();
  for (const task of tasks) {
    if (task.status !== 'done' || !task.completedAt) continue;
    const date = fmtDate(task.completedAt);
    completedByDate.set(date, (completedByDate.get(date) ?? 0) + 1);
  }
  const completed = Array.from({ length: 7 }, (_, i) => {
    const date = fmtDate(addDays(now, i - 6));
    return { date, count: completedByDate.get(date) ?? 0 };
  });

  return {
    counts: dueCounts(tasks, now, weekStartsOn),
    focus: [...due, ...doing],
    attention,
    upcoming: dueTodoAlerts(tasks, today, Number.MAX_SAFE_INTEGER, UPCOMING_DAYS).filter((task) => task.dueDelta > 0),
    completed,
    projects: projectProgress(projects, tasks, weekEntries, workedByTask, now),
    workedByTask,
    todaySeconds: sum(clipFrom(startOfDay(now))),
    weekSeconds: sum(weekEntries),
    weekEntries,
  };
}

function projectProgress(
  projects: Project[], tasks: Task[], weekEntries: Entry[], workedByTask: Map<string, number>, now: Date,
): ProjectProgress[] {
  const live = flattenTree(projects, { includeArchived: false });
  const weekTotals = rollup(live, secondsByProject(weekEntries));

  // flattenTree 是深度優先，所以每一列都屬於它前面最近的那個最上層專案
  const groups: { root: Project; ids: Set<string> }[] = [];
  for (const row of live) {
    if (row.depth === 0) groups.push({ root: row, ids: new Set() });
    groups[groups.length - 1].ids.add(row.id);
  }

  return groups
    .map(({ root, ids }): ProjectProgress => {
      const scoped = tasks.filter((task) => task.status !== 'archived' && task.projectId && ids.has(task.projectId));
      const done = scoped.filter((task) => task.status === 'done').length;
      const estimated = scoped
        .map((task) => estimateProgress(task.estimateMinutes, workedByTask.get(task.id) ?? 0))
        .filter((progress): progress is EstimateProgress => progress !== null);
      return {
        project: root,
        open: scoped.length - done,
        done,
        percent: scoped.length ? Math.round((done / scoped.length) * 100) : null,
        overdue: dueCounts(scoped, now).overdue,
        weekSeconds: weekTotals.get(root.id)?.total ?? 0,
        estimate: estimated.length ? {
          estimateSeconds: estimated.reduce((total, p) => total + p.estimateSeconds, 0),
          workedSeconds: estimated.reduce((total, p) => total + p.workedSeconds, 0),
        } : null,
      };
    })
    .filter((row) => row.open > 0 || row.weekSeconds > 0)
    .sort((a, b) => b.overdue - a.overdue || b.weekSeconds - a.weekSeconds);
}
