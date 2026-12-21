import assert from 'node:assert/strict';
import test from 'node:test';
import { timestampInsertionText } from './markdown-editor.ts';

test('adds a timestamp newline only away from a line start', () => {
  assert.equal(timestampInsertionText('', 0, '09:30 '), '09:30 ');
  assert.equal(timestampInsertionText('first\nsecond', 6, '09:30 '), '09:30 ');
  assert.equal(timestampInsertionText('first\nsecond', 8, '09:30 '), '\n09:30 ');
  assert.equal(timestampInsertionText('first', 5, '09:30 '), '\n09:30 ');
});
