import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dailyGoalProgress,
  overlapSeconds,
  buildReportQuality,
  buildProjectTaskMetrics,
  buildReportActionItems,
  buildWorkspaceTodoProgress,
  buildProjectHealthRows,
} from '../src/lib/report-metrics.js';

const entry = (overrides = {}) => ({
  id: 'entry-1',
  projectId: null,
  taskId: null,
  tagIds: [],
  description: '',
  notes: '',
  startedAt: wall('2026-08-20T23:30:00'),
  endedAt: wall('2026-08-21T01:30:00'),
  deletedAt: null,
  ...overrides,
});

test('overlapSeconds splits an overnight entry at local day boundaries', () => {
  const overnight = entry();
  assert.equal(overlapSeconds(overnight, '2026-08-20', '2026-08-20'), 1800);
  assert.equal(overlapSeconds(overnight, '2026-08-21', '2026-08-21'), 5400);
});

test('buildReportQuality counts unclassified work and overdue Todos', () => {
  const entries = [
    entry({ id: 'unclassified', endedAt: wall('2026-08-20T23:45:00') }),
    entry({
      id: 'linked', projectId: 'p1', taskId: 't1', notes: 'done',
      startedAt: wall('2026-08-21T09:00:00'), endedAt: wall('2026-08-21T11:00:00'),
    }),
    entry({
      id: 'no-notes', projectId: 'p1',
      startedAt: wall('2026-08-21T13:00:00'), endedAt: wall('2026-08-21T14:00:00'),
    }),
  ];
  const tasks = [
    { id: 't1', status: 'doing', dueDate: '2026-08-19' },
    { id: 't2', status: 'todo', dueDate: '2026-08-20' },
  ];

  assert.deepEqual(buildReportQuality(entries, tasks, '2026-08-21'), {
    unclassifiedSeconds: 900,
    overdueTodoCount: 2,
    overdueTaskIds: ['t1', 't2'],
    unclassifiedEntryIds: ['unclassified'],
  });
});

test('buildProjectTaskMetrics reports completion, work, and overdue state by project', () => {
  const tasks = [
    { id: 't1', projectId: 'p1', status: 'done', openedAt: wall('2026-08-18T09:00:00'), completedAt: wall('2026-08-20T09:00:00'), dueDate: '2026-08-21' },
    { id: 't2', projectId: 'p1', status: 'todo', openedAt: wall('2026-08-19T09:00:00'), completedAt: null, dueDate: '2026-08-20' },
  ];
  const entries = [
    entry({ id: 'work-1', projectId: 'p1', taskId: 't1', startedAt: wall('2026-08-20T10:00:00'), endedAt: wall('2026-08-20T12:00:00') }),
    entry({ id: 'work-2', projectId: 'p1', taskId: 't2', startedAt: wall('2026-08-21T10:00:00'), endedAt: wall('2026-08-21T11:00:00') }),
    entry({ id: 'work-direct', projectId: 'p1', startedAt: wall('2026-08-21T11:00:00'), endedAt: wall('2026-08-21T12:00:00') }),
  ];

  assert.deepEqual(buildProjectTaskMetrics(tasks, entries, '2026-08-21'), [{
    projectId: 'p1',
    total: 2,
    done: 1,
    completionRate: 0.5,
    overdue: 1,
    workedSeconds: 14400,
    averageLeadMs: 172800000,
  }]);
});

test('buildReportQuality keeps entry ids for actionable data issues', () => {
  const quality = buildReportQuality([
    entry({ id: 'no-notes', projectId: 'p1', taskId: 't1' }),
    entry({ id: 'unlinked', projectId: 'p1' }),
    entry({ id: 'unclassified' }),
  ], [], '2026-08-21');

  assert.deepEqual(quality.unclassifiedEntryIds, ['unclassified']);
});

test('buildReportActionItems puts actionable data issues before informational ones', () => {
  assert.deepEqual(buildReportActionItems({
    overdueTodoCount: 2,
    unclassifiedSeconds: 900,
  }), [
    { kind: 'overdue', tone: 'danger', label: '逾期 Todo', value: 2 },
    { kind: 'unclassified', tone: 'warning', label: '未分類工時', value: 900 },
  ]);
});

test('buildReportActionItems returns a clear state when there is nothing to fix', () => {
  assert.deepEqual(buildReportActionItems({
    overdueTodoCount: 0,
    unclassifiedSeconds: 0,
  }), [
    { kind: 'clear', tone: 'success', label: '目前沒有待處理項目', value: 0 },
  ]);
});

test('buildWorkspaceTodoProgress reflects Todo completion changes', () => {
  assert.deepEqual(buildWorkspaceTodoProgress([
    { total: 10, done: 9 },
    { total: 4, done: 2 },
  ]), { done: 11, total: 14 });
  assert.deepEqual(buildWorkspaceTodoProgress([
    { total: 10, done: 10 },
    { total: 4, done: 2 },
  ]), { done: 12, total: 14 });
});

test('buildProjectHealthRows sorts projects by attention before workload', () => {
  const metrics = [
    { projectId: 'busy', total: 8, done: 7, completionRate: 0.875, overdue: 0, workedSeconds: 7200, averageLeadMs: 86400000 },
    { projectId: 'late', total: 2, done: 1, completionRate: 0.5, overdue: 1, workedSeconds: 1800, averageLeadMs: 86400000 },
    { projectId: 'slow', total: 4, done: 1, completionRate: 0.25, overdue: 0, workedSeconds: 3600, averageLeadMs: 8 * 86400000 },
  ];

  assert.deepEqual(buildProjectHealthRows(metrics).map((row) => ({
    projectId: row.projectId,
    status: row.status,
    tone: row.tone,
    remaining: row.remaining,
  })), [
    { projectId: 'late', status: '逾期', tone: 'danger', remaining: 1 },
    { projectId: 'slow', status: '進度偏低', tone: 'warning', remaining: 3 },
    { projectId: 'busy', status: '進行中', tone: 'muted', remaining: 1 },
  ]);
});

test('dailyGoalProgress reports progress and caps the bar width', () => {
  assert.deepEqual(dailyGoalProgress(4 * 3600, 8), { goalSeconds: 8 * 3600, percent: 50, width: 50, reached: false });
  const over = dailyGoalProgress(10 * 3600, 8);
  assert.equal(over.percent, 125);
  assert.equal(over.width, 100);
  assert.equal(over.reached, true);
});

test('dailyGoalProgress is off when no goal is set', () => {
  assert.equal(dailyGoalProgress(3600, 0), null);
  assert.equal(dailyGoalProgress(3600, undefined), null);
});

import { buildTagShare, findUntrackedGaps, matchesReportFilter, NO_TAG } from '../src/lib/report-metrics.js';

// 測試寫的是本機牆上時間，換算成 ISO 才能在任何時區跑（CI 也會用其他 TZ 跑）
const wall = (local) => new Date(local).toISOString();

test('report filter matches project scope and tags', () => {
  const scope = new Set(['web', 'web-child']);
  assert.equal(matchesReportFilter({ projectId: 'web-child', tagIds: [] }, { projectScope: scope }), true);
  assert.equal(matchesReportFilter({ projectId: 'other', tagIds: [] }, { projectScope: scope }), false);
  assert.equal(matchesReportFilter({ projectId: null }, { projectScope: new Set(['']) }), true, 'unclassified');
  assert.equal(matchesReportFilter({ projectId: 'web', tagIds: ['meet'] }, { tagId: 'meet' }), true);
  assert.equal(matchesReportFilter({ projectId: 'web', tagIds: ['dev'] }, { tagId: 'meet' }), false);
  assert.equal(matchesReportFilter({ projectId: 'web' }, { tagId: NO_TAG }), true);
  assert.equal(matchesReportFilter({ projectId: 'web', tagIds: ['dev'] }, { tagId: NO_TAG }), false);
  assert.equal(matchesReportFilter({ projectId: 'web' }), true);
  assert.equal(matchesReportFilter(null), false);
});

test('tag share counts multi-tag time under each tag and keeps untagged last', () => {
  const tags = [{ id: 'meet', name: 'Meeting', color: '#f00' }, { id: 'dev', name: 'Dev', color: '#0f0' }];
  const share = buildTagShare({
    tags,
    untaggedLabel: 'No tag',
    items: [
      { tagIds: ['meet', 'dev'], seconds: 3600 },
      { tagIds: ['dev'], seconds: 1800 },
      { tagIds: [], seconds: 7200 },
      { tagIds: ['deleted-tag'], seconds: 600 },
    ],
  });
  assert.equal(share.total, 13200);
  assert.deepEqual(share.rows.map((row) => [row.id, row.seconds]), [['dev', 5400], ['meet', 3600], [NO_TAG, 7800]]);
  assert.equal(share.rows.at(-1).name, 'No tag');
  assert.equal(buildTagShare({ tags, items: [] }).rows.length, 0);
});

test('untracked gaps only fall between the first and last work of the day', () => {
  const at = (h, m = 0) => new Date(2026, 11, 10, h, m).toISOString();
  const entries = [
    { startedAt: at(9), endedAt: at(10) },
    { startedAt: at(10, 10), endedAt: at(11) },    // 10 分鐘：太短
    { startedAt: at(12), endedAt: at(13) },        // 11–12 空檔
    { startedAt: at(12, 30), endedAt: at(14) },    // 重疊
    { startedAt: at(15), endedAt: at(16), deletedAt: at(16) }, // 已刪除
  ];
  const gaps = findUntrackedGaps(entries, '2026-12-10', { now: new Date(2026, 11, 10, 18) });
  assert.deepEqual(gaps.map((gap) => [gap.startedAt, gap.endedAt]), [[at(11), at(12)]]);
  assert.equal(gaps[0].seconds, 3600);
});

test('a running timer closes the day so the gap before it counts', () => {
  const at = (h, m = 0) => new Date(2026, 11, 10, h, m).toISOString();
  const gaps = findUntrackedGaps(
    [{ startedAt: at(9), endedAt: at(10) }],
    '2026-12-10',
    { now: new Date(2026, 11, 10, 15), timer: { startedAt: at(13) }, minMinutes: 45 },
  );
  assert.deepEqual(gaps.map((gap) => [gap.startedAt, gap.endedAt]), [[at(10), at(13)]]);
  assert.deepEqual(findUntrackedGaps([], '2026-12-10', { now: new Date(2026, 11, 10, 15) }), []);
});
