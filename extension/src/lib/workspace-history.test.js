import test from 'node:test';
import assert from 'node:assert/strict';
import { groupCompletedTasks } from './workspace-history.js';

test('groups completed tasks newest first and keeps undated tasks last', () => {
  // 月份依本機時間分組，用本機時間建資料才不會因時區跑到前一個月
  const tasks = [{ id: 'a', completedAt: new Date(2026, 7, 1, 10).toISOString() }, { id: 'b', completedAt: null }, { id: 'c', completedAt: new Date(2026, 8, 2, 10).toISOString() }];
  assert.deepEqual(groupCompletedTasks(tasks).map(({ month, tasks: items }) => [month, items.map((item) => item.id)]), [['2026-09', ['c']], ['2026-08', ['a']], ['', ['b']]]);
  assert.equal(tasks[0].id, 'a');
});
