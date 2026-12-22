import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearReportFocus,
  hasReportFocus,
  setReportFocus,
} from '../src/lib/report-navigation.js';

test('report focus keeps one target and clears it for ordinary navigation', () => {
  const empty = { entryId: null, todoId: null };
  const entryFocus = setReportFocus(empty, 'entry', 'entry-1');
  assert.deepEqual(entryFocus, { entryId: 'entry-1', todoId: null });
  assert.equal(hasReportFocus(entryFocus), true);

  const todoFocus = setReportFocus(entryFocus, 'todo', 'todo-1');
  assert.deepEqual(todoFocus, { entryId: null, todoId: 'todo-1' });
  assert.deepEqual(clearReportFocus(todoFocus), empty);
  assert.equal(hasReportFocus(empty), false);
});
