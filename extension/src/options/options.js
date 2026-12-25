import { idleSeconds as pendingIdleSeconds } from '../lib/idle.js';
import { stash } from '../lib/stash.js';
import * as db from '../lib/db.js';
import { applyTheme } from '../lib/theme.js';
import { createCalendarController } from './calendar.js';
import { createSchedulesController } from './schedules.js';
import { createTagsController } from './tags.js';
import { createSettingsController } from './settings.js';
import { createProjectsController } from './projects.js';
import { createTodosController } from './todos.js';
import { createEntriesController } from './entries.js';
import { createReportsController } from './reports.js';
import {
  applyTranslations,
  formatDisplayDate,
  formatCompactDuration,
  formatDisplayTime,
  formatDuration,
  getBrowserLocale,
  resolveLocale,
  translate,
} from '../lib/i18n.js';
import {
  fmtDate, localDateRange, activeRange, rangeControlState, currentWeekDateRange,
  toLocalInput, fromLocalInput, entryOverlapsRange,
} from '../lib/time.js';
import { initCollapse } from '../lib/collapse.js';
import { transitionHeight } from '../lib/height-transition.js';
import { descendantIds, flattenTree, indentLabel } from '../lib/tree.js';
import { createToast } from '../lib/toast.js';
import { renderMarkdown, shouldShowMarkdownToggle } from '../lib/markdown.js';
import { projectIdForTask, tasksForProject, sortTasksForManualEntry } from '../lib/entry-relations.js';
import { reportRangeBounds, shiftRangeAnchor } from '../lib/report-range.js';
import {
  clearReportFocus,
  hasReportFocus,
  initialOptionsTab,
  OPTIONS_NAV_KEY,
  OPTIONS_TAB_KEY,
  OPTIONS_TABS,
  setReportFocus,
} from '../lib/report-navigation.js';
import { bindTabKeys, syncTabs } from '../lib/tabs.js';
import { matchesReportFilter } from '../lib/report-metrics.js';
import {
  mountMarkdownEditor,
  isPreviewShortcut,
  normalizeMarkdownEditorMode,
  serializeTaskCheckboxToggle,
} from '../lib/markdown-editor.js';

const growNotes = () => syncMarkdownEditor(document.getElementById('enNotes'));

const $ = (id) => document.getElementById(id);
const showToast = createToast($('appToast'));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const translateText = (key, variables) => translate(currentLocale, key, variables);
const fmtHM = (seconds) => formatDuration(seconds, currentLocale);
const fmtShort = formatCompactDuration;
// 報表的日期統一用 2026/11/05，座標軸與表頭省略年份
const slashDate = (date) => String(date).replaceAll('-', '/');
const shortDate = (date) => slashDate(String(date).slice(5));
const displayDate = (value) => formatDisplayDate(value, currentLocale);
const displayClock = (value) => formatDisplayTime(value, currentLocale);

function renderMarkdownPreview(markdown, className = '', { interactiveTasks = false, inputId = '', alwaysExpanded = false } = {}) {
  return `<div class="${className} markdown-preview" data-markdown-preview${alwaysExpanded ? ' data-markdown-preview-full' : ''}${inputId ? ` data-markdown-preview-input="${inputId}"` : ''}>
    <div data-markdown-content>${renderMarkdown(markdown, { interactiveTasks })}</div>
  </div>`;
}

const markdownEditors = new Map();
let markdownEditorMode = null;

function initializeMarkdownEditors(mode = db.DEFAULT_SETTINGS.notesEditor) {
  const editorMode = normalizeMarkdownEditorMode(mode);
  markdownEditors.forEach((editor, textarea) => {
    if (!document.contains(textarea)) { editor.destroy(); markdownEditors.delete(textarea); }
  });
  // 重掛會讓正在打字的欄位失焦，設定真的換了才做；專案筆記的編輯框由 projects.js 依自己的選項掛
  if (editorMode === markdownEditorMode) return;
  markdownEditorMode = editorMode;
  document.querySelectorAll('[data-markdown-editor-input]:not([data-note-input])').forEach((textarea) => {
    markdownEditors.get(textarea)?.destroy();
    markdownEditors.set(textarea, mountMarkdownEditor(textarea, {
      mode: editorMode,
      min: textarea.id === 'mgTimerNotes' ? 300 : 160,
      preview: textarea.id !== 'mgTimerNotes',
      onPreviewRequest: textarea.id === 'mgTimerNotes' ? () => setTimerNotesPreviewOpen(true) : undefined,
      translate: (key) => translateText(`editor.${key}`),
    }));
  });
}

function syncMarkdownEditor(textarea) {
  markdownEditors.get(textarea)?.sync();
}

function isMarkdownEditorFocused(textarea) {
  return textarea.closest('.markdown-editor')?.contains(document.activeElement) || document.activeElement === textarea;
}

function setMarkdownPreviewExpanded(preview, expanded) {
  preview.classList.toggle('is-expanded', expanded);
  preview.querySelectorAll('[data-markdown-toggle]').forEach((button) => {
    button.textContent = expanded ? translateText('entry.collapse') : translateText('entry.expand');
    button.setAttribute('aria-expanded', String(expanded));
  });
}

/** 只讀版面：這則預覽是否長到需要收合。讀和寫分開，才不會每一則都逼瀏覽器重新排版 */
function markdownPreviewIsLong(preview, alwaysExpanded = false) {
  if (alwaysExpanded || preview.hasAttribute('data-markdown-preview-full')) return false;
  const content = preview.querySelector('[data-markdown-content]');
  const collapsedHeight = Number.parseFloat(
    getComputedStyle(preview).getPropertyValue('--markdown-preview-collapsed-height'),
  );
  return shouldShowMarkdownToggle(content.scrollHeight, collapsedHeight);
}

/** 只寫 DOM：依量好的結果加上或拿掉展開按鈕 */
function applyMarkdownPreviewLength(preview, isLong, preserveExpanded = false) {
  let button = preview.querySelector('[data-markdown-toggle]');
  // 還沒有按鈕的預覽沒有自己的狀態；紀錄清單裡的跟著工具列的「全部展開」
  const expanded = preserveExpanded && button
    ? preview.classList.contains('is-expanded')
    : Boolean(preview.closest?.('#entryList')) && enUI.allOpen;
  preview.classList.toggle('is-collapsible', isLong);
  if (isLong && !button) {
    preview.insertAdjacentHTML('beforeend', `<button type="button" class="btn-sm markdown-toggle" data-markdown-toggle aria-expanded="false">${esc(translateText('entry.expand'))}</button>`);
    button = preview.querySelector('[data-markdown-toggle]');
  } else if (!isLong && button) {
    button.remove();
  }
  setMarkdownPreviewExpanded(preview, isLong && expanded);
}

/*
 * 收起來的 <details> 裡高度是 0，量了也不準；資料多時它們又是 DOM 的大宗，量了會拖慢整頁。
 * 先跳過，等展開時再量（見下面的 toggle 監聽）。
 */
function measureMarkdownPreviews(previews, preserveExpanded = false, alwaysExpanded = false) {
  previews = previews.filter((preview) => !preview.closest?.('details:not([open])'));
  const lengths = previews.map((preview) => markdownPreviewIsLong(preview, alwaysExpanded));
  previews.forEach((preview, index) => applyMarkdownPreviewLength(preview, lengths[index], preserveExpanded));
}

function initializeMarkdownPreviews(container, preserveExpanded = false, alwaysExpanded = false) {
  measureMarkdownPreviews([...container.querySelectorAll('[data-markdown-preview]')], preserveExpanded, alwaysExpanded);
}

// toggle 不會冒泡，要在捕獲階段聽
document.addEventListener('toggle', (event) => {
  if (event.target instanceof HTMLDetailsElement && event.target.open) initializeMarkdownPreviews(event.target, true);
}, true);

let markdownPreviewResizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(markdownPreviewResizeTimer);
  markdownPreviewResizeTimer = setTimeout(() => {
    measureMarkdownPreviews([...document.querySelectorAll('[data-markdown-preview]')].filter((preview) => preview.offsetParent !== null), true);
    projectsView.measureNoteCards();
  }, 100);
});

document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-markdown-toggle]');
  if (!button) return;
  const preview = button.closest('[data-markdown-preview]');
  if (!preview?.classList.contains('is-collapsible')) return;
  const expanded = !preview.classList.contains('is-expanded');
  transitionHeight(preview.querySelector('[data-markdown-content]'), () => {
    setMarkdownPreviewExpanded(preview, expanded);
  });
  // 按鈕在內容後面：收合長筆記時，那一列的開頭多半已經捲出畫面
  const row = preview.closest('.row-item') || preview;
  if (!expanded && row.getBoundingClientRect().top < 0) row.scrollIntoView({ block: 'start' });
});

let currentLocale = 'zh-TW';
let S = { projects: [], tags: [], tasks: [], entries: [], schedules: [], calendarPlans: [], timer: null, settings: db.DEFAULT_SETTINGS };
let calendarController = null;

/** 某專案底下所有子孫專案的 id（報表、紀錄、Todo 篩選和專案工作區共用） */
const descendantSet = (id) => descendantIds(S.projects, id);
function renderEntryTasks(selectedTaskId = '') {
  const projectId = $('enProject').value;
  const tasks = sortTasksForManualEntry(tasksForProject(S.tasks, projectId), S.entries);
  const includeCompleted = $('enTaskIncludeDone')?.checked;
  const activeTasks = tasks.filter((task) => task.status !== 'done');
  const completedTasks = tasks.filter((task) => task.status === 'done');
  const visibleCompleted = includeCompleted
    ? completedTasks
    : completedTasks.filter((task) => task.id === selectedTaskId);
  const option = (task) => `<option value="${task.id}">${esc(task.title)}</option>`;
  $('enTask').innerHTML = `<option value="">${esc(translateText('common.noTodoOption'))}</option>` +
    activeTasks.map(option).join('') +
    (visibleCompleted.length
      ? `<optgroup label="${esc(translateText('todo.status.done'))}">${visibleCompleted.map(option).join('')}</optgroup>`
      : '');
  $('enTask').value = [...activeTasks, ...visibleCompleted].some((task) => task.id === selectedTaskId) ? selectedTaskId : '';
}
$('enProject').addEventListener('change', () => renderEntryTasks());
$('enTaskIncludeDone').addEventListener('change', () => renderEntryTasks($('enTask').value));
$('enTask').addEventListener('change', (event) => {
  $('enProject').value = projectIdForTask(event.target.value, S.tasks, $('enProject').value);
});

document.addEventListener('change', (event) => {
  const checkbox = event.target.closest?.('input[data-markdown-task-path]');
  const preview = checkbox?.closest('[data-markdown-preview-input]');
  const textarea = preview && document.getElementById(preview.dataset.markdownPreviewInput);
  if (!checkbox || !preview || !textarea) return;
  textarea.value = serializeTaskCheckboxToggle(textarea.value, checkbox.dataset.markdownTaskPath);
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  const host = preview.parentElement;
  const className = [...preview.classList].filter((name) => name !== 'markdown-preview').join(' ');
  preview.outerHTML = renderMarkdownPreview(textarea.value, className, {
    interactiveTasks: true,
    inputId: textarea.id,
    alwaysExpanded: preview.hasAttribute('data-markdown-preview-full'),
  });
  if (host) initializeMarkdownPreviews(host, true);
});
let range = 'week';
let rangeOffset = 0;   // 0 是本期，-1 是上一期
/** 報表篩選：projectId 為 UNCLASSIFIED 代表未分類；tagId 為 NO_TAG 代表沒有標籤 */
const UNCLASSIFIED = '__unclassified';
let reportFilter = { projectId: '', tagId: '' };
const GAPS_HIDDEN_KEY = 'todotracker.gapsHiddenDay';
const customRange = { from: '', to: '' };
let customRangeOpen = false;
let todoFocusId = null;   // 從報表點進某個 Todo 時要捲到、標示的那一張
const setCustomRangeOpen = (open) => { customRangeOpen = open; };
const customReturnRange = { report: 'week', entries: 'all' };
let timerTicker = null;
let timerNotesSaveTimer = null;
let timerNotesWrite = Promise.resolve();
let timerNotesDirty = false;
let renderedTimerEntryId = null;
let timerCompleteChoice = false;
let timerDraft = { description: '', projectId: '', taskId: '', tagIds: [], notes: '' };
let timerNotesPreviewOpen = false;

async function load() {
  const [projects, tags, tasks, entries, schedules, timer, settings, calendarPlans] = await Promise.all([
    db.listProjects({ includeArchived: true }), db.listTags(),
    db.listTasks(), db.listEntries(), db.listSchedules(), db.getTimer(), db.getSettings(), db.listCalendarPlans(),
  ]);
  S = { projects, tags, tasks, entries, schedules, timer, settings, calendarPlans, backup: await db.getBackupState() };
  applyTheme(settings.theme);
  currentLocale = resolveLocale(settings.language, getBrowserLocale());
  document.documentElement.lang = currentLocale === 'zh-TW' ? 'zh-Hant' : currentLocale;
  applyTranslations(document, currentLocale);
  renderAll();
  $('initialLoading').hidden = true;
}

const rangeAnchor = () => shiftRangeAnchor(range, new Date(), rangeOffset);
function rangeStart() {
  if (range === 'custom') return localDateRange(customRange.from, customRange.to)?.from || new Date(0);
  return reportRangeBounds(range, rangeAnchor(), S.settings.weekStartsOn).from;
}
function rangeEnd() {
  if (range === 'custom') return localDateRange(customRange.from, customRange.to)?.to || null;
  return reportRangeBounds(range, rangeAnchor(), S.settings.weekStartsOn).to;
}
// 專案範圍要走整棵樹；篩選或專案沒變就沿用，不必每筆紀錄重算一次
let reportScopeCache = { projectId: null, projects: null, scope: null };
function reportFilterOptions() {
  const { projectId, tagId } = reportFilter;
  if (reportScopeCache.projectId !== projectId || reportScopeCache.projects !== S.projects) {
    const scope = !projectId ? null
      : projectId === UNCLASSIFIED ? new Set([''])
        : new Set([projectId, ...descendantSet(projectId)]);
    reportScopeCache = { projectId, projects: S.projects, scope };
  }
  return { projectScope: reportScopeCache.scope, tagId };
}
const reportFilterActive = () => Boolean(reportFilter.projectId || reportFilter.tagId);
const reportMatches = (item) => matchesReportFilter(item, reportFilterOptions());
/** 計時中那段也要符合篩選才算進總時數 */
const reportTimer = () => (S.timer && reportMatches(S.timer) ? S.timer : null);
/** Todo 沒有標籤，只跟著專案篩選 */
const reportTasks = () => {
  const { projectScope } = reportFilterOptions();
  return projectScope ? S.tasks.filter((task) => projectScope.has(task.projectId || '')) : S.tasks;
};

const inRange = () => {
  const from = rangeStart();
  const to = rangeEnd();
  return S.entries
    .filter((e) => entryOverlapsRange(e, from, to) && reportMatches(e));
};

function renderRangeStep() {
  $('rangeStep').hidden = customRangeOpen || range === 'all' || range === 'custom';
  if ($('rangeStep').hidden) return;
  const from = fmtDate(rangeStart());
  const to = fmtDate(new Date(rangeEnd().getTime() - 1));
  $('rangeStepLabel').textContent = from === to ? slashDate(from) : `${slashDate(from)} ～ ${slashDate(to)}`;
  $('rangeNext').disabled = rangeOffset >= 0;
}

function syncRangeControls() {
  renderRangeStep();
  const controls = rangeControlState(customRangeOpen);
  $('reportCustomRange').hidden = !controls.custom;
  $('entriesCustomRange').hidden = !controls.custom;
  $('reportRangeFrom').value = customRange.from;
  $('reportRangeTo').value = customRange.to;
  $('entriesRangeFrom').value = customRange.from;
  $('entriesRangeTo').value = customRange.to;
  const reportActiveRange = activeRange(range, customRangeOpen);
  const entriesActiveRange = activeRange(enUI.range, customRangeOpen);
  document.querySelectorAll('#range .range-quick, #range .range-custom').forEach((button) => {
    button.hidden = !controls.quick;
  });
  document.querySelectorAll('#enRange .range-quick, #enRange .range-custom').forEach((button) => {
    button.hidden = !controls.quick;
  });
  document.querySelector('#range .range-back').hidden = !controls.back;
  document.querySelector('#enRange .range-back').hidden = !controls.back;
  document.querySelector('#range').classList.toggle('is-custom', controls.custom);
  document.querySelector('#enRange').classList.toggle('is-custom', controls.custom);
  document.querySelectorAll('#range .seg-btn').forEach((button) =>
    button.classList.toggle('active', button.dataset.range === reportActiveRange));
  document.querySelectorAll('#enRange .seg-btn').forEach((button) =>
    button.classList.toggle('active', button.dataset.erange === entriesActiveRange));
}

function openCustomRange() {
  if (!customRangeOpen) {
    customReturnRange.report = range === 'custom' ? 'week' : range;
    customReturnRange.entries = enUI.range === 'custom' ? 'all' : enUI.range;
  }
  if (!customRange.from || !customRange.to) Object.assign(customRange, currentWeekDateRange());
  customRangeOpen = true;
  syncRangeControls();
}

function closeCustomRange() {
  if (range === 'custom') range = customReturnRange.report;
  if (enUI.range === 'custom') enUI.range = customReturnRange.entries;
  customRangeOpen = false;
  syncRangeControls();
  reportsView.render();
  entriesView.render();
}

function applyCustomRange(source) {
  const prefix = source === 'report' ? 'report' : 'entries';
  const from = $(`${prefix}RangeFrom`).value;
  const to = $(`${prefix}RangeTo`).value;
  if (!localDateRange(from, to)) {
    alert(translateText('common.invalidDateRange'));
    return;
  }
  customRange.from = from;
  customRange.to = to;
  range = 'custom';
  enUI.range = 'custom';
  enUI.limit = 50;
  customRangeOpen = true;
  syncRangeControls();
  reportsView.render();
  entriesView.render();
}

// 分頁名稱固定，正在計時才加上標示
function renderTimerTabState() {
  const tab = document.querySelector('.tab[data-tab="timer"]');
  tab.classList.toggle('is-running', Boolean(S.timer));
  tab.title = S.timer ? translateText('timer.running') : '';
  renderIdleBanner();
}

// 跟 popup 一樣，閒置滿一分鐘才問
function idleSeconds() {
  const seconds = pendingIdleSeconds(S.timer);
  return seconds >= 60 ? seconds : 0;
}

function renderIdleBanner() {
  const seconds = idleSeconds();
  $('idleBanner').hidden = !seconds;
  if (seconds) $('idleBannerText').textContent = translateText('timer.idlePrompt', { minutes: Math.round(seconds / 60) });
}

$('idleBannerKeep').addEventListener('click', async () => {
  await db.resolveIdleTimer(0);
  await load();
});
$('idleBannerDrop').addEventListener('click', async () => {
  await db.resolveIdleTimer(idleSeconds());
  await load();
});

// 清單多的分頁只畫看得到的那個，其他記著，切過去時再畫（selectTab）
let currentTab = 'report';
const dirtyTabs = new Set();
const TAB_RENDERERS = {
  report: () => reportsView.render(),
  projects: () => projectsView.render(),
  todos: () => { todosView.render(); schedules.render(); },
  entries: () => entriesView.render(),
};
function renderTabIfDirty(name) {
  if (dirtyTabs.delete(name)) TAB_RENDERERS[name]();
}
function renderDataLists() {
  tagsView.render();
  Object.keys(TAB_RENDERERS).forEach((name) => dirtyTabs.add(name));
  renderTabIfDirty(currentTab);
}

function renderAll() {
  renderTimerTabState();
  calendarController?.update(S);
  renderTimer(); settingsView.render();
  renderDataLists();
}

function timerClock(totalSeconds) {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const h = String(Math.floor(seconds / 3600)).padStart(2, '0');
  const m = String(Math.floor((seconds % 3600) / 60)).padStart(2, '0');
  const s = String(seconds % 60).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

function stopTimerTicker() {
  clearInterval(timerTicker);
  timerTicker = null;
}

function startTimerTicker(timer) {
  stopTimerTicker();
  const tick = () => {
    $('mgTimerClock').textContent = timerClock(
      (Date.now() - new Date(timer.startedAt).getTime()) / 1000,
    );
  };
  tick();
  timerTicker = setInterval(tick, 1000);
}

function renderTimerNotesPreview() {
  const container = $('mgTimerNotesPreview');
  container.classList.toggle('is-nowrap', $('mgTimerNotes').wrap === 'off');
  container.innerHTML = renderMarkdownPreview($('mgTimerNotes').value, 'timer-notes-markdown', {
    interactiveTasks: true,
    inputId: 'mgTimerNotes',
    alwaysExpanded: true,
  });
  initializeMarkdownPreviews(container, false, true);
}

function syncTimerNotesMode() {
  const editing = !timerNotesPreviewOpen;
  const edit = $('mgTimerNotesEditToggle');
  const preview = $('mgTimerNotesPreviewToggle');
  edit.classList.toggle('active', editing);
  preview.classList.toggle('active', !editing);
  edit.setAttribute('aria-pressed', String(editing));
  preview.setAttribute('aria-pressed', String(!editing));
}

function setTimerNotesPreviewOpen(open) {
  const hadFocus = isMarkdownEditorFocused($('mgTimerNotes'));
  timerNotesPreviewOpen = open;
  const editor = $('mgTimerNotes').closest('.markdown-editor');
  if (editor) editor.hidden = open;
  $('mgTimerNotes').hidden = open;
  $('mgTimerNotesPreview').hidden = !open;
  syncTimerNotesMode();
  if (open) {
    renderTimerNotesPreview();
    if (hadFocus) $('mgTimerNotesPreview').focus({ preventScroll: true });
  } else markdownEditors.get($('mgTimerNotes'))?.sync();
}

function editTimerNotes() {
  setTimerNotesPreviewOpen(false);
  markdownEditors.get($('mgTimerNotes'))?.focus();
}

$('mgTimerNotesPreview').addEventListener('click', (event) => {
  if (event.target.closest('a, input')) return;
  editTimerNotes();
});
$('mgTimerNotesPreview').addEventListener('keydown', (event) => {
  if (!isPreviewShortcut(event)) return;
  event.preventDefault();
  editTimerNotes();
});

function renderTimer() {
  const timer = S.timer;
  const current = timer || timerDraft;
  const panel = $('managementTimer');
  const project = $('mgTimerProject');
  const task = $('mgTimerTask');
  const projectId = current.projectId || '';
  const taskId = current.taskId || '';
  const sourcePlan = S.calendarPlans.find((plan) => plan.id === timer?.planId);
  $('mgTimerPlanSource').hidden = !sourcePlan;
  $('mgTimerPlanTitle').textContent = sourcePlan?.title || '';

  syncTimerNotesMode();
  panel.classList.toggle('is-running', Boolean(timer));
  $('mgTimerStatus').textContent = timer ? translateText('timer.running') : translateText('timer.notStarted');
  $('mgTimerToggle').textContent = timer ? translateText('timer.stopAndSave') : translateText('timer.startAndSave');
  $('mgTimerIdleNotice').hidden = Boolean(timer);
  $('mgTimerStartField').hidden = !timer;
  if (timer && $('mgTimerStart') !== document.activeElement) $('mgTimerStart').value = toLocalInput(timer.startedAt);
  // 正在輸入時不動，選字中的內容才不會被打斷
  if ($('mgTimerDescription') !== document.activeElement || renderedTimerEntryId !== (timer?.entryId || null)) {
    $('mgTimerDescription').value = current.description || '';
  }
  if (!timerNotesDirty && (!isMarkdownEditorFocused($('mgTimerNotes')) || renderedTimerEntryId !== (timer?.entryId || null))) {
    $('mgTimerNotes').value = current.notes || '';
    renderedTimerEntryId = timer?.entryId || null;
  }
  syncMarkdownEditor($('mgTimerNotes'));

  project.innerHTML = `<option value="">${esc(translateText('common.uncategorizedOption'))}</option>` +
    flattenTree(S.projects, { includeArchived: false })
      .map((p) => `<option value="${p.id}">${esc(indentLabel(p.name, p.depth))}</option>`).join('');
  project.value = projectId;

  const tasks = S.tasks
    .filter((item) => item.status !== 'done' && item.status !== 'archived')
    .filter((item) => !projectId || item.projectId === projectId);
  const selectedTask = taskId && S.tasks.find((item) => item.id === taskId);
  if (selectedTask && !tasks.some((item) => item.id === taskId)) tasks.unshift(selectedTask);
  task.innerHTML = `<option value="">${esc(translateText('timer.noTodoOption'))}</option>` +
    tasks.map((item) => `<option value="${item.id}">${esc(item.title)}</option>`).join('');
  task.value = taskId;

  const selectedTags = current.tagIds || [];
  $('mgTimerTags').innerHTML = S.tags.length
    ? S.tags.map((tag) => `<button type="button" class="timer-tag${selectedTags.includes(tag.id) ? ' on' : ''}"
        data-mg-timer-tag="${tag.id}">${esc(tag.name)}</button>`).join('')
    : `<span class="cap">${esc(translateText('tag.noTags'))}</span>`;

  $('mgTimerCompleteRow').hidden = !timer?.taskId;
  $('mgTimerComplete').checked = Boolean(timer && timerCompleteChoice);
  if (!timer) {
    $('mgTimerClock').textContent = '00:00:00';
    stopTimerTicker();
  } else {
    startTimerTicker(timer);
  }
  // 停止計時後筆記清空時回到編輯，不留下空白預覽
  if (timerNotesPreviewOpen) {
    if ($('mgTimerNotes').value.trim()) renderTimerNotesPreview();
    else setTimerNotesPreviewOpen(false);
  }
}

async function patchManagementTimer(patch) {
  if (S.timer) {
    S.timer = await db.patchTimer(patch);
  } else {
    timerDraft = { ...timerDraft, ...patch };
  }
}

async function flushManagementTimerNotes(expectedEntryId = renderedTimerEntryId) {
  clearTimeout(timerNotesSaveTimer);
  const notes = $('mgTimerNotes').value;
  await timerNotesWrite;
  if (!expectedEntryId) {
    timerDraft.notes = notes;
    return;
  }
  if (!timerNotesDirty) return;
  timerNotesWrite = db.saveTimerNotes({ notes, entryId: expectedEntryId });
  S.timer = await timerNotesWrite;
  if ($('mgTimerNotes').value === notes) timerNotesDirty = false;
  if (!timerNotesDirty && S.timer?.entryId !== renderedTimerEntryId) renderTimer();
  $('mgTimerSaved').textContent = translateText('timer.saved');
  setTimeout(() => { $('mgTimerSaved').textContent = ''; }, 1200);
}

async function reloadTimerViewPreservingScroll() {
  const scrollY = window.scrollY;
  await load();
  window.scrollTo(0, scrollY);
}

$('mgTimerDescription').addEventListener('input', (event) => {
  if (S.timer) stash('description', S.timer.entryId, event.target.value);
  patchManagementTimer({ description: event.target.value });
});
$('mgTimerProject').addEventListener('change', async (event) => {
  await patchManagementTimer({ projectId: event.target.value || null, taskId: null });
  renderTimer();
});
$('mgTimerTask').addEventListener('change', async (event) => {
  await patchManagementTimer({
    taskId: event.target.value || null,
    projectId: projectIdForTask(event.target.value, S.tasks, (S.timer || timerDraft).projectId) || null,
  });
  renderTimer();
});
$('mgTimerTags').addEventListener('click', async (event) => {
  const id = event.target.closest('[data-mg-timer-tag]')?.dataset.mgTimerTag;
  if (!id) return;
  const current = S.timer || timerDraft;
  const tagIds = current.tagIds || [];
  await patchManagementTimer({ tagIds: tagIds.includes(id)
    ? tagIds.filter((tagId) => tagId !== id) : [...tagIds, id] });
  renderTimer();
});
$('mgTimerNotes').addEventListener('input', () => {
  // 草稿已存在 timerDraft，不算待寫入；標記會讓畫面認不到新開始的計時，之後的筆記就存不進去
  if (!S.timer) {
    timerDraft.notes = $('mgTimerNotes').value;
    return;
  }
  timerNotesDirty = true;
  $('mgTimerSaved').textContent = translateText('timer.saving');
  clearTimeout(timerNotesSaveTimer);
  const entryId = renderedTimerEntryId;
  stash('notes', entryId, $('mgTimerNotes').value);
  timerNotesSaveTimer = setTimeout(() => flushManagementTimerNotes(entryId), 500);
});
$('mgTimerNotesEditToggle').addEventListener('click', editTimerNotes);
$('mgTimerNotesPreviewToggle').addEventListener('click', () => {
  setTimerNotesPreviewOpen(true);
  $('mgTimerNotesPreview').focus({ preventScroll: true });
});
$('mgTimerComplete').addEventListener('change', (event) => {
  timerCompleteChoice = event.target.checked;
});
$('mgTimerStart').addEventListener('change', async (event) => {
  if (!S.timer) return;
  const updated = event.target.value ? await db.setTimerStart(fromLocalInput(event.target.value)) : null;
  if (!updated) {
    event.target.value = toLocalInput(S.timer.startedAt);
    showToast(translateText('timer.startInvalid'));
    return;
  }
  await load();
});
$('mgTimerPlanUnlink').addEventListener('click', async () => {
  await db.patchTimer({ planId: null }, { expectedEntryId: S.timer?.entryId });
  await load();
});
$('mgTimerToggle').addEventListener('click', async () => {
  if (S.timer) {
    await flushManagementTimerNotes();
    await db.stopTimer(null, 0, { completeTask: timerCompleteChoice });
    timerCompleteChoice = false;
    timerDraft = { description: '', projectId: '', taskId: '', tagIds: [], notes: '' };
  } else {
    const notes = $('mgTimerNotes').value;
    const started = await db.startTimer({
      description: $('mgTimerDescription').value,
      projectId: $('mgTimerProject').value || null,
      taskId: $('mgTimerTask').value || null,
      tagIds: [...(timerDraft.tagIds || [])],
      notes,
    });
    timerDraft = { ...timerDraft, ...started };
    // 等待開始的期間又打了字：留在欄位裡，之後寫進這筆計時
    if ($('mgTimerNotes').value !== notes) {
      renderedTimerEntryId = started.entryId;
      timerNotesDirty = true;
    }
  }
  await reloadTimerViewPreservingScroll();
});

/* ---------------- 報表、專案趨勢：見 reports.js ---------------- */

const reportsView = createReportsController({
  getState: () => S, getLocale: () => currentLocale, fmtShort, slashDate, displayClock, shortDate, UNCLASSIFIED, GAPS_HIDDEN_KEY, customRange, rangeAnchor, rangeStart, rangeEnd, reportFilterActive, reportMatches, reportTimer, reportTasks, inRange, renderRangeStep, renderIdleBanner, refreshDueSoon, renderMarkdownPreview, initializeMarkdownPreviews,
  getRangeOffset: () => rangeOffset,
  getReportFilter: () => reportFilter,
  getTodoFocusId: () => todoFocusId,
  getRange: () => range,
  workedEntries: () => todosView.workedEntries(),
});

/* ---------------- 專案、專案工作區：見 projects.js ---------------- */

const projectsView = createProjectsController({
  getState: () => S, getLocale: () => currentLocale, load, showToast, fmtHM, renderMarkdownPreview, markdownEditors, syncMarkdownEditor, initializeMarkdownPreviews,
  // todosView 在下面才建立，先包一層，用到時才去拿
  taskWorkedEntries: (task) => todosView.taskWorkedEntries(task), taskSavedEntries: (task) => todosView.taskSavedEntries(task), descendantSet,
});

/* ---------------- Todo：見 todos.js ---------------- */

const todosView = createTodosController({
  getState: () => S, getLocale: () => currentLocale, load, showToast, fmtHM, renderMarkdownPreview, syncMarkdownEditor, initializeMarkdownPreviews, descendantSet, clearFocusedReportTarget,
  getTodoFocusId: () => todoFocusId,
});

/* ---------------- 排程：見 schedules.js ---------------- */

const schedules = createSchedulesController({
  getState: () => S, getLocale: () => currentLocale, load, syncMarkdownEditor,
});

/* ---------------- 標籤：見 tags.js ---------------- */

const tagsView = createTagsController({
  getState: () => S, getLocale: () => currentLocale, load,
});

/* ---------------- 紀錄：見 entries.js ---------------- */

const entriesView = createEntriesController({
  getState: () => S, getLocale: () => currentLocale, load, showToast, fmtHM, growNotes, renderMarkdownPreview, syncMarkdownEditor, initializeMarkdownPreviews, setMarkdownPreviewExpanded, renderEntryTasks, customRange, reportMatches, inRange, syncRangeControls, openCustomRange, closeCustomRange, applyCustomRange, setCustomRangeOpen, clearFocusedReportTarget, descendantSet,
  getRange: () => range,
  exportCsv: (rows, tag) => settingsView.exportCsv(rows, tag),
});
const enUI = entriesView.ui;   // 紀錄分頁的篩選狀態（同一個物件，區間切換和報表跳轉會改它）

/* ---------------- 設定、通知、匯出入：見 settings.js ---------------- */

const settingsView = createSettingsController({
  getState: () => S, getLocale: () => currentLocale, load, showToast, initializeMarkdownEditors,
});

/* ---------------- 分頁 / 區間 ---------------- */
function clearFocusedReportTarget() {
  const next = clearReportFocus({ entryId: enUI.focusId, todoId: todoFocusId });
  enUI.focusId = next.entryId;
  todoFocusId = next.todoId;
}

function selectTab(name, preserveFocus = false) {
  if (!name) return;
  if (!preserveFocus) {
    const hadFocusedTarget = hasReportFocus({ entryId: enUI.focusId, todoId: todoFocusId });
    clearFocusedReportTarget();
    if (hadFocusedTarget) { entriesView.render(); todosView.render(); }
  }
  currentTab = name;
  syncTabs($('tabs'), name);
  // 窄寬度時分頁列會橫向捲動，把目前分頁捲到看得見的位置
  const tabs = $('tabs');
  const activeTab = tabs.querySelector('.tab.active');
  if (activeTab) {
    const offset = activeTab.getBoundingClientRect().left - tabs.getBoundingClientRect().left;
    tabs.scrollLeft += offset - (tabs.clientWidth - activeTab.offsetWidth) / 2;
  }
  OPTIONS_TABS.forEach((n) => { $('p-' + n).hidden = n !== name; });
  renderTabIfDirty(name);
  // 重新整理或下次打開時回到同一個分頁
  try { localStorage.setItem(OPTIONS_TAB_KEY, name); } catch {}
  if (location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
  initializeMarkdownPreviews($('p-' + name));
  document.body.classList.toggle('calendar-active', name === 'calendar');
  calendarController?.setActive(name === 'calendar');
  if (name === 'timer') renderTimer();
}

function focusReportEntry(id) {
  const entry = S.entries.find((item) => item.id === id);
  if (!entry) return;
  const next = setReportFocus({ entryId: enUI.focusId, todoId: todoFocusId }, 'entry', id);
  enUI.focusId = next.entryId;
  todoFocusId = next.todoId;
  enUI.q = '';
  enUI.projectId = '';
  enUI.tagId = '';
  enUI.range = 'all';
  $('enSearch').value = '';
  $('enFilter').value = '';
  $('enTag').value = '';
  customRangeOpen = false;
  syncRangeControls();
  selectTab('entries', true);
  entriesView.render();
  requestAnimationFrame(() => {
    const row = [...document.querySelectorAll('#entryList [data-entry-id]')]
      .find((item) => item.dataset.entryId === id);
    row?.classList.add('report-focus');
    row?.scrollIntoView({ block: 'center' });
  });
}

function focusReportTodo(id) {
  const task = S.tasks.find((item) => item.id === id);
  if (!task) return;
  const next = setReportFocus({ entryId: enUI.focusId, todoId: todoFocusId }, 'todo', id);
  enUI.focusId = next.entryId;
  todoFocusId = next.todoId;
  $('tdFilter').value = '';
  $('tdSearch').value = '';
  $('tdStatusFilter').value = task.status === 'done' ? 'all' : 'active';
  $('tdPriorityFilter').value = '';
  selectTab('todos', true);
  todosView.render();
  requestAnimationFrame(() => {
    const row = [...document.querySelectorAll('#todoList [data-todo-id]')]
      .find((item) => item.dataset.todoId === id);
    row?.classList.add('report-focus');
    row?.scrollIntoView({ block: 'center' });
  });
}

$('tabs').addEventListener('click', (e) => selectTab(e.target.closest('[data-tab]')?.dataset.tab));
bindTabKeys($('tabs'), (name) => selectTab(name));
$('reportInsights').addEventListener('click', (e) => {
  const entryId = e.target.closest('[data-report-entry-id]')?.dataset.reportEntryId;
  if (entryId) { focusReportEntry(entryId); return; }
  const taskId = e.target.closest('[data-report-task-id]')?.dataset.reportTaskId;
  if (taskId) focusReportTodo(taskId);
});
$('reportProject').addEventListener('change', (e) => { reportFilter.projectId = e.target.value; reportsView.render(); });
$('reportTag').addEventListener('change', (e) => { reportFilter.tagId = e.target.value; reportsView.render(); });
$('reportFilterClear').addEventListener('click', () => { reportFilter = { projectId: '', tagId: '' }; reportsView.render(); });
$('reportGaps').addEventListener('click', (e) => {
  const hideDay = e.target.closest('[data-gaps-hide]')?.dataset.gapsHide;
  if (hideDay) {
    try { localStorage.setItem(GAPS_HIDDEN_KEY, hideDay); } catch {}
    $('reportGaps').innerHTML = '';
    return;
  }
  const gap = e.target.closest('[data-gap-start]');
  if (!gap) return;
  entriesView.openDialog({
    id: null, description: '', projectId: null, taskId: null,
    startedAt: gap.dataset.gapStart, endedAt: gap.dataset.gapEnd,
  });
});
$('tagShare').addEventListener('click', (e) => {
  const tag = e.target.closest('[data-report-tag]')?.dataset.reportTag;
  if (!tag) return;
  // 點標籤列就用它篩選整份報表，再點一次取消
  reportFilter.tagId = reportFilter.tagId === tag ? '' : tag;
  reportsView.render();
});
$('reportDueAlerts').addEventListener('click', (e) => {
  const taskId = e.target.closest('[data-report-task-id]')?.dataset.reportTaskId;
  if (taskId) focusReportTodo(taskId);
});

$('range').addEventListener('click', (e) => {
  const r = e.target.dataset.range;
  if (!r) return;
  if (r === 'back') { closeCustomRange(); return; }
  if (r === 'custom') { openCustomRange(); return; }
  range = r;
  rangeOffset = 0;
  customRangeOpen = false;
  syncRangeControls();
  reportsView.render();
});
$('rangePrev').addEventListener('click', () => { rangeOffset -= 1; reportsView.render(); });
$('rangeNext').addEventListener('click', () => { rangeOffset = Math.min(0, rangeOffset + 1); reportsView.render(); });
$('reportApplyRange').addEventListener('click', () => applyCustomRange('report'));

// 進頁預設本週
range = 'week';
document.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.range === 'week'));
initCollapse();
syncRangeControls();
todosView.reset();
schedules.reset();
calendarController = createCalendarController({
  root: $('p-calendar'), getSnapshot: () => S, getLocale: () => currentLocale,
  actions: {
    savePlan: (input) => db.upsertCalendarPlan(input),
    deletePlan: (id) => db.deleteCalendarPlan(id),
    startPlan: async (id) => {
      const plan = (await db.listCalendarPlans()).find((item) => item.id === id);
      if (!plan) throw new Error(translateText('calendar.deleted'));
      const timer = await db.getTimer();
      if (timer?.planId === id) { await load(); selectTab('timer'); return; }
      await flushManagementTimerNotes();
      const task = S.tasks.find((item) => item.id === plan.taskId);
      const taskId = task && (task.projectId || null) === plan.projectId ? task.id : null;
      await db.startTimer({ projectId: plan.projectId, taskId, description: plan.title, notes: '', tagIds: [], planId: id });
      timerCompleteChoice = false;
      timerNotesDirty = false;
      await load();
      selectTab('timer');
    },
    openEntry: (id) => { const entry = S.entries.find((item) => item.id === id); if (entry) entriesView.openDialog(entry); else selectTab('timer'); },
    openTask: (id) => focusReportTodo(id),
    refresh: () => load(),
  },
  editors: {
    mount: (textarea) => {
      const editor = mountMarkdownEditor(textarea, { mode: normalizeMarkdownEditorMode(S.settings.notesEditor), min: 160, preview: true, translate: (key) => translateText(`editor.${key}`) });
      markdownEditors.set(textarea, editor);
      return editor;
    },
    sync: (textarea) => syncMarkdownEditor(textarea),
    destroy: (textarea) => { markdownEditors.get(textarea)?.destroy(); markdownEditors.delete(textarea); },
  },
});
let dataRefreshTimeout = null;
let dataRefreshPending = Promise.resolve();
let listRefreshDeferred = false;

// 清單重繪會蓋掉列內正在編輯的內容，等使用者離開欄位再畫
function isEditingRenderedList() {
  if (projectsView.isEditingNote()) return true;
  const active = document.activeElement;
  return Boolean(active?.matches('input, textarea, select, [contenteditable="true"]')
    && active.closest('#todoTracker, #projList, #pjNoteList, #projectWorkspace, #todoList, #schList, #tagList, #entryList'));
}

/** 每分鐘看一次有沒有 Todo 進入最後一小時；正在輸入、展開備註、開著選單或焦點在清單裡就等下一分鐘 */
function refreshDueSoon() {
  const active = document.activeElement;
  const isBusy = document.querySelector('dialog[open], .export-menu[open]')
    || (document.hasFocus() && active?.matches('input, textarea, select, [contenteditable="true"]'));
  if (isBusy) return;
  const isInUse = (list) => list.contains(active) || Boolean(list.querySelector('.is-expanded, details[open]'));
  todosView.refreshDueSoon(isInUse);
  reportsView.refreshDueSoon(isInUse);
}

// popup、web 或其他分頁改了資料時同步畫面；自己的寫入已由 load() 畫過，比對後不會重畫
function scheduleDataRefresh() {
  clearTimeout(dataRefreshTimeout);
  dataRefreshTimeout = setTimeout(() => {
    dataRefreshPending = dataRefreshPending.catch(() => {}).then(async () => {
      const [projects, tags, tasks, entries, schedules, calendarPlans, timer, settings] = await Promise.all([
        db.listProjects({ includeArchived: true }), db.listTags(), db.listTasks(), db.listEntries(), db.listSchedules(), db.listCalendarPlans(), db.getTimer(), db.getSettings(),
      ]);
      const next = { projects, tags, tasks, entries, schedules, calendarPlans, timer, settings };
      const changed = (key) => JSON.stringify(next[key]) !== JSON.stringify(S[key]);
      const settingsChanged = changed('settings');
      const listsChanged = ['projects', 'tags', 'tasks', 'entries', 'schedules'].some(changed)
        || timer?.entryId !== S.timer?.entryId || timer?.startedAt !== S.timer?.startedAt;
      S = { ...S, ...next };
      currentLocale = resolveLocale(settings.language, getBrowserLocale());
      if (settingsChanged) {
        applyTheme(settings.theme);
        applyTranslations(document, currentLocale);
        renderAll();
        return;
      }
      calendarController.update(S);
      renderTimerTabState();
      if (!$('p-timer').hidden && !timerNotesDirty && !$('managementTimer').contains(document.activeElement)) renderTimer();
      if (!listsChanged && !listRefreshDeferred) return;
      listRefreshDeferred = isEditingRenderedList();
      if (!listRefreshDeferred) renderDataLists();
    }).catch(() => showToast(translateText('calendar.error.save')));
  }, 60);
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && Object.keys(changes).some((key) => db.isEntryStorageKey(key) || ['calendarPlans', 'projects', 'tags', 'tasks', 'schedules', 'timer', 'settings'].includes(key))) scheduleDataRefresh();
});
window.addEventListener('focus', scheduleDataRefresh);
document.addEventListener('focusout', () => { if (listRefreshDeferred) scheduleDataRefresh(); });

/* 點通知等外部導覽：background 寫入目標後打開管理頁，這裡負責跳過去 */
async function applyNavigation(nav) {
  if (!nav) return;
  await chrome.storage.local.remove(OPTIONS_NAV_KEY);
  if (nav.todoId && S.tasks.some((task) => task.id === nav.todoId)) focusReportTodo(nav.todoId);
  else selectTab(initialOptionsTab({ nav }));
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[OPTIONS_NAV_KEY]?.newValue) {
    dataRefreshPending.catch(() => {}).then(() => applyNavigation(changes[OPTIONS_NAV_KEY].newValue));
  }
});
load().then(async () => {
  const nav = (await chrome.storage.local.get(OPTIONS_NAV_KEY))[OPTIONS_NAV_KEY];
  let stored = null;
  try { stored = localStorage.getItem(OPTIONS_TAB_KEY); } catch {}
  if (nav) await applyNavigation(nav);
  else selectTab(initialOptionsTab({ hash: location.hash, stored }));
});
