/**
 * background.js — MV3 service worker。
 *
 * 重點：SW 閒置約 30 秒就會被殺掉，所以「不」在這裡跑 setInterval 累加秒數。
 * 計時狀態只有一個 startedAt 時間戳存在 chrome.storage.local，
 * 經過時間一律現算。這裡只負責三件事：badge、alarm、閒置偵測。
 */

import * as db from './lib/db.js';
import { getTimer, patchTimer, getSettings } from './lib/db.js';
import { fillGap, idleSeconds, markActive, markIdle } from './lib/idle.js';
import { STASH_DELAY } from './lib/stash.js';
import { registerDriveBackup } from './lib/drive-backup-worker.js';
import { fmtBadge, idleDetectionSeconds, idleStartedAt } from './lib/time.js';
import { notificationTarget, OPTIONS_NAV_KEY } from './lib/report-navigation.js';
import { SNOOZE_MINUTES, buildDigest, localDateKey, shouldSendDigest, shouldWarnLongTimer } from './lib/reminders.js';
import { formatDuration, getBrowserLocale, resolveLocale, translate } from './lib/i18n.js';

registerDriveBackup();

// 閒置偵測秒數不會跨瀏覽器重開保留；service worker 每次啟動都重設成使用者的設定
getSettings()
  .then((s) => chrome.idle.setDetectionInterval(idleDetectionSeconds(s.idleThresholdMin)))
  .catch((e) => console.error('[TodoTracker] 無法設定閒置偵測', e));

const ALARM_TICK = 'tt-tick';
const ALARM_SCHED = 'tt-sched';   // 每分鐘檢查排程與提醒

async function currentLocale() {
  const settings = await getSettings();
  return resolveLocale(settings.language, getBrowserLocale());
}

async function refreshBadge() {
  const t = await getTimer();
  const locale = await currentLocale();
  if (!t) {
    await chrome.action.setBadgeText({ text: '' });
    await chrome.action.setTitle({ title: translate(locale, 'action.idle') });
    return;
  }
  const sec = (Date.now() - new Date(t.startedAt).getTime()) / 1000;
  await chrome.action.setBadgeText({ text: fmtBadge(sec) });
  await chrome.action.setBadgeBackgroundColor({ color: '#201d1d' });
  await chrome.action.setTitle({
    title: translate(locale, 'action.running', { duration: fmtBadge(sec) }),
  });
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

chrome.runtime.onInstalled.addListener(async () => {
  await db.migrateEntryStorage(); // 舊版單一 entries key 搬到按月存
  await ensureSchedAlarm();
  await sync();
});

chrome.runtime.onStartup.addListener(async () => {
  await ensureSchedAlarm();
  await sync();
  await tickSchedules();   // 開機時補跑一次，避免錯過今天的排程
});

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === ALARM_TICK) { beat(); refreshBadge(); checkLongTimer(); }
  if (a.name === ALARM_SCHED) tickSchedules();
});

/**
 * 每分鐘做三件事：
 * 1. 到點的排程自動開一張 Todo
 * 2. 快到截止時間（或延後時間到了）的 Todo 發通知
 * 3. 到了每日摘要時間，列出已逾期與今天到期的 Todo
 */
async function tickSchedules() {
  try {
    const locale = await currentLocale();
    const created = await db.runDueSchedules();
    for (const t of created) {
      // 建立通知只給「開始計時」；延後是給截止提醒用的，放在這裡會提早用掉截止提醒
      notify(`ts-new-${t.id}`, translate(locale, 'todo.todo'), translate(locale, 'notification.todoCreated', {
        title: t.title,
        time: t.dueTime ? ` (${t.dueTime})` : '',
      }), [translate(locale, 'timer.start')]);
    }

    const due = await db.pendingReminders();
    for (const t of due) {
      const message = t.dueTime
        ? translate(locale, 'notification.todoDue', { title: t.title, time: t.dueTime })
        : translate(locale, 'notification.todoReminder', { title: t.title });
      notify(`ts-due-${t.id}`, translate(locale, 'notification.todoDueTitle'), message, todoButtons(locale));
      await db.markReminded(t.id, { dueDate: t.dueDate, dueTime: t.dueTime });
    }

    await sendDailyDigest(locale);
  } catch (e) {
    console.error('[TodoTracker] 排程檢查失敗', e);
  }
}

function notify(id, title, message, buttons = []) {
  chrome.notifications.create(id, {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icons/icon128.png'),
    title,
    message,
    priority: 1,
    ...(buttons.length ? { buttons: buttons.map((text) => ({ title: text })) } : {}),
  });
}

/** Todo 通知上的按鈕：順序要跟 onButtonClicked 的處理一致 */
const todoButtons = (locale) => [
  translate(locale, 'timer.start'),
  translate(locale, 'notification.snooze', { minutes: SNOOZE_MINUTES }),
];

async function sendDailyDigest(locale, now = new Date()) {
  const settings = await getSettings();
  const state = await db.getNotificationState();
  if (!shouldSendDigest(settings.dailyDigestTime, state.lastDigestDate, now)) return;
  // 先記下今天發過，避免同一分鐘重複觸發時發兩次
  await db.markDigestSent(now);
  const digest = buildDigest(await db.listTasks({ includeDone: true }), now);
  if (!digest.overdue.length && !digest.today.length) return;
  const counts = [
    digest.overdue.length ? translate(locale, 'notification.digestOverdue', { count: digest.overdue.length }) : '',
    digest.today.length ? translate(locale, 'notification.digestToday', { count: digest.today.length }) : '',
  ].filter(Boolean).join(' · ');
  const items = [...digest.overdue, ...digest.today];
  const lines = items.slice(0, 3).map((task) => `• ${task.title}`);
  if (items.length > 3) lines.push(translate(locale, 'notification.digestMore', { count: items.length - 3 }));
  notify(`ts-digest-${localDateKey(now)}`, translate(locale, 'notification.digestTitle'), [counts, ...lines].join('\n'));
}

/** 計時太久就問一次是不是忘了停；每筆計時只問一次 */
async function checkLongTimer(now = new Date()) {
  try {
    const timer = await getTimer();
    const settings = await getSettings();
    if (!shouldWarnLongTimer(timer, settings.longTimerHours, now)) return;
    await patchTimer({ longNotifiedAt: now.toISOString() }, { expectedEntryId: timer.entryId });
    const locale = await currentLocale();
    const hours = Math.floor((now.getTime() - new Date(timer.startedAt).getTime()) / 3600e3);
    notify(`ts-long-${timer.entryId}`,
      translate(locale, 'notification.longTimerTitle', { hours, count: hours }),
      translate(locale, 'notification.longTimerBody', { description: timer.description || translate(locale, 'common.unnamedWork') }),
      [translate(locale, 'timer.stop'), translate(locale, 'notification.keepRunning')]);
  } catch (e) {
    console.error('[TodoTracker] 長時間計時檢查失敗', e);
  }
}

/** 全域快捷鍵：不開 popup 就能開始或停止，開始時沿用 popup 暫存的選擇 */
chrome.commands.onCommand.addListener(async (command, tab) => {
  // sidePanel.open 必須在使用者操作的當下呼叫，前面不能有 await
  if (command === 'open-side-panel') {
    if (tab?.windowId) chrome.sidePanel.open({ windowId: tab.windowId }).catch((e) => console.error('[TodoTracker] 無法開啟側邊欄', e));
    return;
  }
  if (command !== 'toggle-timer') return;
  const locale = await currentLocale();
  const unnamed = translate(locale, 'common.unnamedWork');
  if (await getTimer()) {
    const entry = await db.stopTimer();
    // 其他頁面可能剛好先停掉了計時
    if (!entry) return;
    notify(`ts-timer-${entry.id}`, translate(locale, 'notification.timerStopped'),
      `${entry.description || unnamed} · ${formatDuration(db.durationSec(entry), locale)}`);
    return;
  }
  const { draft } = await chrome.storage.local.get('draft');
  const timer = await db.startTimer({
    projectId: draft?.projectId || null, taskId: draft?.taskId || null,
    description: draft?.description || '', tagIds: draft?.tagIds || [],
  });
  notify(`ts-timer-${timer.entryId}`, translate(locale, 'notification.timerStarted'), timer.description || unnamed);
});

// 點通知就打開管理頁的 Todo
chrome.notifications.onClicked.addListener(async (id) => {
  chrome.notifications.clear(id);
  // 先寫下要去哪，已開著的管理頁會收到變更直接跳轉，新開的會在載入後讀取
  const target = notificationTarget(id);
  if (target) await chrome.storage.local.set({ [OPTIONS_NAV_KEY]: { ...target, at: Date.now() } });
  chrome.runtime.openOptionsPage();
});

// 通知上的按鈕：Todo 通知是「開始計時／延後」，計時過長是「停止／繼續」
chrome.notifications.onButtonClicked.addListener(async (id, index) => {
  chrome.notifications.clear(id);
  const match = /^ts-(new|due|long)-(.+)$/.exec(id);
  if (!match) return;
  const [, kind, targetId] = match;
  if (kind === 'long') {
    const timer = await getTimer();
    if (index === 0 && timer?.entryId === targetId) await db.stopTimer();
    return;
  }
  if (index === 1) {
    if (kind === 'due') await db.snoozeReminder(targetId, SNOOZE_MINUTES);
    return;
  }
  const task = (await db.listTasks({ includeDone: true })).find((item) => item.id === targetId);
  // 已經在計時這張 Todo 就不要重開，否則一段工作會被切成兩筆紀錄
  if (task && (await getTimer())?.taskId !== task.id) {
    await db.startTimer({ projectId: task.projectId, taskId: task.id, description: task.title });
  }
});

// 開始、停止或改了開始時間才要重新同步 badge 與 alarm；打字存描述、筆記不用
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && 'timer' in changes && changes.timer.oldValue?.startedAt !== changes.timer.newValue?.startedAt) sync();
  if (area === 'local' && 'settings' in changes) {
    const s = changes.settings.newValue;
    if (s?.idleThresholdMin) {
      chrome.idle.setDetectionInterval(idleDetectionSeconds(s.idleThresholdMin));
    }
  }
});

/**
 * 計時中每分鐘記一次「還醒著」。下次醒來發現中間空了很久，代表電腦睡著了或 Chrome 被關掉，
 * 這段收不到閒置事件，要自己補上，否則忘記停止就關機的話，整晚都會算成工作。
 */
let beating = Promise.resolve(false);
const beat = () => (beating = beating.then(recordGap).catch((e) => {
  console.error('[TodoTracker] 閒置檢查失敗', e);
  return false;
}));
async function recordGap() {
  const now = Date.now();
  const { lastSeen } = await chrome.storage.local.get('lastSeen');
  // alarm 可能晚幾分鐘才到，太短的空檔不算離開
  const min = Math.max(5 * 60, idleDetectionSeconds((await getSettings()).idleThresholdMin)) * 1000;
  const filled = lastSeen && now - lastSeen > min
    ? await db.updateIdle((t) => fillGap(t, lastSeen, now, min)) : null;
  if (await getTimer()) await chrome.storage.local.set({ lastSeen: now });
  if (filled) await askIdle(filled);
  return Boolean(filled);
}

async function askIdle(timer) {
  const sec = idleSeconds(timer);
  if (sec < 60) return;
  const locale = await currentLocale();
  notify(`ts-idle-${timer.entryId}`, translate(locale, 'timer.idle'), translate(locale, 'timer.idlePrompt', {
    minutes: Math.round(sec / 60),
  }));
}

/** 離開期間 Chrome 重開或擴充更新的話，不會收到「回來了」的事件，醒來時人在就收掉那段 */
async function onWake() {
  await beat();
  if (!(await getTimer())?.idleSince) return;
  const settings = await getSettings();
  if (await chrome.idle.queryState(idleDetectionSeconds(settings.idleThresholdMin)) !== 'active') return;
  const back = await db.updateIdle((t) => markActive(t));
  if (back) await askIdle(back);
}
onWake().catch((e) => console.error('[TodoTracker] 閒置檢查失敗', e));

/**
 * 閒置偵測：使用者離開時記下時間點，回來時把這段收起來。
 * 不自動停止計時 —— 交給 popup 與管理頁詢問使用者要不要扣掉。
 */
chrome.idle.onStateChanged.addListener(async (state) => {
  // 電腦剛醒來時，這個事件可能比每分鐘的檢查早到；先補上睡著的那段
  await beat();
  if (state === 'active') {
    const back = await db.updateIdle((t) => markActive(t));
    if (back) await askIdle(back);
    return;
  }
  // 回報 idle 時已經沒操作滿設定的分鐘數，從那時候開始算
  const seconds = idleDetectionSeconds((await getSettings()).idleThresholdMin);
  await db.updateIdle((t) => markIdle(t, idleStartedAt(state, new Date(), seconds, t.startedAt)));
});

/* popup 與管理頁交來保管的文字，見 lib/stash.js */
const stashed = new Map();
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type !== 'stash') return false;
  clearTimeout(stashed.get(msg.slot));
  if (typeof msg.value !== 'string') return false;
  stashed.set(msg.slot, setTimeout(() => saveStash(msg).catch((e) => console.error('[TodoTracker] 草稿沒有存到', e)), STASH_DELAY));
  return false;
});
async function saveStash({ slot, entryId, value }) {
  if (slot === 'notes') {
    if (entryId) await db.saveTimerNotes({ entryId, notes: value });
  } else if (entryId) {
    await patchTimer({ description: value }, { expectedEntryId: entryId });
  } else {
    const { draft } = await chrome.storage.local.get('draft');
    await chrome.storage.local.set({ draft: { projectId: null, taskId: null, tagIds: [], ...draft, description: value } });
  }
}

/* ============================================================
 * 網頁橋接：Next.js 端用 chrome.runtime.sendMessage(EXT_ID, msg) 呼叫。
 * 來源已由 manifest 的 externally_connectable 限制在 localhost，
 * 這裡再檢查一次 origin，多一層保險。
 * ============================================================ */

// 橋接能讀寫全部資料，所以只信任 web app 固定的 3000 埠，不開放本機其他服務
const ALLOWED_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1):3000$/;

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
    const calendarPlans = await db.listCalendarPlans();
    return { projects, tags, tasks, entries, schedules, settings, timer, calendarPlans };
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
  upsertCalendarPlan: (p) => db.upsertCalendarPlan(p),
  deleteCalendarPlan: ({ id }) => db.deleteCalendarPlan(id),
  runSchedulesNow: () => db.runDueSchedules(),
  upsertEntry: (e) => db.upsertEntry(e),
  deleteEntry: ({ id }) => db.deleteEntry(id),
  restoreEntry: ({ id }) => db.restoreEntry(id),

  startTimer: (p) => db.startTimer(p || {}),
  patchTimer: ({ expectedEntryId, noteOwnerEntryId, ...patch }) => noteOwnerEntryId !== undefined
    ? db.saveTimerNotes({ entryId: noteOwnerEntryId, notes: patch.notes })
    : db.patchTimer(patch, { expectedEntryId }),
  setTimerStart: ({ startedAt }) => db.setTimerStart(startedAt),
  stopTimer: (p) => db.stopTimer(p?.endedAt ?? null, p?.discardSeconds ?? 0),

  saveSettings: (s) => db.saveSettings(s),
  exportAll: () => db.exportAll(),
  importAll: (d) => db.importAll(d),
};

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
