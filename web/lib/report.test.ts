import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildProjectTaskMetrics,
  buildReportQuality,
  clipEntryToRange,
  comparisonBounds,
  filterReportEntries,
  splitEntryByDay,
} from './report';

// 測試寫的是本機牆上時間，換算成 ISO 才能在任何時區跑（CI 也會用其他 TZ 跑）
const wall = (local: string) => new Date(local).toISOString();

test('splitEntryByDay preserves total seconds while splitting overnight work', () => {
  const result = splitEntryByDay({
    startedAt: wall('2026-08-20T23:30:00'),
    endedAt: wall('2026-08-21T01:30:00'),
  });

  assert.deepEqual(result, [
    { date: '2026-08-20', seconds: 1800 },
    { date: '2026-08-21', seconds: 5400 },
  ]);
});

test('filterReportEntries excludes unfinished and deleted records and applies dimensions', () => {
  const baseEntry = { clientEntryId: '', source: 'manual' as const, createdAt: '', updatedAt: '' };
  const entries = [
    {
      ...baseEntry,
      id: 'keep', projectId: 'p1', taskId: 't1', tagIds: ['tag-a'], description: 'Build', notes: '',
      startedAt: wall('2026-08-20T09:00:00'), endedAt: wall('2026-08-20T10:00:00'), deletedAt: null,
    },
    { ...baseEntry, id: 'other', projectId: 'p2', taskId: 't2', tagIds: ['tag-b'], description: 'Other', notes: '', startedAt: wall('2026-08-20T09:00:00'), endedAt: wall('2026-08-20T10:00:00'), deletedAt: null },
    { ...baseEntry, id: 'running', projectId: 'p1', taskId: 't1', tagIds: ['tag-a'], description: 'Running', notes: '', startedAt: wall('2026-08-20T09:00:00'), endedAt: null, deletedAt: null },
    { ...baseEntry, id: 'deleted', projectId: 'p1', taskId: 't1', tagIds: ['tag-a'], description: 'Deleted', notes: '', startedAt: wall('2026-08-20T09:00:00'), endedAt: wall('2026-08-20T10:00:00'), deletedAt: wall('2026-08-20T11:00:00') },
  ];

  assert.deepEqual(filterReportEntries(entries, { projectId: 'p1', taskId: 't1', tagId: 'tag-a', query: 'build' }).map((entry) => entry.id), ['keep']);
});

test('Web report metrics expose quality and project Todo summaries', () => {
  const entries = [{
    clientEntryId: '', source: 'manual' as const, createdAt: '', updatedAt: '',
    id: 'e1', projectId: 'p1', taskId: null, tagIds: [], description: '', notes: '',
    startedAt: wall('2026-08-21T09:00:00'), endedAt: wall('2026-08-21T10:00:00'), deletedAt: null,
  }];
  const tasks = [{
    id: 't1', projectId: 'p1', title: 'Late', notes: '', status: 'todo' as const,
    openedAt: wall('2026-08-18T09:00:00'), dueDate: '2026-08-20', completedAt: null,
    reopenCount: 0, sortOrder: 0, createdAt: '', updatedAt: '', dueTime: null, scheduleId: null,
  }];

  assert.equal(buildReportQuality(entries, tasks, '2026-08-21').overdueTodoCount, 1);
  assert.deepEqual(buildProjectTaskMetrics(tasks, entries, '2026-08-21')[0], {
    projectId: 'p1',
    total: 1,
    done: 0,
    completionRate: 0,
    overdue: 1,
    workedSeconds: 3600,
    averageLeadMs: null,
  });
});

test('comparisonBounds compares only the elapsed part of a running period, like the extension', () => {
  const monday = new Date(2026, 11, 7);
  const now = new Date(2026, 11, 7, 10, 0);
  const week = comparisonBounds('week', { from: monday, to: new Date(2026, 11, 14) }, now)!;
  assert.equal(week.current.to.getTime(), now.getTime());
  assert.equal(week.previous.from.getTime(), new Date(2026, 10, 30).getTime());
  assert.equal(week.previous.to.getTime(), new Date(2026, 10, 30, 10, 0).getTime(), 'last Monday up to the same time');

  const march = comparisonBounds('month', { from: new Date(2027, 2, 1), to: new Date(2027, 3, 1) }, new Date(2027, 2, 31, 12))!;
  assert.equal(march.previous.from.getTime(), new Date(2027, 1, 1).getTime(), 'previous calendar month, not Jan 29');
  assert.equal(march.previous.to.getTime(), new Date(2027, 2, 1).getTime(), 'February has no 31st, so all of it');
  assert.equal(comparisonBounds('all', { from: new Date(0), to: null }), null);
});

test('clipEntryToRange keeps only the part inside the range', () => {
  const entry = { id: 'x', startedAt: '2026-12-06T15:00:00.000Z', endedAt: '2026-12-06T17:00:00.000Z' };
  const clipped = clipEntryToRange(entry, new Date('2026-12-06T16:00:00.000Z'), null)!;
  assert.equal(clipped.startedAt, '2026-12-06T16:00:00.000Z');
  assert.equal(clipped.endedAt, '2026-12-06T17:00:00.000Z');
  assert.equal(clipped.id, 'x');
  assert.equal(clipEntryToRange(entry, new Date('2026-12-07T00:00:00.000Z'), null), null);
  assert.equal(clipEntryToRange({ ...entry, endedAt: null }, new Date(0), null), null);
});
