import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDemoData } from './demo-data.js';

const NOW = new Date('2026-08-18T10:30:00+08:00');

test('buildDemoData creates three projects and distributes six todos across them', () => {
  const data = buildDemoData({ now: NOW });

  assert.equal(data.projects.length, 3);
  assert.equal(data.tasks.length, 6);
  assert.deepEqual(
    data.projects.map((project) => data.tasks.filter((task) => task.projectId === project.id).length),
    [2, 2, 2],
  );
  assert.ok(data.tasks.some((task) => task.status === 'done'));
  assert.ok(data.tasks.some((task) => task.status === 'doing'));
  assert.ok(data.tasks.some((task) => task.status === 'todo'));
});

test('buildDemoData creates five calendar days with varied work times', () => {
  const data = buildDemoData({ now: NOW });
  const dates = new Set(data.entries.map((entry) => entry.startedAt.slice(0, 10)));
  const hours = new Set(data.entries.map((entry) => new Date(entry.startedAt).getHours()));

  assert.equal(dates.size, 5);
  assert.deepEqual([...dates].sort(), [
    '2026-08-14', '2026-08-15', '2026-08-16', '2026-08-17', '2026-08-18',
  ]);
  assert.ok([...hours].some((hour) => hour < 12));
  assert.ok([...hours].some((hour) => hour >= 12 && hour < 18));
  assert.ok([...hours].some((hour) => hour >= 18));
  assert.ok(data.entries.every((entry) => entry.endedAt > entry.startedAt));
});

test('buildDemoData links every work record to a project and todo', () => {
  const data = buildDemoData({ now: NOW });
  const projectIds = new Set(data.projects.map((project) => project.id));
  const taskIds = new Set(data.tasks.map((task) => task.id));

  assert.ok(data.entries.length >= 10);
  assert.ok(data.entries.every((entry) => projectIds.has(entry.projectId)));
  assert.ok(data.entries.every((entry) => taskIds.has(entry.taskId)));
  assert.ok(data.entries.every((entry) => entry.notes.trim().length > 0));
});
