// db.js 的核心寫入流程：計時、進位、閒置扣除、刪除時的關聯處理。
import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { storedEntries } from './storage-fake.mjs';

let storage;
globalThis.chrome = { storage: { local: {
  async get(key) {
    if (key == null) return structuredClone(storage);
    const keys = Array.isArray(key) ? key : [key];
    return structuredClone(Object.fromEntries(keys.filter((k) => k in storage).map((k) => [k, storage[k]])));
  },
  async set(patch) { Object.assign(storage, structuredClone(patch)); },
  async remove(key) { for (const k of [].concat(key)) delete storage[k]; },
} } };
const db = await import('../src/lib/db.js');
beforeEach(() => { storage = {}; });

const minutesAgo = (m) => new Date(Date.now() - m * 60000).toISOString();

test('stopping a timer saves one entry with its notes and clears the timer', async () => {
  const timer = await db.startTimer({ description: 'Write', notes: 'draft', tagIds: ['t'] });
  await db.patchTimer({ startedAt: minutesAgo(30) });
  const entry = await db.stopTimer();
  assert.equal(entry.id, timer.entryId);
  assert.equal(entry.notes, 'draft');
  assert.deepEqual(entry.tagIds, ['t']);
  assert.ok(Math.abs(db.durationSec(entry) - 1800) <= 2);
  assert.equal(await db.getTimer(), null);
  assert.equal(storedEntries(storage).length, 1);
});

test('starting a timer while one runs saves the running one first', async () => {
  await db.startTimer({ description: 'First' });
  await db.patchTimer({ startedAt: minutesAgo(10) });
  await db.startTimer({ description: 'Second' });
  assert.deepEqual(storedEntries(storage).map((e) => e.description), ['First']);
  assert.equal((await db.getTimer()).description, 'Second');
});

test('stopping rounds the length up and discards idle time from the end', async () => {
  await db.saveSettings({ roundToMin: 15 });
  await db.startTimer({});
  await db.patchTimer({ startedAt: minutesAgo(8) });
  let entry = await db.stopTimer();
  assert.equal(db.durationSec(entry), 15 * 60, '8 minutes round up to 15');

  await db.saveSettings({ roundToMin: 0 });
  await db.startTimer({});
  await db.patchTimer({ startedAt: minutesAgo(60) });
  entry = await db.stopTimer(null, 20 * 60);
  assert.ok(Math.abs(db.durationSec(entry) - 40 * 60) <= 2, 'idle 20 minutes are discarded');

  await db.startTimer({});
  await db.patchTimer({ startedAt: minutesAgo(5) });
  entry = await db.stopTimer(null, 60 * 60);
  assert.equal(db.durationSec(entry), 1, 'discarding more than the length keeps a 1-second entry');
});

test('resolving idle time moves the start forward without ending the timer', async () => {
  await db.startTimer({});
  await db.patchTimer({ startedAt: minutesAgo(60), idleSince: minutesAgo(20) });
  const kept = await db.resolveIdleTimer(10 * 60);
  assert.equal(kept.idleSince, null);
  assert.ok(Math.abs((Date.now() - new Date(kept.startedAt)) / 60000 - 50) < 0.1);
  await db.patchTimer({ idleSince: minutesAgo(5) });
  const capped = await db.resolveIdleTimer(60 * 60);
  assert.ok(Math.abs((Date.now() - new Date(capped.startedAt)) / 60000 - 45) < 0.1, 'cannot discard more than the idle time');
});

test('stopping can complete the Todo the timer is on', async () => {
  const task = await db.upsertTask({ title: 'Ship' });
  await db.startTimer({ taskId: task.id });
  await db.stopTimer(null, 0, { completeTask: true });
  const saved = storage.tasks.find((t) => t.id === task.id);
  assert.equal(saved.status, 'done');
  assert.ok(saved.completedAt);
});

test('deleting a Todo keeps its tracked time and detaches the running timer', async () => {
  const task = await db.upsertTask({ title: 'Gone' });
  await db.upsertEntry({ taskId: task.id, startedAt: minutesAgo(60), endedAt: minutesAgo(30) });
  await db.startTimer({ taskId: task.id });
  await db.deleteTask(task.id);
  assert.equal(storage.tasks.length, 0);
  assert.equal(storedEntries(storage)[0].taskId, null);
  assert.ok(storedEntries(storage)[0].endedAt, 'the entry is kept');
  assert.equal((await db.getTimer()).taskId, null);
});

test('deleting a project moves its children up and keeps entries as unclassified', async () => {
  const root = await db.upsertProject({ name: 'Root' });
  const mid = await db.upsertProject({ name: 'Mid', parentId: root.id });
  const leaf = await db.upsertProject({ name: 'Leaf', parentId: mid.id });
  await db.upsertEntry({ projectId: mid.id, startedAt: minutesAgo(60), endedAt: minutesAgo(30) });
  await db.deleteProject(mid.id);
  assert.equal(storage.projects.find((p) => p.id === leaf.id).parentId, root.id);
  assert.equal(storedEntries(storage)[0].projectId, null);
  assert.equal(storedEntries(storage).length, 1);
});

test('a project cannot be moved under its own descendant', async () => {
  const root = await db.upsertProject({ name: 'Root' });
  const child = await db.upsertProject({ name: 'Child', parentId: root.id });
  await assert.rejects(() => db.upsertProject({ ...root, parentId: child.id }));
  await assert.rejects(() => db.upsertProject({ ...root, parentId: root.id }));
});

test('deleting a tag removes it from entries', async () => {
  const tag = await db.upsertTag({ name: 'Meeting' });
  await db.upsertEntry({ tagIds: [tag.id, 'other'], startedAt: minutesAgo(60), endedAt: minutesAgo(30) });
  await db.deleteTag(tag.id);
  assert.deepEqual(storedEntries(storage)[0].tagIds, ['other']);
});

test('Todo dates: opened once, completed when done, cleared and counted when reopened', async () => {
  const task = await db.upsertTask({ title: 'Cycle', sortOrder: 5 });
  const done = await db.upsertTask({ ...task, status: 'done' });
  assert.ok(done.completedAt);
  assert.equal(done.openedAt, task.openedAt);
  const reopened = await db.upsertTask({ ...done, status: 'todo', openedAt: '2000-01-01T00:00:00.000Z' });
  assert.equal(reopened.completedAt, null);
  assert.equal(reopened.reopenCount, 1);
  assert.equal(reopened.openedAt, task.openedAt, 'openedAt cannot be overwritten');
  const { sortOrder, ...withoutOrder } = reopened;
  assert.equal((await db.upsertTask({ ...withoutOrder, title: 'Renamed' })).sortOrder, 5, 'an update without sortOrder keeps the order');
});

test('logging time on a waiting Todo marks it in progress', async () => {
  const task = await db.upsertTask({ title: 'Start' });
  await db.upsertEntry({ taskId: task.id, startedAt: minutesAgo(60), endedAt: minutesAgo(30) });
  assert.equal(storage.tasks[0].status, 'doing');
});

test('export then import gives back the same data', async () => {
  const project = await db.upsertProject({ name: 'P' });
  const task = await db.upsertTask({ title: 'T', projectId: project.id });
  await db.upsertTag({ name: 'Tag' });
  await db.upsertEntry({ projectId: project.id, taskId: task.id, startedAt: minutesAgo(60), endedAt: minutesAgo(30), notes: '# note' });
  const backup = await db.exportAll();
  storage = {};
  await db.importAll(structuredClone(backup));
  const again = await db.exportAll();
  delete backup.exportedAt;
  delete again.exportedAt;
  assert.deepEqual(again, backup);
});
