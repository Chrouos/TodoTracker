// listEntries({ from }) 只讀範圍碰得到的月份；結果要和全部讀出來再篩完全一樣。
import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { pick, drop, seedEntries } from './storage-fake.mjs';

let storage;
let requested;
let writes;
let getCalls;
let interleave;
globalThis.chrome = { storage: { local: {
  async get(key) {
    getCalls++;
    if (interleave?.at === getCalls) {
      const { run } = interleave;
      interleave = null;
      await run();
    }
    requested.push(...[].concat(key));
    return structuredClone(pick(storage, key));
  },
  async set(patch) { writes.push(...Object.keys(patch)); Object.assign(storage, structuredClone(patch)); },
  async remove(key) { drop(storage, key); },
} } };
const db = await import('../src/lib/db.js');
beforeEach(() => { storage = {}; requested = []; writes = []; getCalls = 0; interleave = null; });

const entry = (id, startedAt, extra = {}) => ({
  id, clientEntryId: id, projectId: null, taskId: null, planId: null, description: id, notes: '', tagIds: [],
  startedAt, endedAt: null, deletedAt: null, ...extra,
});

// 每兩小時一筆，橫跨跨年與 11/12 月交界；另外放帶時區的字串、壞掉的時間與已刪除的紀錄
function seed() {
  const out = [entry('old-2024', '2024-06-01T01:00:00.000Z'), entry('old-2025', '2025-03-05T01:00:00.000Z')];
  for (const [from, to] of [['2025-12-29T00:00:00.000Z', '2026-01-03T00:00:00.000Z'], ['2026-11-28T00:00:00.000Z', '2026-12-04T00:00:00.000Z']]) {
    for (let time = Date.parse(from); time < Date.parse(to); time += 2 * 3600e3) out.push(entry(`e${time}`, new Date(time).toISOString()));
  }
  out.push(
    entry('taipei-first-hour', '2026-12-01T00:30:00.000+08:00'),
    entry('kiritimati-morning', '2026-12-01T09:00:00+14:00'),
    entry('santiago-late', '2026-11-30T22:00:00-03:00'),
    entry('taipei-new-year', '2026-01-01T05:00:00+08:00'),
    entry('bad-start', 'oops'),
    entry('no-start', null),
    entry('deleted', '2026-12-02T03:00:00.000Z', { deletedAt: '2026-12-02T04:00:00.000Z' }),
  );
  return out;
}

// 規格：沒刪除、startedAt 字串 >= from（<= to），新的在前
const expected = (entries, { from, to = null, limit = null }) => {
  const rows = entries.filter((e) => !e.deletedAt && e.startedAt >= from && (!to || e.startedAt <= to))
    .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1)).map((e) => e.id);
  return limit ? rows.slice(0, limit) : rows;
};

const ZONES = ['Asia/Taipei', 'Pacific/Kiritimati', 'America/Santiago', 'UTC'];
const boundaries = () => [
  new Date(2026, 11, 1), new Date(2026, 11, 1, 0, 30), new Date(2026, 10, 30, 23, 59),
  new Date(2026, 11, 1).getTime() - 86400e3, new Date(2026, 0, 1), new Date(2026, 0, 1, 0, 30),
  new Date(2025, 11, 31, 23, 59), Date.parse('2026-12-01T00:00:00.000Z'), Date.parse('2026-01-01T00:00:00.000Z'),
].map((at) => new Date(at).toISOString());

async function assertSameAsFullRead(entries) {
  const zone = process.env.TZ;
  try {
    for (const tz of ZONES) {
      process.env.TZ = tz;
      for (const from of boundaries()) {
        assert.deepEqual((await db.listEntries({ from })).map((e) => e.id), expected(entries, { from }), `${tz} from ${from}`);
      }
      const from = new Date(2026, 11, 1).toISOString();
      const to = new Date(2026, 11, 2).toISOString();
      assert.deepEqual((await db.listEntries({ from, to, limit: 5 })).map((e) => e.id), expected(entries, { from, to, limit: 5 }), `${tz} with to and limit`);
    }
  } finally {
    process.env.TZ = zone;
  }
}

test('time zones really change local month boundaries in this process', () => {
  const zone = process.env.TZ;
  try {
    const offsets = ZONES.map((tz) => { process.env.TZ = tz; return new Date(2026, 11, 1).getTimezoneOffset(); });
    assert.equal(new Set(offsets).size, ZONES.length);
  } finally {
    process.env.TZ = zone;
  }
});

test('a ranged read returns exactly what the full read filters to, at month boundaries in every zone', async () => {
  const entries = seed();
  seedEntries(storage, entries);
  await db.migrateEntryStorage();
  await assertSameAsFullRead(entries);
});

test('old single-key data gives the same ranged result', async () => {
  const entries = seed();
  seedEntries(storage, entries);
  await assertSameAsFullRead(entries);
});

test('a stale copy left in the old key does not replace the monthly entry in a ranged read', async () => {
  const entries = seed();
  seedEntries(storage, entries);
  await db.migrateEntryStorage();
  // 降版的舊程式把同一筆的舊內容寫在舊 key：按月的版本在 2025-03，舊 key 的版本看起來在範圍內
  storage.entries = [entry('old-2025', '2026-12-02T05:00:00.000Z')];
  assert.deepEqual((await db.listEntries({ from: '2026-12-01T00:00:00.000Z' })).map((e) => e.id), expected(entries, { from: '2026-12-01T00:00:00.000Z' }));
});

test('a ranged read skips months before the range', async () => {
  seedEntries(storage, seed());
  await db.migrateEntryStorage();
  requested = [];
  await db.listEntries({ from: '2026-12-02T12:00:00.000Z' });
  assert.deepEqual(requested.filter((key) => key.startsWith('entries:')).sort(), ['entries:2026-12', 'entries:none']);
});

test('a ranged read in the middle of a write leaves the other months alone', async () => {
  seedEntries(storage, seed());
  await db.migrateEntryStorage();
  const target = storage['entries:2024-06'][0];
  writes = [];
  getCalls = 0;
  // upsertEntry 讀兩次、寫入前再讀一次；第三次讀的時候插進一次範圍讀取（popup 重新整理就是這樣）
  interleave = { at: 3, run: () => db.listEntries({ from: '2026-12-01T00:00:00.000Z' }) };
  await db.upsertEntry({ ...target, description: 'edited' });
  assert.equal(interleave, null, 'the ranged read ran during the write');
  assert.deepEqual(writes, ['entries:2024-06']);
});
