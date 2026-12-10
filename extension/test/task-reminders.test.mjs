import assert from 'node:assert/strict';
import test from 'node:test';

const storage = {};
globalThis.chrome = {
  storage: {
    local: {
      async get(key) { return { [key]: storage[key] }; },
      async set(patch) { Object.assign(storage, patch); },
      async remove(key) { delete storage[key]; },
    },
  },
};

const db = await import('../src/lib/db.js');
const today = (() => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
})();
const reminded = async (id) => (await db.listTasks({ includeDone: true })).find((task) => task.id === id).remindedAt;

test('a reminder fires again after the due time changes or the Todo is reopened', async () => {
  const task = await db.upsertTask({ title: 'Report', dueDate: today, dueTime: '00:00' });
  assert.deepEqual((await db.pendingReminders()).map((t) => t.id), [task.id]);
  await db.markReminded(task.id);
  assert.deepEqual(await db.pendingReminders(), []);

  // 其他欄位的修改不應該讓提醒再響一次
  let current = (await db.listTasks()).find((t) => t.id === task.id);
  await db.upsertTask({ ...current, title: 'Weekly report' });
  assert.ok(await reminded(task.id));

  current = (await db.listTasks()).find((t) => t.id === task.id);
  await db.upsertTask({ ...current, dueTime: '00:01' });
  assert.equal(await reminded(task.id), null);
  assert.deepEqual((await db.pendingReminders()).map((t) => t.id), [task.id]);

  await db.markReminded(task.id);
  current = (await db.listTasks()).find((t) => t.id === task.id);
  await db.upsertTask({ ...current, status: 'done' });
  current = (await db.listTasks({ includeDone: true })).find((t) => t.id === task.id);
  await db.upsertTask({ ...current, status: 'todo' });
  assert.equal(await reminded(task.id), null);
});
