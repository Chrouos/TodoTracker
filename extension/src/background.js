/**
 * background.js — MV3 service worker。
 *
 * 重點：SW 閒置約 30 秒就會被殺掉，所以「不」在這裡跑 setInterval 累加秒數。
 * 計時狀態只有一個 startedAt 時間戳存在 chrome.storage.local，
 * 經過時間一律現算。這裡只負責三件事：badge、alarm、閒置偵測。
 */

import * as db from './lib/db.js';
import { getTimer, patchTimer, getSettings } from './lib/db.js';
import { fmtBadge } from './lib/time.js';
import { markIdle, markActive, fillGap } from './lib/idle.js';

const ALARM_TICK = 'tt-tick';
const ALARM_SCHED = 'tt-sched';   // 每分鐘檢查排程與提醒

async function refreshBadge() {
  const t = await getTimer();
  if (!t) {
    await chrome.action.setBadgeText({ text: '' });
    await chrome.action.setTitle({ title: 'TodoTracker — 未計時' });
    return;
  }
  const sec = (Date.now() - new Date(t.startedAt).getTime()) / 1000;
  await chrome.action.setBadgeText({ text: fmtBadge(sec) });
  await chrome.action.setBadgeBackgroundColor({ color: '#201d1d' });
  await chrome.action.setTitle({ title: `TodoTracker — 計時中 ${fmtBadge(sec)}` });
}

async function ensureAlarm() {
  const t = await getTimer();
  const existing = await chrome.alarms.get(ALARM_TICK);
  if (t && !existing) {
    // 1 分鐘是 MV3 alarm 的最小週期
    chrome.alarms.create(ALARM_TICK, { periodInMinutes: 1 });
  } else if (!t && existing) {
    chrome.alarms.clear(ALARM_TICK);
  }
}

async function sync() {
  await ensureAlarm();
  await refreshBadge();
}

/** 排程檢查用的常駐 alarm，跟計時無關，所以永遠開著 */
async function ensureSchedAlarm() {
  if (!(await chrome.alarms.get(ALARM_SCHED))) {
    chrome.alarms.create(ALARM_SCHED, { periodInMinutes: 1 });
  }
}

const idleSecondsOf = (settings) => Math.max(15, (settings?.idleThresholdMin || 15) * 60);

/**
 * 每次 service worker 醒來都確認一次。
 * 停用再啟用擴充時 onInstalled 與 onStartup 都不會觸發，只靠那兩個事件會漏掉。
 */
async function init() {
  chrome.idle.setDetectionInterval(idleSecondsOf(await getSettings()));
  await beat();
  await closeStaleIdle();
  await ensureSchedAlarm();
  await sync();
}

/**
 * 計時中每分鐘記一次「還醒著」。下次醒來發現中間空了很久，代表 Chrome 被關掉或電腦睡著了，
 * 這段沒有閒置事件，要自己補上，否則忘記停止就關機的話，整晚都會算成工作。
 */
let beating = Promise.resolve();
const beat = () => (beating = beating.then(recordGap).catch((e) => console.error('[TodoTracker] 閒置檢查失敗', e)));
async function recordGap() {
  const now = Date.now();
  const { lastSeen } = await chrome.storage.local.get('lastSeen');
  // alarm 可能晚幾分鐘才到，太短的空檔不算離開
  const min = Math.max(5 * 60, idleSecondsOf(await getSettings())) * 1000;
  if (lastSeen && now - lastSeen > min) await patchTimer((t) => fillGap(t, lastSeen, now, min));
  if (await getTimer()) await chrome.storage.local.set({ lastSeen: now });
}

/**
 * 離開期間 Chrome 被關掉或更新的話，重開後不會收到「回來了」的事件，
 * 那段閒置會一直開著，把之後的工作也算進去。醒來時人在就把它關掉。
 */
async function closeStaleIdle() {
  const state = await chrome.idle.queryState(idleSecondsOf(await getSettings()));
  if (state === 'active') await markBack();
}
const markBack = () => patchTimer((t) => (t.idlePeriods?.some((p) => !p.until) || t.idleSince
  ? { idlePeriods: markActive(t, Date.now()), idleSince: null } : null));

init().catch((e) => console.error('[TodoTracker] 初始化失敗', e));

// 開機時補跑一次，避免錯過今天的排程
chrome.runtime.onStartup.addListener(() => tickSchedules());
chrome.runtime.onInstalled.addListener(() => tickSchedules());

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === ALARM_TICK) { beat(); refreshBadge(); }
  if (a.name === ALARM_SCHED) tickSchedules();
});

/**
 * 每分鐘做兩件事：
 * 1. 到點的排程自動開一張 Todo
 * 2. 快到截止時間的 Todo 發通知
 */
async function tickSchedules() {
  try {
    const created = await db.runDueSchedules();
    for (const t of created) {
      notify(`ts-new-${t.id}`, '新的待辦',
        t.dueTime ? `${t.title}（今天 ${t.dueTime} 截止）` : t.title);
    }

    const due = await db.pendingReminders();
    for (const t of due) {
      notify(`ts-due-${t.id}`, '待辦快到期了', `${t.title} · ${t.dueTime}`);
      await db.markReminded(t.id);
    }
  } catch (e) {
    console.error('[TodoTracker] 排程檢查失敗', e);
  }
}

function notify(id, title, message) {
  chrome.notifications.create(id, {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icons/icon128.png'),
    title,
    message,
    priority: 1,
  });
}

// 點通知就打開管理頁的 Todo
chrome.notifications.onClicked.addListener(async (id) => {
  chrome.notifications.clear(id);
  await chrome.storage.local.set({ openTab: 'todos' });
  chrome.runtime.openOptionsPage();
});

// popup / options 改了 timer 就重新同步 badge 與 alarm
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && 'timer' in changes) sync();
  if (area === 'local' && 'settings' in changes) {
    chrome.idle.setDetectionInterval(idleSecondsOf(changes.settings.newValue));
  }
});

/**
 * 閒置偵測：記下離開與回來的時間，不自動停止計時 —— 由使用者決定要不要扣掉。
 * Chrome 是閒置滿門檻才通知，所以真正離開的時間要往回推；鎖螢幕則是當下就通知。
 */
chrome.idle.onStateChanged.addListener(async (state) => {
  const now = Date.now();
  await beat(); // 電腦剛醒來時，這個事件可能比每分鐘的檢查早到；先補上睡著的那段
  if (state === 'active') {
    await markBack();
    return;
  }
  const away = state === 'idle' ? idleSecondsOf(await getSettings()) * 1000 : 0;
  await patchTimer((t) => ({ idlePeriods: markIdle(t, now - away), idleSince: null }));
});

/* ============================================================
 * 網頁橋接：Next.js 端用 chrome.runtime.sendMessage(EXT_ID, msg) 呼叫。
 * 來源已由 manifest 的 externally_connectable 限制在 localhost（上架包會拿掉這個欄位），
 * 這裡再檢查一次 origin，多一層保險。
 * ============================================================ */

const ALLOWED_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

const RPC = {
  ping: async () => ({ ok: true, version: chrome.runtime.getManifest().version }),

  getAll: async () => {
    const [projects, tags, tasks, entries, schedules, settings, timer] = await Promise.all([
      db.listProjects({ includeArchived: true }),
      db.listTags(),
      db.listTasks(),
      db.listEntries(),
      db.listSchedules(),
      db.getSettings(),
      db.getTimer(),
    ]);
    return { projects, tags, tasks, entries, schedules, settings, timer };
  },

  upsertProject: (p) => db.upsertProject(p),
  deleteProject: ({ id }) => db.deleteProject(id),
  addProjectNote: ({ projectId, text }) => db.addProjectNote(projectId, text),
  updateProjectNote: ({ projectId, noteId, text }) => db.updateProjectNote(projectId, noteId, text),
  deleteProjectNote: ({ projectId, noteId }) => db.deleteProjectNote(projectId, noteId),
  upsertTag: (t) => db.upsertTag(t),
  deleteTag: ({ id }) => db.deleteTag(id),
  upsertTask: (t) => db.upsertTask(t),
  deleteTask: ({ id }) => db.deleteTask(id),
  upsertSchedule: (s) => db.upsertSchedule(s),
  deleteSchedule: ({ id }) => db.deleteSchedule(id),
  runSchedulesNow: () => db.runDueSchedules(),
  upsertEntry: (e) => db.upsertEntry(e),
  deleteEntry: ({ id }) => db.deleteEntry(id),

  startTimer: (p) => db.startTimer(p || {}),
  patchTimer: (p) => db.patchTimer(p),
  discardIdle: () => db.discardIdle(),
  stopTimer: (p) => db.stopTimer(p?.endedAt ?? null, p?.discardSeconds ?? 0),

  saveSettings: (s) => db.saveSettings(s),
  exportAll: () => db.exportAll(),
  importAll: (d) => db.importAll(d),
};

// popup 與管理頁請背景代存工作紀錄：它們隨時會被關掉，自己存會來不及
const stashed = new Map(); // entryId → 等著寫入的 timeout
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== 'saveNotes' && msg?.type !== 'stashNotes') return false;
  clearTimeout(stashed.get(msg.entryId));
  stashed.delete(msg.entryId);
  if (msg.type === 'stashNotes') {
    stashed.set(msg.entryId, setTimeout(() => {
      stashed.delete(msg.entryId);
      db.saveNotes(msg.entryId, String(msg.notes ?? ''));
    }, 700)); // 比頁面自己的 500ms 晚，頁面還開著就輪不到這裡
    return false;
  }
  db.saveNotes(msg.entryId, String(msg.notes ?? ''))
    .then(() => sendResponse({ ok: true }))
    .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
  return true;
});

chrome.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
  if (!sender.origin || !ALLOWED_ORIGIN.test(sender.origin)) {
    sendResponse({ ok: false, error: 'origin_not_allowed' });
    return false;
  }
  const fn = RPC[msg?.type];
  if (!fn) {
    sendResponse({ ok: false, error: `unknown_type:${msg?.type}` });
    return false;
  }
  Promise.resolve(fn(msg.payload))
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
  return true; // 非同步回覆
});
