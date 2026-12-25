/**
 * db.js — 唯一的資料存取層。
 * 目前打 chrome.storage.local；之後要接 Supabase 只要換掉這個檔的實作，
 * 上層 popup / options 不用改。欄位命名刻意跟 supabase/schema.sql 對齊。
 */

export const DEFAULT_SETTINGS = {
  idleThresholdMin: 15,  // 閒置多久後提醒
  weekStartsOn: 1,       // 1 = 星期一
  roundToMin: 0,         // 0 = 不進位；設 15 就是每筆進位到 15 分
};

const K = {
  projects: 'projects',
  tags: 'tags',
  tasks: 'tasks',
  entries: 'entries',
  timer: 'timer',
  settings: 'settings',
  schedules: 'schedules',
};

import { wouldCycle } from './tree.js';
import { splitByIdle } from './idle.js';
import { removeProjectData } from './relations.js';
import { normalizePriority } from './todo-filter.js';
import { buildDemoData } from './demo-data.js';

export const uid = () => crypto.randomUUID();
export const nowISO = () => new Date().toISOString();

async function read(key, fallback) {
  const r = await chrome.storage.local.get(key);
  return r[key] === undefined ? fallback : r[key];
}
async function write(key, value) {
  await chrome.storage.local.set({ [key]: value });
}

/**
 * 每個寫入都是「讀整個陣列 → 改 → 寫回」，而 popup、管理頁、service worker、網頁會同時寫。
 * Web Locks 在同一個 extension origin 下跨頁共用，用它把寫入排隊，才不會互相蓋掉。
 * 鎖不可重入：拿著鎖的函式只能呼叫下面沒有 export 的 put* / finish*。
 */
function locked(fn) {
  const locks = globalThis.navigator?.locks;
  return locks ? locks.request('todotracker-db', fn) : fn();
}

/* ---------------- settings ---------------- */

export async function getSettings() {
  return { ...DEFAULT_SETTINGS, ...(await read(K.settings, {})) };
}
export const saveSettings = (patch) => locked(async () => {
  const next = { ...(await getSettings()), ...patch };
  await write(K.settings, next);
  return next;
});

/* ---------------- projects ---------------- */

export async function listProjects({ includeArchived = false } = {}) {
  const all = await read(K.projects, []);
  return all
    .filter((p) => includeArchived || !p.archivedAt)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export const upsertProject = (p) => locked(async () => {
  const all = await read(K.projects, []);
  const i = all.findIndex((x) => x.id === p.id);
  const prev = i >= 0 ? all[i] : null;
  const row = {
    id: p.id || uid(),
    parentId: p.parentId || null,   // 專案可以無限往下掛
    name: (p.name || '').trim(),
    color: p.color || '#201d1d',
    // 目標／筆記是 append 式的時間軸，只能透過下面三個函式動
    notes: prev?.notes || p.notes || [],
    // 沒帶 archivedAt 就維持原狀，編輯名稱不會順便解除封存
    archivedAt: p.archivedAt === undefined ? (prev?.archivedAt || null) : p.archivedAt,
    createdAt: prev?.createdAt || p.createdAt || nowISO(),
  };
  // 擋迴圈：不能把自己掛到自己的後代底下
  if (row.parentId && wouldCycle(all, row.id, row.parentId)) {
    throw new Error('不能把專案掛到自己的子專案底下');
  }
  if (i >= 0) all[i] = { ...all[i], ...row };
  else all.push(row);
  await write(K.projects, all);
  return row;
});

/**
 * 刪除專案。子專案不會一起消失，會往上接到祖父層（避免誤刪整棵樹）。
 * 既有時間紀錄保留，只是變成未分類。
 */
export const deleteProject = (id) => locked(async () => {
  const all = await read(K.projects, []);
  const tasks = await read(K.tasks, []);
  const entries = await read(K.entries, []);
  const next = removeProjectData(id, { projects: all, tasks, entries });
  await chrome.storage.local.set({
    [K.projects]: next.projects, [K.tasks]: next.tasks, [K.entries]: next.entries,
  });
  await dropDanglingRefs(next);
});

/** 計時中的那筆、排程與 popup 草稿如果指向已經不存在的專案／Todo／標籤，就解除關聯 */
async function dropDanglingRefs({ projects, tasks, tags }) {
  const has = (list, id) => !list || list.some((x) => x.id === id);
  const clean = (ref) => ({
    ...ref,
    projectId: ref.projectId && has(projects, ref.projectId) ? ref.projectId : null,
    taskId: ref.taskId && has(tasks, ref.taskId) ? ref.taskId : null,
    tagIds: (ref.tagIds || []).filter((id) => has(tags, id)),
  });
  const timer = await read(K.timer, null);
  if (timer) await write(K.timer, clean(timer));
  const draft = await read('draft', null);
  if (draft) await write('draft', clean(draft));
  if (projects) {
    const schedules = await read(K.schedules, []);
    if (schedules.some((s) => s.projectId && !has(projects, s.projectId))) {
      await write(K.schedules, schedules.map((s) =>
        (has(projects, s.projectId) ? s : { ...s, projectId: null })));
    }
  }
}

/* ---------------- 專案目標／筆記（append 式，每則帶時間戳） ---------------- */

const withProject = (id, fn) => locked(async () => {
  const all = await read(K.projects, []);
  const i = all.findIndex((p) => p.id === id);
  if (i < 0) throw new Error('找不到專案');
  all[i] = { ...all[i], notes: fn(all[i].notes || []) };
  await write(K.projects, all);
  return all[i];
});

/** 新增一則，記下寫入當下的時間 */
export async function addProjectNote(projectId, text) {
  const t = (text || '').trim();
  if (!t) return null;
  return withProject(projectId, (notes) => [
    ...notes,
    { id: uid(), text: t, createdAt: nowISO(), updatedAt: null },
  ]);
}

/** 修改既有的一則；createdAt 保留，另外記 updatedAt */
export async function updateProjectNote(projectId, noteId, text) {
  return withProject(projectId, (notes) =>
    notes.map((n) => (n.id === noteId
      ? { ...n, text: (text || '').trim(), updatedAt: nowISO() }
      : n)));
}

export async function deleteProjectNote(projectId, noteId) {
  return withProject(projectId, (notes) => notes.filter((n) => n.id !== noteId));
}

/* ---------------- tags ---------------- */

export async function listTags() {
  return (await read(K.tags, [])).sort((a, b) => a.name.localeCompare(b.name));
}
export const upsertTag = (t) => locked(async () => {
  const all = await read(K.tags, []);
  const i = all.findIndex((x) => x.id === t.id);
  const row = { id: t.id || uid(), name: (t.name || '').trim(), color: t.color || '#646262' };
  if (i >= 0) all[i] = row; else all.push(row);
  await write(K.tags, all);
  return row;
});
export const deleteTag = (id) => locked(async () => {
  const tags = (await read(K.tags, [])).filter((t) => t.id !== id);
  await write(K.tags, tags);
  const entries = await read(K.entries, []);
  await write(K.entries, entries.map((e) => ({ ...e, tagIds: (e.tagIds || []).filter((x) => x !== id) })));
  await dropDanglingRefs({ tags });
});

/* ---------------- tasks (todo) ---------------- */

export async function listTasks({ projectId = null, includeDone = true } = {}) {
  let all = await read(K.tasks, []);
  if (projectId) all = all.filter((t) => t.projectId === projectId);
  if (!includeDone) all = all.filter((t) => t.status !== 'done');
  return all.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
}

export const upsertTask = (t) => locked(() => putTask(t));

async function putTask(t) {
  const all = await read(K.tasks, []);
  const i = all.findIndex((x) => x.id === t.id);
  const prev = i >= 0 ? all[i] : null;
  for (let up = t.id && t.parentId, seen = new Set(); up && !seen.has(up); up = all.find((x) => x.id === up)?.parentId) {
    if (up === t.id) throw new Error('不能把 Todo 掛到自己或自己的子任務底下');
    seen.add(up);
  }
  const status = t.status || 'todo';   // todo | doing | done | archived
  const isDone = status === 'done';
  const wasDone = prev?.status === 'done';
  const dueTime = t.dueTime || null;
  // 只填時間沒填日期就當作今天，否則提醒永遠不會到
  const dueDate = t.dueDate || (dueTime ? fmtDateLocal(new Date()) : null);
  const dueChanged = Boolean(prev) && ((prev.dueDate || null) !== dueDate || (prev.dueTime || null) !== dueTime);

  const row = {
    id: t.id || uid(),
    projectId: t.projectId || null,
    parentId: t.parentId || null,
    title: (t.title || '').trim(),
    notes: t.notes || '',
    status,
    priority: normalizePriority(t.priority),

    // 開單時間：建立當下決定，之後一律沿用舊值，不接受外部覆蓋
    openedAt: prev?.openedAt || nowISO(),
    // 截止日：唯一可以手改的日期，只到日期精度
    dueDate,
    // 截止時間 HH:MM，用來算提醒
    dueTime,
    // 改了截止就要能再提醒一次
    remindedAt: dueChanged ? null : (prev?.remindedAt || null),
    // 由哪一條排程產生的
    scheduleId: t.scheduleId || prev?.scheduleId || null,
    // 結案時間：按下完成的當下；重新打開就清掉
    completedAt: isDone ? (prev?.completedAt || nowISO()) : null,
    // 被重新打開過幾次 —— 一直回來的事情值得注意
    reopenCount: (prev?.reopenCount || 0) + (wasDone && !isDone ? 1 : 0),

    sortOrder: t.sortOrder ?? Date.now(),
    createdAt: t.createdAt || prev?.createdAt || nowISO(),
    updatedAt: nowISO(),
  };
  if (i >= 0) all[i] = { ...all[i], ...row }; else all.push(row);
  await write(K.tasks, all);
  return row;
}

/** 刪除 Todo。子任務往上接到祖父層，時間紀錄保留、只解除關聯 */
export const deleteTask = (id) => locked(async () => {
  const all = await read(K.tasks, []);
  const target = all.find((t) => t.id === id);
  const tasks = all
    .filter((t) => t.id !== id)
    .map((t) => (t.parentId === id ? { ...t, parentId: target?.parentId || null } : t));
  await write(K.tasks, tasks);
  const entries = await read(K.entries, []);
  await write(K.entries, entries.map((e) => (e.taskId === id ? { ...e, taskId: null } : e)));
  await dropDanglingRefs({ tasks });
});

/* ---------------- schedules（週期排程） ----------------
 * 例：每個平日 09:00 自動開一張「填寫工作日誌」，截止 17:30，提前 10 分鐘提醒。
 * weekdays 用 0=週日 … 6=週六。
 */

export async function listSchedules() {
  return (await read(K.schedules, [])).sort((a, b) =>
    (a.createTime || '').localeCompare(b.createTime || '') || a.title.localeCompare(b.title));
}

export const upsertSchedule = (s) => locked(async () => {
  const all = await read(K.schedules, []);
  const i = all.findIndex((x) => x.id === s.id);
  const prev = i >= 0 ? all[i] : null;
  const row = {
    id: s.id || uid(),
    title: (s.title || '').trim(),
    projectId: s.projectId || null,
    priority: normalizePriority(s.priority ?? prev?.priority),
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
});

export const deleteSchedule = (id) => locked(async () => {
  await write(K.schedules, (await read(K.schedules, [])).filter((s) => s.id !== id));
});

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
export const runDueSchedules = (now = new Date()) => locked(async () => {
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

    const task = await putTask({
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
});

/** 找出接下來需要提醒的 todo（今天、有截止時間、還沒完成、還沒提醒過） */
export async function pendingReminders(now = new Date()) {
  const [tasks, schedules] = await Promise.all([
    read(K.tasks, []), read(K.schedules, []),
  ]);
  const today = fmtDateLocal(now);
  const nowMin = now.getHours() * 60 + now.getMinutes();

  return tasks.filter((t) => {
    if (t.status === 'done' || t.status === 'archived') return false;
    if (t.dueDate !== today || !t.dueTime) return false;
    if (t.remindedAt) return false;
    // 排程的「提前幾分鐘」留空 = 不提醒；手動建立、或自己改過時間的 Todo，就在設定的時間提醒
    const s = schedules.find((x) => x.id === t.scheduleId && x.dueTime === t.dueTime);
    if (s && (s.remindMinutes === null || s.remindMinutes === undefined)) return false;
    const lead = s?.remindMinutes ?? 0;
    return nowMin >= hhmmToMin(t.dueTime) - lead;
  });
}

export const markReminded = (taskId) => locked(async () => {
  const all = await read(K.tasks, []);
  await write(K.tasks, all.map((t) => (t.id === taskId ? { ...t, remindedAt: nowISO() } : t)));
});

/** 本地時區的 YYYY-MM-DD（time.js 的 fmtDate 同義，這裡避免循環相依） */
function fmtDateLocal(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/* ---------------- entries ---------------- */

export async function listEntries({ from = null, to = null, limit = null } = {}) {
  let all = (await read(K.entries, [])).filter((e) => !e.deletedAt);
  if (from) all = all.filter((e) => e.startedAt >= from);
  if (to) all = all.filter((e) => e.startedAt <= to);
  all.sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
  return limit ? all.slice(0, limit) : all;
}

export const upsertEntry = (e) => locked(() => putEntry(e));

async function putEntry(e) {
  const all = await read(K.entries, []);
  const i = all.findIndex((x) => x.id === e.id);
  const row = {
    id: e.id || uid(),
    clientEntryId: e.clientEntryId || e.id || uid(),
    projectId: e.projectId || null,
    taskId: e.taskId || null,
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
  await write(K.entries, all);
  return row;
}

/** 只改工作紀錄。這筆可能還在計時，也可能剛在別的畫面停掉了 */
export const saveNotes = (entryId, notes) => locked(async () => {
  const t = await getTimer();
  if (t && t.entryId === entryId) return write(K.timer, { ...t, notes });
  const all = await read(K.entries, []);
  if (!all.some((e) => e.id === entryId)) return;
  await write(K.entries, all.map((e) => (e.id === entryId ? { ...e, notes, updatedAt: nowISO(), synced: false } : e)));
});

/** 清空所有資料。跟其他寫入一起排隊，才不會剛清完又被寫回來 */
export const clearAll = () => locked(async () => chrome.storage.local.clear());

export const deleteEntry = (id) => locked(async () => {
  const all = await read(K.entries, []);
  await write(K.entries, all.map((e) => (e.id === id ? { ...e, deletedAt: nowISO() } : e)));
});

/* ---------------- timer ---------------- */

/** 回傳 { entryId, startedAt, projectId, taskId, description, tagIds } 或 null */
export async function getTimer() {
  return read(K.timer, null);
}

export const startTimer = ({
  projectId = null, taskId = null, description = '', notes = '', tagIds = [],
} = {}) => locked(async () => {
  await finishTimer(); // 一次只允許一個計時中，跟 DB 的 one_running_per_user 對齊
  const timer = {
    entryId: uid(),
    clientEntryId: uid(),
    startedAt: nowISO(),
    projectId, taskId, description, notes, tagIds,
    idlePeriods: [],
  };
  await write(K.timer, timer);
  return timer;
});

/**
 * 更新計時中的欄位（切專案、改描述不必重開計時）。
 * patch 也可以是函式，拿到最新的 timer 再算；回傳 null 代表不用改。
 */
export const patchTimer = (patch) => locked(async () => {
  const t = await getTimer();
  if (!t) return null;
  const change = typeof patch === 'function' ? patch(t) : patch;
  if (!change) return t;
  const next = { ...t, ...change };
  await write(K.timer, next);
  return next;
});

/**
 * 扣掉閒置：離開前的工作各自存成紀錄，計時從回來的那一刻接著跑。
 * 工作紀錄（notes）跟著第一段走，不會重複寫進每一段。
 * @returns {Promise<{ entries: Array, timer: object|null }>}
 */
export const discardIdle = (now = new Date()) => locked(async () => {
  const t = await getTimer();
  if (!t) return { entries: [], timer: null };
  const { worked, resumeAt } = splitByIdle(t, now);
  const { roundToMin } = await getSettings();
  const entries = [];
  for (const [i, segment] of worked.entries()) {
    // 跟停止時一樣進位，但不能蓋到下一段
    const next = new Date(worked[i + 1]?.startedAt || resumeAt).getTime();
    const end = Math.min(next, roundUp(new Date(segment.startedAt).getTime(), new Date(segment.endedAt).getTime(), roundToMin));
    entries.push(await putEntry({
      id: uid(),
      projectId: t.projectId, taskId: t.taskId, description: t.description,
      notes: i === 0 ? (t.notes || '') : '',
      tagIds: t.tagIds,
      startedAt: segment.startedAt,
      endedAt: new Date(end).toISOString(),
    }));
  }
  const { idleSince, ...rest } = t;
  const timer = {
    ...rest,
    entryId: uid(), clientEntryId: uid(),
    startedAt: resumeAt,
    notes: worked.length ? '' : (t.notes || ''),
    idlePeriods: [],
  };
  await write(K.timer, timer);
  return { entries, timer };
});

/**
 * 停止計時並落地成一筆 entry。
 * @param {string|null} endedAt ISO 字串；不給就用現在
 * @param {number} discardSeconds 要從尾端扣掉的秒數（閒置扣除用）
 * @param {{ completeTask?: boolean }} options 停止時是否完成掛上的 Todo
 */
export const stopTimer = (endedAt = null, discardSeconds = 0, options = {}) =>
  locked(() => finishTimer(endedAt, discardSeconds, options));

/** 把長度進位到 minutes 的倍數，回傳結束時間（毫秒）。0 代表不進位 */
function roundUp(start, end, minutes) {
  const unit = minutes * 60e3;
  return unit > 0 ? start + Math.ceil((end - start) / unit) * unit : end;
}

async function finishTimer(endedAt = null, discardSeconds = 0, { completeTask = false } = {}) {
  const t = await getTimer();
  if (!t) return null;
  let end = new Date(endedAt || nowISO()).getTime() - discardSeconds * 1000;
  const start = new Date(t.startedAt).getTime();
  if (end <= start) end = start + 1000; // 至少 1 秒，避免 0 長度紀錄

  const settings = await getSettings();
  const endISO = new Date(roundUp(start, end, settings.roundToMin)).toISOString();

  const entry = await putEntry({
    id: t.entryId,
    clientEntryId: t.clientEntryId,
    projectId: t.projectId,
    taskId: t.taskId,
    description: t.description,
    notes: t.notes || '',   // 計時中隨手寫的內容跟著落地
    tagIds: t.tagIds,
    startedAt: t.startedAt,
    endedAt: endISO,
  });
  if (completeTask && t.taskId) {
    const tasks = await read(K.tasks, []);
    const task = tasks.find((item) => item.id === t.taskId);
    if (task && task.status !== 'done') await putTask({ ...task, status: 'done' });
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

/** 依專案彙總 → [{projectId, name, color, seconds}]，時數由多到少 */
export function groupByProject(entries, projects) {
  const map = new Map();
  for (const e of entries) {
    const key = e.projectId || '__none__';
    if (!map.has(key)) map.set(key, { projectId: e.projectId, seconds: 0 });
    const g = map.get(key);
    g.seconds += durationSec(e);
  }
  return [...map.values()]
    .map((g) => {
      const p = projects.find((x) => x.id === g.projectId);
      return { ...g, name: p ? p.name : '（未分類）', color: p ? p.color : '#9a9898' };
    })
    .sort((a, b) => b.seconds - a.seconds);
}

/* ---------------- 匯出 / 匯入 ---------------- */

export async function exportAll() {
  const [projects, tags, tasks, entries, schedules, settings] = await Promise.all([
    read(K.projects, []), read(K.tags, []), read(K.tasks, []),
    read(K.entries, []), read(K.schedules, []), getSettings(),
  ]);
  return { version: 1, exportedAt: nowISO(), projects, tags, tasks, entries, schedules, settings };
}

/** 備份檔可能被手動改過，先檢查形狀與會直接進 HTML 的欄位，再碰現有資料 */
function parseBackup(data) {
  if (!data || data.version !== 1) throw new Error('備份檔格式不符');
  const out = {};
  for (const key of ['projects', 'tags', 'tasks', 'entries', 'schedules']) {
    const rows = data[key] ?? [];
    if (!Array.isArray(rows)) throw new Error(`備份檔的 ${key} 不是清單`);
    for (const row of rows) {
      if (!row || typeof row !== 'object' || typeof row.id !== 'string' || !/^[\w-]+$/.test(row.id)) {
        throw new Error(`備份檔的 ${key} 有無法辨識的項目`);
      }
    }
    out[key] = rows;
  }
  const color = (row, fallback) => ({
    ...row, color: /^#[0-9a-f]{6}$/i.test(row.color || '') ? row.color : fallback,
  });
  out.projects = out.projects.map((p) => ({
    ...color(p, '#201d1d'), name: String(p.name ?? ''), notes: Array.isArray(p.notes) ? p.notes : [],
  }));
  out.tags = out.tags.map((t) => ({ ...color(t, '#646262'), name: String(t.name ?? '') }));
  out.tasks = out.tasks.map((t) => ({ ...t, title: String(t.title ?? '') }));
  out.schedules = out.schedules.map((s) => ({
    ...s, title: String(s.title ?? ''), weekdays: Array.isArray(s.weekdays) ? s.weekdays : [],
  }));
  for (const e of out.entries) {
    if (Number.isNaN(Date.parse(e.startedAt)) || (e.endedAt && Number.isNaN(Date.parse(e.endedAt)))) {
      throw new Error('備份檔有時間格式錯誤的紀錄');
    }
  }
  return { ...out, settings: { ...DEFAULT_SETTINGS, ...(data.settings || {}) } };
}

/** 匯入備份。會覆蓋現有資料，但不中斷正在跑的計時 */
export const importAll = (data) => locked(async () => {
  const next = parseBackup(data);
  await chrome.storage.local.set(next);
  await dropDanglingRefs(next);
});

/** 清空目前 local 資料後，建立一組適合展示與截圖的五日資料。 */
export const seedDemoData = (now = new Date()) => locked(async () => {
  const data = buildDemoData({ now });
  await chrome.storage.local.remove([K.timer, 'draft']);
  await chrome.storage.local.set(parseBackup(data));
  return data;
});
