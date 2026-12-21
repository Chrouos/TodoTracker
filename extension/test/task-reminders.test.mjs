import assert from 'node:assert/strict';
import test from 'node:test';
import { pick, drop, storedEntries } from './storage-fake.mjs';

const storage = {};
const delay = () => new Promise((resolve) => setTimeout(resolve, 1));
globalThis.chrome = {
  storage: {
    local: {
      // 真的 chrome.storage 是非同步的；延遲 1 毫秒，讓同時進行的讀寫會交錯
      async get(key) { await delay(); return structuredClone(pick(storage, key)); },
      async set(patch) { await delay(); Object.assign(storage, structuredClone(patch)); },
      async remove(key) { drop(storage, key); },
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

test('records saved without dueTime keep their reminder state when edited', async () => {
  const task = await db.upsertTask({ title: 'Legacy', dueDate: today, dueTime: '00:00' });
  await db.markReminded(task.id);
  // 模擬舊資料：欄位不存在而不是 null
  const stored = await chrome.storage.local.get('tasks');
  const legacy = stored.tasks.map((t) => (t.id === task.id ? (({ dueTime, ...rest }) => ({ ...rest, dueTime: undefined }))(t) : t));
  await chrome.storage.local.set({ tasks: legacy });
  const current = (await db.listTasks()).find((t) => t.id === task.id);
  await db.upsertTask({ ...current, dueTime: null, title: 'Legacy edited' });
  assert.ok(await reminded(task.id), 'an unrelated edit must not re-arm the reminder');
});

test('importing a backup without settings keeps the current settings', async () => {
  await db.saveSettings({ language: 'ja', dailyDigestTime: '07:45' });
  await db.importAll({ version: 1, projects: [], tags: [], tasks: [], entries: [] });
  let settings = await db.getSettings();
  assert.equal(settings.language, 'ja');
  assert.equal(settings.dailyDigestTime, '07:45');

  await db.importAll({ version: 1, projects: [], tags: [], tasks: [], entries: [], settings: { language: 'en' } });
  settings = await db.getSettings();
  assert.equal(settings.language, 'en', 'a backup that carries settings still restores them');
  assert.equal(settings.dailyDigestTime, '09:00');
});

test('a reminder is not marked sent if the due time changed after it was picked up', async () => {
  const task = await db.upsertTask({ title: 'Moved', dueDate: today, dueTime: '00:00' });
  const [picked] = (await db.pendingReminders()).filter((t) => t.id === task.id);
  const current = (await db.listTasks()).find((t) => t.id === task.id);
  await db.upsertTask({ ...current, dueTime: '23:59' });
  await db.markReminded(task.id, { dueDate: picked.dueDate, dueTime: picked.dueTime });
  assert.equal(await reminded(task.id), null, 'the new due time can still be reminded');
});

test('fixing old recorded Todos on update never overwrites a write made at the same time', async () => {
  // 舊版留下有紀錄卻還是待辦的 Todo；安裝／更新時改成進行中，這個寫入不能蓋掉同時新增的 Todo
  const stuck = await db.upsertTask({ title: 'Recorded', status: 'todo' });
  await db.upsertEntry({ taskId: stuck.id, description: 'x', startedAt: new Date(Date.now() - 60000).toISOString(), endedAt: new Date().toISOString() });
  const tasks = await chrome.storage.local.get('tasks');
  await chrome.storage.local.set({ tasks: tasks.tasks.map((t) => (t.id === stuck.id ? { ...t, status: 'todo' } : t)) });
  const before = structuredClone(storage.tasks);
  await db.listTasks();
  assert.deepEqual(storage.tasks, before, 'reading writes nothing');
  const [, added] = await Promise.all([db.migrateEntryStorage(), db.upsertTask({ title: 'Added meanwhile' })]);
  const all = await db.listTasks();
  assert.ok(all.some((t) => t.id === added.id), 'the concurrent write survives');
  assert.equal(all.find((t) => t.id === stuck.id).status, 'doing');
});
