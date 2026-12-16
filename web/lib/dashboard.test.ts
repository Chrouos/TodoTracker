import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDashboard } from './dashboard';
import { buildProjectWorkspace } from './projectWorkspace';
import type { Entry, Project, Task } from './types';

// 2026-12-16 是星期三；全部用本機時間，任何時區都要過
const NOW = new Date(2026, 11, 16, 10);
const at = (day: number, hour: number) => new Date(2026, 11, day, hour).toISOString();
const task = (id: string, extra: Partial<Task> = {}): Task => ({
  id, projectId: 'root', title: id, notes: '', status: 'todo', openedAt: at(1, 9), dueDate: null,
  completedAt: null, reopenCount: 0, sortOrder: 0, createdAt: at(1, 9), updatedAt: at(1, 9), ...extra,
});
const project = (id: string, extra: Partial<Project> = {}): Project => ({
  id, parentId: null, name: id, color: '#000', archivedAt: null, createdAt: '', ...extra,
});
const entry = (id: string, startedAt: string, endedAt: string | null, extra: Partial<Entry> = {}): Entry => ({
  id, clientEntryId: id, projectId: 'root', taskId: null, description: '', notes: '', tagIds: [],
  startedAt, endedAt, source: 'manual', createdAt: '', updatedAt: '', deletedAt: null, ...extra,
});
const build = (extra: Partial<Parameters<typeof buildDashboard>[0]>) => buildDashboard({
  projects: [project('root')], tasks: [], entries: [], timer: null,
  settings: { idleThresholdMin: 15, weekStartsOn: 1, roundToMin: 0 }, ...extra,
}, NOW);
const ids = (list: { id: string }[]) => list.map((item) => item.id);

test('focus lists overdue, then due today, then other work in progress, each once', () => {
  const board = build({ tasks: [
    task('doing-low', { status: 'doing', priority: 'low' }),
    task('doing-urgent', { status: 'doing', priority: 'urgent' }),
    task('today', { dueDate: '2026-12-16' }),
    task('late-doing', { dueDate: '2026-12-10', status: 'doing' }),
    task('tomorrow', { dueDate: '2026-12-17' }),
    task('idle'),
    task('finished', { dueDate: '2026-12-16', status: 'done' }),
    task('archived', { dueDate: '2026-12-16', status: 'archived' }),
  ] });
  assert.deepEqual(ids(board.focus), ['late-doing', 'today', 'doing-urgent', 'doing-low']);
});

test('upcoming covers tomorrow through seven days ahead', () => {
  const board = build({ tasks: ['2026-12-16', '2026-12-17', '2026-12-23', '2026-12-24'].map((dueDate) => task(dueDate, { dueDate })) });
  assert.deepEqual(ids(board.upcoming), ['2026-12-17', '2026-12-23']);
});

test('attention finds open Todos over their estimate or reopened, counting the running timer', () => {
  const board = build({
    tasks: [
      task('running', { estimateMinutes: 60 }),
      task('within', { estimateMinutes: 600 }),
      task('reopened', { reopenCount: 2 }),
      task('closed', { reopenCount: 2, status: 'done', completedAt: at(15, 9) }),
    ],
    entries: [entry('a', at(15, 9), at(15, 10), { taskId: 'running' }), entry('b', at(15, 9), at(15, 10), { taskId: 'within' })],
    timer: { entryId: 'r', clientEntryId: 'r', startedAt: at(16, 9), projectId: 'root', taskId: 'running', description: '', notes: '', tagIds: [], idleSince: null },
  });
  assert.deepEqual(board.attention.map((row) => row.task.id), ['running', 'reopened']);
  assert.equal(board.attention[0].progress?.overSeconds, 3600);
});

test('completed counts each of the last seven local days, ending today', () => {
  const done = (id: string, day: number, hour: number) => task(id, { status: 'done', completedAt: at(day, hour) });
  const board = build({ tasks: [done('a', 16, 0), done('b', 15, 23), done('c', 15, 1), done('d', 10, 0), done('old', 9, 23)] });
  assert.deepEqual(board.completed.map((d) => d.count), [1, 0, 0, 0, 0, 2, 1]);
  assert.equal(board.completed[6].date, '2026-12-16');
});

test('project progress rolls up children, skips archived ones and drops idle projects', () => {
  const board = build({
    projects: [project('root'), project('child', { parentId: 'root' }), project('old', { parentId: 'root', archivedAt: at(1, 0) }), project('idle'), project('tracked')],
    tasks: [
      task('a', { projectId: 'child', status: 'done', completedAt: at(15, 9), estimateMinutes: 60 }),
      task('b', { projectId: 'child', dueDate: '2026-12-10' }),
      task('c', { projectId: 'root' }),
      task('d', { projectId: 'old' }),
      task('e', { projectId: 'idle', status: 'done', completedAt: at(15, 9) }),
    ],
    // 跨進本週（星期一 12/14）的紀錄只算週一之後的 1 小時
    entries: [entry('x', at(13, 22), at(14, 1), { projectId: 'child', taskId: 'a' }), entry('y', at(16, 8), at(16, 9), { projectId: 'tracked' })],
  });
  assert.deepEqual(board.projects.map((row) => row.project.id), ['root', 'tracked']);
  const [root, tracked] = board.projects;
  assert.deepEqual([root.done, root.open, root.percent, root.overdue, root.weekSeconds], [1, 2, 33, 1, 3600]);
  assert.deepEqual(root.estimate, { estimateSeconds: 3600, workedSeconds: 3 * 3600 });
  assert.deepEqual([tracked.percent, tracked.estimate, tracked.weekSeconds], [null, null, 3600]);
  assert.equal(board.todaySeconds, 3600);
  assert.equal(board.weekSeconds, 7200);
});

test('the project workspace counts overdue Todos by the local day', (t) => {
  const overdueAt = (now: Date) => {
    t.mock.timers.enable({ apis: ['Date'], now });
    const result = buildProjectWorkspace('root', [project('root')], [
      task('yesterday', { dueDate: '2026-12-15' }), task('today', { dueDate: '2026-12-16' }),
    ], []);
    t.mock.timers.reset();
    return result?.stats.overdueCount;
  };
  assert.equal(overdueAt(new Date(2026, 11, 16, 1)), 1, 'just after midnight, east of UTC');
  assert.equal(overdueAt(new Date(2026, 11, 16, 23)), 1, 'late evening, west of UTC');
});
