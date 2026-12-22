// extension/src/lib 與 web/lib 是兩份平行實作。這裡用同一批隨機輸入餵給兩邊，
// 輸出必須相同；同時檢查兩邊都該成立的性質（時間邊界、樹狀加總）。
// 種子固定，失敗可重現：PARITY_SEED=123 npm test。要涵蓋夏令時間，用不同 TZ 各跑一次。
import assert from 'node:assert/strict';
import test from 'node:test';

import * as extTime from '../../extension/src/lib/time.js';
import * as extTree from '../../extension/src/lib/tree.js';
import * as extTasks from '../../extension/src/lib/tasks.js';
import * as extRelations from '../../extension/src/lib/entry-relations.js';
import * as extSummary from '../../extension/src/lib/summary.js';
import * as webTime from './time.ts';
import * as webTree from './tree.ts';
import * as webTasks from './tasks.ts';
import * as webReport from './report.ts';
import * as webRelations from './entryRelations.ts';
import * as webSummary from './summary.ts';

const SEED = Number(process.env.PARITY_SEED || 20261214);
const RUNS = 400;

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(SEED);
const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
const pick = (list) => list[int(0, list.length - 1)];

// 夏令時間切換日（美國、歐洲）、跨年、月底，加上隨機日期
const EDGES = [
  '2026-03-08T00:00:00', '2026-11-01T00:00:00', '2026-03-29T00:00:00', '2026-10-25T00:00:00',
  '2026-09-06T00:00:00', '2026-04-05T00:00:00', // 智利：午夜切換，00:00 不存在
  '2026-12-31T00:00:00', '2027-01-01T00:00:00', '2026-02-28T00:00:00', '2028-02-29T00:00:00',
];
function instant() {
  const base = rand() < 0.6 ? new Date(pick(EDGES)).getTime() : Date.UTC(2025, 0, 1) + rand() * 3 * 365 * 864e5;
  return new Date(base + int(-36, 36) * 3600e3 + int(0, 3599) * 1000);
}
function entry(id = 'e') {
  const start = instant();
  const hours = pick([0.01, 0.5, 1, 3, 8, 23, 24, 25, 49, 24 * 9]);
  return { id, startedAt: start.toISOString(), endedAt: new Date(start.getTime() + hours * 3600e3 + int(0, 59) * 1000).toISOString(), deletedAt: null };
}
const seconds = (e) => Math.round((new Date(e.endedAt) - new Date(e.startedAt)) / 1000);

test(`time formatting and day boundaries match (seed ${SEED}, TZ ${process.env.TZ || 'system'})`, () => {
  for (let i = 0; i < RUNS; i += 1) {
    const sec = pick([0, 59, 60, 3599, 3600, 7199, 86399, int(0, 400000), int(0, 400000) + 0.7]);
    assert.equal(extTime.fmtHMS(sec), webTime.fmtHMS(sec));
    assert.equal(extTime.fmtHM(sec), webTime.fmtHM(sec));
    const at = instant();
    const iso = at.toISOString();
    for (const name of ['fmtClock', 'fmtDate', 'toLocalInput']) assert.equal(extTime[name](iso), webTime[name](iso), `${name}(${iso})`);
    assert.equal(+extTime.startOfDay(at), +webTime.startOfDay(at));
    assert.equal(+extTime.startOfMonth(at), +webTime.startOfMonth(at));
    const weekStartsOn = int(0, 6);
    assert.equal(+extTime.startOfWeek(at, weekStartsOn), +webTime.startOfWeek(at, weekStartsOn));
    const other = instant().toISOString().slice(0, 10);
    assert.equal(extTime.daysBetween(iso.slice(0, 10), other), webTime.daysBetween(iso.slice(0, 10), other));
  }
});

test('fmtHM never shows 60 minutes', () => {
  for (const sec of [3570, 3599, 7170, 7199, 86399]) {
    for (const fmt of [extTime.fmtHM, webTime.fmtHM]) {
      const minutes = Number(fmt(sec).match(/(\d+)m$/)[1]);
      assert.ok(minutes < 60, `${fmt.name}(${sec}) = ${fmt(sec)}`);
    }
  }
});

test('day boundaries hold their invariants, including DST days', () => {
  for (let i = 0; i < RUNS; i += 1) {
    const at = instant();
    const day = extTime.startOfDay(at);
    assert.equal(extTime.fmtDate(day), extTime.fmtDate(at));
    assert.ok(day <= at);
    const weekStartsOn = int(0, 6);
    const week = extTime.startOfWeek(at, weekStartsOn);
    assert.equal(week.getDay(), weekStartsOn);
    assert.ok(week <= at && at - week < 8 * 864e5);
  }
});

test('splitting an entry by day matches and keeps every second in one local day', () => {
  for (let i = 0; i < RUNS; i += 1) {
    const e = entry();
    const ext = extTime.splitEntryByDay(e);
    const web = webReport.splitEntryByDay(e);
    assert.deepEqual(ext.map((part) => ({ date: extTime.fmtDate(part.startedAt), seconds: part.seconds })), web, JSON.stringify(e));
    assert.equal(web.reduce((sum, part) => sum + part.seconds, 0), seconds(e), 'no time lost or added');
    assert.equal(new Set(web.map((part) => part.date)).size, web.length, 'one part per day');
    for (const part of ext) assert.equal(extTime.fmtDate(part.startedAt), extTime.fmtDate(new Date(new Date(part.endedAt) - 1)));
  }
});

test('daily series cover each local day once and add up to the time inside them', () => {
  for (let i = 0; i < RUNS / 4; i += 1) {
    const from = extTime.startOfDay(instant());
    const to = new Date(from.getTime() + int(0, 40) * 864e5);
    const entries = Array.from({ length: int(0, 6) }, (_, n) => entry(`e${n}`));
    const ext = extTime.dailySeries(entries, from, to, (part) => part.seconds);
    const web = webTime.dailySeries(entries, from, to);
    assert.deepEqual(ext, web);
    const dates = web.map((row) => row.date);
    assert.equal(new Set(dates).size, dates.length, 'no duplicate day');
    assert.equal(dates[0], extTime.fmtDate(from));
    for (let d = 1; d < dates.length; d += 1) assert.equal(extTime.daysBetween(dates[d - 1], dates[d]), 1, `${dates[d - 1]} → ${dates[d]}`);
    const end = extTime.startOfDay(new Date(extTime.startOfDay(to).getTime() + 36 * 3600e3));
    const inside = entries.reduce((sum, e) => sum + extTime.durationInRange(e, from, end), 0);
    assert.equal(web.reduce((sum, row) => sum + row.seconds, 0), inside);
  }
});

test('clipping an entry to a range matches', () => {
  for (let i = 0; i < RUNS; i += 1) {
    const e = entry();
    const from = instant();
    const to = rand() < 0.2 ? null : new Date(from.getTime() + int(1, 24 * 10) * 3600e3);
    const ext = extTime.clipEntryToRange(e, from, to);
    const web = webReport.clipEntryToRange(e, from, to);
    if (!ext) { assert.equal(web, null); continue; }
    const { seconds: secs, ...rest } = ext;
    assert.deepEqual(rest, web);
    assert.equal(secs, extTime.durationInRange(e, from, to));
  }
});

function forest() {
  const n = int(1, 12);
  const projects = Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${int(0, 5)}-${i}`, color: '#000', parentId: null, archivedAt: rand() < 0.15 ? '2026-01-01T00:00:00.000Z' : null }));
  // 只往前面的節點掛，保證沒有迴圈；另外放一些孤兒和空字串
  for (let i = 1; i < n; i += 1) {
    const roll = rand();
    if (roll < 0.55) projects[i].parentId = `p${int(0, i - 1)}`;
    else if (roll < 0.65) projects[i].parentId = 'deleted-parent';
    else if (roll < 0.75) projects[i].parentId = '';
  }
  return projects;
}

test('project trees match and keep every project visible, orphans included', () => {
  for (let i = 0; i < RUNS; i += 1) {
    const projects = forest();
    const shape = (rows) => rows.map((row) => [row.id, row.depth, row.path.join('/')]);
    assert.deepEqual(shape(extTree.flattenTree(projects)), shape(webTree.flattenTree(projects)));
    assert.deepEqual(shape(extTree.flattenTree(projects, { includeArchived: false })), shape(webTree.flattenTree(projects, { includeArchived: false })));
    assert.deepEqual(new Set(extTree.flattenTree(projects).map((p) => p.id)), new Set(projects.map((p) => p.id)), 'every project is listed once');
    const own = new Map(projects.map((p) => [p.id, int(0, 10000)]));
    const extRoll = extTree.rollup(projects, own);
    assert.deepEqual(extRoll, webTree.rollup(projects, own));
    for (const p of projects) {
      assert.deepEqual(extTree.pathOf(projects, p.id), webTree.pathOf(projects, p.id));
      const below = extTree.descendantIds(projects, p.id);
      assert.deepEqual(below, webTree.descendantIds(projects, p.id));
      assert.equal(extRoll.get(p.id).total, own.get(p.id) + [...below].reduce((sum, id) => sum + own.get(id), 0), 'parent total = own + descendants');
      const target = pick(projects).id;
      assert.equal(extTree.wouldCycle(projects, p.id, target), webTree.wouldCycle(projects, p.id, target));
    }
    const roots = extTree.flattenTree(projects).filter((row) => row.depth === 0);
    assert.equal(roots.reduce((sum, row) => sum + extRoll.get(row.id).total, 0), [...own.values()].reduce((a, b) => a + b, 0), 'roots add up to everything');
  }
});

test('project trees with a cycle still list every project', () => {
  const projects = [
    { id: 'a', name: 'A', parentId: 'b' },
    { id: 'b', name: 'B', parentId: 'a' },
    { id: 'c', name: 'C', parentId: null },
  ];
  for (const flatten of [extTree.flattenTree, webTree.flattenTree]) {
    assert.deepEqual(flatten(projects).map((p) => p.id).sort(), ['a', 'b', 'c']);
  }
});

test('Todo metrics, labels and estimates match', () => {
  for (let i = 0; i < RUNS; i += 1) {
    const opened = instant();
    const completed = new Date(opened.getTime() + int(0, 24 * 40) * 3600e3);
    const task = {
      id: 't', status: pick(['todo', 'doing', 'done']), openedAt: opened.toISOString(),
      completedAt: completed.toISOString(), dueDate: rand() < 0.3 ? null : instant().toISOString().slice(0, 10),
      dueTime: pick([null, '', '17:30']),
    };
    const entries = Array.from({ length: int(0, 4) }, (_, n) => ({ ...entry(`e${n}`), taskId: rand() < 0.7 ? 't' : 'x' }));
    const ext = extTasks.taskMetrics(task, entries);
    assert.deepEqual(ext, webTasks.taskMetrics(task, entries));
    assert.equal(extTasks.leadLabel(ext.leadMs, 'zh-TW'), webTasks.leadLabel(ext.leadMs));
    assert.equal(extTasks.dueLabel(ext, task.status === 'done', 'zh-TW'), webTasks.dueLabel(ext, task.status === 'done'));
    const dueToday = { ...ext, dueDelta: 0 };
    assert.equal(extTasks.dueLabel(dueToday, false, 'zh-TW'), webTasks.dueLabel(dueToday, false));
    const nearDay = int(1, 30) * 864e5 - int(0, 7200e3);
    assert.equal(extTasks.leadLabel(nearDay, 'zh-TW'), webTasks.leadLabel(nearDay));
    const raw = pick([null, '', 0, -5, 'abc', 0.4, 1.5, 90, '120', 1e9]);
    assert.equal(extTasks.normalizeEstimateMinutes(raw), webTasks.normalizeEstimateMinutes(raw));
    const hours = pick(['', '0', '1.5', '0.01', 'x', 2, null, '1000', '2000']);
    assert.equal(extTasks.estimateMinutesFromHours(hours), webTasks.estimateMinutesFromHours(hours));
    const minutes = pick([null, 0, 1, 30, 90, 125, 60000]);
    assert.equal(extTasks.estimateHoursInput(minutes), webTasks.estimateHoursInput(minutes));
    const worked = int(0, 400000);
    assert.deepEqual(extTasks.estimateProgress(minutes, worked), webTasks.estimateProgress(minutes, worked));
  }
});

test('due ranges and deadline alerts match', () => {
  for (let i = 0; i < RUNS; i += 1) {
    const now = instant();
    const near = () => extTime.fmtDate(extTime.addDays(now, int(-9, 9)));
    const tasks = Array.from({ length: int(0, 12) }, (_, n) => ({
      id: `t${n}`, status: pick(['todo', 'doing', 'done', 'archived']), priority: pick(['urgent', 'high', 'normal', 'low', undefined]),
      dueDate: pick([null, '', 'bad', near(), near(), near()]), dueTime: pick([null, '09:00', '17:30']),
      updatedAt: instant().toISOString(), sortOrder: int(0, 3),
    }));
    const weekStartsOn = int(0, 6);
    const counts = extTasks.dueCounts(tasks, now, weekStartsOn);
    assert.deepEqual(counts, webTasks.dueCounts(tasks, now, weekStartsOn));
    assert.ok(counts.today <= counts.week, 'today is part of this week');
    const today = extTime.fmtDate(now);
    for (const horizon of [0, 3, 7]) {
      assert.deepEqual(extTasks.dueTodoAlerts(tasks, today, 99, horizon), webTasks.dueTodoAlerts(tasks, today, 99, horizon));
    }
    assert.equal(extTasks.dueTodoAlerts(tasks, today, 99, 0).length, counts.today + counts.overdue);
  }
});

test('picking a Todo picks the same project', () => {
  const tasks = [{ id: 'a', projectId: 'p' }, { id: 'b', projectId: null }, { id: 'c', projectId: '' }];
  for (const taskId of ['a', 'b', 'c', 'missing']) {
    assert.equal(extRelations.projectIdForTask(taskId, tasks, 'cur'), webRelations.projectIdForTask(taskId, tasks, 'cur'));
  }
});

test('daily summaries split overnight work and date a Todo by when it was completed', () => {
  const overnight = { id: 'o', projectId: null, taskId: null, description: 'Late', notes: '', tagIds: [], deletedAt: null,
    startedAt: new Date(2026, 7, 20, 23, 30).toISOString(), endedAt: new Date(2026, 7, 21, 1, 30).toISOString() };
  const todo = { id: 't', title: 'Shipped', status: 'done', projectId: null, openedAt: new Date(2026, 7, 19, 9).toISOString(),
    completedAt: new Date(2026, 7, 20, 18).toISOString(), updatedAt: new Date(2026, 7, 21, 9).toISOString(), dueDate: null };
  const build = (impl, date) => impl.buildSummary({ dates: [date], entries: [overnight], projects: [], tasks: [todo], locale: 'en' });
  for (const impl of [extSummary, webSummary]) {
    const first = build(impl, '2026-08-20');
    const second = build(impl, '2026-08-21');
    assert.match(first, /23:30.00:00/, 'first day shows only its half hour');
    assert.match(second, /00:00.01:30/, 'second day shows the rest');
    assert.match(first, /Shipped/, 'Todo appears on its completion day');
    assert.doesNotMatch(second, /Shipped/, 'a later edit does not move it');
  }
});
