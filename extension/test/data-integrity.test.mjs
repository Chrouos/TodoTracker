import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

let storage = {};
const clone = (v) => (v === undefined ? undefined : structuredClone(v));
// 每次讀寫都讓出一次事件迴圈，才測得出交錯寫入互相蓋掉的問題
const tick = () => new Promise((done) => setImmediate(done));
globalThis.chrome = {
  storage: { local: {
    async get(key) { await tick(); return { [key]: clone(storage[key]) }; },
    async set(patch) { await tick(); Object.assign(storage, clone(patch)); },
    async remove(keys) { await tick(); for (const k of [keys].flat()) delete storage[k]; },
    async clear() { await tick(); storage = {}; },
  } },
};
const db = await import('../src/lib/db.js');
const { markIdle, markActive, idleSeconds, splitByIdle } = await import('../src/lib/idle.js');
const { fmtHM, fmtBadge, calendarReviewData } = await import('../src/lib/time.js');
const { buildSummary } = await import('../src/lib/summary.js');
const { autosave } = await import('../src/lib/autosave.js');
const { buildDemoData } = await import('../src/lib/demo-data.js');

const at = (h, m = 0, day = 18) => new Date(2026, 7, day, h, m).toISOString();
beforeEach(() => { storage = {}; });

test('同時寫入不會互相蓋掉', async () => {
  await Promise.all(Array.from({ length: 12 }, (_, i) => db.upsertTask({ title: `t${i}` })));
  assert.equal((await db.listTasks()).length, 12);
});

test('編輯封存中的專案不會解除封存，也保留建立時間', async () => {
  const p = await db.upsertProject({ name: 'A' });
  await db.upsertProject({ ...p, archivedAt: at(9) });
  const edited = await db.upsertProject({ id: p.id, name: 'B', color: '#112233' });
  assert.equal(edited.archivedAt, at(9));
  assert.equal(edited.createdAt, p.createdAt);
  assert.equal((await db.upsertProject({ ...edited, archivedAt: null })).archivedAt, null);
});

test('改了截止時間會重新提醒，只改標題不會', async () => {
  const now = new Date(2026, 7, 18, 10, 0);
  const t = await db.upsertTask({ title: 'x', dueDate: '2026-08-18', dueTime: '09:30' });
  assert.equal((await db.pendingReminders(now)).length, 1);
  await db.markReminded(t.id);
  assert.equal((await db.pendingReminders(now)).length, 0);
  await db.upsertTask({ ...t, title: 'y' });
  assert.equal((await db.pendingReminders(now)).length, 0);
  await db.upsertTask({ ...t, dueTime: '09:45' });
  assert.equal((await db.pendingReminders(now)).length, 1);
});

test('只填提醒時間就當作今天', async () => {
  const t = await db.upsertTask({ title: 'x', dueTime: '09:30' });
  assert.match(t.dueDate, /^\d{4}-\d{2}-\d{2}$/);
});

test('排程的提醒留空就不提醒，填 0 則準時提醒', async () => {
  const now = new Date(2026, 7, 18, 18, 0);
  const s = await db.upsertSchedule({ title: 'x', weekdays: [2], createTime: '09:00', dueTime: '17:30', priority: 'high' });
  await db.runDueSchedules(now);
  assert.equal((await db.pendingReminders(now)).length, 0);
  const { priority, ...withoutPriority } = s;
  const again = await db.upsertSchedule({ ...withoutPriority, remindMinutes: 0 });
  assert.equal(again.priority, 'high', '沒帶優先級時應保留原值');
  assert.equal((await db.pendingReminders(now)).length, 1);
});

test('自己改過提醒時間的排程 Todo，在改的時間提醒', async () => {
  for (const extra of [{}, { dueTime: '17:30', remindMinutes: 30 }]) {
    await db.clearAll();
    await db.upsertSchedule({ title: 'x', weekdays: [2], createTime: '09:00', ...extra });
    await db.runDueSchedules(new Date(2026, 7, 18, 10, 0));
    const [t] = await db.listTasks();
    await db.upsertTask({ ...t, dueDate: '2026-08-18', dueTime: '15:00' });
    assert.equal((await db.pendingReminders(new Date(2026, 7, 18, 14, 45))).length, 0);
    assert.equal((await db.pendingReminders(new Date(2026, 7, 18, 15, 0))).length, 1);
  }
});

test('同一天同時檢查兩次，排程只開一張', async () => {
  const now = new Date(2026, 7, 18, 18, 0);
  await db.upsertSchedule({ title: 'x', weekdays: [2], createTime: '09:00' });
  await Promise.all([db.runDueSchedules(now), db.runDueSchedules(now)]);
  assert.equal((await db.listTasks()).length, 1);
});

test('刪除 Todo 會把子任務往上接，並解除計時的關聯', async () => {
  await db.upsertTask({ id: 'a', title: 'a' });
  await db.upsertTask({ id: 'b', title: 'b', parentId: 'a' });
  await db.upsertTask({ id: 'c', title: 'c', parentId: 'b' });
  await db.startTimer({ taskId: 'b' });
  await db.deleteTask('b');
  assert.equal((await db.listTasks()).find((t) => t.id === 'c').parentId, 'a');
  assert.equal((await db.getTimer()).taskId, null);
});

test('刪除專案會解除計時與排程的關聯', async () => {
  await db.upsertProject({ id: 'p', name: 'p' });
  await db.upsertSchedule({ title: 's', projectId: 'p' });
  await db.startTimer({ projectId: 'p' });
  await db.deleteProject('p');
  assert.equal((await db.getTimer()).projectId, null);
  assert.equal((await db.listSchedules())[0].projectId, null);
});

test('閒置只扣離開到回來那一段，回來之後的工作繼續計時', async () => {
  const timer = { startedAt: at(9), idlePeriods: [] };
  timer.idlePeriods = markIdle(timer, at(10));
  timer.idlePeriods = markIdle(timer, at(10, 15)); // idle 之後的 locked 不重複記
  timer.idlePeriods = markActive(timer, at(11));
  assert.equal(idleSeconds(timer, new Date(at(12))), 3600);
  const { worked, resumeAt } = splitByIdle(timer, new Date(at(12)));
  assert.deepEqual(worked, [{ startedAt: at(9), endedAt: at(10) }]);
  assert.equal(resumeAt, at(11));
});

test('多段閒置會切成多筆，且離開時間不早於計時開始', () => {
  const timer = { startedAt: at(9), idlePeriods: [] };
  timer.idlePeriods = markActive({ ...timer, idlePeriods: markIdle(timer, at(8, 50)) }, at(9, 30));
  assert.equal(timer.idlePeriods[0].since, at(9));
  timer.idlePeriods = markActive({ ...timer, idlePeriods: markIdle(timer, at(10)) }, at(10, 30));
  const { worked, resumeAt } = splitByIdle(timer, new Date(at(11)));
  assert.deepEqual(worked, [{ startedAt: at(9, 30), endedAt: at(10) }]);
  assert.equal(resumeAt, at(10, 30));
});

test('discardIdle 會存下離開前的工作，計時接著跑', async () => {
  const start = await db.startTimer({ description: 'd', notes: 'n' });
  const ms = new Date(start.startedAt).getTime();
  const iso = (min) => new Date(ms + min * 60e3).toISOString();
  await db.patchTimer({ idlePeriods: [{ since: iso(10), until: iso(40) }] });
  await db.discardIdle(new Date(ms + 50 * 60e3));
  const [entry] = await db.listEntries();
  assert.equal(db.durationSec(entry), 600);
  assert.equal(entry.notes, 'n');
  const timer = await db.getTimer();
  assert.equal(timer.startedAt, iso(40));
  assert.equal(timer.description, 'd');
  assert.equal(timer.notes, '');
  assert.notEqual(timer.entryId, entry.id);
});

test('相容 0.3.x 只有 idleSince 的計時', () => {
  assert.equal(idleSeconds({ startedAt: at(9), idleSince: at(10) }, new Date(at(10, 30))), 1800);
});

test('時數進位不會出現 60m', () => {
  assert.equal(fmtHM(3580), '1h 00m');
  assert.equal(fmtHM(7190), '2h 00m');
  assert.equal(fmtHM(59 * 60), '59m');
  assert.equal(fmtBadge(9.99 * 3600), '9.9h');
});

test('日曆把跨午夜的紀錄畫在兩天', () => {
  const { days } = calendarReviewData(
    [{ id: 'e', startedAt: at(23), endedAt: at(1, 0, 19) }], ['2026-08-18', '2026-08-19']);
  assert.deepEqual(days.map((d) => d.entries.map(({ start, end }) => [start, end])), [[[1380, 1440]], [[0, 60]]]);
});

test('總結依結案日列出 Todo，事後編輯不會換天', () => {
  const task = { id: 't', title: 'T', status: 'done', completedAt: at(17), updatedAt: at(9, 0, 20) };
  const run = (date) => buildSummary({ dates: [date], entries: [], projects: [], tasks: [task] });
  assert.match(run('2026-08-18'), /T/);
  assert.equal(run('2026-08-20'), '');
});

test('匯入前先驗證，壞掉的備份不會動到現有資料', async () => {
  await db.upsertProject({ id: 'keep', name: 'keep' });
  for (const bad of [null, {}, { version: 1, projects: {} }, { version: 1, tasks: [{}] },
    { version: 1, tasks: [{ id: '"><img>' }] }, { version: 1, entries: [{ id: 'e', startedAt: 'x' }] }]) {
    await assert.rejects(db.importAll(bad));
  }
  assert.equal((await db.listProjects())[0].id, 'keep');
  await db.importAll({ version: 1, projects: [{ id: 'p', name: 'p', color: 'red;x:url(1)' }] });
  assert.equal((await db.listProjects())[0].color, '#201d1d');
});

test('匯出再匯入，資料一致', async () => {
  await db.seedDemoData(new Date(2026, 7, 18, 21, 0));
  const before = await db.exportAll();
  storage = {};
  await db.importAll(before);
  const after = await db.exportAll();
  assert.deepEqual({ ...after, exportedAt: 0 }, { ...before, exportedAt: 0 });
});

test('展示資料在任何時間建立都沒有未來的紀錄', () => {
  for (const [h, m] of [[0, 1], [0, 30], [8, 0], [10, 30], [16, 0], [23, 59]]) {
    const now = new Date(2026, 7, 18, h, m);
    const { entries, tasks } = buildDemoData({ now });
    assert.ok(entries.every((e) => new Date(e.endedAt) <= now && e.endedAt > e.startedAt), `${h}:${m}`);
    assert.ok(tasks.every((t) => !t.completedAt || new Date(t.completedAt) <= now));
    for (const e of entries) assert.equal(tasks.find((t) => t.id === e.taskId).projectId, e.projectId);
  }
});

test('扣掉閒置的紀錄也照設定進位，但不會蓋到下一段', async () => {
  await db.saveSettings({ roundToMin: 15 });
  const ms = new Date((await db.startTimer({})).startedAt).getTime();
  const iso = (min) => new Date(ms + min * 60e3).toISOString();
  await db.patchTimer({ idlePeriods: [{ since: iso(20), until: iso(60) }, { since: iso(70), until: iso(72) }] });
  await db.discardIdle(new Date(ms + 80 * 60e3));
  const minutes = (await db.listEntries()).map((e) => db.durationSec(e) / 60).sort((a, b) => a - b);
  assert.deepEqual(minutes, [12, 30]);
});

test('Todo 不能掛到自己的子任務底下', async () => {
  const a = await db.upsertTask({ id: 'a', title: 'a' });
  await db.upsertTask({ id: 'b', title: 'b', parentId: 'a' });
  await assert.rejects(db.upsertTask({ ...a, parentId: 'b' }));
  await assert.rejects(db.upsertTask({ ...a, parentId: 'a' }));
  assert.equal((await db.listTasks()).find((t) => t.id === 'a').parentId, null);
});

test('工作紀錄存到指定的那一筆，不管它還在計時或已經停了', async () => {
  const first = await db.startTimer({});
  await db.saveNotes(first.entryId, '計時中');
  assert.equal((await db.getTimer()).notes, '計時中');
  await db.stopTimer();
  await db.startTimer({ notes: '第二筆' });
  await db.saveNotes(first.entryId, '補寫');
  assert.equal((await db.getTimer()).notes, '第二筆');
  assert.equal((await db.listEntries()).find((e) => e.id === first.entryId).notes, '補寫');
});

test('自動存檔：存的期間又打字，不會被當成已存完', async () => {
  let text = 'a';
  const written = [];
  let release;
  const box = autosave(() => text, (v) => { written.push(v); return new Promise((done) => { release = done; }); }, undefined, 1e6);
  assert.equal(box.pending, false);
  await box.flush();
  assert.deepEqual(written, [], '沒打字就不寫入');
  box.touch();
  const first = box.flush();
  text = 'ab'; box.touch();
  release(); await first;
  assert.equal(box.pending, true);
  const second = box.flush(); release(); await second;
  assert.deepEqual(written, ['a', 'ab']);
  assert.equal(box.pending, false);
});
