import * as db from '../lib/db.js';
import { applyTheme } from '../lib/theme.js';
import { initCollapse } from '../lib/collapse.js';
import { flattenTree, indentLabel } from '../lib/tree.js';
import { autoGrow } from '../lib/autogrow.js';
import { idleSeconds } from '../lib/idle.js';
import { stash } from '../lib/stash.js';
import { projectIdForTask } from '../lib/entry-relations.js';
import { createToast } from '../lib/toast.js';
import { bindTabKeys, syncTabs } from '../lib/tabs.js';

// popup 空間有限，上限拉到 260px，超過才捲
const growLive = autoGrow(document.getElementById('liveText'), { min: 88, max: 260 });
const growLog = autoGrow(document.getElementById('logText'), { min: 72, max: 220 });
import { durationInRange, entryOverlapsRange, fmtHMS, fmtDate, fromLocalInput, runningSecondsSince, startOfDay, startOfWeek, toLocalInput } from '../lib/time.js';
import { attentionTodos, dueCounts, dueLabel, dueSoonKey, estimateProgress, flattenTodoTree, isDueIn, isDueSoon, taskMetrics } from '../lib/tasks.js';
import { buildSummary, copyToClipboard } from '../lib/summary.js';
import { dailyGoalProgress } from '../lib/report-metrics.js';
import { filterTasks, normalizePriority, normalizeStatus, priorityLabel } from '../lib/todo-filter.js';
import {
  applyTranslations,
  formatDisplayTime,
  formatDuration,
  getBrowserLocale,
  resolveLocale,
  translate,
} from '../lib/i18n.js';

const $ = (id) => document.getElementById(id);
const showToast = createToast($('appToast'));
const isSidePanel = new URLSearchParams(location.search).get('view') === 'panel';
document.documentElement.classList.toggle('is-panel', isSidePanel);

let state = {
  projects: [], tags: [], tasks: [], timer: null, settings: db.DEFAULT_SETTINGS,
  entries: [], draft: { projectId: null, taskId: null, description: '', tagIds: [] },
};
let ticker = null;
let tickMinute = null;
let liveWrite = Promise.resolve();
let liveNotesEntryId = null;
/** 畫面上有還沒存的字：這時不能用儲存的內容蓋掉；反過來沒有的話，就不該拿畫面的舊字去覆寫 */
let liveDirty = false;
let currentLocale = 'zh-TW';
/** 剛停止、還沒補工作紀錄的那筆 entry id */
let pendingLogId = null;
/** 補寫到一半的內容；popup 隨時可能被關掉，所以每次輸入都先存起來 */
let logDraftText = null;
let todoAdvancedOpen = false;
/** 到期摘要點選的範圍（today／overdue／week）；不記住，隔天打開才不會停在舊的篩選 */
let todoDueScope = '';
/** 關掉 popup 也留著的分頁與清單篩選 */
let popupUi = { tab: 'track', project: '', priority: '', status: 'active' };
let popupUiRestored = false;
const savePopupUi = (patch) => {
  popupUi = { ...popupUi, ...patch };
  chrome.storage.local.set({ popupUi });
};

/* ---------------- draft（計時前暫存的選擇，關掉 popup 也留著） ---------------- */
const getDraft = async () =>
  (await chrome.storage.local.get('draft')).draft || { projectId: null, taskId: null, description: '', tagIds: [] };
const setDraft = (d) => chrome.storage.local.set({ draft: d });

/* ---------------- 載入 ---------------- */
/** 收到幾次和畫面有關的資料變更；用來判斷手上的資料是不是已經包含某次變更 */
let storageChanges = 0;
let entryChanges = 0;
// 計時中 Todo 的累積時數要讀全部紀錄；Todo 沒換、紀錄也沒變就沿用上次的結果
let workedCache = { key: null, seconds: 0 };
async function workedOn(task) {
  const key = `${task.id}:${entryChanges}`;
  if (workedCache.key !== key) workedCache = { key, seconds: taskMetrics(task, await db.listEntries()).worked };
  return workedCache.seconds;
}

async function fetchState() {
  const [projects, tags, tasks, timer, settings, entries, draft, calendarPlans] = await Promise.all([
    db.listProjects(), db.listTags(), db.listTasks({ includeDone: true }),
    db.getTimer(), db.getSettings(),
    // 從週日再往前一天抓：weekStartsOn=0 時本週不會被切掉，跨午夜進到本週的紀錄也抓得到
    db.listEntries({ from: new Date(startOfWeek(new Date(), 0).getTime() - 86400e3).toISOString() }),
    getDraft(),
    db.listCalendarPlans(),
  ]);
  // 預估要比對這張 Todo 全部的累積時數，不能只看本週載入的紀錄
  const timerTask = timer?.taskId && tasks.find((task) => task.id === timer.taskId);
  const timerTaskWorked = timerTask && timerTask.estimateMinutes ? await workedOn(timerTask) : 0;
  return { projects, tags, tasks, timer, settings, entries, draft, calendarPlans, timerTaskWorked };
}

function applyLocale() {
  applyTheme(state.settings.theme);
  currentLocale = resolveLocale(state.settings.language, getBrowserLocale());
  document.documentElement.lang = currentLocale === 'zh-TW' ? 'zh-Hant' : currentLocale;
  applyTranslations(document, currentLocale);
}

async function load() {
  const seen = storageChanges;
  state = await fetchState();
  // 讀取前收到的變更都讀到了；讀取中沒有新的變更，排著的同步就是多的
  if (storageChanges === seen) clearTimeout(refreshTimeout);
  applyLocale();
  await restoreLogDraft();
  if (!popupUiRestored) {
    popupUiRestored = true;
    popupUi = { ...popupUi, ...(await chrome.storage.local.get('popupUi')).popupUi };
    switchTab(popupUi.tab);
  }
  render();
  $('initialLoading').hidden = true;
}

/* ---------------- 補寫紀錄的草稿 ---------------- */
async function restoreLogDraft() {
  const { logDraft } = await chrome.storage.local.get('logDraft');
  if (!logDraft) return;
  pendingLogId = logDraft.entryId;
  logDraftText = logDraft.text;
  // state.entries 只有本週；更早的紀錄無法顯示，直接把內容存回去
  if (!state.entries.some((e) => e.id === pendingLogId)) {
    await commitLogDraft();
    pendingLogId = null;
  }
}
function clearLogDraft() {
  logDraftText = null;
  return chrome.storage.local.remove('logDraft');
}
async function commitLogDraft() {
  if (logDraftText === null) return;
  const notes = logDraftText;
  await clearLogDraft();
  const entry = (await db.listEntries()).find((x) => x.id === pendingLogId);
  if (entry) await db.upsertEntry({ ...entry, notes });
}

/* ---------------- 目前正在編輯的那組欄位 ---------------- */
const current = () => (state.timer ? state.timer : state.draft);

async function patchCurrent(patch) {
  if (state.timer) {
    state.timer = await db.patchTimer(patch);
  } else {
    state.draft = { ...state.draft, ...patch };
    await setDraft(state.draft);
  }
  render();
}

/* ---------------- 渲染 ---------------- */
function render() {
  renderPanel();
  renderLog();
  renderIdle();
  renderFields();
  renderStats();
  renderRecent();
  renderTodo();
}

function renderPanel() {
  renderDetailsToggle();
  const sourcePlan = (state.calendarPlans || []).find((plan) => plan.id === state.timer?.planId);
  $('popupPlanSource').hidden = !sourcePlan;
  $('popupPlanTitle').textContent = sourcePlan?.title || '';
  const btn = $('toggle');
  const c = current();
  const p = state.projects.find((x) => x.id === c.projectId);

  if (state.timer) {
    btn.dataset.state = 'running';
    btn.textContent = `[x] ${translate(currentLocale, 'timer.stop')}`;
    $('ctx').textContent = [p ? p.name : translate(currentLocale, 'project.uncategorized'), c.description || translate(currentLocale, 'common.unnamedWork')].join(' · ');
    startTicking();
  } else {
    btn.dataset.state = 'idle';
    btn.textContent = `[>] ${translate(currentLocale, 'timer.start')}`;
    $('ctx').textContent = translate(currentLocale, 'common.none');
    stopTicking();
    $('clock').textContent = '00:00:00';
  }
  renderEstimate();
}

/** 計時中的 Todo 有預估時，顯示已用（含這次計時）和預估的比例 */
function renderEstimate() {
  const timer = state.timer;
  const task = timer?.taskId && state.tasks.find((x) => x.id === timer.taskId);
  const running = timer ? Math.max(0, (Date.now() - new Date(timer.startedAt).getTime()) / 1000) : 0;
  const progress = task ? estimateProgress(task.estimateMinutes, (state.timerTaskWorked || 0) + running) : null;
  $('estimateLine').hidden = !progress;
  if (!progress) return;
  $('estimateLine').classList.toggle('is-over', progress.over);
  $('estimateText').textContent = progress.over
    ? `${translate(currentLocale, 'todo.estimateProgress', { worked: fmtHM(progress.workedSeconds), estimate: fmtHM(progress.estimateSeconds) })} · ${translate(currentLocale, 'todo.estimateOver', { duration: fmtHM(progress.overSeconds) })}`
    : translate(currentLocale, 'todo.estimateProgress', { worked: fmtHM(progress.workedSeconds), estimate: fmtHM(progress.estimateSeconds) });
  $('estimateFill').style.width = `${Math.min(100, progress.percent)}%`;
}

function startTicking() {
  const tick = () => {
    if (!state.timer) return;
    const sec = (Date.now() - new Date(state.timer.startedAt).getTime()) / 1000;
    $('clock').textContent = fmtHMS(sec);
    // 今日、目標與預估含計時中的時間，每分鐘更新；比對分鐘數而不是剛好整分，計時器延遲也不會漏掉
    const minute = Math.floor(sec / 60);
    if (minute !== tickMinute) { tickMinute = minute; renderStats(); renderEstimate(); }
  };
  tick(); // 開始時間可能剛改過（例如扣掉閒置），不等下一秒
  if (!ticker) ticker = setInterval(tick, 1000);
}
function stopTicking() { clearInterval(ticker); ticker = null; tickMinute = null; }

function renderLog() {
  const box = $('logBox');
  const e = state.entries.find((x) => x.id === pendingLogId);
  if (!e) { box.hidden = true; return; }
  box.hidden = false;
  const p = state.projects.find((x) => x.id === e.projectId);
  $('logMeta').textContent =
    `${p ? p.name : translate(currentLocale, 'project.uncategorized')} · ${formatDisplayTime(e.startedAt, currentLocale)}–${formatDisplayTime(e.endedAt, currentLocale)} · ${fmtHM(db.durationSec(e))}`;
  if ($('logText') !== document.activeElement) {
    $('logText').value = logDraftText ?? (e.notes || '');
    growLog();
  }
  // 綁了還沒完成的 Todo：讓使用者在補寫時順手結案
  const task = e.taskId && state.tasks.find((x) => x.id === e.taskId);
  const canComplete = Boolean(task && task.status !== 'done');
  if ($('logCompleteRow').hidden === canComplete) $('logComplete').checked = false;
  $('logCompleteRow').hidden = !canComplete;
  $('logCompleteText').textContent = canComplete ? translate(currentLocale, 'popup.completeTodo', { title: task.title }) : '';
  $('logCompleteRow').title = $('logCompleteText').textContent;
}

/** 補寫框勾了「完成 Todo」就在離開補寫時一起結案 */
async function completeLoggedTask(entry) {
  if (!$('logComplete').checked || $('logCompleteRow').hidden || !entry?.taskId) return;
  $('logComplete').checked = false;
  const task = state.tasks.find((x) => x.id === entry.taskId);
  if (!task || task.status === 'done') return;
  await db.upsertTask({ ...task, status: 'done' });
  showToast(translate(currentLocale, 'toast.todoCompleted', { title: task.title }));
}

function renderIdle() {
  const bar = $('idleBar');
  const t = state.timer;
  const sec = idleSeconds(t);
  if (sec < 60) { bar.hidden = true; return; }
  bar.hidden = false;
  $('idleText').textContent = `${translate(currentLocale, 'timer.idle')} · ${fmtHM(sec)}`;
}

function renderFields() {
  const c = current();
  if ($('desc') !== document.activeElement) $('desc').value = c.description || '';

  // 即時工作紀錄只在計時中出現
  $('liveLog').hidden = !state.timer;
  $('timerStartField').hidden = !state.timer;
  if (state.timer && $('timerStart') !== document.activeElement) $('timerStart').value = toLocalInput(state.timer.startedAt);
  if (state.timer && (liveNotesEntryId !== state.timer.entryId || (!liveDirty && $('liveText').value !== (state.timer.notes || '')))) {
    $('liveText').value = state.timer.notes || '';
    liveNotesEntryId = state.timer.entryId;
    liveDirty = false;
    growLive();
  }

  // 專案下拉：樹狀縮排，已封存的整棵子樹不列
  const ps = $('project');
  ps.innerHTML = `<option value="">${translate(currentLocale, 'common.uncategorizedOption')}</option>` +
    flattenTree(state.projects, { includeArchived: false })
      .map((p) => `<option value="${p.id}">${esc(indentLabel(p.name, p.depth))}</option>`).join('');
  ps.value = c.projectId || '';

  // Todo 下拉：只列出該專案未完成的
  const ts = $('task');
  const avail = state.tasks.filter(
    (t) => t.status !== 'done' && (!c.projectId || t.projectId === c.projectId)
  );
  ts.innerHTML = `<option value="">${translate(currentLocale, 'common.noTodoOption')}</option>` +
    avail.map((t) => `<option value="${t.id}">${esc(t.title)}</option>`).join('');
  ts.value = c.taskId || '';

  // 標籤
  const tagIds = c.tagIds || [];
  replaceList($('tagRow'), state.tags.length
    ? state.tags.map((t) =>
        `<button class="tagchip ${tagIds.includes(t.id) ? 'on' : ''}" data-tag="${t.id}" aria-pressed="${tagIds.includes(t.id)}">${esc(t.name)}</button>`
      ).join('')
    : `<span class="cap">${translate(currentLocale, 'popup.emptyTags')}</span>`);
}

function renderStats() {
  const d0 = startOfDay().toISOString();
  const w0 = startOfWeek(new Date(), state.settings.weekStartsOn).toISOString();
  // 跨午夜的紀錄只算落在範圍內的那段，和報表的算法一致
  const sumSince = (from) => state.entries.reduce((s, e) => s + durationInRange(e, from), 0);

  const todaySeconds = sumSince(d0) + runningSecondsSince(state.timer, d0);
  $('stToday').textContent = fmtHM(todaySeconds);
  $('stWeek').textContent = fmtHM(sumSince(w0) + runningSecondsSince(state.timer, w0));
  $('stCount').textContent = String(state.entries.filter((e) => entryOverlapsRange(e, d0)).length);

  const goal = dailyGoalProgress(todaySeconds, state.settings.dailyGoalHours);
  $('goalBar').hidden = !goal;
  if (goal) {
    $('goalBar').classList.toggle('is-reached', goal.reached);
    $('goalLabel').textContent = translate(currentLocale, 'popup.goal', { goal: fmtHM(goal.goalSeconds) });
    $('goalPercent').textContent = `${goal.percent}%`;
    $('goalFill').style.width = `${goal.width}%`;
    $('goalTrack').setAttribute('aria-valuenow', String(Math.min(100, goal.percent)));
    $('goalTrack').setAttribute('aria-label', $('goalLabel').textContent);
  }
}

// 計時中面板已經顯示專案與描述，欄位預設收起；按「編輯細節」才展開
let runningDetailsOpen = false;
function renderDetailsToggle() {
  const running = Boolean(state.timer);
  if (!running) runningDetailsOpen = false;
  const summary = running && !runningDetailsOpen;
  const toggle = $('toggleDetails');
  $('timerFields').classList.toggle('is-summary', summary);
  toggle.hidden = !running;
  toggle.dataset.i18n = summary ? 'popup.editDetails' : 'popup.hideDetails';
  toggle.textContent = translate(currentLocale, toggle.dataset.i18n);
  toggle.setAttribute('aria-expanded', String(!summary));
}

function renderRecent() {
  const list = state.entries.slice(0, 6);
  replaceList($('recent'), list.length
    ? list.map((e) => {
        const p = state.projects.find((x) => x.id === e.projectId);
        return `<div class="item" data-entry="${e.id}">
          <span class="swatch" style="background:${p ? p.color : '#9a9898'}"></span>
          <div class="main">
            <div class="t1">${esc(e.description || translate(currentLocale, 'common.unnamedWork'))}</div>
            <div class="t2">${p ? esc(p.name) : translate(currentLocale, 'project.uncategorized')} · ${formatDisplayTime(e.startedAt, currentLocale)}–${formatDisplayTime(e.endedAt, currentLocale)}${e.notes ? ` · ${translate(currentLocale, 'popup.hasNotes')}` : ''}</div>
          </div>
          <span class="dur">${fmtHM(db.durationSec(e))}</span>
          <button class="btn-ghost btn-sm act" data-log="${e.id}" title="${e.notes ? translate(currentLocale, 'common.edit') : translate(currentLocale, 'popup.logEntry')}">${translate(currentLocale, 'popup.logButton')}</button>
          <button class="btn-ghost btn-sm act" data-resume="${e.id}" title="${translate(currentLocale, 'popup.resumeEntry')}">[&gt;]</button>
        </div>`;
      }).join('')
    : `<div class="empty">${translate(currentLocale, 'popup.noRecentEntries')}</div>`);
}

/** 到期摘要算的是全部 Todo，不受下面的篩選影響 */
function renderTodoDue(counts) {
  for (const button of $('todoDueFilter').querySelectorAll('[data-due]')) {
    const scope = button.dataset.due;
    const pressed = scope === todoDueScope;
    button.textContent = translate(currentLocale, `popup.due.${scope}`, { count: counts[scope] });
    button.setAttribute('aria-pressed', String(pressed));
    button.disabled = !counts[scope] && !pressed;
    button.classList.toggle('is-late', scope === 'overdue' && counts.overdue > 0);
  }
}

/** 計時分頁最上面的提醒：只看逾期與今天到期，都沒有就整列不出現；一小時內截止的排最前面，寫最早那張的時間 */
function renderDueReminder(counts, now) {
  const [next] = attentionTodos(state.tasks.filter((t) => isDueIn(t, 'today', now)));
  const soon = next && isDueSoon(next);
  const tags = [];
  if (counts.overdue) tags.push(['overdue', translate(currentLocale, 'popup.due.overdue', { count: counts.overdue })]);
  if (next) {
    tags[soon ? 'unshift' : 'push']([soon ? 'due-soon' : 'due-today', soon || (counts.today === 1 && next.dueTime)
      ? dueLabel(taskMetrics(next, []), false, currentLocale)
      : `${translate(currentLocale, 'todo.due.today')} ${counts.today}`]);
  }
  const button = $('dueReminder');
  button.hidden = !tags.length;
  button.innerHTML = `${tags.map(([kind, text]) => `<span class="badge ${kind}">${esc(text)}</span>`).join(' ')} <span class="due-reminder-open">${translate(currentLocale, 'popup.dueReminder')}</span>`;
}

let drawnDueSoon = '';
function renderTodo() {
  drawnDueSoon = dueSoonKey(state.tasks);
  const filterSelect = $('todoFilter');
  const priorityFilter = $('todoPriorityFilter');
  const statusFilter = $('todoStatusFilter');
  const createProject = $('todoCreateProject');
  const parentSelect = $('todoParent');
  const keepPriorityFilter = popupUi.priority;
  const keepStatusFilter = normalizeStatus(popupUi.status);
  const keepCreateProject = createProject.value;
  const keepParent = parentSelect.value;
  const projectOptions = flattenTree(state.projects, { includeArchived: false });

  filterSelect.innerHTML = `<option value="">${translate(currentLocale, 'common.projectOption')}</option>` +
    projectOptions.map((p) => `<option value="${p.id}">${esc(indentLabel(p.name, p.depth))}</option>`).join('');
  // 專案可能已被刪除或封存，找不到就回到全部
  filterSelect.value = projectOptions.some((p) => p.id === popupUi.project) ? popupUi.project : '';
  priorityFilter.value = keepPriorityFilter;
  statusFilter.value = keepStatusFilter;

  createProject.innerHTML = `<option value="">${translate(currentLocale, 'common.uncategorizedOption')}</option>` +
    projectOptions.map((p) => `<option value="${p.id}">${esc(indentLabel(p.name, p.depth))}</option>`).join('');
  createProject.value = projectOptions.some((p) => p.id === keepCreateProject) ? keepCreateProject : '';

  const parentOptions = state.tasks
    .filter((t) => t.status !== 'archived' && t.status !== 'done')
    .filter((t) => !createProject.value || t.projectId === createProject.value)
    .sort((a, b) => a.title.localeCompare(b.title));
  parentSelect.innerHTML = `<option value="">${translate(currentLocale, 'todo.topLevel')}</option>` +
    parentOptions.map((t) => {
      const p = state.projects.find((item) => item.id === t.projectId);
      return `<option value="${t.id}">${esc(t.title)}${p ? ` · ${esc(p.name)}` : ''}</option>`;
    }).join('');
  parentSelect.value = parentOptions.some((t) => t.id === keepParent) ? keepParent : '';

  $('todoAdvanced').hidden = !todoAdvancedOpen;
  $('todoMore').setAttribute('aria-expanded', String(todoAdvancedOpen));
  $('todoMore').textContent = todoAdvancedOpen
    ? `[-] ${translate(currentLocale, 'common.close')}`
    : `[+] ${translate(currentLocale, 'popup.advanced')}`;

  const filter = filterSelect.value;
  const priority = priorityFilter.value;
  const status = keepStatusFilter;
  const now = new Date();
  const weekStartsOn = state.settings.weekStartsOn;
  const filtered = filterTasks(state.tasks, {
    projectScope: filter ? new Set([filter]) : null,
    priority,
    status,
  }).filter((t) => !todoDueScope || isDueIn(t, todoDueScope, now, weekStartsOn));
  const counts = dueCounts(state.tasks, now, weekStartsOn);
  renderTodoDue(counts);
  renderDueReminder(counts, now);
  // 和管理頁同一套順序：需要注意的先列；和上層分開的子 Todo 會寫出父任務
  const attention = new Set(attentionTodos(filtered));
  const list = [
    ...[...attention].map((t) => ({ ...t, depth: 0 })),
    ...flattenTodoTree(filtered.filter((t) => t.status !== 'done' && !attention.has(t))),
    ...flattenTodoTree(filtered.filter((t) => t.status === 'done')),
  ];

  replaceList($('todoList'), list.length
    ? list.map((t) => {
        const p = state.projects.find((x) => x.id === t.projectId);
        const done = t.status === 'done';
        const due = taskMetrics(t, []);
        const urgentDue = !done && (due.isLate || due.dueDelta === 0);
        const separatedParent = !t.depth && t.parentId ? state.tasks.find((x) => x.id === t.parentId) : null;
        const facts = [
          p ? esc(p.name) : translate(currentLocale, 'project.uncategorized'),
          t.dueDate && (done || due.dueDelta !== 0) ? t.dueDate : '', // 今天到期時標籤已經寫了
          separatedParent ? `${translate(currentLocale, 'todo.parent')} ${esc(separatedParent.title)}` : '',
        ].filter(Boolean).join(' · ');
        return `<div class="item ${done ? 'done' : ''}"${t.depth ? ` style="padding-left:${t.depth * 14}px"` : ''}>
          ${t.depth ? '<span class="todo-branch" aria-hidden="true">↳</span>' : ''}
          <button class="check${done ? ' is-done' : ''}" data-check="${t.id}" role="checkbox" aria-checked="${done}" aria-label="${translate(currentLocale, done ? 'todo.reopen' : 'todo.markDone')}" title="${translate(currentLocale, done ? 'todo.reopen' : 'todo.markDone')}"><span aria-hidden="true">${done ? '✓' : ''}</span></button>
          <div class="main">
            <div class="t1 todo-title"><span class="todo-title-text">${esc(t.title)}</span>${!done && ['urgent', 'high'].includes(normalizePriority(t.priority)) ? ` <span class="badge priority-${normalizePriority(t.priority)}">${priorityLabel(t.priority, currentLocale)}</span>` : ''}${urgentDue ? ` <span class="badge${due.isLate ? ' overdue' : isDueSoon(t) ? ' due-soon' : ' due-today'}">${esc(dueLabel(due, done, currentLocale))}</span>` : ''}</div>
            <div class="t2">${facts}</div>
          </div>
          <button class="btn-ghost btn-sm act" data-add-subtask="${t.id}" title="${translate(currentLocale, 'todo.addSubtask')}">${translate(currentLocale, 'popup.addSubtaskButton')}</button>
          ${done ? '' : `<button class="btn-ghost btn-sm act" data-start-task="${t.id}" title="${translate(currentLocale, 'todo.start')}">[&gt;]</button>`}
          <button class="btn-ghost btn-sm btn-danger act" data-del-task="${t.id}" title="${translate(currentLocale, 'common.delete')}">[x]</button>
        </div>`;
      }).join('')
    : `<div class="empty">${translate(currentLocale, 'todo.noTodos')}</div>`);
}

/** 重建清單；焦點原本在清單裡就放回同一個 data-* 的元素，鍵盤操作才不會掉回頁首 */
function replaceList(container, html) {
  const active = container.contains(document.activeElement) ? document.activeElement : null;
  const identity = active && [...active.attributes].find((attr) => attr.name.startsWith('data-'));
  container.innerHTML = html;
  if (identity) container.querySelector(`[${identity.name}="${CSS.escape(identity.value)}"]`)?.focus({ preventScroll: true });
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtHM = (seconds) => formatDuration(seconds, currentLocale);

/* ---------------- 事件 ---------------- */

$('toggleDetails').addEventListener('click', () => {
  runningDetailsOpen = !runningDetailsOpen;
  renderDetailsToggle();
});

$('toggle').addEventListener('click', async () => {
  await flushDesc();
  if (state.timer) {
    await flushPopupNotes();
    await commitLogDraft();
    // 停止後把這筆掛起來等使用者補工作紀錄
    const entry = await db.stopTimer();
    stash('notes', null, null);
    pendingLogId = entry ? entry.id : null;
    await load();
    $('logText').focus();
    return;
  } else {
    const d = state.draft;
    await db.startTimer({
      projectId: d.projectId || null, taskId: d.taskId || null,
      description: d.description || '', tagIds: d.tagIds || [],
    });
  }
  await load();
});
$('timerStart').addEventListener('change', async (e) => {
  if (!state.timer) return;
  const updated = e.target.value ? await db.setTimerStart(fromLocalInput(e.target.value)) : null;
  if (!updated) {
    e.target.value = toLocalInput(state.timer.startedAt);
    showToast(translate(currentLocale, 'timer.startInvalid'));
    return;
  }
  state.timer = updated;
  renderStats();
  renderIdle();
  $('clock').textContent = fmtHMS((Date.now() - new Date(updated.startedAt).getTime()) / 1000);
});
$('popupPlanUnlink').addEventListener('click', async () => {
  await db.patchTimer({ planId: null }, { expectedEntryId: state.timer?.entryId });
  await load();
});

/* 描述打字停 500ms 才存；離開欄位、關掉 popup 或開始／停止前先存掉 */
let descSaveTimer = null;
let descWrite = Promise.resolve();
function flushDesc() {
  if (descSaveTimer) {
    clearTimeout(descSaveTimer);
    descSaveTimer = null;
    descWrite = patchCurrentQuiet({ description: $('desc').value });
  }
  return descWrite;
}
$('desc').addEventListener('input', () => {
  stash('description', state.timer?.entryId, $('desc').value);
  clearTimeout(descSaveTimer);
  descSaveTimer = setTimeout(flushDesc, 500);
});
$('desc').addEventListener('blur', flushDesc);
window.addEventListener('pagehide', flushDesc);
$('project').addEventListener('change', (e) =>
  patchCurrent({ projectId: e.target.value || null, taskId: null }));
// Todo 有專案時一起帶上，紀錄才不會變成未分類
$('task').addEventListener('change', (e) => patchCurrent({
  taskId: e.target.value || null,
  projectId: projectIdForTask(e.target.value, state.tasks, current().projectId) || null,
}));

// 打字時不重繪，避免游標跳掉
async function patchCurrentQuiet(patch) {
  if (state.timer) state.timer = await db.patchTimer(patch);
  else { state.draft = { ...state.draft, ...patch }; await setDraft(state.draft); }
}

$('tagRow').addEventListener('click', (e) => {
  const id = e.target.dataset?.tag;
  if (!id) return;
  const cur = current().tagIds || [];
  patchCurrent({ tagIds: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] });
});

$('idleKeep').addEventListener('click', async () => {
  await db.resolveIdleTimer(0);
  await load();
});
$('idleDrop').addEventListener('click', async () => {
  const sec = idleSeconds(state.timer);
  await db.resolveIdleTimer(sec);
  await load();
});

$('recent').addEventListener('click', async (e) => {
  const logId = e.target.closest('[data-log]')?.dataset.log;
  if (logId) {
    if (logId !== pendingLogId && logDraftText !== null) {
      await commitLogDraft();
      await load();
    }
    pendingLogId = logId;
    render();
    $('logText').focus();
    return;
  }
  const id = e.target.closest('[data-resume]')?.dataset.resume;
  if (!id) return;
  const src = state.entries.find((x) => x.id === id);
  await flushPopupNotes();
  await db.startTimer({
    projectId: src.projectId, taskId: src.taskId,
    description: src.description, tagIds: src.tagIds || [],
  });
  await load();
});

/* 計時中的即時紀錄：打字後 500ms 自動存進 timer，停止時一起落地 */
let liveSaveTimer = null;
async function flushPopupNotes() {
  clearTimeout(liveSaveTimer);
  const entryId = liveNotesEntryId;
  const notes = $('liveText').value;
  await liveWrite;
  if (entryId && liveDirty) {
    state.timer = await db.saveTimerNotes({ notes, entryId });
    if ($('liveText').value === notes) liveDirty = false;
  }
}
$('liveText').addEventListener('input', (e) => {
  if (!state.timer) return;
  const value = e.target.value;
  const entryId = liveNotesEntryId;
  liveDirty = true;
  stash('notes', entryId, value);
  $('liveSaved').textContent = '…';
  clearTimeout(liveSaveTimer);
  liveSaveTimer = setTimeout(async () => {
    liveWrite = db.saveTimerNotes({ notes: value, entryId });
    state.timer = await liveWrite;
    if ($('liveText').value === value) liveDirty = false;
    if (state.timer?.entryId !== liveNotesEntryId && $('liveText').value === value) render();
  $('liveSaved').textContent = translate(currentLocale, 'popup.saved');
    setTimeout(() => { $('liveSaved').textContent = ''; }, 1200);
  }, 500);
});

// 插入 HH:MM 時間戳，方便一條一條記事情發生的時間
$('stampBtn').addEventListener('click', () => {
  const ta = $('liveText');
  const stamp = `${formatDisplayTime(new Date().toISOString(), currentLocale)} `;
  const at = ta.selectionStart;
  const before = ta.value.slice(0, at);
  const prefix = before === '' || before.endsWith('\n') ? '' : '\n';
  ta.value = before + prefix + stamp + ta.value.slice(at);
  ta.focus();
  ta.selectionStart = ta.selectionEnd = at + prefix.length + stamp.length;
  ta.dispatchEvent(new Event('input')); // 觸發自動存檔與自動長高
});

/* 停止後補寫的工作紀錄 */
$('logSave').addEventListener('click', async () => {
  const e = state.entries.find((x) => x.id === pendingLogId);
  if (e) await db.upsertEntry({ ...e, notes: $('logText').value });
  await completeLoggedTask(e);
  await clearLogDraft();
  pendingLogId = null;
  await load();
});
$('logSkip').addEventListener('click', async () => {
  const completed = $('logComplete').checked && !$('logCompleteRow').hidden;
  await completeLoggedTask(state.entries.find((x) => x.id === pendingLogId));
  await clearLogDraft();
  pendingLogId = null;
  if (completed) await load();
  else render();
});
$('logText').addEventListener('input', (e) => {
  logDraftText = e.target.value;
  chrome.storage.local.set({ logDraft: { entryId: pendingLogId, text: logDraftText } });
});
// Ctrl/Cmd + Enter 直接存
$('logText').addEventListener('keydown', (ev) => {
  if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') $('logSave').click();
});

/* Todo 分頁 */
$('newTodo').addEventListener('keydown', async (e) => {
  // 注音、拼音選字時的 Enter 是確認選字，不是送出
  if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || !e.target.value.trim()) return;
  const savedTask = await db.upsertTask({
    title: e.target.value,
    projectId: $('todoCreateProject').value || null,
    parentId: $('todoParent').value || null,
    priority: $('todoPriority').value,
    dueDate: $('todoDue').value || null,
    dueTime: $('todoDueTime').value || null,
  });
  showToast(translate(currentLocale, 'toast.todoCreated', { title: savedTask.title }));
  e.target.value = '';
  await load();
});
$('todoMore').addEventListener('click', () => {
  todoAdvancedOpen = !todoAdvancedOpen;
  // 收起後看不到的欄位不能繼續影響新增的 Todo
  if (!todoAdvancedOpen) {
    $('todoCreateProject').value = '';
    $('todoParent').value = '';
    $('todoPriority').value = 'normal';
    $('todoDue').value = '';
    $('todoDueTime').value = '';
  }
  renderTodo();
});
// 清掉其他篩選，列出來的筆數才會和按鈕上的數字一致
const clearTodoFilters = () => savePopupUi({ project: '', priority: '', status: 'active' });
$('todoDueFilter').addEventListener('click', (e) => {
  const scope = e.target.closest('[data-due]')?.dataset.due;
  if (!scope) return;
  todoDueScope = todoDueScope === scope ? '' : scope;
  if (todoDueScope) clearTodoFilters();
  renderTodo();
});
$('dueReminder').addEventListener('click', () => {
  todoDueScope = '';
  clearTodoFilters();
  renderTodo();
  switchTab('todo');
  $('tab-btn-todo').focus(); // 按鈕所在的分頁收起來了，鍵盤焦點要有地方去
});
const onTodoFilterChange = (key) => (e) => {
  // 到期範圍只有未完成的 Todo，改看已完成或全部就要放掉
  if (key === 'status' && ['done', 'all'].includes(e.target.value)) todoDueScope = '';
  savePopupUi({ [key]: e.target.value });
  renderTodo();
};
$('todoFilter').addEventListener('change', onTodoFilterChange('project'));
$('todoPriorityFilter').addEventListener('change', onTodoFilterChange('priority'));
$('todoStatusFilter').addEventListener('change', onTodoFilterChange('status'));
$('todoCreateProject').addEventListener('change', renderTodo);

$('todoList').addEventListener('click', async (e) => {
  const check = e.target.closest('[data-check]')?.dataset.check;
  const addSubtaskId = e.target.closest('[data-add-subtask]')?.dataset.addSubtask;
  const startId = e.target.closest('[data-start-task]')?.dataset.startTask;
  const delId = e.target.closest('[data-del-task]')?.dataset.delTask;

  if (check) {
    const t = state.tasks.find((x) => x.id === check);
    await db.upsertTask({ ...t, status: t.status === 'done' ? 'todo' : 'done' });
    showToast(translate(currentLocale, t.status === 'done' ? 'toast.todoReopened' : 'toast.todoCompleted', { title: t.title }));
  } else if (addSubtaskId) {
    const parent = state.tasks.find((x) => x.id === addSubtaskId);
    if (!parent) return;
    todoAdvancedOpen = true;
    $('todoCreateProject').value = parent.projectId || '';
    renderTodo();
    $('todoParent').value = parent.id;
    $('newTodo').focus();
    return;
  } else if (startId) {
    const t = state.tasks.find((x) => x.id === startId);
    await flushPopupNotes();
    await db.startTimer({ projectId: t.projectId, taskId: t.id, description: t.title });
    switchTab('track');
  } else if (delId) {
    const t = state.tasks.find((x) => x.id === delId);
    if (!confirm(translate(currentLocale, 'todo.deleteConfirm'))) return;
    await db.deleteTask(delId);
    showToast(translate(currentLocale, 'toast.todoDeleted', { title: t?.title || '' }));
  } else return;

  await load();
});

/* 分頁切換 */
function switchTab(name) {
  savePopupUi({ tab: name });
  syncTabs($('tabs'), name);
  $('tab-track').hidden = name !== 'track';
  $('tab-todo').hidden = name !== 'todo';
}
$('tabs').addEventListener('click', (e) => {
  const tab = e.target.closest('[data-tab]')?.dataset.tab;
  if (tab) switchTab(tab);
});
bindTabKeys($('tabs'), switchTab);

$('openOptions').addEventListener('click', () => chrome.runtime.openOptionsPage());

/* 一鍵複製今日總結 */
$('copyToday').addEventListener('click', async (ev) => {
  const btn = ev.currentTarget;
  const today = fmtDate(new Date().toISOString());
  // state.entries 只有本週，總結需要完整資料
  const all = await db.listEntries();
  const md = buildSummary({
    dates: [today], entries: all, projects: state.projects, tasks: state.tasks, locale: currentLocale,
  });
  if (!md) { btn.textContent = `[${translate(currentLocale, 'popup.noRecentEntries')}]`; }
  else { btn.textContent = (await copyToClipboard(md))
    ? `[${translate(currentLocale, 'popup.summaryCopied')}]`
    : `[${translate(currentLocale, 'common.copy')}]`; }
  setTimeout(() => { btn.textContent = `[${translate(currentLocale, 'popup.copySummary')}]`; }, 1500);
});

/* 空白鍵快捷（焦點不在可操作元素、也不在收合標題上時）→ 開始/停止 */
document.addEventListener('keydown', (e) => {
  if (e.code !== 'Space') return;
  if (e.target.closest?.('button, a, summary, input, textarea, select')) return;
  if (e.target.closest?.('[data-collapse]')) return; // 交給 collapse.js 處理
  e.preventDefault();
  $('toggle').click();
});

/* ---------------- 其他頁面改了資料時同步畫面 ----------------
 * 側邊欄會一直開著，資料可能被管理頁、web 或排程改掉。 */
let refreshTimeout = null;
let refreshDeferred = false;
// 重畫會重建下拉選單，正在選的時候先不動
const isChoosing = () => document.activeElement?.tagName === 'SELECT';
async function refresh() {
  if (isChoosing()) { refreshDeferred = true; return; }
  refreshDeferred = false;
  const next = await fetchState();
  if (isChoosing()) { refreshDeferred = true; return; }
  if (JSON.stringify(next) === JSON.stringify(state)) return;
  state = next;
  applyLocale();
  render();
}
const scheduleRefresh = () => {
  clearTimeout(refreshTimeout);
  refreshTimeout = setTimeout(refresh, 80);
};
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  const keys = Object.keys(changes);
  if (keys.some(db.isEntryStorageKey)) entryChanges++;
  if (keys.some((key) => db.isEntryStorageKey(key) || ['projects', 'tags', 'tasks', 'timer', 'settings', 'calendarPlans', 'draft'].includes(key))) {
    storageChanges++;
    scheduleRefresh();
  }
});
document.addEventListener('focusout', () => { if (refreshDeferred) scheduleRefresh(); });

// 過了午夜「今天」就變了、Todo 進入最後一小時要變紅，資料沒變也要重算；其他時候不重畫，鍵盤焦點才不會被打斷
let renderedDay = startOfDay().getTime();
const isTyping = () => document.hasFocus() && Boolean(document.activeElement?.matches('input, textarea'));
setInterval(() => {
  if (isChoosing()) return;
  if (startOfDay().getTime() !== renderedDay) {
    renderedDay = startOfDay().getTime();
    scheduleRefresh();
    renderStats();
    renderTodo();
  } else if (dueSoonKey(state.tasks) !== drawnDueSoon && !isTyping()) renderTodo();
}, 60000);

if (isSidePanel) {
  window.addEventListener('focus', scheduleRefresh);
} else if (chrome.sidePanel?.open && chrome.windows?.getCurrent) {
  // sidePanel.open 必須在點擊當下呼叫，所以視窗 id 要先備好
  chrome.windows.getCurrent().then(({ id }) => {
    $('openSidePanel').hidden = false;
    $('openSidePanel').addEventListener('click', () => {
      chrome.sidePanel.open({ windowId: id })
        .then(() => window.close())
        .catch(() => showToast(translate(currentLocale, 'popup.sidePanelFailed')));
    });
  });
}

initCollapse();
load();
