import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDigest, clockMinutes, isReminderDue, shouldSendDigest, shouldWarnLongTimer } from './reminders.js';

const at = (h, m = 0, day = 10) => new Date(2026, 11, day, h, m);

test('clock times parse HH:MM and reject anything else', () => {
  assert.equal(clockMinutes('09:30'), 570);
  assert.equal(clockMinutes('9:05'), 545);
  assert.equal(clockMinutes(''), null);
  assert.equal(clockMinutes('24:00'), null);
  assert.equal(clockMinutes('ab'), null);
});

test('the daily digest goes out once a day after its time, catching up if Chrome opens late', () => {
  assert.equal(shouldSendDigest('09:00', null, at(8, 59)), false);
  assert.equal(shouldSendDigest('09:00', null, at(9, 0)), true);
  assert.equal(shouldSendDigest('09:00', '2026-12-09', at(15, 0)), true, 'late start still sends today');
  assert.equal(shouldSendDigest('09:00', '2026-12-10', at(15, 0)), false, 'only once a day');
  assert.equal(shouldSendDigest('', null, at(15, 0)), false, 'empty time turns it off');
});

test('the digest lists overdue and today\'s open Todos, with or without a due time', () => {
  const tasks = [
    { id: 'late', status: 'todo', dueDate: '2026-12-08' },
    { id: 'later', status: 'doing', dueDate: '2026-12-09' },
    { id: 'noon', status: 'todo', dueDate: '2026-12-10', dueTime: '12:00' },
    { id: 'anytime', status: 'todo', dueDate: '2026-12-10' },
    { id: 'morning', status: 'todo', dueDate: '2026-12-10', dueTime: '08:00' },
    { id: 'done', status: 'done', dueDate: '2026-12-10' },
    { id: 'future', status: 'todo', dueDate: '2026-12-11' },
    { id: 'none', status: 'todo' },
  ];
  const digest = buildDigest(tasks, at(9));
  assert.deepEqual(digest.overdue.map((task) => task.id), ['late', 'later']);
  assert.deepEqual(digest.today.map((task) => task.id), ['morning', 'noon', 'anytime']);
});

test('reminders fire at due time minus the lead, once, and again after a snooze', () => {
  const task = { status: 'todo', dueDate: '2026-12-10', dueTime: '17:30' };
  assert.equal(isReminderDue(task, { now: at(17, 19), leadMinutes: 10 }), false);
  assert.equal(isReminderDue(task, { now: at(17, 20), leadMinutes: 10 }), true);
  assert.equal(isReminderDue({ ...task, remindedAt: at(17, 20).toISOString() }, { now: at(17, 25) }), false);
  assert.equal(isReminderDue({ ...task, dueTime: null }, { now: at(23) }), false);
  assert.equal(isReminderDue({ ...task, dueDate: '2026-12-09' }, { now: at(23) }), false);
  const snoozed = { ...task, remindedAt: at(17, 30).toISOString(), snoozeUntil: at(17, 40).toISOString() };
  assert.equal(isReminderDue(snoozed, { now: at(17, 39) }), false);
  assert.equal(isReminderDue(snoozed, { now: at(17, 40) }), true);
  assert.equal(isReminderDue({ ...snoozed, status: 'done' }, { now: at(18) }), false);
});

test('a long timer warns once after the configured hours', () => {
  const timer = { startedAt: at(9).toISOString() };
  assert.equal(shouldWarnLongTimer(timer, 3, at(11, 59)), false);
  assert.equal(shouldWarnLongTimer(timer, 3, at(12)), true);
  assert.equal(shouldWarnLongTimer({ ...timer, longNotifiedAt: at(12).toISOString() }, 3, at(13)), false);
  assert.equal(shouldWarnLongTimer(timer, 0, at(20)), false);
  assert.equal(shouldWarnLongTimer(null, 3, at(20)), false);
});

test('a reminder lead can reach back across midnight', () => {
  const task = { status: 'todo', dueDate: '2026-12-11', dueTime: '00:05' };
  assert.equal(isReminderDue(task, { now: at(23, 54), leadMinutes: 10 }), false);
  assert.equal(isReminderDue(task, { now: at(23, 55), leadMinutes: 10 }), true, '23:55 the day before');
  assert.equal(isReminderDue(task, { now: at(0, 1, 12), leadMinutes: 10 }), false, 'not after the due day ends');
});
