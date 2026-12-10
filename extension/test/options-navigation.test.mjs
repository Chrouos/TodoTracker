import test from 'node:test';
import assert from 'node:assert/strict';
import { initialOptionsTab, notificationTarget } from '../src/lib/report-navigation.js';

test('Todo notifications open the matching Todo', () => {
  assert.deepEqual(notificationTarget('ts-due-abc-123'), { tab: 'todos', todoId: 'abc-123' });
  assert.deepEqual(notificationTarget('ts-new-xyz'), { tab: 'todos', todoId: 'xyz' });
});

test('timer and idle notifications open the timer tab', () => {
  assert.deepEqual(notificationTarget('ts-timer-1'), { tab: 'timer' });
  assert.deepEqual(notificationTarget('ts-idle-1'), { tab: 'timer' });
});

test('unknown notifications have no target', () => {
  assert.equal(notificationTarget('backup-reminder'), null);
  assert.equal(notificationTarget(undefined), null);
});

test('initial tab prefers navigation, then hash, then the stored tab', () => {
  assert.equal(initialOptionsTab({ nav: { tab: 'todos' }, hash: '#entries', stored: 'calendar' }), 'todos');
  assert.equal(initialOptionsTab({ hash: '#entries', stored: 'calendar' }), 'entries');
  assert.equal(initialOptionsTab({ hash: '#nope', stored: 'calendar' }), 'calendar');
  assert.equal(initialOptionsTab({ stored: 'bogus' }), 'report');
  assert.equal(initialOptionsTab(), 'report');
});

test('digest and long timer notifications open the right tab', () => {
  assert.deepEqual(notificationTarget('ts-digest-2026-12-10'), { tab: 'todos' });
  assert.deepEqual(notificationTarget('ts-long-entry-1'), { tab: 'timer' });
});
