// 時間紀錄按月分開存：舊資料搬家、只寫有變的月份、跨月移動、匯入清掉舊月份。
import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { pick, drop, storedEntries, seedEntries } from './storage-fake.mjs';

let storage;
let writes;
globalThis.chrome = { storage: { local: {
  async get(key) { return structuredClone(pick(storage, key)); },
  async set(patch) { writes.push(...Object.keys(patch)); Object.assign(storage, structuredClone(patch)); },
  async remove(key) { writes.push(...[].concat(key).map((k) => `-${k}`)); drop(storage, key); },
} } };
const db = await import('../src/lib/db.js');
beforeEach(() => { storage = {}; writes = []; });

const entry = (id, startedAt, extra = {}) => ({
  id, clientEntryId: id, projectId: null, taskId: null, planId: null, description: id, notes: '', tagIds: [],
  startedAt, endedAt: new Date(Date.parse(startedAt) + 3600e3).toISOString(), source: 'extension',
  createdAt: startedAt, updatedAt: startedAt, deletedAt: null, synced: false, ...extra,
});
const legacy = () => [
  entry('a', '2025-01-10T01:00:00.000Z'),
  entry('b', '2025-01-20T01:00:00.000Z'),
  entry('c', '2025-03-05T01:00:00.000Z'),
  entry('d', '2026-12-01T01:00:00.000Z', { tagIds: ['t1'] }),
];

test('old single-key data is read as-is and reading never writes', async () => {
  seedEntries(storage, legacy());
  const listed = await db.listEntries();
  assert.deepEqual(listed.map((e) => e.id).sort(), ['a', 'b', 'c', 'd']);
  assert.deepEqual(writes, []);
  assert.ok(Array.isArray(storage.entries));
});

test('migration splits by UTC month, removes the old key and keeps every entry', async () => {
  seedEntries(storage, legacy());
  const before = await db.exportAll();
  assert.equal(await db.migrateEntryStorage(), true);
  assert.equal(storage.entries, undefined);
  assert.deepEqual(storage.entryMonths, ['2025-01', '2025-03', '2026-12']);
  assert.deepEqual(storage['entries:2025-01'].map((e) => e.id), ['a', 'b']);
  const after = await db.exportAll();
  assert.deepEqual({ ...after, exportedAt: null }, { ...before, exportedAt: null });
  writes = [];
  assert.equal(await db.migrateEntryStorage(), false, 'second run does nothing');
  assert.deepEqual(writes, []);
});

test('the first ordinary write migrates too', async () => {
  seedEntries(storage, legacy());
  await db.deleteEntry('a');
  assert.equal(storage.entries, undefined);
  assert.equal(storedEntries(storage).length, 4);
  assert.ok(storedEntries(storage).find((e) => e.id === 'a').deletedAt);
});

test('editing one entry rewrites only its month', async () => {
  seedEntries(storage, legacy());
  await db.migrateEntryStorage();
  writes = [];
  await db.upsertEntry({ ...storage['entries:2025-03'][0], description: 'changed' });
  assert.deepEqual(writes, ['entries:2025-03']);
  writes = [];
  await db.deleteEntry('d');
  await db.restoreEntry('d');
  assert.deepEqual(writes, ['entries:2026-12', 'entries:2026-12']);
  writes = [];
  await db.deleteTag('t1');
  assert.deepEqual(writes, ['tags', 'entries:2026-12']);
});

test('moving an entry to another month updates both months and drops an emptied one', async () => {
  seedEntries(storage, legacy());
  await db.migrateEntryStorage();
  writes = [];
  await db.upsertEntry({ ...storage['entries:2025-03'][0], startedAt: '2025-02-01T01:00:00.000Z', endedAt: '2025-02-01T02:00:00.000Z' });
  assert.deepEqual(storage.entryMonths, ['2025-01', '2025-02', '2026-12']);
  assert.equal(storage['entries:2025-03'], undefined);
  assert.ok(writes.includes('-entries:2025-03'));
  assert.deepEqual(storedEntries(storage).map((e) => e.id), ['a', 'b', 'c', 'd']);
});

test('a new timer entry lands in the current month', async () => {
  await db.startTimer({ description: 'now' });
  await db.stopTimer();
  const month = new Date().toISOString().slice(0, 7);
  assert.deepEqual(storage.entryMonths, [month]);
  assert.equal(storage[`entries:${month}`].length, 1);
});

test('import replaces every month and clears months the backup does not have', async () => {
  seedEntries(storage, legacy());
  await db.migrateEntryStorage();
  await db.importAll({ version: 1, projects: [], tags: [], tasks: [], schedules: [], calendarPlans: [], entries: [entry('z', '2024-06-01T01:00:00.000Z')] });
  assert.deepEqual(storage.entryMonths, ['2024-06']);
  assert.equal(Object.keys(storage).filter((k) => k.startsWith('entries:')).length, 1);
  assert.deepEqual((await db.listEntries()).map((e) => e.id), ['z']);
});

test('entries without a valid start time are kept, not lost', async () => {
  seedEntries(storage, [entry('ok', '2025-01-10T01:00:00.000Z'), { ...entry('bad', '2025-01-10T01:00:00.000Z'), startedAt: 'oops' }]);
  await db.migrateEntryStorage();
  assert.deepEqual(storage.entryMonths, ['2025-01', 'none']);
  assert.equal(storedEntries(storage).length, 2);
});

test('change listeners recognise every entry storage key', () => {
  for (const key of ['entries', 'entryMonths', 'entries:2025-01']) assert.equal(db.isEntryStorageKey(key), true, key);
  for (const key of ['tasks', 'entriesUi', 'timer']) assert.equal(db.isEntryStorageKey(key), false, key);
});

test('nothing to migrate writes nothing', async () => {
  assert.equal(await db.migrateEntryStorage(), false);
  assert.deepEqual(writes, []);
});

test('entries an older version wrote to the old key after migration are merged, not lost', async () => {
  seedEntries(storage, legacy());
  await db.migrateEntryStorage();
  // 降版的舊程式看不到按月的資料，把新紀錄寫在舊 key；之後又升回來
  storage.entries = [entry('from-old-version', '2026-12-02T01:00:00.000Z'), { ...storage['entries:2025-01'][0], description: 'stale copy' }];
  const listed = await db.listEntries();
  assert.deepEqual(listed.map((e) => e.id).sort(), ['a', 'b', 'c', 'd', 'from-old-version']);
  assert.equal(listed.find((e) => e.id === 'a').description, 'a', 'monthly copy wins over a duplicate id');
  await db.migrateEntryStorage();
  assert.equal(storage.entries, undefined);
  assert.deepEqual(storedEntries(storage).map((e) => e.id).sort(), ['a', 'b', 'c', 'd', 'from-old-version']);
});
