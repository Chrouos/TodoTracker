/**
 * tasks.js — Todo 的衍生指標。
 *
 *   openedAt    開單時間戳：建立當下自動記，不可改
 *   dueDate     截止日（YYYY-MM-DD）：唯一可以手改的
 *   completedAt 結案時間戳：按下完成的當下自動記，重新打開就清掉
 *
 * 加上從時間紀錄累加的工時，就能看出「掛了兩週但其實只做了三小時」這種情況。
 */

import { addDays, daysBetween, durationOfEntry, fmtDate, fmtClock, startOfWeek } from './time.js';
import { formatDisplayDate, formatDisplayTime, translate } from './i18n.js';

const TODO_PRIORITY_ORDER = { urgent: 0, high: 1, normal: 2, low: 3 };

/** 同一專案／層級的 Todo：優先度、最近更新、截止日、手動順序。 */
export function compareTodoTasks(a, b) {
  const aPriority = TODO_PRIORITY_ORDER[a.priority] ?? TODO_PRIORITY_ORDER.normal;
  const bPriority = TODO_PRIORITY_ORDER[b.priority] ?? TODO_PRIORITY_ORDER.normal;
  return (aPriority - bPriority)
    || String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
    || String(a.dueDate || '9999').localeCompare(String(b.dueDate || '9999'))
    || ((a.sortOrder ?? 0) - (b.sortOrder ?? 0));
}

/** 排出 Todo 樹並保留每一列的原始階層深度。 */
export function flattenTodoTree(tasks) {
  const children = new Map();
  const taskIds = new Set(tasks.map((task) => task.id));
  tasks.forEach((task) => {
    const parentId = task.parentId || null;
    if (!children.has(parentId)) children.set(parentId, []);
    children.get(parentId).push(task);
  });

  const rows = [];
  const visited = new Set();
  const visit = (task, depth) => {
    if (visited.has(task.id)) return;
    visited.add(task.id);
    rows.push({ ...task, depth });
    for (const child of (children.get(task.id) || []).sort(compareTodoTasks)) {
      visit(child, depth + 1);
    }
  };

  tasks
    .filter((task) => !task.parentId || !taskIds.has(task.parentId))
    .sort(compareTodoTasks)
    .forEach((task) => visit(task, 0));

  // 循環關聯沒有真正的根；仍以穩定順序顯示，避免資料消失。
  tasks.filter((task) => !visited.has(task.id)).sort(compareTodoTasks)
    .forEach((task) => visit(task, 0));

  return rows;
}

/** 專案工作區的未完成清單：子 Todo 跟在上層後面，整組裡有進行中的排最前面，其餘維持 flattenTodoTree 的順序 */
export function orderOpenTodos(tasks) {
  const groups = [];
  for (const row of flattenTodoTree(tasks.filter((task) => task.status !== 'done' && task.status !== 'archived'))) {
    if (row.depth === 0) groups.push([]);
    groups.at(-1).push(row);
  }
  const rank = (group) => (group.some((row) => row.status === 'doing') ? 0 : 1);
  return groups.sort((a, b) => rank(a) - rank(b)).flat();
}

export function entriesForTask(task, entries) {
  return entries
    .filter((entry) => entry.taskId === task.id && entry.endedAt && !entry.deletedAt)
    .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
}

export function promoteTodoTasksWithEntries(tasks, entries) {
  const recordedTaskIds = new Set(
    entries.filter((entry) => entry.taskId && !entry.deletedAt).map((entry) => entry.taskId),
  );

  return tasks.map((task) => (
    task.status === 'todo' && recordedTaskIds.has(task.id)
      ? { ...task, status: 'doing' }
      : task
  ));
}

export function todoHealth(tasks, today = fmtDate(new Date().toISOString())) {
  const current = tasks.filter((task) => task.status !== 'archived');
  const total = current.length;
  const done = current.filter((task) => task.status === 'done').length;
  const active = current.filter((task) => task.status === 'doing').length;
  const overdue = current.filter((task) =>
    task.status !== 'done' && task.dueDate && task.dueDate < today).length;

  return {
    total,
    done,
    completionRate: total ? done / total : 0,
    active,
    overdue,
  };
}

/**
 * 未完成的 Todo 是否落在某個到期範圍。
 * overdue：截止日已過；today：今天到期；week：今天起到本週最後一天到期（含今天）。
 */
export function isDueIn(task, scope, now = new Date(), weekStartsOn = 1) {
  if (task.status === 'done' || task.status === 'archived') return false;
  const due = String(task.dueDate || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return false;
  const today = fmtDate(now);
  if (scope === 'overdue') return due < today;
  if (scope === 'today') return due === today;
  return due >= today && due <= fmtDate(addDays(startOfWeek(now, weekStartsOn), 6));
}

/** 一小時內截止：今天到期、有設時間，剩 60 分鐘以內或今天已經過了 */
export function isDueSoon(task, now = new Date()) {
  if (!task.dueTime || !isDueIn(task, 'today', now)) return false;
  const [hours, minutes] = task.dueTime.split(':').map(Number);
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes) - now <= 60 * 60e3;
}

/** 哪些 Todo 一小時內截止；開著的頁面拿來和上次畫的比對，不同才重畫 */
export const dueSoonKey = (tasks) => tasks.filter((task) => isDueSoon(task)).map((task) => task.id).join();

export function dueCounts(tasks, now = new Date(), weekStartsOn = 1) {
  const count = (scope) => tasks.filter((task) => isDueIn(task, scope, now, weekStartsOn)).length;
  return { today: count('today'), overdue: count('overdue'), week: count('week') };
}

/** 報表上方的截止提醒：逾期、今天及未來幾天內到期的未完成 Todo。 */
export function dueTodoAlerts(tasks, today = fmtDate(new Date().toISOString()), limit = 3, horizonDays = 3) {
  const max = Number.isFinite(Number(limit)) ? Math.max(0, Math.floor(Number(limit))) : 3;
  const horizon = Number.isFinite(Number(horizonDays)) ? Math.max(0, Number(horizonDays)) : 3;
  const priority = (task) => TODO_PRIORITY_ORDER[task.priority] ?? TODO_PRIORITY_ORDER.normal;
  const dueSortTime = (task) => task.dueTime || '99:99';
  const alerts = tasks
    .filter((task) => task.status !== 'done' && task.status !== 'archived'
      && /^\d{4}-\d{2}-\d{2}$/.test(String(task.dueDate || '')))
    .map((task) => {
      const dueDelta = daysBetween(today, task.dueDate);
      return {
        ...task,
        dueDelta,
        alertKind: dueDelta < 0 ? 'overdue' : dueDelta === 0 ? 'today' : 'upcoming',
      };
    })
    .filter((task) => task.dueDelta <= horizon)
    .sort((a, b) => {
      const aRank = a.dueDelta < 0 ? 0 : a.dueDelta === 0 ? 1 : 2;
      const bRank = b.dueDelta < 0 ? 0 : b.dueDelta === 0 ? 1 : 2;
      if (aRank !== bRank) return aRank - bRank;
      const dueOrder = aRank === 0
        ? String(b.dueDate).localeCompare(String(a.dueDate))
        : String(a.dueDate).localeCompare(String(b.dueDate));
      return dueOrder
        || dueSortTime(a).localeCompare(dueSortTime(b))
        || priority(a) - priority(b)
        || String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
        || ((a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    });
  return alerts.slice(0, max);
}

/** 一次把紀錄按 todo 分好，逐張 Todo 算工時時用，免得每張都掃一遍全部紀錄 */
export function entriesByTask(entries) {
  const byTask = new Map();
  for (const e of entries) {
    if (!e.taskId) continue;
    const list = byTask.get(e.taskId);
    if (list) list.push(e);
    else byTask.set(e.taskId, [e]);
  }
  return byTask;
}

export function taskMetrics(task, entries) {
  const worked = entries
    .filter((e) => e.taskId === task.id && e.endedAt && !e.deletedAt)
    .reduce((s, e) => s + durationOfEntry(e), 0);

  const done = task.status === 'done';
  const endMs = task.completedAt ? +new Date(task.completedAt) : Date.now();

  // 歷時：開單到結案；還沒結案就算到現在
  const leadMs = task.openedAt ? Math.max(0, endMs - +new Date(task.openedAt)) : null;

  // 截止差距用日期精度（截止日本身只到日）
  const endDate = task.completedAt ? fmtDate(task.completedAt) : fmtDate(new Date().toISOString());
  const dueDelta = task.dueDate ? daysBetween(endDate, task.dueDate) : null;

  return {
    worked,
    leadMs,
    dueDelta,
    dueTime: task.dueTime || null,
    isOverdue: dueDelta !== null && dueDelta < 0,
    // 還沒結案而且已經過期，是最需要注意的狀態
    isLate: !done && dueDelta !== null && dueDelta < 0,
  };
}

/** 未完成的 Todo 有多需要注意：逾期是 overdue，一小時內截止或緊急是 danger，今天到期或高優先是 warning，其餘是空字串 */
export function attentionLevel(task, metrics) {
  if (task.status === 'done') return '';
  if (metrics.isLate) return 'overdue';
  if (task.priority === 'urgent' || isDueSoon(task)) return 'danger';
  if (metrics.dueDelta === 0 || task.priority === 'high') return 'warning';
  return '';
}

/** 需要注意的 Todo：一小時內截止（最早在前）、逾期（最早到期在前）、今天到期（依時間，沒設時間的在後）、緊急、高 */
export function attentionTodos(tasks) {
  const rank = ({ task, metrics }) => {
    if (isDueSoon(task)) return 0;
    if (metrics.isLate) return 1;
    if (metrics.dueDelta === 0) return 2;
    return task.priority === 'urgent' ? 3 : 4;
  };
  const due = ({ task }) => `${task.dueDate} ${task.dueTime || '99:99'}`;
  return tasks
    .map((task) => ({ task, metrics: taskMetrics(task, []) }))
    .filter(({ task, metrics }) => attentionLevel(task, metrics))
    .sort((a, b) => (rank(a) - rank(b))
      || (rank(a) < 3 ? due(a).localeCompare(due(b)) : 0)
      || compareTodoTasks(a.task, b.task))
    .map(({ task }) => task);
}

/** 歷時講成人話：不到一天顯示小時，超過就顯示天。先四捨五入再換單位，才不會出現 60 分鐘或 24 小時 */
export function leadLabel(leadMs, locale = 'zh-TW') {
  if (leadMs === null || leadMs === undefined) return '';
  const minutes = Math.max(1, Math.round(leadMs / 60e3));
  if (minutes < 60) return translate(locale, 'todo.lead.minute', { minutes });
  const totalHours = Math.round(leadMs / 3600e3);
  if (totalHours < 24) return translate(locale, 'todo.lead.hour', { hours: totalHours });
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return hours
    ? translate(locale, 'todo.lead.dayHours', { days, hours })
    : translate(locale, 'todo.lead.day', { days });
}

/** 把截止差距講成人話 */
export function dueLabel(m, done, locale = 'zh-TW') {
  if (m.dueDelta === null) return '';
  if (m.dueDelta === 0) {
    if (done) return translate(locale, 'todo.due.doneToday');
    return m.dueTime
      ? translate(locale, 'todo.due.todayAt', { time: m.dueTime })
      : translate(locale, 'todo.due.today');
  }
  if (m.dueDelta > 0) return done
    ? translate(locale, 'todo.due.early', { days: m.dueDelta })
    : translate(locale, 'todo.due.remaining', { days: m.dueDelta });
  return translate(locale, 'todo.due.overdue', { days: -m.dueDelta });
}

/** 時間戳顯示成 2026-07-30 09:12；沒值回 — */
export function stampLabel(iso, locale = 'zh-TW') {
  if (!iso) return '—';
  return translate(locale, 'todo.stamp', {
    date: formatDisplayDate(iso, locale),
    time: formatDisplayTime(iso, locale),
  });
}

/* ---------------- 預估工時 ---------------- */

/** 預估上限 1000 小時，避免打錯單位存進離譜的數字 */
export const MAX_ESTIMATE_MINUTES = 1000 * 60;

/** 預估工時一律存成正整數分鐘；空值、0、負數或不是數字都代表沒有預估 */
export function normalizeEstimateMinutes(value) {
  if (value === null || value === undefined || value === '') return null;
  const minutes = Number(value);
  if (!Number.isFinite(minutes) || minutes <= 0) return null;
  return Math.min(MAX_ESTIMATE_MINUTES, Math.max(1, Math.round(minutes)));
}

/** 表單輸入的是小時（可以有小數），存成分鐘 */
export function estimateMinutesFromHours(hours) {
  if (hours === null || hours === undefined || String(hours).trim() === '') return null;
  return normalizeEstimateMinutes(Number(hours) * 60);
}

/** 分鐘轉回表單顯示的小時，最多兩位小數 */
export function estimateHoursInput(minutes) {
  const normalized = normalizeEstimateMinutes(minutes);
  return normalized ? String(Math.round((normalized / 60) * 100) / 100) : '';
}

/** 已投入的時間相對於預估的進度；沒有預估就回傳 null */
export function estimateProgress(estimateMinutes, workedSeconds) {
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

/**
 * 報表用的預估摘要。done 只算結案時間落在區間內、有預估的 Todo；
 * overActive 是還沒完成但已經超出預估的 Todo，超出越多越前面。
 */
export function estimateSummary(tasks, entries, { from = null, to = null } = {}) {
  const inRange = (value) => {
    if (!value) return false;
    const time = new Date(value).getTime();
    return (!from || time >= from.getTime()) && (!to || time < to.getTime());
  };
  const byTask = entriesByTask(entries);
  const rows = tasks
    .filter((task) => task.status !== 'archived' && normalizeEstimateMinutes(task.estimateMinutes))
    .map((task) => ({ task, progress: estimateProgress(task.estimateMinutes, taskMetrics(task, byTask.get(task.id) ?? []).worked) }));
  const doneRows = rows.filter(({ task }) => task.status === 'done' && inRange(task.completedAt));
  const estimateSeconds = doneRows.reduce((sum, row) => sum + row.progress.estimateSeconds, 0);
  const workedSeconds = doneRows.reduce((sum, row) => sum + row.progress.workedSeconds, 0);
  return {
    estimatedCount: rows.length,
    done: {
      count: doneRows.length,
      estimateSeconds,
      workedSeconds,
      percent: estimateSeconds ? Math.round((workedSeconds / estimateSeconds) * 100) : null,
    },
    overActive: rows
      .filter(({ task, progress }) => task.status !== 'done' && progress.over)
      .sort((a, b) => b.progress.overSeconds - a.progress.overSeconds),
  };
}

/**
 * 把正在計時的時段當成一筆「計到現在」的紀錄併進去，讓 Todo 的累積工時和 popup 一致。
 * 只用來計算，不會寫回資料。
 */
export function withRunningEntry(entries, timer, now = new Date()) {
  if (!timer?.startedAt || !timer.taskId) return entries;
  const startedAt = new Date(timer.startedAt);
  if (Number.isNaN(startedAt.getTime()) || startedAt >= now) return entries;
  return [...entries, {
    id: timer.entryId || 'running',
    taskId: timer.taskId,
    projectId: timer.projectId || null,
    tagIds: timer.tagIds || [],
    startedAt: startedAt.toISOString(),
    endedAt: now.toISOString(),
    running: true,
    deletedAt: null,
  }];
}
