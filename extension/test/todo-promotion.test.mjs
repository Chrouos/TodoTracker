// 有工作紀錄（沒刪除）的 Todo 不會停在待辦。每條會造成這種狀態的寫入都要當場改成進行中，讀取不寫入。
import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { pick, drop } from './storage-fake.mjs';

let storage;
let requested;
globalThis.chrome = { storage: { local: {
  async get(key) { requested.push(...[].concat(key)); return structuredClone(pick(storage, key)); },
  async set(patch) { Object.assign(storage, structuredClone(patch)); },
  async remove(key) { drop(storage, key); },
} } };
const db = await import('../src/lib/db.js');
beforeEach(() => { storage = {}; requested = []; });

const hourAgo = () => new Date(Date.now() - 3600e3).toISOString();
const statusOf = async (id) => (await db.listTasks()).find((task) => task.id === id).status;
const logTime = (taskId, extra = {}) => db.upsertEntry({ taskId, startedAt: hourAgo(), endedAt: new Date().toISOString(), ...extra });
const readsEntryShards = () => requested.some((key) => key.startsWith('entries:'));

test('listing Todos writes nothing and reads no time entries', async () => {
  const task = await db.upsertTask({ title: 'Read me' });
  await logTime(task.id);
  const before = structuredClone(storage);
  requested = [];
  await db.listTasks();
  assert.deepEqual(storage, before);
  assert.deepEqual(requested, ['tasks']);
});

test('reopening a done Todo with recorded time puts it back in progress', async () => {
  const task = await db.upsertTask({ title: 'Recorded' });
  await logTime(task.id);
  await db.upsertTask({ ...storage.tasks[0], status: 'done' });
  const reopened = await db.upsertTask({ ...storage.tasks[0], status: 'todo' });
  assert.equal(reopened.status, 'doing');
  assert.equal(reopened.completedAt, null);
  assert.equal(reopened.reopenCount, 1);
  assert.equal(await statusOf(task.id), 'doing');
});

test('moving an in-progress Todo with recorded time back to waiting keeps it in progress', async () => {
  const task = await db.upsertTask({ title: 'Recorded' });
  await logTime(task.id);
  await db.upsertTask({ ...storage.tasks[0], status: 'todo' });
  assert.equal(await statusOf(task.id), 'doing');
});

test('a Todo whose only entry was deleted can wait again', async () => {
  const task = await db.upsertTask({ title: 'Deleted time' });
  const entry = await logTime(task.id);
  await db.deleteEntry(entry.id);
  await db.upsertTask({ ...storage.tasks[0], status: 'todo' });
  assert.equal(await statusOf(task.id), 'todo');
});

test('creating a Todo that entries already point to starts in progress', async () => {
  await logTime('made-elsewhere');
  await db.upsertTask({ id: 'made-elsewhere', title: 'From the web', status: 'todo' });
  assert.equal(await statusOf('made-elsewhere'), 'doing');
});

test('editing a waiting Todo or creating a new one reads no time entries', async () => {
  await logTime(null);
  requested = [];
  const task = await db.upsertTask({ title: 'New' });
  await db.upsertTask({ ...task, title: 'Renamed' });
  assert.equal(readsEntryShards(), false);
  assert.equal(await statusOf(task.id), 'todo');
});

test('restoring a deleted entry puts its waiting Todo in progress', async () => {
  const task = await db.upsertTask({ title: 'Restored' });
  const entry = await logTime(task.id);
  await db.deleteEntry(entry.id);
  await db.upsertTask({ ...storage.tasks[0], status: 'todo' });
  await db.restoreEntry(entry.id);
  assert.equal(await statusOf(task.id), 'doing');
});

test('importing a backup puts waiting Todos with recorded time in progress', async () => {
  const entry = (id, taskId, deletedAt = null) => ({ id, taskId, startedAt: hourAgo(), endedAt: new Date().toISOString(), deletedAt });
  await db.importAll({
    version: 1, projects: [], tags: [], schedules: [], calendarPlans: [],
    tasks: [
      { id: 'recorded', title: 'Recorded', status: 'todo' },
      { id: 'deleted-time', title: 'Deleted time', status: 'todo' },
      { id: 'finished', title: 'Finished', status: 'done' },
    ],
    entries: [entry('e1', 'recorded'), entry('e2', 'deleted-time', hourAgo()), entry('e3', 'finished')],
  });
  assert.equal(await statusOf('recorded'), 'doing');
  assert.equal(await statusOf('deleted-time'), 'todo');
  assert.equal(await statusOf('finished'), 'done');
});

test('stopping a timer on a waiting Todo puts it in progress', async () => {
  const task = await db.upsertTask({ title: 'Timed' });
  await db.startTimer({ taskId: task.id });
  assert.equal(await statusOf(task.id), 'todo');
  await db.stopTimer();
  assert.equal(await statusOf(task.id), 'doing');
});
