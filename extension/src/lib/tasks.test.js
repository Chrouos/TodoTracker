import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attentionLevel, attentionTodos, compareTodoTasks, dueLabel, dueTodoAlerts, entriesForTask, flattenTodoTree, isDueSoon, leadLabel, orderOpenTodos, promoteTodoTasksWithEntries, todoHealth,
} from './tasks.js';
import { addDays, fmtDate } from './time.js';

test('returns completed work records for a todo, newest first', () => {
  const result = entriesForTask(
    { id: 'task-1' },
    [
      { id: 'old', taskId: 'task-1', startedAt: '2026-08-01T09:00:00.000Z', endedAt: '2026-08-01T10:00:00.000Z' },
      { id: 'deleted', taskId: 'task-1', startedAt: '2026-08-03T09:00:00.000Z', endedAt: '2026-08-03T10:00:00.000Z', deletedAt: '2026-08-03T10:00:00.000Z' },
      { id: 'new', taskId: 'task-1', startedAt: '2026-08-05T09:00:00.000Z', endedAt: '2026-08-05T10:00:00.000Z' },
      { id: 'other', taskId: 'task-2', startedAt: '2026-08-06T09:00:00.000Z', endedAt: '2026-08-06T10:00:00.000Z' },
    ],
  );

  assert.deepEqual(result.map((entry) => entry.id), ['new', 'old']);
});

test('sorts todos by priority, then latest update, then existing fallbacks', () => {
  const tasks = [
    { id: 'high-new', priority: 'high', updatedAt: '2026-08-20T10:00:00.000Z', dueDate: '2026-08-30', sortOrder: 4 },
    { id: 'urgent-old', priority: 'urgent', updatedAt: '2026-08-01T10:00:00.000Z', dueDate: '2026-08-30', sortOrder: 3 },
    { id: 'high-old', priority: 'high', updatedAt: '2026-08-10T10:00:00.000Z', dueDate: '2026-08-01', sortOrder: 2 },
    { id: 'normal-due-later', priority: 'normal', updatedAt: null, dueDate: '2026-08-20', sortOrder: 1 },
    { id: 'normal-due-sooner', priority: 'normal', updatedAt: null, dueDate: '2026-08-15', sortOrder: 5 },
  ];

  assert.deepEqual(tasks.sort(compareTodoTasks).map((task) => task.id), [
    'urgent-old',
    'high-new',
    'high-old',
    'normal-due-sooner',
    'normal-due-later',
  ]);
});

test('treats unknown priority as normal and uses sort order as the final fallback', () => {
  const tasks = [
    { id: 'legacy-new', priority: 'legacy', updatedAt: '2026-08-20T10:00:00.000Z', dueDate: null, sortOrder: 2 },
    { id: 'high-old', priority: 'high', updatedAt: '2026-08-01T10:00:00.000Z', dueDate: null, sortOrder: 3 },
    { id: 'normal-second', priority: 'normal', updatedAt: null, dueDate: null, sortOrder: 5 },
    { id: 'normal-first', priority: 'normal', updatedAt: null, dueDate: null, sortOrder: 1 },
  ];

  assert.deepEqual(tasks.sort(compareTodoTasks).map((task) => task.id), [
    'high-old',
    'legacy-new',
    'normal-first',
    'normal-second',
  ]);
});

test('preserves original Todo depth when a filtered parent is hidden', () => {
  const allRows = flattenTodoTree([
    { id: 'parent', parentId: null, priority: 'normal', updatedAt: '2026-08-01T10:00:00.000Z' },
    { id: 'child', parentId: 'parent', priority: 'urgent', updatedAt: '2026-08-02T10:00:00.000Z' },
    { id: 'root', parentId: null, priority: 'high', updatedAt: '2026-08-03T10:00:00.000Z' },
  ]);

  assert.deepEqual(
    allRows.filter((task) => task.id !== 'parent').map((task) => [task.id, task.depth]),
    [['root', 0], ['child', 1]],
  );
});

test('sorts orphan Todos as roots and preserves their child depth', () => {
  const rows = flattenTodoTree([
    { id: 'low-orphan', parentId: 'deleted-low-parent', priority: 'low', updatedAt: '2026-08-03T10:00:00.000Z' },
    { id: 'urgent-orphan', parentId: 'deleted-urgent-parent', priority: 'urgent', updatedAt: '2026-08-01T10:00:00.000Z' },
    { id: 'orphan-child', parentId: 'urgent-orphan', priority: 'normal', updatedAt: '2026-08-02T10:00:00.000Z' },
  ]);

  assert.deepEqual(rows.map((task) => [task.id, task.depth]), [
    ['urgent-orphan', 0],
    ['orphan-child', 1],
    ['low-orphan', 0],
  ]);
});

test('todoHealth counts active, completed, and overdue todos', () => {
  const result = todoHealth([
    { status: 'done', dueDate: '2026-08-10' },
    { status: 'doing', dueDate: '2026-08-12' },
    { status: 'todo', dueDate: '2026-08-01' },
    { status: 'todo', dueDate: '2026-08-20' },
    { status: 'archived', dueDate: '2026-08-01' },
  ], '2026-08-12');

  assert.deepEqual(result, {
    total: 4,
    done: 1,
    completionRate: 0.25,
    active: 1,
    overdue: 1,
  });
});

test('promotes todo tasks with non-deleted work records to doing', () => {
  const result = promoteTodoTasksWithEntries([
    { id: 'worked', status: 'todo' },
    { id: 'already-doing', status: 'doing' },
    { id: 'done', status: 'done' },
    { id: 'archived', status: 'archived' },
    { id: 'deleted-only', status: 'todo' },
  ], [
    { id: 'work-1', taskId: 'worked' },
    { id: 'work-2', taskId: 'done' },
    { id: 'work-3', taskId: 'already-doing' },
    { id: 'work-4', taskId: 'archived' },
    { id: 'work-5', taskId: 'deleted-only', deletedAt: '2026-08-19T10:00:00.000Z' },
  ]);

  assert.deepEqual(result.map((task) => [task.id, task.status]), [
    ['worked', 'doing'],
    ['already-doing', 'doing'],
    ['done', 'done'],
    ['archived', 'archived'],
    ['deleted-only', 'todo'],
  ]);
});

test('todoHealth handles empty todos without division by zero', () => {
  assert.deepEqual(todoHealth([], '2026-08-12'), {
    total: 0,
    done: 0,
    completionRate: 0,
    active: 0,
    overdue: 0,
  });
});

test('dueTodoAlerts keeps unfinished due todos visible even without notes or work records', () => {
  const alerts = dueTodoAlerts([
    { id: 'empty', title: '', notes: '', status: 'todo', dueDate: '2026-09-10' },
    { id: 'done', title: 'Done', status: 'done', dueDate: '2026-09-10' },
    { id: 'archived', title: 'Archived', status: 'archived', dueDate: '2026-09-10' },
    { id: 'none', title: 'No due date', status: 'todo', dueDate: null },
  ], '2026-09-10');

  assert.deepEqual(alerts.map((item) => [item.id, item.dueDelta, item.alertKind]), [
    ['empty', 0, 'today'],
  ]);
});

test('dueTodoAlerts prioritizes overdue and nearest upcoming deadlines, then due time and priority', () => {
  const alerts = dueTodoAlerts([
    { id: 'old-overdue', status: 'todo', dueDate: '2026-09-01', dueTime: '09:00', priority: 'urgent' },
    { id: 'near-overdue', status: 'doing', dueDate: '2026-09-09', dueTime: '18:00', priority: 'low' },
    { id: 'today-late', status: 'todo', dueDate: '2026-09-10', dueTime: '18:00', priority: 'normal' },
    { id: 'today-soon', status: 'todo', dueDate: '2026-09-10', dueTime: '09:00', priority: 'low' },
    { id: 'tomorrow', status: 'todo', dueDate: '2026-09-11', dueTime: '09:00', priority: 'normal' },
    { id: 'later', status: 'todo', dueDate: '2026-09-20', dueTime: '09:00', priority: 'urgent' },
  ], '2026-09-10', 99);

  assert.deepEqual(alerts.map((item) => item.id), ['near-overdue', 'old-overdue', 'today-soon', 'today-late', 'tomorrow']);
  assert.deepEqual(alerts.map((item) => item.alertKind), ['overdue', 'overdue', 'today', 'today', 'upcoming']);
  assert.equal(alerts.some((item) => item.id === 'later'), false);
});

import {
  estimateHoursInput,
  estimateMinutesFromHours,
  estimateProgress,
  estimateSummary,
  normalizeEstimateMinutes,
} from './tasks.js';

test('estimates are stored as positive whole minutes', () => {
  assert.equal(normalizeEstimateMinutes(90), 90);
  assert.equal(normalizeEstimateMinutes('45.4'), 45);
  assert.equal(normalizeEstimateMinutes(0.2), 1);
  assert.equal(normalizeEstimateMinutes(0), null);
  assert.equal(normalizeEstimateMinutes(-5), null);
  assert.equal(normalizeEstimateMinutes(''), null);
  assert.equal(normalizeEstimateMinutes('abc'), null);
  assert.equal(normalizeEstimateMinutes(10 ** 9), 60000);
});

test('the form takes hours and shows them back', () => {
  assert.equal(estimateMinutesFromHours('1.5'), 90);
  assert.equal(estimateMinutesFromHours('0.25'), 15);
  assert.equal(estimateMinutesFromHours(''), null);
  assert.equal(estimateMinutesFromHours('  '), null);
  assert.equal(estimateHoursInput(90), '1.5');
  assert.equal(estimateHoursInput(20), '0.33');
  assert.equal(estimateHoursInput(null), '');
});

test('estimate progress reports remaining and overrun time', () => {
  assert.equal(estimateProgress(null, 100), null);
  assert.deepEqual(estimateProgress(60, 1800), {
    estimateSeconds: 3600, workedSeconds: 1800, ratio: 0.5, percent: 50, over: false, remainingSeconds: 1800, overSeconds: 0,
  });
  const over = estimateProgress(60, 4500);
  assert.equal(over.over, true);
  assert.equal(over.overSeconds, 900);
  assert.equal(over.percent, 125);
  assert.equal(estimateProgress(60, 3600).over, false, 'exactly on estimate is not over');
});

test('estimate summary compares finished work in range and lists open overruns', () => {
  const at = (day, hour = 9) => new Date(2026, 11, day, hour).toISOString();
  const entry = (taskId, hours) => ({ taskId, startedAt: at(1), endedAt: new Date(new Date(at(1)).getTime() + hours * 3600e3).toISOString() });
  const tasks = [
    { id: 'a', status: 'done', estimateMinutes: 120, completedAt: at(8) },
    { id: 'b', status: 'done', estimateMinutes: 60, completedAt: at(9) },
    { id: 'old', status: 'done', estimateMinutes: 60, completedAt: at(1) },
    { id: 'c', status: 'doing', estimateMinutes: 60 },
    { id: 'd', status: 'todo', estimateMinutes: 30 },
    { id: 'e', status: 'todo', estimateMinutes: 600 },
    { id: 'none', status: 'todo' },
    { id: 'gone', status: 'archived', estimateMinutes: 10 },
  ];
  const entries = [entry('a', 3), entry('b', 1), entry('old', 5), entry('c', 2), entry('d', 1), entry('e', 1)];
  const summary = estimateSummary(tasks, entries, { from: new Date(2026, 11, 7), to: new Date(2026, 11, 14) });
  assert.equal(summary.estimatedCount, 6);
  assert.deepEqual(summary.done, { count: 2, estimateSeconds: 10800, workedSeconds: 14400, percent: 133 });
  assert.deepEqual(summary.overActive.map((row) => row.task.id), ['c', 'd']);
  assert.equal(estimateSummary([], []).done.percent, null);
});

test('a running timer counts toward its Todo\'s worked time without touching stored entries', async () => {
  const { taskMetrics, withRunningEntry } = await import('./tasks.js');
  const now = new Date('2026-12-10T10:00:00Z');
  const entries = [{ id: 'e1', taskId: 't1', startedAt: '2026-12-10T08:00:00Z', endedAt: '2026-12-10T09:00:00Z' }];
  const timer = { entryId: 'run', taskId: 't1', startedAt: '2026-12-10T09:30:00Z' };
  const merged = withRunningEntry(entries, timer, now);
  assert.equal(taskMetrics({ id: 't1' }, merged).worked, 5400);
  assert.equal(entries.length, 1, 'original list unchanged');
  assert.equal(withRunningEntry(entries, null, now), entries);
  assert.equal(withRunningEntry(entries, { ...timer, taskId: null }, now), entries, 'no Todo, nothing to add');
});

test('due ranges use the local day and the configured week, and skip finished Todos', async () => {
  const { dueCounts, isDueIn } = await import('./tasks.js');
  const now = new Date(2026, 11, 16, 0, 30); // 星期三凌晨：UTC 日期可能還在前一天
  const task = (dueDate, extra = {}) => ({ id: dueDate, status: 'todo', dueDate, ...extra });
  const tasks = [
    task('2026-12-15'), task('2026-12-16'), task('2026-12-19'), task('2026-12-20'), task('2026-12-21'),
    task('2026-12-16', { status: 'done' }), task('2026-12-01', { status: 'archived' }), task(null), task('soon'),
  ];
  assert.deepEqual(dueCounts(tasks, now, 1), { today: 1, overdue: 1, week: 3 }, 'Monday week ends on Sunday the 20th');
  assert.deepEqual(dueCounts(tasks, now, 0), { today: 1, overdue: 1, week: 2 }, 'Sunday week ends on Saturday the 19th');
  assert.equal(isDueIn(task('2026-12-15'), 'week', now, 1), false, 'overdue Todos are not also counted as due this week');
});

test('open Todos put groups with work in progress first and keep subtasks under their parent', () => {
  const rows = orderOpenTodos([
    { id: 'urgent', status: 'todo', priority: 'urgent' },
    { id: 'parent', status: 'todo', priority: 'low' },
    { id: 'child', status: 'doing', parentId: 'parent' },
    { id: 'finished', status: 'done' },
    { id: 'orphan', status: 'todo', priority: 'normal', parentId: 'finished' },
    { id: 'dropped', status: 'archived' },
  ]);
  assert.deepEqual(rows.map((row) => [row.id, row.depth]), [['parent', 0], ['child', 1], ['urgent', 0], ['orphan', 0]]);
  assert.deepEqual(orderOpenTodos([]), []);
});

test('attention level is danger for overdue or urgent, warning for due today or high, none when done', () => {
  const none = { isLate: false, dueDelta: null };
  const overdue = { isLate: true, dueDelta: -2 };
  const today = { isLate: false, dueDelta: 0 };
  assert.equal(attentionLevel({ status: 'open', priority: 'normal' }, none), '');
  assert.equal(attentionLevel({ status: 'open', priority: 'normal' }, overdue), 'overdue');
  assert.equal(attentionLevel({ status: 'open', priority: 'urgent' }, none), 'danger');
  assert.equal(attentionLevel({ status: 'open', priority: 'urgent' }, today), 'danger');
  assert.equal(attentionLevel({ status: 'open', priority: 'high' }, none), 'warning');
  assert.equal(attentionLevel({ status: 'open', priority: 'normal' }, today), 'warning');
  assert.equal(attentionLevel({ status: 'open', priority: 'high' }, overdue), 'overdue');
  assert.equal(attentionLevel({ status: 'open', priority: 'urgent' }, overdue), 'overdue');
  assert.equal(attentionLevel({ status: 'done', priority: 'urgent' }, overdue), '');
});

// 時間固定在本機 2026-12-16 10:00
const tenOClock = new Date(2026, 11, 16, 10);

test('a Todo is due soon from 60 minutes before its time today until the day ends', () => {
  const due = (dueDate, dueTime, extra = {}) => ({ id: 'x', status: 'todo', dueDate, dueTime, ...extra });
  for (const [name, task, expected] of [
    ['61 minutes ahead', due('2026-12-16', '11:01'), false],
    ['60 minutes ahead', due('2026-12-16', '11:00'), true],
    ['1 minute ahead', due('2026-12-16', '10:01'), true],
    ['passed today', due('2026-12-16', '00:00'), true],
    ['in progress', due('2026-12-16', '10:30', { status: 'doing' }), true],
    ['untimed today', due('2026-12-16', null), false],
    ['done', due('2026-12-16', '10:30', { status: 'done' }), false],
    ['archived', due('2026-12-16', '10:30', { status: 'archived' }), false],
    ['tomorrow', due('2026-12-17', '10:30'), false],
    ['yesterday', due('2026-12-15', '10:30'), false],
    ['no due date', due(null, '10:30'), false],
  ]) assert.equal(isDueSoon(task, tenOClock), expected, name);
  assert.equal(isDueSoon(due('2026-12-17', '00:30'), new Date(2026, 11, 16, 23, 50)), false, 'the hour does not reach past midnight');
});

test('Todos needing attention come due soon first, then overdue, today by time, urgent, high', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: tenOClock });
  const day = (offset) => fmtDate(addDays(new Date(), offset));
  const todo = (id, extra = {}) => ({ id, status: 'todo', priority: 'normal', ...extra });
  const tasks = [
    todo('calm'),
    todo('high', { priority: 'high', dueDate: day(3) }),
    todo('urgent', { priority: 'urgent' }),
    todo('today', { dueDate: day(0), priority: 'urgent' }),
    todo('today 14:00', { dueDate: day(0), dueTime: '14:00' }),
    todo('today 11:01', { dueDate: day(0), dueTime: '11:01' }),
    todo('soon 11:00', { dueDate: day(0), dueTime: '11:00', priority: 'urgent' }),
    todo('soon 09:30', { dueDate: day(0), dueTime: '09:30' }),
    todo('done soon', { status: 'done', dueDate: day(0), dueTime: '10:30' }),
    todo('late 1', { dueDate: day(-1), priority: 'urgent' }),
    todo('late 5', { dueDate: day(-5) }),
    todo('tomorrow', { dueDate: day(1) }),
    todo('done', { status: 'done', priority: 'urgent', dueDate: day(-9) }),
  ];
  assert.deepEqual(attentionTodos(tasks).map((task) => task.id),
    ['soon 09:30', 'soon 11:00', 'late 5', 'late 1', 'today 11:01', 'today 14:00', 'today', 'urgent', 'high']);
  assert.deepEqual(attentionTodos([todo('calm')]), []);
});

test('elapsed time rounds into the next unit instead of showing 60 minutes or 24 hours', () => {
  const minute = 60e3;
  const hour = 60 * minute;
  const day = 24 * hour;
  for (const [ms, label] of [
    [null, ''],
    [0, '1 分鐘'],
    [59.4 * minute, '59 分鐘'],
    [59.5 * minute, '1 小時'],
    [23 * hour + 29 * minute, '23 小時'],
    [23 * hour + 30 * minute, '1 天'],
    [day, '1 天'],
    [day + 29 * minute, '1 天'],
    [day + 30 * minute, '1 天 1 小時'],
    [17 * day + 23 * hour + 29 * minute, '17 天 23 小時'],
    [17 * day + 23 * hour + 30 * minute, '18 天'],
  ]) assert.equal(leadLabel(ms), label, `${ms} ms`);
});

test('the due-today label carries the time when there is one', () => {
  const at = { dueDelta: 0, dueTime: '11:00' };
  assert.deepEqual(['zh-TW', 'en', 'ja'].map((locale) => dueLabel(at, false, locale)), ['今天 11:00', 'Today 11:00', '今日 11:00']);
  assert.deepEqual(['zh-TW', 'en', 'ja'].map((locale) => dueLabel({ dueDelta: 0, dueTime: null }, false, locale)), ['今天到期', 'Due today', '今日が期限']);
  assert.equal(dueLabel(at, true), '當天結案');
  assert.equal(dueLabel({ dueDelta: 2, dueTime: '11:00' }, false), '還有 2 天');
});
