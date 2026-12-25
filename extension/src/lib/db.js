/**
 * db.js — 唯一的資料存取層。
 * 目前打 chrome.storage.local；之後要接 Supabase 只要換掉這個檔的實作，
 * 上層 popup / options 不用改。欄位命名刻意跟 supabase/schema.sql 對齊。
 */

export const DEFAULT_SETTINGS = {
  idleThresholdMin: 15,  // 閒置多久後提醒
  weekStartsOn: 1,       // 1 = 星期一
  roundToMin: 0,         // 0 = 不進位；設 15 就是每筆進位到 15 分
  notesEditor: 'toolbar',
  language: 'auto',
  theme: 'auto',
  dailyGoalHours: 8,     // popup 的今日目標；0 = 不顯示
  dailyDigestTime: '09:00', // 每日到期／逾期摘要通知的時間；空字串 = 關閉
  longTimerHours: 4,     // 計時超過幾小時提醒是否忘了停；0 = 關閉
};

const K = {
  projects: 'projects',
  tags: 'tags',
  tasks: 'tasks',
  entries: 'entries',
  timer: 'timer',
  settings: 'settings',
  schedules: 'schedules',
  calendarPlans: 'calendarPlans',
  backupState: 'backupState',
  notificationState: 'notificationState',
};

import { idleSeconds, trimIdle } from './idle.js';
import { wouldCycle } from './tree.js';
import { removeProjectData } from './relations.js';
import { normalizeEstimateMinutes, promoteTodoTasksWithEntries } from './tasks.js';
import { isReminderDue, localDateKey } from './reminders.js';
import { normalizePriority } from './todo-filter.js';
import { normalizeCalendarPlan, CalendarValidationError } from './calendar.js';

export const uid = () => crypto.randomUUID();
export const nowISO = () => new Date().toISOString();

async function read(key, fallback) {
  const r = await chrome.storage.local.get(key);
  return r[key] === undefined ? fallback : r[key];
}
async function write(key, value) {
  await chrome.storage.local.set({ [key]: value });
}

/* ---------------- 時間紀錄按月分開存 ----------------
 * 紀錄是唯一會一直長大的資料。全部放在一個 key 時，改一筆就要寫回整份
 * （10 年約 20 MB、將近 1 秒）；按 startedAt 的 UTC 月份分到 entries:YYYY-MM，
 * 改一筆只寫那個月。entryMonths 是月份索引；沒有索引代表還是舊版的單一 entries key，
 * 第一次寫入時（一定在鎖裡）才搬過去並刪掉舊 key，讀取永遠不寫入。
 * 兩種都在時（搬到一半中斷，或降版後又升回來、舊版把新紀錄寫在舊 key）以按月的為準，
 * 舊 key 裡 id 還沒出現過的紀錄併進來，下次寫入時一起存好。
 */
const ENTRY_INDEX = 'entryMonths';
const ENTRY_PREFIX = 'entries:';
export const isEntryStorageKey = (key) => key === K.entries || key === ENTRY_INDEX || key.startsWith(ENTRY_PREFIX);

export function entryMonth(entry) {
  const time = Date.parse(entry?.startedAt);
  return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 7) : 'none';
}

// 最近一次讀到的每月陣列；寫入時元素全部是同一批物件的月份就不用重寫
let entryShardCache = new Map();

/**
 * since（YYYY-MM）只讀這個月以後的月份，加上沒有有效開始時間的 none。
 * 只讀一部分時不更新快取，寫入靠快取判斷哪些月份沒變；舊 key 還有資料時照樣全部讀，
 * 舊 key 的重複紀錄要和按月的比過才知道誰留下。
 */
async function readEntries(since = null) {
  const stored = await chrome.storage.local.get([ENTRY_INDEX, K.entries]);
  const months = stored[ENTRY_INDEX];
  const legacy = Array.isArray(stored[K.entries]) ? stored[K.entries] : [];
  const partial = Boolean(since) && !legacy.length;
  if (!Array.isArray(months)) {
    if (!partial) entryShardCache = new Map();
    return [...legacy];
  }
  const wanted = partial ? months.filter((month) => month === 'none' || month >= since) : months;
  const shards = wanted.length ? await chrome.storage.local.get(wanted.map((month) => ENTRY_PREFIX + month)) : {};
  const byMonth = new Map(wanted.map((month) => [month, shards[ENTRY_PREFIX + month] || []]));
  if (!partial) entryShardCache = byMonth;
  const entries = [...byMonth.values()].flat();
  if (legacy.length) {
    const ids = new Set(entries.map((entry) => entry.id));
    entries.push(...legacy.filter((entry) => !ids.has(entry.id)));
  }
  return entries;
}

/** startedAt >= from 的紀錄最早落在哪個 UTC 月份；往前多抓一天，帶時區的字串（例如 +14:00）也不會漏 */
function firstMonthFrom(from) {
  const start = new Date(Date.parse(from) - 864e5);
  return Number.isNaN(start.getTime()) ? null : start.toISOString().slice(0, 7);
}

function sameShard(next, previous) {
  return previous && previous.length === next.length && next.every((entry, index) => entry === previous[index]);
}

/** 只在鎖裡呼叫，而且呼叫前要先 readEntries()，快取才代表目前存的內容 */
async function writeEntries(entries, extra = {}) {
  const grouped = new Map();
  for (const entry of entries) {
    const month = entryMonth(entry);
    if (!grouped.has(month)) grouped.set(month, []);
    grouped.get(month).push(entry);
  }
  const stored = await chrome.storage.local.get([ENTRY_INDEX, K.entries]);
  const previousMonths = new Set([...(Array.isArray(stored[ENTRY_INDEX]) ? stored[ENTRY_INDEX] : []), ...entryShardCache.keys()]);
  const months = [...grouped.keys()].sort();
  const patch = { ...extra };
  for (const month of months) {
    if (!sameShard(grouped.get(month), entryShardCache.get(month))) patch[ENTRY_PREFIX + month] = grouped.get(month);
  }
  if (!Array.isArray(stored[ENTRY_INDEX]) || stored[ENTRY_INDEX].join() !== months.join()) patch[ENTRY_INDEX] = months;
  // 一次 set：索引和它指到的月份一起寫進去，不會出現索引指到還沒寫的月份
  await chrome.storage.local.set(patch);
  const stale = [...previousMonths].filter((month) => !grouped.has(month)).map((month) => ENTRY_PREFIX + month);
  if (stored[K.entries] !== undefined) stale.push(K.entries);
  if (stale.length) await chrome.storage.local.remove(stale);
  entryShardCache = grouped;
}

/**
 * background 安裝／更新時呼叫。舊 entries key 還在就搬進按月存（沒呼叫的話第一次寫入也會搬），
 * 舊版只在讀取時才把有紀錄的待辦改成進行中，留下來的這裡一次改好。回傳有沒有搬家。
 */
async function migrateEntryStorage() {
  const legacy = (await chrome.storage.local.get(K.entries))[K.entries] !== undefined;
  const entries = await readEntries();
  if (legacy) await writeEntries(entries);
  await promoteRecordedTasks(entries);
  return legacy;
}

/* ---------------- settings ---------------- */

export async function getSettings() {
  return { ...DEFAULT_SETTINGS, ...(await read(K.settings, {})) };
}
async function saveSettings(patch) {
  const next = { ...(await getSettings()), ...patch };
  await write(K.settings, next);
  return next;
}

/* ---------------- projects ---------------- */

export async function listProjects({ includeArchived = false } = {}) {
  const all = await read(K.projects, []);
  return all
    .filter((p) => includeArchived || !p.archivedAt)
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function upsertProject(p) {
  const all = await read(K.projects, []);
  const i = all.findIndex((x) => x.id === p.id);
  const prev = i >= 0 ? all[i] : null;
  const row = {
    id: p.id || uid(),
    parentId: p.parentId || null,   // 專案可以無限往下掛
    name: (p.name || '').trim(),
    // 目標／筆記是 append 式的時間軸，只能透過下面三個函式動
    notes: prev?.notes || p.notes || [],
    color: p.color || '#201d1d',
    archivedAt: p.archivedAt || null,
    createdAt: p.createdAt || nowISO(),
  };
  // 擋迴圈：不能把自己掛到自己的後代底下
  if (row.parentId && wouldCycle(all, row.id, row.parentId)) {
    throw new Error('不能把專案掛到自己的子專案底下');
  }
  if (i >= 0) all[i] = { ...all[i], ...row };
  else all.push(row);
  await write(K.projects, all);
  return row;
}

/**
 * 刪除專案。子專案不會一起消失，會往上接到祖父層（避免誤刪整棵樹）。
 * 既有時間紀錄保留，只是變成未分類。
 */
async function deleteProject(id) {
  const all = await read(K.projects, []);
  const tasks = await read(K.tasks, []);
  const entries = await readEntries();
  const next = removeProjectData(id, { projects: all, tasks, entries });
  await write(K.projects, next.projects);
  await write(K.tasks, next.tasks);
  await writeEntries(next.entries);
  const deletedTasks = new Set(tasks.filter((task) => task.projectId === id).map((task) => task.id));
  await write(K.calendarPlans, (await listCalendarPlans()).map((plan) => ({
    ...plan, projectId: plan.projectId === id ? null : plan.projectId,
    taskId: deletedTasks.has(plan.taskId) ? null : plan.taskId,
  })));
  const timer = await getTimer();
  if (timer && (timer.projectId === id || deletedTasks.has(timer.taskId))) {
    await write(K.timer, { ...timer, projectId: timer.projectId === id ? null : timer.projectId, taskId: deletedTasks.has(timer.taskId) ? null : timer.taskId });
  }
}

/* ---------------- 專案目標／筆記（append 式，每則帶時間戳） ---------------- */

async function withProject(id, fn) {
  const all = await read(K.projects, []);
  const i = all.findIndex((p) => p.id === id);
  if (i < 0) throw new Error('找不到專案');
  all[i] = { ...all[i], notes: fn(all[i].notes || []) };
  await write(K.projects, all);
  return all[i];
}

/** 新增一則，記下寫入當下的時間 */
async function addProjectNote(projectId, text) {
  const t = (text || '').trim();
  if (!t) return null;
  return withProject(projectId, (notes) => [
    ...notes,
    { id: uid(), text: t, createdAt: nowISO(), updatedAt: null },
  ]);
}

/** 修改既有的一則；createdAt 保留，另外記 updatedAt */
async function updateProjectNote(projectId, noteId, text) {
  return withProject(projectId, (notes) =>
    notes.map((n) => (n.id === noteId
      ? { ...n, text: (text || '').trim(), updatedAt: nowISO() }
      : n)));
}

async function deleteProjectNote(projectId, noteId) {
  return withProject(projectId, (notes) => notes.filter((n) => n.id !== noteId));
}

/** 置頂不是內容修改，不動 updatedAt；取消置頂就拿掉欄位 */
async function setProjectNotePinned(projectId, noteId, pinned) {
  return withProject(projectId, (notes) => notes.map((n) => {
    if (n.id !== noteId) return n;
    const { pinned: _, ...rest } = n;
    return pinned ? { ...rest, pinned: true } : rest;
  }));
}

/* ---------------- tags ---------------- */

export async function listTags() {
  return (await read(K.tags, [])).sort((a, b) => a.name.localeCompare(b.name));
}
async function upsertTag(t) {
  const all = await read(K.tags, []);
  const i = all.findIndex((x) => x.id === t.id);
  const row = { id: t.id || uid(), name: (t.name || '').trim(), color: t.color || '#646262' };
  if (i >= 0) all[i] = row; else all.push(row);
  await write(K.tags, all);
  return row;
}
async function deleteTag(id) {
  await write(K.tags, (await read(K.tags, [])).filter((t) => t.id !== id));
  const entries = await readEntries();
  // 沒帶這個標籤的紀錄維持原物件，對應的月份就不用重寫
  await writeEntries(entries.map((e) => ((e.tagIds || []).includes(id) ? { ...e, tagIds: e.tagIds.filter((x) => x !== id) } : e)));
}

/* ---------------- tasks (todo) ---------------- */

export async function listTasks({ projectId = null, includeDone = true } = {}) {
  let all = await read(K.tasks, []);
  if (projectId) all = all.filter((t) => t.projectId === projectId);
  if (!includeDone) all = all.filter((t) => t.status !== 'done');
  return all.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
}

async function upsertTask(t) {
  const all = await read(K.tasks, []);
  const i = all.findIndex((x) => x.id === t.id);
  const prev = i >= 0 ? all[i] : null;
  let status = t.status || 'todo';   // todo | doing | done | archived
  // 有工作紀錄的 Todo 不會是待辦。原本就是待辦的一定沒有紀錄，只有剛變成待辦才要查
  if (status === 'todo' && t.id && prev?.status !== 'todo') {
    status = promoteTodoTasksWithEntries([{ id: t.id, status }], await readEntries())[0].status;
  }
  const isDone = status === 'done';
  const wasDone = prev?.status === 'done';

  // 已提醒／延後的狀態；改了截止日期／時間或重新打開，就要能再提醒一次
  // 舊資料或 web 寫入可能沒有這兩個欄位（undefined），要和 null 視為相同
  const keepReminder = Boolean(prev) && (prev.dueDate || null) === (t.dueDate || null)
    && (prev.dueTime || null) === (t.dueTime || null) && !(wasDone && !isDone);
  const row = {
    id: t.id || uid(),
    projectId: t.projectId || null,
    parentId: t.parentId || null,
    title: (t.title || '').trim(),
    notes: t.notes || '',
    status,
    priority: ['urgent', 'high', 'normal', 'low'].includes(t.priority) ? t.priority : 'normal',

    // 開單時間：建立當下決定，之後一律沿用舊值，不接受外部覆蓋
    openedAt: prev?.openedAt || nowISO(),
    // 截止日：唯一可以手改的日期，只到日期精度
    dueDate: t.dueDate || null,
    // 截止時間 HH:MM，排程產生的才會有；用來算提醒
    dueTime: t.dueTime || null,
    // 預估工時（分鐘）；沒帶這個欄位的寫入（例如舊版 web）保留原本的值
    estimateMinutes: Object.prototype.hasOwnProperty.call(t, 'estimateMinutes')
      ? normalizeEstimateMinutes(t.estimateMinutes)
      : normalizeEstimateMinutes(prev?.estimateMinutes),
    // 由哪一條排程產生的
    scheduleId: t.scheduleId || prev?.scheduleId || null,
    remindedAt: keepReminder ? prev.remindedAt || null : null,
    snoozeUntil: keepReminder ? prev.snoozeUntil || null : null,
    // 結案時間：按下完成的當下；重新打開就清掉
    completedAt: isDone ? (prev?.completedAt || nowISO()) : null,
    // 被重新打開過幾次 —— 一直回來的事情值得注意
    reopenCount: (prev?.reopenCount || 0) + (wasDone && !isDone ? 1 : 0),

    // 沒帶 sortOrder 的更新保留原本的順序，不要被排到最後
    sortOrder: t.sortOrder ?? prev?.sortOrder ?? Date.now(),
    createdAt: t.createdAt || prev?.createdAt || nowISO(),
    updatedAt: nowISO(),
  };
  if (i >= 0) all[i] = { ...all[i], ...row }; else all.push(row);
  await write(K.tasks, all);
  return row;
}

async function deleteTask(id) {
  await write(K.tasks, (await read(K.tasks, [])).filter((t) => t.id !== id));
  const entries = await readEntries();
  await writeEntries(entries.map((e) => (e.taskId === id ? { ...e, taskId: null } : e)));
  await write(K.calendarPlans, (await listCalendarPlans()).map((plan) => plan.taskId === id ? { ...plan, taskId: null } : plan));
  const timer = await getTimer();
  if (timer?.taskId === id) await write(K.timer, { ...timer, taskId: null });
}

/* ---------------- calendar plans ---------------- */

export async function listCalendarPlans() {
  return (await read(K.calendarPlans, [])).sort((a, b) =>
    (a.startDate || a.startedAt).localeCompare(b.startDate || b.startedAt) || a.id.localeCompare(b.id));
}

async function upsertCalendarPlan(input) {
  const all = await listCalendarPlans();
  const previous = all.find((plan) => plan.id === input.id);
  const row = normalizeCalendarPlan(input, { previous, id: input.id || uid(), now: nowISO() });
  const projects = await read(K.projects, []), tasks = await read(K.tasks, []);
  if (!projects.some((project) => project.id === row.projectId)) row.projectId = null;
  const task = tasks.find((item) => item.id === row.taskId);
  if (!task) row.taskId = null;
  else if ((task.projectId || null) !== row.projectId
    && (!previous || previous.taskId !== row.taskId || previous.projectId !== row.projectId)) {
    throw new CalendarValidationError('project', 'taskId');
  }
  await write(K.calendarPlans, [...all.filter((plan) => plan.id !== row.id), row]);
  return row;
}

async function deleteCalendarPlan(id) {
  const [plans, entries, timer] = await Promise.all([listCalendarPlans(), readEntries(), getTimer()]);
  await writeEntries(entries.map((entry) => entry.planId === id ? { ...entry, planId: null } : entry), {
    [K.calendarPlans]: plans.filter((plan) => plan.id !== id),
    ...(timer?.planId === id ? { [K.timer]: { ...timer, planId: null } } : {}),
  });
}

/* ---------------- schedules（週期排程） ----------------
 * 例：每個平日 09:00 自動開一張「填寫工作日誌」，截止 17:30，提前 10 分鐘提醒。
 * weekdays 用 0=週日 … 6=週六。
 */

export async function listSchedules() {
  return (await read(K.schedules, [])).sort((a, b) =>
    (a.createTime || '').localeCompare(b.createTime || '') || a.title.localeCompare(b.title));
}

async function upsertSchedule(s) {
  const all = await read(K.schedules, []);
  const i = all.findIndex((x) => x.id === s.id);
  const prev = i >= 0 ? all[i] : null;
  const row = {
    id: s.id || uid(),
    title: (s.title || '').trim(),
    projectId: s.projectId || null,
    priority: normalizePriority(s.priority),
    notes: s.notes || '',
    weekdays: Array.isArray(s.weekdays) ? [...s.weekdays].sort() : [1, 2, 3, 4, 5],
    createTime: s.createTime || '09:00',        // 幾點自動開單
    dueTime: s.dueTime || null,                 // 當天幾點截止
    remindMinutes: s.remindMinutes === null || s.remindMinutes === undefined
      ? null : Number(s.remindMinutes),         // 截止前幾分鐘提醒
    enabled: s.enabled !== false,
    lastRunDate: prev?.lastRunDate || null,     // 防止同一天重複開單
    createdAt: prev?.createdAt || nowISO(),
    updatedAt: nowISO(),
  };
  if (i >= 0) all[i] = { ...all[i], ...row }; else all.push(row);
  await write(K.schedules, all);
  return row;
}

async function deleteSchedule(id) {
  await write(K.schedules, (await read(K.schedules, [])).filter((s) => s.id !== id));
}

const hhmmToMin = (s) => {
  if (!s) return null;
  const [h, m] = s.split(':').map(Number);
  return h * 60 + m;
};

/**
 * 檢查有哪些排程該執行了，執行的就建立對應的 Todo。
 * 由 background 的 alarm 每分鐘叫一次；用 lastRunDate 擋重複。
 * @returns {Promise<Array>} 這次新建的 task
 */
async function runDueSchedules(now = new Date()) {
  const all = await read(K.schedules, []);
  if (!all.length) return [];

  const today = fmtDateLocal(now);
  const dow = now.getDay();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const created = [];
  let dirty = false;

  for (const s of all) {
    if (!s.enabled) continue;
    if (!s.weekdays.includes(dow)) continue;
    if (s.lastRunDate === today) continue;
    if (nowMin < hhmmToMin(s.createTime)) continue;

    const task = await upsertTask({
      // 每次排程產生的 Todo 都帶上執行日期，避免每天看起來是同一筆工作
      title: `${s.title} · ${today}`,
      projectId: s.projectId,
      priority: s.priority,
      notes: s.notes,
      status: 'todo',
      dueDate: today,
      dueTime: s.dueTime,
      scheduleId: s.id,
    });
    created.push(task);
    s.lastRunDate = today;
    dirty = true;
  }

  if (dirty) await write(K.schedules, all);
  return created;
}

/** 找出接下來需要提醒的 todo（今天、有截止時間、還沒完成、還沒提醒過） */
export async function pendingReminders(now = new Date()) {
  const [tasks, schedules] = await Promise.all([
    read(K.tasks, []), read(K.schedules, []),
  ]);
  return tasks.filter((t) => isReminderDue(t, {
    now,
    leadMinutes: schedules.find((x) => x.id === t.scheduleId)?.remindMinutes ?? 0,
  }));
}

/** 這些紀錄掛著的待辦 Todo 改成進行中；只在鎖裡呼叫 */
async function promoteRecordedTasks(entries) {
  const all = await read(K.tasks, []);
  const promoted = promoteTodoTasksWithEntries(all, entries);
  if (promoted.some((task, index) => task.status !== all[index].status)) await write(K.tasks, promoted);
}

/**
 * 記下已提醒。只有截止日期／時間還和發通知時一樣才記；
 * 使用者在這之間改了截止時間，就要留給新的時間再提醒。
 */
async function markReminded(taskId, snapshot = null) {
  const all = await read(K.tasks, []);
  await write(K.tasks, all.map((t) => {
    if (t.id !== taskId) return t;
    if (snapshot && ((t.dueDate || null) !== (snapshot.dueDate || null) || (t.dueTime || null) !== (snapshot.dueTime || null))) return t;
    return { ...t, remindedAt: nowISO(), snoozeUntil: null };
  }));
}

/** 通知上的「延後」：過幾分鐘再提醒一次 */
async function snoozeReminder(taskId, minutes = 10, now = new Date()) {
  const all = await read(K.tasks, []);
  const until = new Date(now.getTime() + minutes * 60000).toISOString();
  await write(K.tasks, all.map((t) => (t.id === taskId ? { ...t, snoozeUntil: until } : t)));
  return until;
}

/* ---------------- 通知狀態 ---------------- */

export async function getNotificationState() {
  return read(K.notificationState, {});
}

/** 記下今天的每日摘要已經發過 */
async function markDigestSent(now = new Date()) {
  const next = { ...(await getNotificationState()), lastDigestDate: localDateKey(now) };
  await write(K.notificationState, next);
  return next;
}

/** 本地時區的 YYYY-MM-DD（time.js 的 fmtDate 同義，這裡避免循環相依） */
function fmtDateLocal(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/* ---------------- entries ---------------- */

export async function listEntries({ from = null, to = null, limit = null } = {}) {
  let all = (await readEntries(from && firstMonthFrom(from))).filter((e) => !e.deletedAt);
  if (from) all = all.filter((e) => e.startedAt >= from);
  if (to) all = all.filter((e) => e.startedAt <= to);
  all.sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
  return limit ? all.slice(0, limit) : all;
}

async function upsertEntry(e) {
  const all = await readEntries();
  const i = all.findIndex((x) => x.id === e.id);
  const row = {
    id: e.id || uid(),
    clientEntryId: e.clientEntryId || e.id || uid(),
    projectId: e.projectId || null,
    taskId: e.taskId || null,
    planId: e.planId === undefined ? (all[i]?.planId || null) : e.planId,
    description: e.description || '',   // 一句話：在做什麼
    notes: e.notes || '',               // 工作紀錄：做完之後補的內容
    tagIds: e.tagIds || [],
    startedAt: e.startedAt,
    endedAt: e.endedAt || null,
    source: e.source || 'extension',
    createdAt: e.createdAt || nowISO(),
    updatedAt: nowISO(),
    deletedAt: e.deletedAt || null,
    synced: false,          // 之後接雲端時的離線佇列旗標
  };
  if (i >= 0) all[i] = { ...all[i], ...row }; else all.push(row);
  await writeEntries(all);
  if (row.taskId && !row.deletedAt) {
    const tasks = await read(K.tasks, []);
    const task = tasks.find((item) => item.id === row.taskId);
    if (task?.status === 'todo') await upsertTask({ ...task, status: 'doing' });
  }
  return row;
}

async function deleteEntry(id) {
  const all = await readEntries();
  await writeEntries(all.map((e) => (e.id === id ? { ...e, deletedAt: nowISO() } : e)));
}

async function restoreEntry(id) {
  const all = (await readEntries()).map((e) => (e.id === id ? { ...e, deletedAt: null } : e));
  await writeEntries(all);
  await promoteRecordedTasks(all.filter((e) => e.id === id));
}

/* ---------------- timer ---------------- */

/** 回傳 { entryId, startedAt, projectId, taskId, description, tagIds } 或 null */
export async function getTimer() {
  return read(K.timer, null);
}

async function startTimer({
  projectId = null, taskId = null, description = '', notes = '', tagIds = [],
  planId = null,
} = {}) {
  await stopTimer(); // 一次只允許一個計時中，跟 DB 的 one_running_per_user 對齊
  const timer = {
    entryId: uid(),
    clientEntryId: uid(),
    startedAt: nowISO(),
    projectId, taskId, description, notes, tagIds,
    planId: (await listCalendarPlans()).some((plan) => plan.id === planId) ? planId : null,
    idleSince: null,
  };
  // lastSeen 還停在上一次計時；不一起更新的話，補改開始時間後中間會被當成離開
  await chrome.storage.local.set({ [K.timer]: timer, lastSeen: Date.now() });
  return timer;
}

/** 更新計時中的欄位（切專案、改描述不必重開計時） */
async function patchTimer(patch, { expectedEntryId } = {}) {
  const t = await getTimer();
  if (!t) return null;
  if (expectedEntryId !== undefined && expectedEntryId !== t.entryId) return t;
  const allowed = ['projectId', 'taskId', 'description', 'notes', 'tagIds', 'startedAt', 'idleSince', 'idlePeriods', 'planId', 'longNotifiedAt'];
  const next = { ...t, ...Object.fromEntries(Object.entries(patch).filter(([key, value]) => allowed.includes(key) && value !== undefined)) };
  if (next.planId && (next.projectId !== t.projectId || next.taskId !== t.taskId)) {
    const plan = (await listCalendarPlans()).find((item) => item.id === next.planId);
    if (!plan || (next.projectId || null) !== plan.projectId || (next.taskId || null) !== plan.taskId) next.planId = null;
  }
  await write(K.timer, next);
  return next;
}

/** 補救忘記按開始。開始時間要早於現在；閒置點落在新的開始之前就不用再問。無效時回傳 null */
async function setTimerStart(startedAt) {
  const t = await getTimer();
  const start = new Date(startedAt).getTime();
  if (!t || !Number.isFinite(start) || start >= Date.now()) return null;
  return patchTimer({ startedAt: new Date(start).toISOString(), ...trimIdle(t, start) });
}

/** 更新離開紀錄。change 收到目前的計時，回傳要改的欄位或 null；讀與寫在同一把鎖裡 */
async function updateIdle(change) {
  const t = await getTimer();
  const patch = t && change(t);
  return patch ? patchTimer(patch) : null;
}

/** A notes draft belongs to one timer, even after another interface stops it. */
async function saveTimerNotes({ entryId, notes }) {
  if (typeof entryId !== 'string' || !entryId || typeof notes !== 'string') throw new Error('Invalid timer note owner');
  const timer = await patchTimer({ notes }, { expectedEntryId: entryId });
  if (timer?.entryId !== entryId) {
    const entry = (await listEntries()).find((item) => item.id === entryId && item.endedAt);
    if (entry) await upsertEntry({ ...entry, notes });
  }
  return getTimer();
}

/**
 * 處理閒置提示但繼續計時。
 * 保留時只清除離開紀錄；扣除時把計時起點往後移，避免結束 timer。
 */
async function resolveIdleTimer(discardSeconds = 0) {
  const t = await getTimer();
  if (!t || (!t.idleSince && !t.idlePeriods?.length)) return t;

  const now = Date.now();
  const requested = Number(discardSeconds);
  const idleElapsed = idleSeconds(t, now);
  const seconds = Math.min(Math.max(0, Number.isFinite(requested) ? requested : 0), idleElapsed);

  let startedAt = t.startedAt;
  const start = new Date(t.startedAt).getTime();
  if (seconds > 0 && Number.isFinite(start)) {
    const adjustedStart = Math.min(now - 1000, start + seconds * 1000);
    startedAt = new Date(adjustedStart).toISOString();
  }

  return patchTimer({ startedAt, idleSince: null, idlePeriods: [] });
}

/**
 * 停止計時並落地成一筆 entry。
 * @param {string|null} endedAt ISO 字串；不給就用現在
 * @param {number} discardSeconds 要從尾端扣掉的秒數（閒置扣除用）
 * @param {{ completeTask?: boolean }} options 停止時是否完成掛上的 Todo
 */
async function stopTimer(endedAt = null, discardSeconds = 0, { completeTask = false } = {}) {
  const t = await getTimer();
  if (!t) return null;
  let end = new Date(endedAt || nowISO()).getTime() - discardSeconds * 1000;
  const start = new Date(t.startedAt).getTime();
  if (end <= start) end = start + 1000; // 至少 1 秒，避免 0 長度紀錄

  const settings = await getSettings();
  let endISO = new Date(end).toISOString();
  if (settings.roundToMin > 0) {
    const unit = settings.roundToMin * 60 * 1000;
    endISO = new Date(start + Math.ceil((end - start) / unit) * unit).toISOString();
  }

  const entry = await upsertEntry({
    id: t.entryId,
    clientEntryId: t.clientEntryId,
    projectId: t.projectId,
    taskId: t.taskId,
    planId: t.planId || null,
    description: t.description,
    notes: t.notes || '',   // 計時中隨手寫的內容跟著落地
    tagIds: t.tagIds,
    startedAt: t.startedAt,
    endedAt: endISO,
  });
  if (completeTask && t.taskId) {
    const tasks = await read(K.tasks, []);
    const task = tasks.find((item) => item.id === t.taskId);
    if (task && task.status !== 'done') await upsertTask({ ...task, status: 'done' });
  }
  await chrome.storage.local.remove(K.timer);
  return entry;
}

/* ---------------- 統計 ---------------- */

export function durationSec(entry) {
  if (!entry.endedAt) return 0;
  return Math.max(0, Math.round((new Date(entry.endedAt) - new Date(entry.startedAt)) / 1000));
}

/** 直接記在各專案上的秒數；未分類放在 key = null */
export function secondsByProject(entries) {
  const m = new Map();
  for (const e of entries) {
    const k = e.projectId || null;
    m.set(k, (m.get(k) || 0) + durationSec(e));
  }
  return m;
}

/* ---------------- 匯出 / 匯入 ---------------- */

async function exportAll() {
  const [projects, tags, tasks, entries, schedules, settings] = await Promise.all([
    read(K.projects, []), read(K.tags, []), read(K.tasks, []),
    readEntries(), read(K.schedules, []), getSettings(),
  ]);
  const calendarPlans = await listCalendarPlans();
  return { version: 1, exportedAt: nowISO(), projects, tags, tasks, entries, schedules, settings, calendarPlans };
}

export function assertBackup(data) {
  if (!data || data.version !== 1) throw new Error('備份檔格式不符');
  for (const name of ['projects', 'tags', 'tasks', 'entries', 'schedules', 'calendarPlans']) {
    if (data[name] !== undefined && !Array.isArray(data[name])) throw new Error('備份檔格式不符');
  }
}

export const getBackupState = () => read(K.backupState, {});
const markBackedUp = () => write(K.backupState, { lastBackupAt: nowISO() });
async function snoozeBackupReminder(snoozeUntil) {
  await write(K.backupState, { ...(await getBackupState()), snoozeUntil });
}

async function importAll(data) {
  assertBackup(data);
  const projectIds = new Set((data.projects || []).map((item) => item.id));
  const taskIds = new Set((data.tasks || []).map((item) => item.id));
  const planIds = new Set();
  const calendarPlans = (data.calendarPlans || []).map((input) => {
    if (typeof input?.id !== 'string' || !input.id || planIds.has(input.id)) throw new Error('備份檔格式不符');
    planIds.add(input.id);
    return normalizeCalendarPlan(input, { previous: input, id: input.id, now: input.updatedAt || nowISO() });
  });
  const clean = (item, planLink = false) => ({
    ...item, projectId: projectIds.has(item.projectId) ? item.projectId : null,
    taskId: taskIds.has(item.taskId) ? item.taskId : null,
    ...(planLink ? { planId: planIds.has(item.planId) ? item.planId : null } : {}),
  });
  // 父專案不存在或掛成迴圈的就放回最上層；Todo、排程指到不存在的專案或父 Todo 就拿掉關聯
  const parentOf = new Map((data.projects || []).map((item) => [item.id, projectIds.has(item.parentId) && item.parentId !== item.id ? item.parentId : null]));
  for (const id of parentOf.keys()) {
    const seen = new Set([id]);
    for (let cur = parentOf.get(id); cur; cur = parentOf.get(cur)) {
      if (seen.has(cur)) { parentOf.set(id, null); break; }
      seen.add(cur);
    }
  }
  const projects = (data.projects || []).map((item) => ({ ...item, parentId: parentOf.get(item.id) ?? null }));
  const tasks = (data.tasks || []).map((item) => ({
    ...item,
    projectId: projectIds.has(item.projectId) ? item.projectId : null,
    parentId: taskIds.has(item.parentId) && item.parentId !== item.id ? item.parentId : null,
  }));
  const schedules = (data.schedules || []).map((item) => ({ ...item, projectId: projectIds.has(item.projectId) ? item.projectId : null }));
  const timer = await getTimer();
  // 沒帶設定的備份（例如只匯出資料的檔案）不要把語言、主題、通知設定洗回預設
  const settings = data.settings && typeof data.settings === 'object'
    ? { ...DEFAULT_SETTINGS, ...data.settings }
    : await getSettings();
  const entries = (data.entries || []).map((entry) => clean(entry, true));
  await readEntries(); // 讓 writeEntries 知道原本有哪些月份要清掉
  await writeEntries(entries, {
    [K.projects]: projects,
    [K.tags]: data.tags || [],
    [K.tasks]: promoteTodoTasksWithEntries(tasks, entries),
    [K.calendarPlans]: calendarPlans.map((plan) => clean(plan)),
    ...(timer ? { [K.timer]: clean(timer, true) } : {}),
    [K.schedules]: schedules,
    [K.settings]: settings,
  });
}

/* ---------------- 寫入排隊 ----------------
 * 寫入都是「讀整份、改、寫回」。popup、管理頁與 service worker 同時寫時，
 * 後寫的會蓋掉先寫的，所以每個寫入操作都要拿同一把鎖才能開始。
 * 鎖不能重入：這個檔案內互相呼叫時用的是上面沒上鎖的函式，只有對外才包鎖。
 */
let localWriteQueue = Promise.resolve();
function withWriteLock(operation) {
  if (globalThis.navigator?.locks) return navigator.locks.request('todotracker-db', operation);
  // 沒有 Web Locks 的環境至少讓同一個頁面內排隊
  const result = localWriteQueue.then(operation, operation);
  localWriteQueue = result.catch(() => {});
  return result;
}
const locked = (operation) => (...args) => withWriteLock(() => operation(...args));

const locked_saveSettings = locked(saveSettings);
const locked_upsertProject = locked(upsertProject);
const locked_deleteProject = locked(deleteProject);
const locked_addProjectNote = locked(addProjectNote);
const locked_updateProjectNote = locked(updateProjectNote);
const locked_deleteProjectNote = locked(deleteProjectNote);
const locked_setProjectNotePinned = locked(setProjectNotePinned);
const locked_upsertTag = locked(upsertTag);
const locked_deleteTag = locked(deleteTag);
const locked_upsertTask = locked(upsertTask);
const locked_deleteTask = locked(deleteTask);
const locked_upsertCalendarPlan = locked(upsertCalendarPlan);
const locked_deleteCalendarPlan = locked(deleteCalendarPlan);
const locked_upsertSchedule = locked(upsertSchedule);
const locked_deleteSchedule = locked(deleteSchedule);
const locked_runDueSchedules = locked(runDueSchedules);
const locked_markReminded = locked(markReminded);
const locked_snoozeReminder = locked(snoozeReminder);
const locked_markDigestSent = locked(markDigestSent);
const locked_upsertEntry = locked(upsertEntry);
const locked_deleteEntry = locked(deleteEntry);
const locked_restoreEntry = locked(restoreEntry);
const locked_startTimer = locked(startTimer);
const locked_patchTimer = locked(patchTimer);
const locked_setTimerStart = locked(setTimerStart);
const locked_saveTimerNotes = locked(saveTimerNotes);
const locked_updateIdle = locked(updateIdle);
const locked_resolveIdleTimer = locked(resolveIdleTimer);
const locked_stopTimer = locked(stopTimer);
const locked_snoozeBackupReminder = locked(snoozeBackupReminder);
const locked_importAll = locked(importAll);
const locked_exportAll = locked(exportAll);
const locked_markBackedUp = locked(markBackedUp);
const locked_migrateEntryStorage = locked(migrateEntryStorage);
export {
  locked_saveSettings as saveSettings,
  locked_upsertProject as upsertProject,
  locked_deleteProject as deleteProject,
  locked_addProjectNote as addProjectNote,
  locked_updateProjectNote as updateProjectNote,
  locked_deleteProjectNote as deleteProjectNote,
  locked_setProjectNotePinned as setProjectNotePinned,
  locked_upsertTag as upsertTag,
  locked_deleteTag as deleteTag,
  locked_upsertTask as upsertTask,
  locked_deleteTask as deleteTask,
  locked_upsertCalendarPlan as upsertCalendarPlan,
  locked_deleteCalendarPlan as deleteCalendarPlan,
  locked_upsertSchedule as upsertSchedule,
  locked_deleteSchedule as deleteSchedule,
  locked_runDueSchedules as runDueSchedules,
  locked_markReminded as markReminded,
  locked_snoozeReminder as snoozeReminder,
  locked_markDigestSent as markDigestSent,
  locked_upsertEntry as upsertEntry,
  locked_deleteEntry as deleteEntry,
  locked_restoreEntry as restoreEntry,
  locked_startTimer as startTimer,
  locked_patchTimer as patchTimer,
  locked_setTimerStart as setTimerStart,
  locked_saveTimerNotes as saveTimerNotes,
  locked_updateIdle as updateIdle,
  locked_resolveIdleTimer as resolveIdleTimer,
  locked_stopTimer as stopTimer,
  locked_snoozeBackupReminder as snoozeBackupReminder,
  locked_importAll as importAll,
  locked_exportAll as exportAll,
  locked_markBackedUp as markBackedUp,
  locked_migrateEntryStorage as migrateEntryStorage,
};
