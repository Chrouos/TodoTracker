import { groupCompletedTasks } from '../lib/workspace-history.js';
import { orderProjectNotes, splitNoteTitle } from '../lib/project-notes.js';
import * as db from '../lib/db.js';
import { applyTheme, normalizeTheme } from '../lib/theme.js';
import { createCalendarController } from './calendar.js';
import {
  applyTranslations,
  formatDisplayDate,
  formatCompactDuration,
  formatDisplayTime,
  formatDuration,
  getBrowserLocale,
  normalizeLanguagePreference,
  resolveLocale,
  translate,
} from '../lib/i18n.js';
import {
  addDays, fmtDate, fmtClock, startOfDay, localDateRange, activeRange, rangeControlState, currentWeekDateRange, dailySeries,
  runningSecondsSince, toLocalInput, fromLocalInput,
  clipEntryToRange, durationInRange, entryOverlapsRange, splitEntryByDay,
} from '../lib/time.js';
import { stackedBarSVG, lineSVG } from '../lib/charts.js';
import { initCollapse } from '../lib/collapse.js';
import { transitionHeight } from '../lib/height-transition.js';
import { childrenOf, flattenTree, rollup, pathOf, indentLabel } from '../lib/tree.js';
import { buildSummary, copyToClipboard } from '../lib/summary.js';
import { createToast } from '../lib/toast.js';
import { compareTodoTasks, dueTodoAlerts, flattenTodoTree, taskMetrics, entriesForTask, dueLabel, leadLabel, stampLabel, estimateHoursInput, estimateMinutesFromHours, estimateProgress, estimateSummary, withRunningEntry } from '../lib/tasks.js';
import { renderMarkdown, shouldShowMarkdownToggle } from '../lib/markdown.js';
import {
  TODO_PRIORITIES, TODO_STATUSES, filterTasks, normalizePriority, normalizeStatus,
  priorityLabel, statusLabel, taskCountLabel,
} from '../lib/todo-filter.js';
import { projectIdForTask, tasksForProject, sortTasksForManualEntry } from '../lib/entry-relations.js';
import { trackerLevel } from '../lib/todo-tracker.js';
import { backupReminder, backupSnoozeUntil } from '../lib/backup.js';
import { comparisonBounds, deltaPercent, reportRangeBounds, shiftRangeAnchor, trendDateBounds } from '../lib/report-range.js';
import { buildProjectShare, buildProjectTrendData, buildProjectDetailData, reportProjectColors } from '../lib/project-trend.js';
import { buildTodoTrackerData, syncTodoTrackerCollapseState } from '../lib/todo-tracker.js';
import {
  clearReportFocus,
  hasReportFocus,
  initialOptionsTab,
  OPTIONS_NAV_KEY,
  OPTIONS_TAB_KEY,
  OPTIONS_TABS,
  reportActionTarget,
  setReportFocus,
} from '../lib/report-navigation.js';
import { bindTabKeys, syncTabs } from '../lib/tabs.js';
import {
  buildProjectTaskMetrics,
  buildProjectHealthRows,
  buildReportActionItems,
  buildReportQuality,
  buildWorkspaceTodoProgress,
  buildTagShare,
  findUntrackedGaps,
  matchesReportFilter,
  NO_TAG,
} from '../lib/report-metrics.js';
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

function initializeMarkdownEditors(mode = db.DEFAULT_SETTINGS.notesEditor) {
  const editorMode = normalizeMarkdownEditorMode(mode);
  markdownEditors.forEach((editor, textarea) => {
    if (!document.contains(textarea)) { editor.destroy(); markdownEditors.delete(textarea); }
  });
  document.querySelectorAll('[data-markdown-editor-input]').forEach((textarea) => {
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
    button.textContent = expanded ? translateText('entry.collapseAll') : translateText('entry.expandAll');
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
  return shouldShowMarkdownToggle(content.textContent, content.scrollHeight, collapsedHeight);
}

/** 只寫 DOM：依量好的結果加上或拿掉展開按鈕 */
function applyMarkdownPreviewLength(preview, isLong, preserveExpanded = false) {
  const wasExpanded = preview.classList.contains('is-expanded');
  preview.classList.toggle('is-collapsible', isLong);
  let button = preview.querySelector('[data-markdown-toggle]');
  if (isLong && !button) {
    preview.insertAdjacentHTML('afterbegin', `<button type="button" class="btn-sm markdown-toggle markdown-toggle-top" data-markdown-toggle aria-expanded="false">${esc(translateText('entry.expandAll'))}</button>`);
    button = preview.querySelector('[data-markdown-toggle]');
  } else if (!isLong && button) {
    button.remove();
  }
  setMarkdownPreviewExpanded(preview, preserveExpanded && wasExpanded && isLong);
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
    measureNoteBodies();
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
});

let currentLocale = 'zh-TW';
let S = { projects: [], tags: [], tasks: [], entries: [], schedules: [], calendarPlans: [], timer: null, settings: db.DEFAULT_SETTINGS };
let calendarController = null;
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
function reportFilterOptions() {
  const { projectId, tagId } = reportFilter;
  const projectScope = !projectId ? null
    : projectId === UNCLASSIFIED ? new Set([''])
      : new Set([projectId, ...descendantSet(projectId)]);
  return { projectScope, tagId };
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
  renderReport();
  renderEntries();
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
  renderReport();
  renderEntries();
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
  if (!S.timer?.idleSince) return 0;
  const seconds = (Date.now() - new Date(S.timer.idleSince).getTime()) / 1000;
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

function renderAll() {
  renderTimerTabState();
  calendarController?.update(S);
  renderTimer(); renderReport(); renderProjects(); renderTodos(); renderSchedules();
  renderTags(); renderEntries(); renderSettings();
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
  $('mgTimerDescription').value = current.description || '';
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
  patchManagementTimer({ description: event.target.value });
});
$('mgTimerProject').addEventListener('change', async (event) => {
  await patchManagementTimer({ projectId: event.target.value || null, taskId: null });
  renderTimer();
});
$('mgTimerTask').addEventListener('change', async (event) => {
  await patchManagementTimer({ taskId: event.target.value || null });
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

/* ---------------- 報表 ---------------- */
function createReportChartSection(id, title) {
  const details = document.createElement('details');
  details.className = 'report-chart-collapse';
  details.dataset.reportChart = id;
  const summary = document.createElement('summary');
  summary.className = 'report-chart-title';
  summary.innerHTML = `<span class="mark">[-]</span><span>${esc(title)}</span>`;
  const body = document.createElement('div');
  body.className = 'report-chart-body';
  details.append(summary, body);
  return { details, body };
}

function wrapReportChartContent() {
  const wrap = document.querySelector('#byProject .project-trend-wrap');
  if (!wrap || wrap.querySelector('.report-chart-collapse')) return;

  const trend = document.createElement('div');
  trend.className = 'report-trend-body';
  [
    wrap.querySelector('.project-trend-toolbar'),
    wrap.querySelector('#projectTrend'),
    wrap.querySelector('#projectTrendTooltip'),
    wrap.querySelector('.trend-legend'),
    wrap.querySelector('#projectShare'),
    wrap.querySelector('#tagShare'),
    wrap.querySelector('#projectTrendDetail'),
  ].filter(Boolean).forEach((node) => trend.append(node));

  const tracker = createReportChartSection('tracker', translateText('report.todoTracker'));
  [wrap.querySelector('#todoTracker'), wrap.querySelector('#todoTrackerDetail')]
    .filter(Boolean).forEach((node) => tracker.body.append(node));

  wrap.replaceChildren(trend, tracker.details);
  bindReportChartCollapses();
}

function bindReportChartCollapses() {
  document.querySelectorAll('#byProject [data-report-chart]').forEach((details) => {
    const id = details.dataset.reportChart;
    const mark = details.querySelector('.report-chart-title .mark');
    const paintMark = () => { if (mark) mark.textContent = details.open ? '[-]' : '[+]'; };
    details.open = !reportChartCollapsed.has(id);
    paintMark();
    details.addEventListener('toggle', () => {
      if (details.open) reportChartCollapsed.delete(id);
      else reportChartCollapsed.add(id);
      paintMark();
    });
  });
}

function reportKpis(from, to) {
  const rows = S.entries.filter((e) => entryOverlapsRange(e, from, to) && reportMatches(e));
  const seconds = rows.reduce((s, e) => s + durationInRange(e, from, to), 0);
  const fromKey = fmtDate(from);
  const toKey = to ? fmtDate(new Date(to.getTime() - 1)) : null;
  const days = new Set(rows.flatMap((e) => splitEntryByDay(e)
    .map((part) => fmtDate(part.startedAt))
    .filter((date) => date >= fromKey && (!toKey || date <= toKey)))).size;
  // 計時中那段要停止才會存成紀錄；總時數算進去，筆數與平均只看已存的紀錄
  const now = new Date();
  const running = runningSecondsSince(reportTimer(), from, to && to < now ? to : now);
  return { seconds: seconds + running, count: rows.length, average: rows.length ? seconds / rows.length : 0, days };
}

// 數字和單位分開，單位才能縮小變淡
const kpiDurationHtml = (seconds) => esc(fmtShort(seconds)).replace(/\D+/g, (unit) => `<span class="kpi-unit">${unit}</span>`);

function renderKpiDeltas(from, to) {
  const bounds = comparisonBounds(range, { from, to }, new Date());
  const current = bounds && reportKpis(bounds.current.from, bounds.current.to);
  const previous = bounds && reportKpis(bounds.previous.from, bounds.previous.to);
  [['kTimeDelta', 'seconds'], ['kCountDelta', 'count'], ['kAvgDelta', 'average'], ['kDaysDelta', 'days']].forEach(([id, key]) => {
    const delta = bounds ? deltaPercent(current[key], previous[key]) : null;
    if (delta === null) $(id).textContent = '';
    else if (delta === 0) $(id).textContent = translateText('report.noChange');
    else $(id).innerHTML = `<span class="kpi-delta-${delta > 0 ? 'up' : 'down'}">${delta > 0 ? '▲' : '▼'} ${Math.abs(delta)}%</span> ${esc(translateText('report.vsPrevious'))}`;
  });
}

function renderReportKpis(from, to) {
  const kpis = reportKpis(from, to);
  $('kTime').innerHTML = kpiDurationHtml(kpis.seconds);
  $('kCount').textContent = kpis.count;
  if (kpis.count) $('kAvg').innerHTML = kpiDurationHtml(kpis.average); else $('kAvg').textContent = '—';
  $('kDays').textContent = kpis.days;
  renderKpiDeltas(from, to);
}

// 總時數含計時中的時間，開著報表時每分鐘更新
setInterval(() => {
  renderIdleBanner();
  if (S.timer && !$('p-report').hidden) renderReportKpis(rangeStart(), rangeEnd());
}, 60000);

function renderReportFilters() {
  const projectOptions = [
    `<option value="">${esc(translateText('report.allProjects'))}</option>`,
    ...flattenTree(S.projects).map((p) => `<option value="${esc(p.id)}">${esc(indentLabel(p.name, p.depth))}</option>`),
    `<option value="${UNCLASSIFIED}">${esc(translateText('todo.unclassified'))}</option>`,
  ];
  const tagOptions = [
    `<option value="">${esc(translateText('report.allTags'))}</option>`,
    ...S.tags.map((tag) => `<option value="${esc(tag.id)}">${esc(tag.name)}</option>`),
    `<option value="${NO_TAG}">${esc(translateText('report.noTag'))}</option>`,
  ];
  // 選的專案或標籤被刪掉了就回到全部
  if (reportFilter.projectId && reportFilter.projectId !== UNCLASSIFIED && !S.projects.some((p) => p.id === reportFilter.projectId)) reportFilter.projectId = '';
  if (reportFilter.tagId && reportFilter.tagId !== NO_TAG && !S.tags.some((tag) => tag.id === reportFilter.tagId)) reportFilter.tagId = '';
  $('reportProject').innerHTML = projectOptions.join('');
  $('reportProject').value = reportFilter.projectId;
  $('reportTag').innerHTML = tagOptions.join('');
  $('reportTag').value = reportFilter.tagId;
  $('reportTag').hidden = !S.tags.length && reportFilter.tagId !== NO_TAG;
  $('reportProject').classList.toggle('is-active', Boolean(reportFilter.projectId));
  $('reportTag').classList.toggle('is-active', Boolean(reportFilter.tagId));
  $('reportFilterClear').hidden = !reportFilterActive();
}

function renderReportGaps(from, to) {
  const mount = $('reportGaps');
  const day = fmtDate(from);
  let hiddenDay = null;
  try { hiddenDay = localStorage.getItem(GAPS_HIDDEN_KEY); } catch {}
  // 只看單日；有篩選時其他專案的時間看起來會像空檔，所以不提示
  const singleDay = range === 'today' || (range === 'custom' && to && fmtDate(new Date(to.getTime() - 1)) === day);
  if (!singleDay || reportFilterActive() || hiddenDay === day) { mount.innerHTML = ''; return; }
  const dayEntries = S.entries.filter((e) => entryOverlapsRange(e, from, to));
  const timer = S.timer && new Date(S.timer.startedAt) < (to || new Date()) ? S.timer : null;
  const gaps = findUntrackedGaps(dayEntries, from, { now: new Date(), timer });
  if (!gaps.length) { mount.innerHTML = ''; return; }
  const total = gaps.reduce((sum, gap) => sum + gap.seconds, 0);
  mount.innerHTML = `<section class="report-gaps" aria-label="${esc(translateText('report.gaps'))}">
    <div class="report-gaps-head">
      <strong>${esc(translateText('report.gaps'))}</strong>
      <span class="cap">${esc(translateText('report.gapsSummary', { count: gaps.length, duration: fmtShort(total) }))}</span>
      <span class="grow"></span>
      <button type="button" class="btn-sm btn-ghost" data-gaps-hide="${esc(day)}">${esc(translateText('report.gapsHide'))}</button>
    </div>
    <p class="cap">${esc(translateText('report.gapsHint'))}</p>
    ${gaps.map((gap) => `<button type="button" class="report-gap" data-gap-start="${esc(gap.startedAt)}" data-gap-end="${esc(gap.endedAt)}">
      <span class="num">${esc(displayClock(gap.startedAt))}–${esc(displayClock(gap.endedAt))}</span>
      <span class="report-gap-length num">${esc(fmtShort(gap.seconds))}</span>
      <span class="report-gap-action">${esc(translateText('report.gapFill'))} ›</span>
    </button>`).join('')}
  </section>`;
}

function renderReport() {
  renderRangeStep();
  renderReportFilters();
  const rows = inRange();
  const from = rangeStart();
  const to = rangeEnd();
  renderReportKpis(from, to);
  renderDueAlerts();
  renderReportGaps(from, to);
  renderReportInsights(rows, from, to);

  // 融合專案分配與每日趨勢：區間太短就往前補，才看得出趨勢
  const today = startOfDay();
  const customBounds = range === 'custom' ? localDateRange(customRange.from, customRange.to) : null;
  const quickBounds = range === 'today' || range === 'week'
    ? trendDateBounds(range, rangeAnchor(), S.settings.weekStartsOn)
    : null;
  const lineFrom = customBounds
    ? customBounds.from
    : quickBounds?.from
      ?? (range === 'month' ? from : new Date(today.getTime() - 29 * 864e5));
  const lineTo = customBounds
    ? new Date(customBounds.to.getTime() - 864e5)
    : rangeOffset < 0 && range !== 'today'
      ? new Date(to.getTime() - 864e5)   // 過去的週、月要畫到最後一天
      : quickBounds?.to ?? new Date();
  const trendEndExclusive = new Date(lineTo.getTime() + 864e5);
  const trendEntries = S.entries.filter((e) => entryOverlapsRange(e, lineFrom, trendEndExclusive) && reportMatches(e));
  const trackerEntries = S.entries.filter((e) => e.endedAt && !e.deletedAt && reportMatches(e));
  const series = dailySeries(
    trendEntries,
    lineFrom, lineTo, db.durationSec,
  );
  const trendDates = series.map((day) => day.date);
  renderProjectTrend(trendEntries, trendDates, trackerEntries);
}

function renderDueAlerts() {
  const mount = $('reportDueAlerts');
  if (!mount) return;
  const today = fmtDate(new Date().toISOString());
  const all = dueTodoAlerts(reportTasks(), today, Number.MAX_SAFE_INTEGER, 3);
  const visible = all.slice(0, 3);
  const overdueCount = all.filter((task) => task.alertKind === 'overdue').length;
  const todayCount = all.filter((task) => task.alertKind === 'today').length;
  if (!visible.length) {
    mount.innerHTML = '';
    return;
  }
  const counts = [
    overdueCount ? translateText('report.dueAlertsOverdue', { count: overdueCount }) : '',
    todayCount ? translateText('report.dueAlertsToday', { count: todayCount }) : '',
  ].filter(Boolean).join(' · ');
  const rows = visible.map((task) => {
    const project = task.projectId && S.projects.find((item) => item.id === task.projectId);
    const projectLabel = project ? pathOf(S.projects, project.id).join(' / ') : '';
    const title = task.title?.trim() || translateText('report.dueAlertsNoTitle');
    const due = `${slashDate(task.dueDate)}${task.dueTime ? ` ${task.dueTime}` : ''}`;
    return `<button type="button" class="report-due-alert report-due-alert-${task.alertKind}" data-report-task-id="${esc(task.id)}">
      <span class="report-due-alert-main"><strong>${esc(title)}</strong>${projectLabel ? `<span class="sub">${esc(projectLabel)}</span>` : ''}</span>
      <span class="report-due-alert-meta"><span class="badge report-due-alert-badge">${esc(dueLabel(task, false, currentLocale))}</span><span class="report-due-alert-date">${esc(due)}</span></span>
    </button>`;
  }).join('');
  const more = all.length > visible.length
    ? `<span class="cap">${translateText('report.dueAlertsMore', { count: all.length - visible.length })}</span>`
    : '';
  mount.innerHTML = `<section class="report-due-alerts">
    <div class="report-due-alerts-head"><div class="report-due-alerts-title"><span class="report-due-alerts-mark" aria-hidden="true">!</span><div><strong>${translateText('report.dueAlerts')}</strong><span class="cap">${translateText('report.dueAlertsHint')}</span></div></div>
      <span class="report-due-alerts-summary cap">${counts}</span></div>
    <div class="report-due-alert-list">${rows}</div>
    ${more}
  </section>`;
}

/* ---------------- 專案趨勢（完整資料 + highlight） ---------------- */

let highlightProjectId = null;

let projectTrendState = null;
let projectTrendSource = null;
let reportChartCollapsed = new Set();
let todoTrackerState = null;
let todoTrackerSource = null;
let todoTrackerSelectedId = null;
let todoTrackerFilter = 'worked';
let todoTrackerViewStart = null;
let todoTrackerRefreshTimer = null;
let todoTrackerHoveredTarget = null;
let todoTrackerCollapsedIds = new Set();
let todoTrackerKnownIds = new Set();
let todoFocusId = null;

function sameTrendProject(left, right) {
  return (left || null) === (right || null);
}

function trendOverview() {
  if (!projectTrendState) return '';
  const total = projectTrendState.dailyTotals.reduce((sum, value) => sum + value, 0);
  const activeDays = projectTrendState.dailyTotals.filter((value) => value > 0).length;
  return total
    ? `<strong>${esc(translateText('report.rangeTotal', { days: projectTrendState.dates.length, duration: fmtShort(total) }))}</strong><br><span>${esc(translateText('report.activeDayAverage', { duration: fmtShort(total / activeDays) }))}</span>`
    : translateText('report.noProjectTime');
}

function trendSummary(date, projectId = null) {
  if (!projectTrendState) return '';
  const index = projectTrendState.dates.indexOf(date);
  if (index < 0) return '';
  const total = projectTrendState.dailyTotals[index] || 0;
  const details = projectTrendState.detailsByDate[index] || [];
  const selected = projectId === null
    ? null
    : details.find((item) => sameTrendProject(item.id, projectId));
  const rows = details.length
    ? details.map((item) => {
        const pct = total ? Math.round((item.seconds / total) * 100) : 0;
        return `${esc(item.name)} ${fmtShort(item.seconds)} (${pct}%)`;
      }).join(' · ')
    : translateText('report.noProjectTime');
  const selectedText = selected
    ? `<strong>${esc(selected.name)} ${fmtShort(selected.seconds)} (${total ? Math.round((selected.seconds / total) * 100) : 0}%)</strong><br>`
    : '';
  return `${selectedText}<strong>${esc(slashDate(date))}</strong> · ${esc(translateText('report.dailyTotal', { duration: fmtShort(total) }))}<br><span>${rows}</span>`;
}

function setTrendHover(date, projectId = null) {
  document.querySelectorAll('#byProject [data-trend-date]').forEach((element) => {
    element.classList.toggle('is-hovered', Boolean(date) && element.dataset.trendDate === date);
    element.classList.toggle('is-project-hovered', Boolean(projectId)
      && sameTrendProject(element.dataset.projectId, projectId));
  });
  document.querySelectorAll('#byProject [data-project-id]').forEach((element) => {
    element.classList.toggle('is-project-hovered', Boolean(projectId)
      && sameTrendProject(element.dataset.projectId, projectId));
  });
  const tooltip = $('projectTrendTooltip');
  if (tooltip) tooltip.innerHTML = date ? trendSummary(date, projectId) : trendOverview();
}

function applyTrendHighlight() {
  const projectId = highlightProjectId || null;
  document.querySelectorAll('#byProject [data-project-id]').forEach((element) => {
    const active = Boolean(projectId) && sameTrendProject(element.dataset.projectId, projectId);
    element.classList.toggle('is-highlighted', active);
    element.classList.toggle('is-dimmed', Boolean(projectId) && !active);
  });
  document.querySelectorAll('#byProject [data-trend-project]').forEach((button) => {
    const active = sameTrendProject(button.dataset.trendProject, projectId);
    button.classList.toggle('is-active', active);
    button.classList.toggle('is-dimmed', Boolean(projectId) && !active);
    button.setAttribute('aria-pressed', String(active));
  });
}

function renderTrendDetails(projectId) {
  const box = $('projectTrendDetail');
  if (!box || !projectTrendSource) return;
  if (!projectId) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }

  const detail = buildProjectDetailData({
    ...projectTrendSource,
    projects: S.projects,
    tasks: S.tasks,
    projectId,
    durationSec: db.durationSec,
  });
  const project = S.projects.find((item) => item.id === projectId);
  if (!project) return;
  const projectPath = pathOf(S.projects, project.id).join(' / ');
  const maxProjectSeconds = Math.max(...detail.projectSeries.map((series) => series.seconds), 0);
  const projectMarkup = detail.projectSeries.map((series) => {
    const seriesProject = S.projects.find((item) => item.id === series.id);
    const seriesPath = seriesProject ? pathOf(S.projects, seriesProject.id).join(' / ') : series.name;
    const width = maxProjectSeconds ? Math.max(4, Math.round((series.seconds / maxProjectSeconds) * 100)) : 0;
    return `<div class="trend-detail-project-row" role="listitem">
      <div class="trend-detail-project-name"><span class="trend-detail-project-color" style="--project-color:${esc(series.color)}"></span><div><strong>${esc(series.name)}</strong><div class="sub">${esc(seriesPath)}</div></div></div>
      <div class="trend-detail-project-track"><span class="trend-detail-project-bar" style="--bar-width:${width}%;--project-color:${esc(series.color)}"></span></div>
      <span class="num trend-detail-project-time">${fmtShort(series.seconds)}</span>
    </div>`;
  }).join('');

  box.hidden = false;
  box.innerHTML = `<div class="trend-detail-head">
    <div><strong>${esc(project.name)} ${translateText('report.detail')}</strong><div class="sub">${esc(projectPath)} · ${translateText('project.includesChildren')}</div></div>
    <button type="button" class="btn-sm" data-trend-detail-close>${translateText('common.collapse')}</button>
  </div>
  <div class="trend-detail-kpis">
    <span class="badge">${fmtShort(detail.totalSeconds)} ${translateText('report.totalWork')}</span>
    <span class="badge">${detail.tasksDone}/${detail.tasksTotal} ${translateText('report.todoCompleted')}</span>
  </div>
  <div class="trend-detail-project-chart" role="list" aria-label="${esc(translateText('project.includesChildren'))}">${projectMarkup || `<div class="empty">${translateText('report.noEntriesInRange')}</div>`}</div>`;
}

function todoStatusLabel(status) {
  return statusLabel(status, currentLocale);
}

/** 預估與實際：區間內結案的預估 Todo 準不準，以及還沒做完就已經超出預估的 Todo */
function reportEstimateMarkup(tasks, from, to) {
  const summary = estimateSummary(tasks, workedEntries(), { from, to });
  if (!summary.estimatedCount) return '';
  const done = summary.done.count
    ? translateText('report.estimateDone', {
      count: summary.done.count,
      worked: fmtShort(summary.done.workedSeconds),
      estimate: fmtShort(summary.done.estimateSeconds),
      percent: summary.done.percent,
    })
    : translateText('report.estimateNoneDone');
  const over = summary.overActive.slice(0, 3).map(({ task, progress }) =>
    `<button type="button" class="report-action-detail" data-report-task-id="${esc(task.id)}">${esc(task.title)} · ${esc(translateText('todo.estimateOver', { duration: fmtShort(progress.overSeconds) }))}</button>`).join('');
  const rest = summary.overActive.length - Math.min(3, summary.overActive.length);
  return `<section class="report-estimates" aria-label="${esc(translateText('report.estimates'))}">
    <div class="report-section-heading"><strong>${esc(translateText('report.estimates'))}</strong></div>
    <p class="report-estimate-line">${esc(done)}</p>
    ${summary.overActive.length ? `<p class="report-estimate-line is-over">${esc(translateText('report.estimateOverCount', { count: summary.overActive.length }))}</p>
    <div class="report-action-details">${over}${rest > 0 ? `<div>${translateText('report.moreCount', { count: rest })}</div>` : ''}</div>` : ''}
  </section>`;
}

function renderReportInsights(rows, from = rangeStart(), to = rangeEnd()) {
  const mount = $('reportInsights');
  if (!mount) return;
  const clippedRows = rows.map((entry) => clipEntryToRange(entry, from, to)).filter(Boolean);
  const tasks = reportTasks();
  const quality = buildReportQuality(clippedRows, tasks, fmtDate(new Date().toISOString()));
  const metrics = buildProjectTaskMetrics(tasks, clippedRows, fmtDate(new Date().toISOString()));
  const actionItems = buildReportActionItems(quality);
  const healthRows = buildProjectHealthRows(metrics);
  const todoProgress = buildWorkspaceTodoProgress(metrics);
  const actionLabels = {
    overdue: 'report.action.overdue',
    unclassified: 'report.action.unclassified',
    clear: 'report.action.clear',
  };
  const statusLabels = {
    '進行中': 'report.projectStatus.inProgress',
    '逾期': 'report.projectStatus.overdue',
    '進度偏低': 'report.projectStatus.lowProgress',
    '週期偏長': 'report.projectStatus.longCycle',
    '已完成': 'report.projectStatus.done',
  };
  const projectLabel = (projectId) => {
    const project = projectId && S.projects.find((item) => item.id === projectId);
    return project ? pathOf(S.projects, project.id).join(' / ') : translateText('todo.unclassified');
  };
  const actionValue = (item) => {
    if (item.kind === 'overdue') return translateText('report.actionCount.todos', { count: item.value });
    if (item.kind === 'clear') return '✓';
    return fmtShort(item.value);
  };
  const issueEntryIds = {
    unclassified: quality.unclassifiedEntryIds,
  };
  const actionDetails = (item) => {
    const target = reportActionTarget(item.kind);
    const ids = target?.type === 'entry'
      ? issueEntryIds[item.kind]
      : target?.type === 'todo' ? quality.overdueTaskIds : null;
    if (!ids?.length) return '';
    const details = target.type === 'entry'
      ? rows.filter((entry) => ids.includes(entry.id)).slice(0, 2).map((entry) =>
        `<button type="button" class="report-action-detail" data-report-entry-id="${esc(entry.id)}">${esc(entry.description || translateText('common.unnamedWork'))} · ${esc(slashDate(fmtDate(entry.startedAt)))} · ${esc(fmtShort(durationInRange(entry, from, to)))}</button>`
      ).join('')
      : ids.map((id) => S.tasks.find((task) => task.id === id)).filter(Boolean).slice(0, 2).map((task) =>
        `<button type="button" class="report-action-detail" data-report-task-id="${esc(task.id)}">${esc(task.title)} · ${translateText('todo.dueDate')} ${esc(task.dueDate ? slashDate(task.dueDate) : translateText('common.notSet'))}</button>`
      ).join('');
  const matchingCount = target.type === 'entry'
      ? rows.filter((entry) => ids.includes(entry.id)).length
      : ids.filter((id) => S.tasks.some((task) => task.id === id)).length;
    const rest = matchingCount - Math.min(2, matchingCount);
    return details + (rest > 0 ? `<div>${translateText('report.moreCount', { count: rest })}</div>` : '');
  };
  const todoStatusCounts = tasks.reduce((summary, task) => {
    if (task.status === 'archived') return summary;
    if (task.status === 'done') summary.done += 1;
    else if (task.status === 'doing') summary.doing += 1;
    else summary.todo += 1;
    return summary;
  }, { done: 0, doing: 0, todo: 0 });
  const statusItem = actionItems[0];
  const allTodosDone = statusItem.kind === 'clear'
    && todoProgress.total > 0
    && todoProgress.done === todoProgress.total;
  const statusLabel = allTodosDone
    ? translateText('report.projectStatus.done')
    : statusItem.kind === 'clear'
      ? translateText('report.statusGood')
    : statusItem.tone === 'danger' ? translateText('report.needsWork') : translateText('report.needsOrganizing');
  const statusDetail = statusItem.kind === 'clear'
    ? translateText('report.noIssues')
    : translateText('report.topPriority', { label: translateText(actionLabels[statusItem.kind]) });
  const todoSegments = [
    { label: translate(currentLocale, 'report.completed'), value: todoProgress.done, kind: 'done' },
    { label: translateText('report.inProgress'), value: todoStatusCounts.doing, kind: 'doing' },
    { label: translateText('todo.status.todo'), value: todoStatusCounts.todo, kind: 'todo' },
  ];
  const completionRate = todoProgress.total
    ? `${Math.round((todoProgress.done / todoProgress.total) * 100)}%`
    : '—';
  const progressLabel = todoSegments.map((segment) => `${segment.label} ${segment.value}`).join(' · ');
  const todoProgressBar = `<div class="report-status-bar" role="img" aria-label="${esc(progressLabel)}" title="${esc(progressLabel)}">${todoSegments
    .filter((segment) => segment.value > 0)
    .map((segment) => `<span class="report-status-bar-${segment.kind}" style="flex-grow:${segment.value}"></span>`).join('')}</div>`;
  const statusMetrics = [
    { label: translate(currentLocale, 'report.completed'), value: `${todoProgress.done} / ${todoProgress.total}`, tone: 'success' },
    { label: translateText('report.inProgress'), value: todoStatusCounts.doing, tone: 'info' },
    { label: translateText('todo.status.todo'), value: todoStatusCounts.todo, tone: 'muted' },
    { label: translateText('report.overdue'), value: quality.overdueTodoCount, tone: quality.overdueTodoCount ? 'danger' : 'muted' },
  ].map((item) => `<div class="report-status-metric report-status-metric-${item.tone}"><span>${esc(item.label)}</span><strong class="num">${esc(item.value)}</strong></div>`).join('');
  // 逾期已經在上方的截止提醒列出，這裡只放資料品質問題
  const attentionItems = actionItems.filter((item) => !['overdue', 'clear'].includes(item.kind));
  const actionMarkup = attentionItems.map((item) => `
    <div class="report-action report-action-${item.tone}">
      <span class="report-action-label">${esc(translateText(actionLabels[item.kind]))}</span>
      <strong>${esc(actionValue(item))}</strong>
      <span class="report-action-hint">${item.kind === 'clear' ? translateText('report.canContinue') : translateText('report.organize')}</span>
      ${actionDetails(item) ? `<div class="report-action-details">${actionDetails(item)}</div>` : ''}
    </div>`).join('');
  const attentionMarkup = !attentionItems.length ? '' : `
  <section class="report-attention" aria-label="${esc(translateText('report.attention'))}">
    <div class="report-section-heading"><strong>${translateText('report.attention')}</strong></div>
    <div class="report-action-grid">${actionMarkup}</div>
  </section>`;
  const projectMarkup = healthRows.length
    ? healthRows.map((row) => {
      const label = projectLabel(row.projectId);
      const project = row.projectId && S.projects.find((item) => item.id === row.projectId);
      const projectColor = /^#[0-9a-f]{6}$/i.test(project?.color || '') ? project.color : '#9a9898';
      const percentage = Math.round(Math.max(0, Math.min(1, row.completionRate)) * 100);
      const progressTooltip = `Todo ${row.done} / ${row.total} · ${translateText('report.completionRate')} ${percentage}% · ${translateText('report.overdue')} ${row.overdue}`;
      return `<div class="report-project-row">
        <div class="report-project-name">
          <span class="report-project-color" style="--project-color:${projectColor}" aria-hidden="true"></span>
          <span class="report-project-name-text" title="${esc(label)}">${esc(label)}</span>
        </div>
        <span class="report-project-status report-project-status-${row.tone}">${esc(translateText(statusLabels[row.status] || 'report.projectStatus.inProgress'))}</span>
        <div class="report-project-progress" tabindex="0" role="img" aria-label="${esc(progressTooltip)}" data-report-project-tooltip="${esc(progressTooltip)}">
          ${row.total <= 10
            ? `<span class="report-project-pips">${Array.from({ length: row.total }, (_, index) => `<i${index < row.done ? ' class="is-done"' : ''}></i>`).join('')}</span>`
            : `<span class="report-project-track"><span style="--bar-width:${percentage}%"></span></span>`}
          <span class="report-project-count num">${row.done} / ${row.total}</span>
        </div>
        <span class="report-project-work num${row.workedSeconds ? '' : ' is-empty'}">${row.workedSeconds ? fmtShort(row.workedSeconds) : '—'}</span>
      </div>`;
    }).join('')
    : `<div class="report-empty">${translateText('report.noTodoPerformance')}</div>`;
  mount.innerHTML = `<div class="report-status">
    <div class="report-status-overview">
      <div class="report-status-rate"><strong class="num">${completionRate}</strong><span class="cap">${translateText('report.completionRate')}</span></div>
      <div class="report-status-copy">
        <span class="cap">${translateText('report.workspaceStatus')}</span>
        <strong class="report-status-label report-status-${statusItem.tone}">${statusLabel}</strong>
      </div>
    </div>
    <div class="report-status-side">
      <span class="report-status-detail">${statusDetail}</span>
      <div class="report-status-metrics" aria-label="${esc(translateText('report.todoHealth'))}">${statusMetrics}</div>
    </div>
    ${todoProgressBar}
  </div>
  ${attentionMarkup}
  ${reportEstimateMarkup(tasks, from, to)}
  <section class="report-projects" aria-label="${esc(translateText('report.projectStatus'))}">
    <div class="report-section-heading"><strong>${translateText('report.projectStatus')}</strong><span class="cap">${translateText('report.projectStatusHint')}</span></div>
    <div class="report-project-list">${projectMarkup}</div>
  </section>
  `;
}

function todoTrackerColor(project) {
  return /^#[0-9a-f]{6}$/i.test(project?.color || '') ? project.color : '#6faed0';
}

function todoTrackerDateTime(value) {
  return value ? `${fmtDate(value)} ${fmtClock(value)}` : translateText('todo.inProgressUpdating');
}

function todoTrackerDateRange(item) {
  const start = shortDate(fmtDate(item.openedAt));
  const end = shortDate(fmtDate(item.endedAt || new Date()));
  return `${start} ～ ${end}`;
}

function renderTodoTrackerDetail() {
  const box = $('todoTrackerDetail');
  if (!box || !todoTrackerState) return;
  const item = todoTrackerState.items.find((candidate) => candidate.id === todoTrackerSelectedId);
  if (!item) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }

  const task = S.tasks.find((candidate) => candidate.id === item.id);
  const project = item.projectId && S.projects.find((candidate) => candidate.id === item.projectId);
  const projectPath = project ? pathOf(S.projects, project.id).join(' / ') : translateText('project.uncategorized');
  const entries = item.entries.length
    ? item.entries.map((entry) => `<div class="todo-tracker-entry">
        <span class="num mute">${fmtDate(entry.startedAt)}<br>${fmtClock(entry.startedAt)}–${fmtClock(entry.endedAt)}</span>
        <div class="grow"><strong>${esc(entry.description || translateText('entry.entry'))}</strong><div class="sub">${fmtDate(entry.startedAt)} → ${fmtDate(entry.endedAt)}</div>${entry.notes ? renderMarkdownPreview(entry.notes) : ''}</div>
        <span class="num">${fmtShort(entry.seconds)}</span>
      </div>`).join('')
    : `<div class="empty">${translateText('report.noActualEntries')}</div>`;

  box.hidden = false;
  box.innerHTML = `<div class="todo-tracker-detail-head">
    <div><strong>${esc(item.title)}</strong><div class="sub">${esc(projectPath)}</div></div>
    <button type="button" class="btn-sm" data-todo-tracker-close>${translateText('common.close')}</button>
  </div>
  <div class="todo-tracker-detail-kpis">
    <span class="badge">${esc(todoStatusLabel(item.status))}</span>
    <span class="badge">${translateText('report.opened')} ${esc(todoTrackerDateTime(item.openedAt))}</span>
    <span class="badge">${translateText('report.closed')} ${esc(todoTrackerDateTime(item.endedAt))}</span>
    <span class="badge">${translateText('report.crossDays', { count: item.lifecycleDays })}</span>
    <span class="badge">${translateText('report.workedDays', { count: item.workedDays })}</span>
    <span class="badge">${fmtShort(item.trackedSeconds)} ${translateText('report.totalWork')}</span>
  </div>
  ${task?.notes ? `<div class="todo-tracker-detail-notes">${renderMarkdownPreview(task.notes)}</div>` : ''}
  <div class="todo-tracker-detail-section"><strong>${translateText('report.actualWork')} (${translateText('report.entryCount', { count: item.entries.length })})</strong></div>
  <div class="todo-tracker-entry-list">${entries}</div>`;
  initializeMarkdownPreviews(box);
}

function stopTodoTrackerRefresh() {
  clearInterval(todoTrackerRefreshTimer);
  todoTrackerRefreshTimer = null;
}

function startTodoTrackerRefresh() {
  stopTodoTrackerRefresh();
  todoTrackerRefreshTimer = setInterval(() => {
    if (!todoTrackerSource) return;
    renderTodoTracker(todoTrackerSource.entries, undefined, { restartTimer: false });
  }, 60000);
}

function todoTrackerFilterItems(items, visibleDateIndex) {
  if (todoTrackerFilter === 'worked') {
    return items.filter((item) => item.workedDates.some((date) => visibleDateIndex.has(date)));
  }
  if (todoTrackerFilter === 'done') return items.filter((item) => item.status === 'done');
  if (todoTrackerFilter === 'all') return items;
  return items.filter((item) => item.status !== 'done');
}

function todoTrackerDatesThroughToday(dates) {
  if (!dates.length) return dates;
  const result = [...dates];
  const today = fmtDate(new Date());
  const cursor = new Date(`${result[result.length - 1]}T00:00:00`);
  const end = new Date(`${today}T00:00:00`);
  while (cursor < end) {
    cursor.setDate(cursor.getDate() + 1);
    result.push(fmtDate(cursor));
  }
  return result;
}

function todoTrackerVisibleDays(mount, totalDays) {
  const labelWidth = window.innerWidth <= 700 ? 160 : 220;
  const availableWidth = Math.max(1, (mount?.clientWidth || 760) - labelWidth);
  return Math.min(totalDays, Math.max(5, Math.floor(availableWidth / 72)));
}

function todoTrackerDefaultStart(dates, visibleDays) {
  const todayIndex = dates.indexOf(fmtDate(new Date()));
  const endIndex = todayIndex >= 0 ? todayIndex : dates.length - 1;
  return Math.max(0, Math.min(Math.max(0, dates.length - visibleDays), endIndex - visibleDays + 1));
}

function todoTrackerRangeLabel(start, end) {
  return `${start.replaceAll('-', '/')} ～ ${end.replaceAll('-', '/')}`;
}

function hideTodoTrackerTooltip() {
  todoTrackerHoveredTarget?.classList.remove('is-hovered');
  todoTrackerHoveredTarget = null;
  const tooltip = $('todoTrackerHoverTooltip');
  if (!tooltip) return;
  tooltip.hidden = true;
  tooltip.classList.remove('is-visible');
}

function showTodoTrackerTooltip(target) {
  const tooltip = $('todoTrackerHoverTooltip');
  if (!tooltip || !target) return;
  if (todoTrackerHoveredTarget && todoTrackerHoveredTarget !== target) {
    todoTrackerHoveredTarget.classList.remove('is-hovered');
  }
  todoTrackerHoveredTarget = target;
  target.classList.add('is-hovered');
  tooltip.innerHTML = `<strong>${esc(target.dataset.todoTrackerTitle || '')}</strong><br>${esc(target.dataset.todoTrackerDate || '')} · ${esc(target.dataset.todoTrackerDuration || translateText('report.hasWorkEntries'))}`;
  tooltip.hidden = false;
  tooltip.classList.add('is-visible');

  const rect = target.getBoundingClientRect();
  const gap = 8;
  const padding = 8;
  const tooltipRect = tooltip.getBoundingClientRect();
  const left = Math.max(padding, Math.min(rect.left, window.innerWidth - tooltipRect.width - padding));
  const fitsBelow = rect.bottom + gap + tooltipRect.height <= window.innerHeight - padding;
  const top = fitsBelow
    ? rect.bottom + gap
    : Math.max(padding, rect.top - gap - tooltipRect.height);
  tooltip.style.left = `${Math.round(left)}px`;
  tooltip.style.top = `${Math.round(top)}px`;
}

function repositionTodoTrackerTooltip() {
  if (todoTrackerHoveredTarget?.isConnected) showTodoTrackerTooltip(todoTrackerHoveredTarget);
}

function renderTodoTracker(entries, dates, { restartTimer = true } = {}) {
  const mount = $('todoTracker');
  if (!mount) return;
  hideTodoTrackerTooltip();
  const initialData = buildTodoTrackerData({
    tasks: S.tasks,
    entries,
    dates,
    now: new Date(),
    durationSec: db.durationSec,
    untitled: translateText('report.dueAlertsNoTitle'),
  });
  const trackerDates = todoTrackerDatesThroughToday(initialData.dates);
  const data = trackerDates.length === initialData.dates.length
    ? initialData
    : buildTodoTrackerData({
      tasks: S.tasks,
      entries,
      dates: trackerDates,
      now: new Date(),
      durationSec: db.durationSec,
      untitled: translateText('report.dueAlertsNoTitle'),
  }, currentLocale);
  todoTrackerState = data;
  todoTrackerSource = { entries };
  const collapseState = syncTodoTrackerCollapseState(todoTrackerCollapsedIds, todoTrackerKnownIds, data.items);
  todoTrackerCollapsedIds = collapseState.collapsedIds;
  todoTrackerKnownIds = collapseState.knownIds;
  const visibleDays = todoTrackerVisibleDays(mount, data.dates.length);
  if (todoTrackerViewStart === null) todoTrackerViewStart = todoTrackerDefaultStart(data.dates, visibleDays);
  todoTrackerViewStart = Math.max(0, Math.min(data.dates.length - visibleDays, todoTrackerViewStart));
  const visibleDates = data.dates.slice(todoTrackerViewStart, todoTrackerViewStart + visibleDays);
  const viewEnd = addDays(new Date(`${visibleDates[visibleDates.length - 1]}T00:00:00`), 1);
  const visibleDateIndex = new Map(visibleDates.map((date, index) => [date, index]));
  const visibleItems = todoTrackerFilterItems(data.items, visibleDateIndex);
  if (todoTrackerSelectedId && !visibleItems.some((item) => item.id === todoTrackerSelectedId)) {
    todoTrackerSelectedId = null;
  }

  if (!data.items.length) {
    mount.innerHTML = `<div class="todo-tracker-empty"><span class="todo-tracker-summary">${translateText('report.todayCompleted', { count: data.completedTodayCount })}</span><div>${translateText('report.noActualTodoTime')}</div></div>`;
    renderTodoTrackerDetail();
    if (restartTimer) startTodoTrackerRefresh();
    return;
  }

  const dateHeaders = visibleDates.map((date) => `<span>${esc(shortDate(date))}</span>`).join('');
  const filterControl = `<label class="todo-tracker-filter"><span>${translateText('report.show')}</span><select data-todo-tracker-filter aria-label="${esc(translateText('report.filter'))}"><option value="worked"${todoTrackerFilter === 'worked' ? ' selected' : ''}>${translateText('report.withTrackedTime')}</option><option value="active"${todoTrackerFilter === 'active' ? ' selected' : ''}>${translateText('todo.status.active')}</option><option value="all"${todoTrackerFilter === 'all' ? ' selected' : ''}>${translateText('common.all')}</option><option value="done"${todoTrackerFilter === 'done' ? ' selected' : ''}>${translateText('todo.status.done')}</option></select></label>`;
  const rows = visibleItems.map((item) => {
    const project = item.projectId && S.projects.find((candidate) => candidate.id === item.projectId);
    const color = todoTrackerColor(project);
    const lifecycleStart = new Date(item.openedAt);
    const lifecycleEnd = item.endedAt ? new Date(item.endedAt) : new Date();
    const lifecycleDates = visibleDates.map((date, day) => {
      const dayStart = new Date(`${date}T00:00:00`);
      const dayEnd = addDays(dayStart, 1);
      return lifecycleStart < dayEnd && lifecycleEnd > dayStart ? { date, day } : null;
    }).filter(Boolean);
    const lifecycleCells = lifecycleDates.map(({ date, day }) => `<span class="todo-tracker-lifecycle" style="--todo-day:${day}" title="${translateText('report.opened')} ${todoTrackerDateTime(item.openedAt)} · ${translateText('report.closed')} ${todoTrackerDateTime(item.endedAt)}"></span>`).join('');
    const dateRange = todoTrackerDateRange(item);
    const title = `${item.title} · ${todoStatusLabel(item.status)} · ${dateRange} · ${translateText('report.workedDays', { count: item.workedDays })} / ${translateText('report.totalDays', { count: item.lifecycleDays })}`;
    const collapsed = todoTrackerCollapsedIds.has(item.id);
    const workDates = item.workedDates
      .map((date) => ({ date, day: visibleDateIndex.get(date) }))
      .filter(({ day }) => day >= 0);
    const workSegments = workDates.map(({ date, day }) => {
      const seconds = item.dailySeconds[date] || 0;
      const duration = seconds ? fmtShort(seconds) : '';
      const dateTitle = `${item.title} · ${date} · ${duration || translateText('report.hasWorkEntries')}`;
      return `<button type="button" class="todo-tracker-work${item.id === todoTrackerSelectedId ? ' is-selected' : ''}"
        data-todo-tracker-id="${esc(item.id)}" data-todo-tracker-title="${esc(item.title)}" data-todo-tracker-date="${esc(date)}" data-todo-tracker-duration="${esc(duration)}" data-level="${trackerLevel(seconds)}" aria-label="${esc(dateTitle)}"
        style="--todo-day:${day}">
      </button>`;
    }).join('');
    return `<div class="todo-tracker-row">
      <div class="todo-tracker-label" title="${esc(title)}">
        <details class="todo-tracker-label-details" data-todo-tracker-collapse="${esc(item.id)}"${collapsed ? '' : ' open'}>
          <summary><strong>${esc(item.title)}</strong></summary>
          <span class="todo-tracker-label-meta"><i style="background:${color}"></i>${esc(todoStatusLabel(item.status))} · ${esc(dateRange)}</span>
          <span class="todo-tracker-label-days">${translateText('report.workedDays', { count: item.workedDays })} / ${translateText('report.totalDays', { count: item.lifecycleDays })} · ${fmtShort(item.trackedSeconds)}</span>
        </details>
      </div>
      <div class="todo-tracker-track" style="--todo-tracker-lanes:${item.laneCount}">
        ${lifecycleCells}
        ${workSegments}
        ${workDates.length ? '' : `<span class="todo-tracker-no-work">${translateText('report.noWorkInView')}</span>`}
      </div>
    </div>`;
  }).join('');
  const emptyMessage = todoTrackerFilter === 'worked' ? 'report.noWorkInView' : 'report.noMatchingTodo';
  const rowMarkup = rows || `<div class="todo-tracker-filter-empty">${translateText(emptyMessage)}</div>`;

  mount.innerHTML = `<div class="todo-tracker" style="--todo-tracker-days:${visibleDates.length}">
    <div class="todo-tracker-toolbar"><span class="todo-tracker-summary">${translateText('report.todayCompleted', { count: data.completedTodayCount })}</span><span class="todo-tracker-range" data-todo-tracker-range>${esc(todoTrackerRangeLabel(visibleDates[0], visibleDates[visibleDates.length - 1]))}</span>${filterControl}<span class="todo-tracker-nav"><button type="button" class="btn-sm" data-todo-tracker-shift="-1" title="${translateText('report.previousDay')}"><span aria-hidden="true">←1d</span><span class="sr-only">${translateText('report.previousDay')}</span></button><button type="button" class="btn-sm" data-todo-tracker-shift="-7" title="${translateText('report.previousWeek')}"><span aria-hidden="true">←1w</span><span class="sr-only">${translateText('report.previousWeek')}</span></button><button type="button" class="btn-sm" data-todo-tracker-today>${translateText('report.today')}</button><button type="button" class="btn-sm" data-todo-tracker-shift="7" title="${translateText('report.nextWeek')}"><span aria-hidden="true">1w→</span><span class="sr-only">${translateText('report.nextWeek')}</span></button><button type="button" class="btn-sm" data-todo-tracker-shift="1" title="${translateText('report.nextDay')}"><span aria-hidden="true">1d→</span><span class="sr-only">${translateText('report.nextDay')}</span></button></span></div>
    ${rows ? `<div class="todo-tracker-axis"><span></span><div>${dateHeaders}</div></div>` : ''}
    <div class="todo-tracker-rows">${rowMarkup}</div>
    ${rows ? `<div class="todo-tracker-legend"><span>${translateText('report.trackerLegend')}</span><span>&lt;1h</span><i data-level="1"></i><i data-level="2"></i><i data-level="3"></i><i data-level="4"></i><span>4h+</span></div>` : ''}
  </div><div id="todoTrackerHoverTooltip" class="todo-tracker-tooltip" role="tooltip" hidden></div>
  `;
  mount.querySelectorAll('[data-todo-tracker-collapse]').forEach((details) => {
    details.addEventListener('toggle', () => {
      const id = details.dataset.todoTrackerCollapse;
      if (details.open) todoTrackerCollapsedIds.delete(id);
      else todoTrackerCollapsedIds.add(id);
    });
  });
  renderTodoTrackerDetail();
  if (restartTimer) startTodoTrackerRefresh();
}

const isFocusableTrendProject = (series) => series.id && series.id !== 'other' && !String(series.id).startsWith('direct:');

// 依實際寬度繪製，座標文字才不會隨視窗等比縮小
let trendChartWidth = 0;
function paintTrendChart() {
  const mount = $('projectTrend');
  if (!mount || !projectTrendState) return;
  trendChartWidth = mount.clientWidth;
  mount.innerHTML = stackedBarSVG(projectTrendState, currentLocale, {
    width: trendChartWidth || 760,
    goalHours: S.settings.dailyGoalHours,
  });
  applyTrendHighlight();
}
new ResizeObserver(() => {
  const width = $('projectTrend')?.clientWidth;
  if (width && width !== trendChartWidth) paintTrendChart();
}).observe($('byProject'));

function renderProjectShare(labels, projects) {
  const from = rangeStart();
  const to = rangeEnd();
  const now = new Date();
  // 和 KPI 總時數同一個算法，計時中的時間也算進去
  const items = inRange().map((entry) => ({ projectId: entry.projectId, seconds: durationInRange(entry, from, to) }));
  const running = runningSecondsSince(reportTimer(), from, to && to < now ? to : now);
  if (running) items.push({ projectId: S.timer.projectId, seconds: running });
  const share = buildProjectShare({ items, projects, labels });
  if (!share.total) return '';
  const maxSeconds = Math.max(...share.rows.map((row) => row.seconds));
  const lastDay = to ? fmtDate(new Date(to.getTime() - 1)) : null;
  const firstDay = fmtDate(from);
  const rangeLabel = !lastDay
    ? translateText('common.all')
    : firstDay === lastDay ? slashDate(firstDay) : todoTrackerRangeLabel(firstDay, lastDay);
  const rows = share.rows.map((row) => {
    const content = `<span class="report-share-name"><span class="swatch" style="background:${esc(row.color)}"></span><span>${esc(row.name)}</span></span>
      <span class="report-share-track"><span style="--bar-width:${Math.max(1, Math.round((row.seconds / maxSeconds) * 100))}%;--project-color:${esc(row.color)}"></span></span>
      <span class="num report-share-value">${fmtShort(row.seconds)}</span>
      <span class="num report-share-pct">${Math.round(row.share * 100)}%</span>`;
    return isFocusableTrendProject(row)
      ? `<button class="report-share-row" type="button" data-trend-project="${esc(row.id)}" aria-pressed="false">${content}</button>`
      : `<div class="report-share-row is-static" data-project-id="${esc(row.id)}">${content}</div>`;
  }).join('');
  return `<section class="report-share" aria-label="${esc(translateText('report.projectShare'))}">
    <div class="project-trend-toolbar"><strong class="report-chart-heading">${esc(translateText('report.projectShare'))}</strong><span class="cap">${esc(rangeLabel)}</span></div>
    ${rows}
  </section>`;
}

function renderTagShare() {
  if (!S.tags.length) return '';
  const from = rangeStart();
  const to = rangeEnd();
  const now = new Date();
  const items = inRange().map((entry) => ({ tagIds: entry.tagIds, seconds: durationInRange(entry, from, to) }));
  const timer = reportTimer();
  const running = runningSecondsSince(timer, from, to && to < now ? to : now);
  if (running) items.push({ tagIds: timer.tagIds, seconds: running });
  const share = buildTagShare({ items, tags: S.tags, untaggedLabel: translateText('report.noTag') });
  if (!share.total) return '';
  const maxSeconds = Math.max(...share.rows.map((row) => row.seconds));
  const multiTagged = items.some((item) => (item.tagIds || []).length > 1);
  const rows = share.rows.map((row) => {
    const color = /^#[0-9a-f]{6}$/i.test(row.color || '') ? row.color : '#9a9898';
    return `<button class="report-share-row" type="button" data-report-tag="${esc(row.id)}" aria-pressed="${reportFilter.tagId === row.id}">
      <span class="report-share-name"><span class="swatch" style="background:${esc(color)}"></span><span>${esc(row.name)}</span></span>
      <span class="report-share-track"><span style="--bar-width:${Math.max(1, Math.round((row.seconds / maxSeconds) * 100))}%;--project-color:${esc(color)}"></span></span>
      <span class="num report-share-value">${fmtShort(row.seconds)}</span>
      <span class="num report-share-pct">${Math.round(row.share * 100)}%</span>
    </button>`;
  }).join('');
  return `<section class="report-share" aria-label="${esc(translateText('report.tagShare'))}">
    <div class="project-trend-toolbar"><strong class="report-chart-heading">${esc(translateText('report.tagShare'))}</strong></div>
    ${rows}
    ${multiTagged ? `<p class="cap report-share-note">${esc(translateText('report.tagShareNote'))}</p>` : ''}
  </section>`;
}

function renderProjectTrend(entries, dates, trackerEntries = entries) {
  const report = $('byProject');
  const todoTrackerMount = report.querySelector('#todoTracker');
  const todoTrackerDetail = report.querySelector('#todoTrackerDetail');
  const neutralLabels = { unclassified: translateText('todo.unclassified'), other: translateText('report.otherProjects') };
  const projects = reportProjectColors(S.projects);
  const data = buildProjectTrendData({
    entries,
    projects,
    dates,
    durationSec: db.durationSec,
    labels: neutralLabels,
  });
  projectTrendState = data;
  projectTrendSource = { entries, dates };

  // 圖上的每個顏色都要對得到圖例；未分類與其他沒有專案明細，只顯示不能點
  const projectLinks = data.series
    .map((series) => (isFocusableTrendProject(series)
      ? `<button class="trend-project-link" type="button" data-trend-project="${esc(series.id)}" aria-pressed="false">
      <span class="swatch" style="background:${esc(series.color)}"></span>${esc(series.name)}</button>`
      : `<span class="trend-project-link is-static" data-project-id="${esc(series.id)}">
      <span class="swatch" style="background:${esc(series.color)}"></span>${esc(series.name)}</span>`))
    .join('');
  const chartLabel = range === 'today' || range === 'all'
    ? `${translateText('report.dailyHours')} · ${translateText('report.lastDays', { days: dates.length })}`
    : translateText('report.dailyHours');

  $('byProject').innerHTML = `<div class="project-trend-wrap">
    <div class="project-trend-toolbar"><strong class="report-chart-heading">${esc(chartLabel)}</strong><span class="cap">${dates.length ? esc(todoTrackerRangeLabel(dates[0], dates[dates.length - 1])) : ''}</span></div>
    <div id="projectTrend"></div>
    <div id="projectTrendTooltip" class="project-trend-tooltip"></div>
    <div class="trend-legend">${projectLinks || `<span class="mute">${translateText('report.noFocusableProject')}</span>`}</div>
    <div id="projectShare">${renderProjectShare(neutralLabels, projects)}</div>
    <div id="tagShare">${renderTagShare()}</div>
    <div id="projectTrendDetail" class="project-trend-detail" hidden></div>
  </div>`;
  const trendDetail = report.querySelector('#projectTrendDetail');
  if (todoTrackerMount && todoTrackerDetail && trendDetail) {
    trendDetail.before(todoTrackerMount, todoTrackerDetail);
  }
  wrapReportChartContent();
  paintTrendChart();
  setTrendHover(null);
  renderTrendDetails(highlightProjectId);
  todoTrackerViewStart = null;
  renderTodoTracker(trackerEntries);
}

$('byProject').addEventListener('change', (e) => {
  const filter = e.target.closest('[data-todo-tracker-filter]');
  if (!filter) return;
  todoTrackerFilter = filter.value;
  todoTrackerSelectedId = null;
  renderTodoTracker(todoTrackerSource.entries, undefined, { restartTimer: false });
});

$('byProject').addEventListener('click', (e) => {
  const trackerShift = e.target.closest('[data-todo-tracker-shift]');
  if (trackerShift) {
    todoTrackerViewStart = Math.max(0, (todoTrackerViewStart || 0) + Number(trackerShift.dataset.todoTrackerShift || 0));
    renderTodoTracker(todoTrackerSource.entries, undefined, { restartTimer: false });
    return;
  }
  if (e.target.closest('[data-todo-tracker-today]')) {
    todoTrackerViewStart = null;
    renderTodoTracker(todoTrackerSource.entries, undefined, { restartTimer: false });
    return;
  }
  const todoBar = e.target.closest('[data-todo-tracker-id]');
  if (todoBar) {
    const id = todoBar.dataset.todoTrackerId || null;
    todoTrackerSelectedId = todoTrackerSelectedId === id ? null : id;
    renderTodoTracker(todoTrackerSource.entries, undefined, { restartTimer: false });
    return;
  }
  if (e.target.closest('[data-todo-tracker-close]')) {
    todoTrackerSelectedId = null;
    renderTodoTrackerDetail();
    return;
  }
  const project = e.target.closest('[data-trend-project]');
  if (project) {
    const projectId = project.dataset.trendProject || null;
    highlightProjectId = highlightProjectId === projectId ? null : projectId;
    applyTrendHighlight();
    renderTrendDetails(highlightProjectId);
    return;
  }
  if (e.target.closest('[data-trend-detail-close]')) {
    highlightProjectId = null;
    applyTrendHighlight();
    renderTrendDetails(null);
  }
});

$('byProject').addEventListener('pointerover', (e) => {
  const target = e.target.closest('[data-trend-date]');
  if (target) setTrendHover(target.dataset.trendDate, target.dataset.projectId || null);
});

$('byProject').addEventListener('pointerout', (e) => {
  if (e.relatedTarget?.closest?.('[data-trend-date]')) return;
  setTrendHover(null);
});

$('byProject').addEventListener('focusin', (e) => {
  const target = e.target.closest('[data-trend-date]');
  if (target) setTrendHover(target.dataset.trendDate, target.dataset.projectId || null);
});

$('byProject').addEventListener('focusout', (e) => {
  if (e.relatedTarget?.closest?.('[data-trend-date]')) return;
  setTrendHover(null);
});

$('byProject').addEventListener('pointerover', (e) => {
  const target = e.target.closest('[data-todo-tracker-id]');
  if (!target || e.relatedTarget?.closest?.('[data-todo-tracker-id]') === target) return;
  showTodoTrackerTooltip(target);
});

$('byProject').addEventListener('pointerout', (e) => {
  const target = e.target.closest('[data-todo-tracker-id]');
  if (!target) return;
  const next = e.relatedTarget?.closest?.('[data-todo-tracker-id]');
  if (next) {
    showTodoTrackerTooltip(next);
    return;
  }
  hideTodoTrackerTooltip();
});

$('byProject').addEventListener('focusin', (e) => {
  const target = e.target.closest('[data-todo-tracker-id]');
  if (target) showTodoTrackerTooltip(target);
});

$('byProject').addEventListener('focusout', (e) => {
  const target = e.target.closest('[data-todo-tracker-id]');
  if (!target) return;
  const next = e.relatedTarget?.closest?.('[data-todo-tracker-id]');
  if (next) {
    showTodoTrackerTooltip(next);
    return;
  }
  hideTodoTrackerTooltip();
});

window.addEventListener('resize', repositionTodoTrackerTooltip);
window.addEventListener('scroll', repositionTodoTrackerTooltip, true);


/* ---------------- 專案 ---------------- */
function renderProjects() {
  const own = db.secondsByProject(S.entries.filter((e) => e.endedAt));
  const roll = rollup(S.projects, own);
  const tree = flattenTree(S.projects);

  // 上層專案下拉：編輯中的專案與它的後代要排除，否則會形成迴圈
  const editing = $('pjId').value;
  const excluded = editing
    ? new Set([editing, ...descendantSet(editing)])
    : new Set();
  const keepParent = $('pjParent').value;
  $('pjParent').innerHTML = `<option value="">${esc(translateText('project.topLevel'))}</option>` +
    tree.filter((p) => !excluded.has(p.id))
      .map((p) => `<option value="${p.id}">${esc(indentLabel(p.name, p.depth))}</option>`).join('');
  $('pjParent').value = keepParent;

  $('projList').innerHTML = tree.length
    ? `<div class="project-list-head" aria-hidden="true">
        <span>${translateText('project.project')}</span><span>${translateText('report.totalWork')}</span><span>${translateText('project.directWork')}</span><span>${translateText('common.actions')}</span>
      </div>
      ${tree.map((p) => {
        const open = S.tasks.filter((x) => x.projectId === p.id && x.status !== 'done' && x.status !== 'archived').length;
        const r = roll.get(p.id) || { own: 0, total: 0 };
        const kids = childrenOf(S.projects, p.id).length;
        const color = esc(p.color || '#9a9898');
        const archiveLabel = p.archivedAt ? translateText('common.restore') : translateText('common.archive');
        return `<div class="row-item project-row" data-workspace-p="${p.id}"
          style="--project-color:${color};--project-depth:${p.depth}">
          <div class="project-info">
            <span class="tree-branch">${p.depth ? '└' : ''}</span>
            <span class="project-color" aria-hidden="true"></span>
            <div class="main">
              <div>${esc(p.name)} ${p.archivedAt ? `<span class="badge">${translateText('common.archived')}</span>` : ''}</div>
              <div class="sub">
                ${kids ? translateText('project.childCount', { count: kids }) + ' · ' : ''}${open > 0 ? translateText('project.openTodoCount', { count: open }) : translateText('project.noOpenTodos')}
              </div>
            </div>
          </div>
          <div class="project-hours">
            <span class="project-hours-label">${translateText('report.totalWork')}</span>
            <span class="num">${fmtHM(r.total)}</span>
          </div>
          <div class="project-hours project-hours-direct">
            <span class="project-hours-label">${translateText('project.directWork')}</span>
            <span class="num">${fmtHM(r.own)}</span>
          </div>
          <div class="act project-actions">
            <div class="project-secondary-actions">
              <button class="btn-sm project-text-action" data-edit-p="${p.id}" aria-label="${esc(`${translateText('common.edit')}：${p.name}`)}">${esc(translateText('common.edit'))}</button>
              <button class="btn-sm project-text-action" data-arch-p="${p.id}" aria-label="${esc(`${archiveLabel}：${p.name}`)}">${esc(archiveLabel)}</button>
            </div>
          </div>
        </div>`;
      }).join('')}`
    : `<div class="empty">${translateText('project.noProjectsHint')}</div>`;
}

/* ---------------- 專案目標／筆記 ---------------- */

let workspaceProjectId = null;

// 筆記區的畫面狀態只屬於目前顯示的專案，換專案就重來
const freshNoteUi = (projectId = null) => ({ projectId, composing: false, editingId: null, query: '', expanded: new Set() });
let noteUi = freshNoteUi();

function setWorkspaceToggle(button, collapsed) {
  button.textContent = translateText(collapsed ? 'project.sectionExpand' : 'project.sectionCollapse');
  button.setAttribute('aria-expanded', String(!collapsed));
}

function renderNoteCard(note, editingText) {
  const editing = noteUi.editingId === note.id;
  const stamp = (iso) => `${fmtDate(iso)} ${fmtClock(iso)}`;
  const edited = note.updatedAt
    ? `<span class="ash" title="${esc(translateText('project.lastEdited', { date: stamp(note.updatedAt) }))}">${esc(translateText('project.edited'))}</span>`
    : '';
  const actions = editing
    ? `<button type="button" class="btn-sm" data-note-cancel>${esc(translateText('common.cancel'))}</button>
       <button type="button" class="btn-sm btn-primary" data-note-save="${esc(note.id)}">${esc(translateText('common.save'))}</button>`
    : `<button type="button" class="note-action" data-note-pin="${esc(note.id)}" aria-pressed="${note.pinned ? 'true' : 'false'}">${esc(translateText(note.pinned ? 'project.unpinNote' : 'project.pinNote'))}</button>
       <button type="button" class="note-action" data-note-edit="${esc(note.id)}">${esc(translateText('common.edit'))}</button>
       <button type="button" class="note-action is-danger" data-note-del="${esc(note.id)}">${esc(translateText('common.delete'))}</button>`;
  // 第一行當標題，內文只畫其餘部分，標題才不會重複出現
  const { title, body: rest } = splitNoteTitle(note.text);
  const body = editing
    ? `<textarea data-note-input="${esc(note.id)}" data-markdown-editor-input>${esc(editingText ?? note.text)}</textarea>`
    : rest
      ? `<div class="note-body markdown-preview" data-note-body><div data-markdown-content>${renderMarkdown(rest)}</div></div>
       <button type="button" class="btn-sm markdown-toggle note-expand" data-note-expand="${esc(note.id)}" hidden></button>`
      : '';
  return `<article class="note-card${note.pinned ? ' is-pinned' : ''}${body ? '' : ' is-title-only'}" data-note-id="${esc(note.id)}">
    <div class="note-card-head">
      ${title ? `<h5 class="note-title" title="${esc(title)}" data-note-title>${esc(title)}</h5>` : ''}
      <span class="note-meta cap"><span class="num">${stamp(note.createdAt)}</span>${edited}</span>
      <span class="grow"></span>
      <span class="note-actions">${actions}</span>
    </div>
    ${body}
  </article>`;
}

// 長筆記先夾住，真的超出高度才給展開鈕；要在畫面上量，所以 render 後才跑
function measureNoteBodies() {
  $('pjNoteList').querySelectorAll('[data-note-body]').forEach((body) => {
    const id = body.closest('[data-note-id]').dataset.noteId;
    body.classList.add('is-clamped');
    const overflows = body.scrollHeight > body.clientHeight + 1;
    const expanded = overflows && noteUi.expanded.has(id);
    body.classList.toggle('is-clamped', overflows && !expanded);
    const toggle = body.nextElementSibling;
    toggle.hidden = !overflows;
    toggle.textContent = translateText(expanded ? 'project.noteCollapse' : 'project.noteExpand');
    toggle.setAttribute('aria-expanded', String(expanded));
  });
}

function renderProjectNotes() {
  const box = $('pjNotesBox');
  const project = S.projects.find((item) => item.id === workspaceProjectId);
  if (!project) { box.hidden = true; return; }
  if (noteUi.projectId !== project.id) {
    noteUi = freshNoteUi(project.id);
    $('pjNoteSearch').value = '';
  }
  box.hidden = false;
  setWorkspaceToggle(box.querySelector('[data-workspace-toggle]'), box.classList.contains('is-collapsed'));

  const list = $('pjNoteList');
  // 重畫會換掉編輯框，先接住還沒存的字
  const editingInput = list.querySelector('[data-note-input]');
  const editingText = editingInput?.dataset.noteInput === noteUi.editingId ? editingInput.value : undefined;
  if (editingInput) { markdownEditors.get(editingInput)?.destroy(); markdownEditors.delete(editingInput); }

  const { pinned, timeline, total, matched } = orderProjectNotes(project.notes, noteUi.query);
  $('pjNotesCount').textContent = total ? `(${total})` : '';
  $('pjNoteSearch').hidden = total === 0;
  $('pjNoteComposer').hidden = !noteUi.composing;
  const cards = (notes) => notes.map((note) => renderNoteCard(note, editingText)).join('');
  const group = (title, notes) => `<div class="note-group"><h4 class="note-group-title cap">${esc(translateText(title))}</h4>${cards(notes)}</div>`;

  if (!total) {
    list.innerHTML = noteUi.composing ? '' : `<div class="empty notes-empty">
      <span>${esc(translateText('project.noNotes'))}</span>
      <button type="button" class="btn-sm" data-note-compose>${esc(translateText('project.newNote'))}</button>
    </div>`;
  } else if (!matched) {
    list.innerHTML = `<div class="empty">${esc(translateText('project.noNoteMatches'))}</div>`;
  } else if (pinned.length) {
    list.innerHTML = group('project.notesPinned', pinned) + (timeline.length ? group('project.notesTimeline', timeline) : '');
  } else {
    list.innerHTML = cards(timeline);
  }

  const input = list.querySelector('[data-note-input]');
  if (input) {
    markdownEditors.set(input, mountMarkdownEditor(input, {
      mode: normalizeMarkdownEditorMode(S.settings.notesEditor),
      translate: (key) => translateText(`editor.${key}`),
    }));
    if (editingText === undefined) markdownEditors.get(input).focus();
  }
  measureNoteBodies();
}

function setNoteComposerOpen(open) {
  noteUi.composing = open;
  renderProjectNotes();
  if (!open) return;
  const draft = $('pjNoteDraft');
  syncMarkdownEditor(draft);
  (markdownEditors.get(draft) || draft).focus();
}

async function addDraftNote() {
  const draft = $('pjNoteDraft');
  if (!workspaceProjectId || !draft.value.trim()) return;
  await db.addProjectNote(workspaceProjectId, draft.value);
  draft.value = '';
  draft.dispatchEvent(new Event('input'));
  syncMarkdownEditor(draft);
  noteUi.composing = false;
  await load();
  renderProjectNotes();
}

$('pjNoteAdd').addEventListener('click', addDraftNote);
$('pjNoteCancel').addEventListener('click', () => setNoteComposerOpen(false));
// 關掉只是收起來，草稿留著下次接著寫
$('pjNoteComposer').addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); addDraftNote(); }
  else if (e.key === 'Escape' && !e.isComposing && !e.defaultPrevented) { e.preventDefault(); setNoteComposerOpen(false); }
});

$('pjNoteSearch').addEventListener('input', (e) => {
  noteUi.query = e.target.value;
  renderProjectNotes();
});

$('pjNotesBox').addEventListener('click', async (e) => {
  if (e.target.closest('[data-note-compose]')) { setNoteComposerOpen(true); return; }
  const pid = workspaceProjectId;
  const ed = e.target.closest('[data-note-edit]')?.dataset.noteEdit;
  const save = e.target.closest('[data-note-save]')?.dataset.noteSave;
  const del = e.target.closest('[data-note-del]')?.dataset.noteDel;
  const pin = e.target.closest('[data-note-pin]')?.dataset.notePin;
  const expand = e.target.closest('[data-note-expand]')?.dataset.noteExpand;

  if (expand) {
    if (!noteUi.expanded.delete(expand)) noteUi.expanded.add(expand);
    measureNoteBodies();
    return;
  }
  if (ed) { noteUi.editingId = ed; renderProjectNotes(); return; }
  if (e.target.closest('[data-note-cancel]')) { noteUi.editingId = null; renderProjectNotes(); return; }

  if (save) {
    const ta = $('pjNoteList').querySelector(`[data-note-input="${save}"]`);
    await db.updateProjectNote(pid, save, ta.value);
    noteUi.editingId = null;
  } else if (pin) {
    const note = S.projects.find((item) => item.id === pid)?.notes?.find((item) => item.id === pin);
    await db.setProjectNotePinned(pid, pin, !note?.pinned);
  } else if (del) {
    if (!confirm(translateText('project.deleteNoteConfirm'))) return;
    await db.deleteProjectNote(pid, del);
  } else return;

  await load();
  renderProjectNotes();
});

$('pjNoteList').addEventListener('keydown', (e) => {
  const textarea = e.target.closest?.('.markdown-editor')?.querySelector('[data-note-input]') || e.target.closest?.('[data-note-input]');
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && textarea?.dataset.noteInput) {
    $('pjNoteList').querySelector(`[data-note-save="${textarea.dataset.noteInput}"]`)?.click();
  }
});

function workspaceTodoDepth(task, tasks) {
  let depth = 0;
  let parent = task.parentId ? tasks.find((item) => item.id === task.parentId) : null;
  const seen = new Set();
  while (parent && !seen.has(parent.id)) {
    seen.add(parent.id);
    depth += 1;
    parent = parent.parentId ? tasks.find((item) => item.id === parent.parentId) : null;
  }
  return depth;
}

function renderWorkspaceTodoLog(task) {
  const workEntries = entriesForTask(task, taskSavedEntries(task));
  const total = workEntries.reduce((sum, entry) => sum + db.durationSec(entry), 0);
  return `<details class="workspace-todo-log">
    <summary><span>${translateText('project.workLog')}</span><span class="workspace-todo-log-stats">${fmtHM(total)} · ${translateText('report.entryCount', { count: workEntries.length })}</span></summary>
    ${workEntries.length ? `<div class="workspace-log-list workspace-todo-log-list">${workEntries.map((entry) => renderWorkspaceLogEntry(entry, task)).join('')}</div>` : `<div class="workspace-todo-log-empty">${translateText('report.entryCount', { count: 0 })}</div>`}
  </details>`;
}

function renderWorkspaceTodo(task, project, allTasks) {
  const done = task.status === 'done';
  const metrics = taskMetrics(task, taskWorkedEntries(task));
  const due = task.dueDate
    ? `${task.dueDate}${task.dueTime ? ` ${task.dueTime}` : ''}`
    : translateText('todo.noDueDate');
  const noteLabel = translateText('todo.notes');
  const content = `<details class="workspace-todo-note">
        <summary>${esc(noteLabel)}</summary>
        <div class="workspace-todo-note-editor">
          <textarea data-workspace-todo-note-input="${esc(task.id)}" aria-label="${esc(noteLabel)}" placeholder="${esc(translateText('todo.notesPlaceholder'))}">${esc(task.notes || '')}</textarea>
          <button type="button" class="btn-sm btn-primary" data-workspace-todo-save="${esc(task.id)}">${translateText('common.save')}</button>
        </div>
      </details>
      ${renderWorkspaceTodoLog(task)}`;
  const heading = `<div class="workspace-todo-title-row"><strong class="workspace-todo-title">${esc(task.title)}</strong>${task.status === 'doing' ? `<span class="badge workspace-todo-status">${translateText('todo.status.doing')}</span>` : ''}</div>
      <div class="workspace-todo-meta"><span>${esc(done && task.completedAt ? fmtDate(task.completedAt) : due)}</span>${metrics.worked ? `<span>${fmtHM(metrics.worked)}</span>` : ''}${project ? `<span>${esc(project.name)}</span>` : ''}</div>`;
  return `<article class="workspace-todo-card${done ? ' is-done' : ''}" data-workspace-history-search="${esc(`${task.title} ${task.notes || ''} ${project?.name || ''}`.toLowerCase())}" style="--workspace-task-depth:${done ? 0 : workspaceTodoDepth(task, allTasks)}">
    <button type="button" class="workspace-todo-check" data-workspace-todo-check="${esc(task.id)}" aria-label="${esc(done ? translateText('todo.reopen') : translateText('todo.markDone'))}" aria-pressed="${done}">${done ? '✓' : '○'}</button>
    <div class="workspace-todo-body">
      ${done ? `<details class="workspace-history-detail"><summary>${heading}</summary>${content}</details>` : `${heading}${content}`}
    </div>
  </article>`;
}

function renderWorkspaceTodoGroup(label, items, status, allTasks) {
  const doneClass = status === 'done' ? ' workspace-todo-group-done' : '';
  const body = items.length ? items.map((task) => {
      const project = S.projects.find((item) => item.id === task.projectId);
      return renderWorkspaceTodo(task, project, allTasks);
    }).join('') : `<div class="empty">${translateText('project.noItems')}</div>`;
  if (status === 'done') {
    const total = items.reduce((sum, task) => sum + taskMetrics(task, taskWorkedEntries(task)).worked, 0);
    return `<details class="workspace-todo-group${doneClass}" data-workspace-todo-group="done">
      <summary class="workspace-todo-group-head"><span>${label}</span><span class="badge">${items.length}</span><span class="workspace-todo-group-stats">${fmtHM(total)}</span></summary>
      <div class="workspace-history-toolbar"><input type="search" data-workspace-history-filter placeholder="${esc(translateText('project.historySearch'))}" aria-label="${esc(translateText('project.historySearch'))}"></div>
      <div class="workspace-todo-group-content">${items.length ? groupCompletedTasks(items).map(({ month, tasks: monthTasks }) => `<section class="workspace-history-month"><h4>${esc(month || translateText('project.historyUndated'))} <span>${monthTasks.length}</span></h4>${monthTasks.map((task) => renderWorkspaceTodo(task, S.projects.find((project) => project.id === task.projectId), allTasks)).join('')}</section>`).join('') : body}<div class="workspace-history-empty" hidden>${translateText('project.historyNoResults')}</div></div>
    </details>`;
  }
  return `<div class="workspace-todo-group${doneClass}" data-workspace-todo-group="${status}">
    <div class="workspace-todo-group-head"><span>${label}</span><span class="badge">${items.length}</span></div>
    ${body}
  </div>`;
}

function renderWorkspaceLogEntry(entry, task) {
  return `<div class="workspace-log"><div class="workspace-log-time"><strong>${fmtDate(entry.startedAt)}</strong><span>${fmtClock(entry.startedAt)}–${fmtClock(entry.endedAt)}</span></div><div class="workspace-log-dot" aria-hidden="true"></div><div class="grow"><strong>${esc(entry.description || task?.title || translateText('common.unnamedWork'))}</strong>${entry.notes ? renderMarkdownPreview(entry.notes) : ''}</div><span class="num workspace-log-duration">${fmtHM(db.durationSec(entry))}</span></div>`;
}

function renderWorkspaceLog(entries, tasks) {
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const groups = new Map();
  entries.forEach((entry) => {
    const task = entry.taskId ? taskById.get(entry.taskId) : null;
    const key = task?.id || 'unlinked';
    if (!groups.has(key)) groups.set(key, { task, entries: [] });
    groups.get(key).entries.push(entry);
  });

  return [...groups.values()]
    .sort((a, b) => {
      if (!a.task && b.task) return 1;
      if (a.task && !b.task) return -1;
      return String(b.entries[0]?.startedAt || '').localeCompare(String(a.entries[0]?.startedAt || ''));
    })
    .map(({ task, entries: groupEntries }) => {
      const total = groupEntries.reduce((sum, entry) => sum + db.durationSec(entry), 0);
      const title = task?.title || translateText('entry.uncategorized');
      const status = task?.status === 'done' ? translateText('todo.status.done') : task?.status === 'doing' ? translateText('todo.status.doing') : '';
      return `<details class="workspace-log-group" data-workspace-log-task="${esc(task?.id || 'unlinked')}">
        <summary><span class="workspace-log-group-title"><strong>${esc(title)}</strong>${status ? `<span class="badge">${status}</span>` : ''}</span><span class="workspace-log-group-stats">${fmtHM(total)} · ${translateText('report.entryCount', { count: groupEntries.length })}</span></summary>
        <div class="workspace-log-list">${groupEntries.map((entry) => renderWorkspaceLogEntry(entry, task)).join('')}</div>
      </details>`;
    }).join('');
}

function renderProjectWorkspace(id, { openSections = [] } = {}) {
  const project = S.projects.find((item) => item.id === id);
  if (!project) return;
  const notesBox = $('pjNotesBox');
  workspaceProjectId = id;
  const ids = new Set([id, ...descendantSet(id)]);
  const tasks = S.tasks.filter((task) => task.projectId && ids.has(task.projectId));
  const taskIds = new Set(tasks.map((task) => task.id));
  const entries = S.entries
    .filter((entry) => !entry.deletedAt && ((entry.projectId && ids.has(entry.projectId)) || (entry.taskId && taskIds.has(entry.taskId))))
    .filter((entry) => entry.endedAt)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const unlinkedEntries = entries.filter((entry) => !entry.taskId || !taskIds.has(entry.taskId));
  const seconds = entries.reduce((sum, entry) => sum + db.durationSec(entry), 0);
  const done = tasks.filter((task) => task.status === 'done').length;
  const taskGroups = {
    doing: tasks.filter((task) => task.status === 'doing'),
    todo: tasks.filter((task) => task.status === 'todo'),
    done: tasks.filter((task) => task.status === 'done'),
  };
  const daily = new Map();
  for (const entry of entries) {
    const date = fmtDate(entry.startedAt);
    daily.set(date, (daily.get(date) || 0) + db.durationSec(entry));
  }
  const dailyRows = [...daily.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  const dailyChartRows = [...dailyRows].reverse();
  $('projectWorkspace').hidden = false;
  $('projectWorkspace').innerHTML = `<div class="row"><h2 class="grow">${esc(project.name)} ${translateText('project.workspace')}</h2><button class="btn-sm" data-close-workspace data-i18n="common.back">${translateText('common.back')}</button></div>
    <div class="workspace-section" data-workspace-section="summary"><div class="workspace-section-head"><h3>${translateText('project.summary')}</h3><span class="cap">${translateText('project.summaryHint')}</span></div><div class="workspace-kpis"><span class="badge">${fmtHM(seconds)} ${translateText('report.totalWork')}</span><span class="badge">${done}/${tasks.length} ${translateText('report.todoCompleted')}</span><span class="badge">${entries.length} ${translateText('report.workEntries')}</span></div></div>
    <div class="workspace-section" data-workspace-section="todo"><div class="workspace-section-head"><h3>Todo</h3><span class="cap">${translateText('project.todoItems', { count: tasks.length })}</span></div><div class="workspace-todo-board">${renderWorkspaceTodoGroup(translateText('todo.status.doing'), taskGroups.doing, 'doing', tasks)}${renderWorkspaceTodoGroup(translateText('todo.status.todo'), taskGroups.todo, 'todo', tasks)}${renderWorkspaceTodoGroup(translateText('todo.status.done'), taskGroups.done, 'done', tasks)}${unlinkedEntries.length ? `<div class="workspace-todo-unlinked"><div class="workspace-todo-unlinked-head"><strong>${translateText('entry.uncategorized')}</strong><span class="cap">${translateText('report.entryCount', { count: unlinkedEntries.length })}</span></div><div class="workspace-log-groups">${renderWorkspaceLog(unlinkedEntries, [])}</div></div>` : ''}</div></div>
    <div class="workspace-section" data-workspace-section="process"><div class="workspace-section-head"><h3>${translateText('project.process')}</h3><span class="cap">${translateText('project.byDate')}</span></div><div class="workspace-process">${dailyChartRows.length ? lineSVG({ dates: dailyChartRows.map(([date]) => date), values: dailyChartRows.map(([, value]) => value) }, currentLocale) : `<div class="empty">${translateText('project.noWorkData')}</div>`}</div></div>`;
  if (notesBox) {
    $('projectWorkspace').appendChild(notesBox);
    notesBox.hidden = false;
    notesBox.removeAttribute('hidden');
    renderProjectNotes();
  }
  initializeMarkdownPreviews($('projectWorkspace'));
  const workspaceSections = $('projectWorkspace').querySelectorAll('.workspace-section');
  workspaceSections[0]?.classList.add('workspace-section-first');
  workspaceSections.forEach((section, index) => {
    if (index > 0 && !openSections.includes(section.dataset.workspaceSection)) section.classList.add('is-collapsed');
    const head = section.querySelector('.workspace-section-head');
    if (!head) return;
    if (section.dataset.workspaceSection === 'summary') return;
    head.insertAdjacentHTML('beforeend', '<button type="button" class="btn-sm workspace-toggle" data-workspace-toggle></button>');
    setWorkspaceToggle(head.lastElementChild, section.classList.contains('is-collapsed'));
  });
}

function scrollToProjectWorkspace() {
  requestAnimationFrame(() => $('projectWorkspace')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
}

function scrollToProjectList() {
  requestAnimationFrame(() => $('projList')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
}

document.getElementById('projList').addEventListener('click', (event) => {
  const row = event.target.closest('[data-workspace-p]');
  if (row && !event.target.closest('button')) {
    renderProjectWorkspace(row.dataset.workspaceP);
    scrollToProjectWorkspace();
  }
});
document.getElementById('projectWorkspace').addEventListener('input', (event) => {
  if (!event.target.matches('[data-workspace-history-filter]')) return;
  const group = event.target.closest('[data-workspace-todo-group="done"]');
  const query = event.target.value.trim().toLocaleLowerCase();
  let visible = 0;
  group.querySelectorAll('.workspace-history-month').forEach((month) => {
    let monthVisible = 0;
    month.querySelectorAll('[data-workspace-history-search]').forEach((card) => {
      card.hidden = !card.dataset.workspaceHistorySearch.includes(query);
      if (!card.hidden) { monthVisible += 1; visible += 1; }
    });
    month.hidden = monthVisible === 0;
  });
  group.querySelector('.workspace-history-empty').hidden = !query || visible > 0;
});

document.getElementById('projectWorkspace').addEventListener('click', async (event) => {
  const toggle = event.target.closest('[data-workspace-toggle]');
  if (toggle) {
    const section = toggle.closest('.workspace-section, #pjNotesBox');
    section.classList.toggle('is-collapsed');
    setWorkspaceToggle(toggle, section.classList.contains('is-collapsed'));
    if (section.id === 'pjNotesBox') measureNoteBodies();
    return;
  }
  const checkId = event.target.closest('[data-workspace-todo-check]')?.dataset.workspaceTodoCheck;
  const saveNoteId = event.target.closest('[data-workspace-todo-save]')?.dataset.workspaceTodoSave;
  if (checkId || saveNoteId) {
    event.preventDefault();
    const taskId = checkId || saveNoteId;
    const task = S.tasks.find((item) => item.id === taskId);
    if (!task) return;
    const projectId = workspaceProjectId;
    const section = event.target.closest('[data-workspace-section="todo"]');
    const keepOpen = section && !section.classList.contains('is-collapsed');
    const historyGroup = section?.querySelector('[data-workspace-todo-group="done"]');
    const historyOpen = historyGroup?.open;
    const historyQuery = historyGroup?.querySelector('[data-workspace-history-filter]')?.value || '';
    const detailOpen = !!event.target.closest('.workspace-history-detail[open]');
    if (checkId) {
      await db.upsertTask({ ...task, status: task.status === 'done' ? 'todo' : 'done' });
      showToast(translateText(task.status === 'done' ? 'toast.todoReopened' : 'toast.todoCompleted', { title: task.title }));
    } else {
      const textarea = section?.querySelector(`[data-workspace-todo-note-input="${saveNoteId}"]`);
      if (!textarea) return;
      await db.upsertTask({ ...task, notes: textarea.value });
      showToast(translateText('toast.todoUpdated', { title: task.title }));
    }
    await load();
    if (workspaceProjectId === projectId) {
      renderProjectWorkspace(projectId, { openSections: keepOpen ? ['todo'] : [] });
      const group = $('projectWorkspace').querySelector('[data-workspace-todo-group="done"]');
      if (group && historyOpen) {
        group.open = true;
        const filter = group.querySelector('[data-workspace-history-filter]');
        filter.value = historyQuery;
        filter.dispatchEvent(new Event('input', { bubbles: true }));
        if (detailOpen && saveNoteId) {
          const textarea = [...group.querySelectorAll('[data-workspace-todo-note-input]')].find((item) => item.dataset.workspaceTodoNoteInput === taskId);
          const detail = textarea?.closest('.workspace-history-detail');
          if (detail) detail.open = true;
        }
      }
    }
    return;
  }
  if (event.target.closest('[data-close-workspace]')) {
    document.getElementById('projectWorkspace').hidden = true;
    $('pjNotesBox').hidden = true;
    workspaceProjectId = null;
    scrollToProjectList();
  }
});

function descendantSet(id) {
  const out = new Set();
  const walk = (pid) => {
    for (const c of S.projects) {
      if ((c.parentId || null) === pid && !out.has(c.id)) { out.add(c.id); walk(c.id); }
    }
  };
  walk(id);
  return out;
}

$('projForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await db.upsertProject({
      id: $('pjId').value || undefined,
      parentId: $('pjParent').value || null,
      name: $('pjName').value,
      color: $('pjColor').value,
    });
  } catch (err) {
    alert(err.message);
    return;
  }
  resetProjForm();
  await load();
});

function resetProjForm() {
  $('pjId').value = ''; $('pjName').value = ''; $('pjColor').value = '#201d1d';
  $('pjParent').value = ''; $('pjCancel').hidden = true;
  workspaceProjectId = null;
  renderProjects();
  renderProjectNotes();
}
$('pjCancel').addEventListener('click', resetProjForm);

$('projList').addEventListener('click', async (e) => {
  const ed = e.target.dataset.editP, ar = e.target.dataset.archP, dl = e.target.dataset.delP;
  if (ed) {
    const p = S.projects.find((x) => x.id === ed);
    $('pjId').value = p.id; $('pjName').value = p.name; $('pjColor').value = p.color;
    $('pjCancel').hidden = false;
    renderProjects();                      // 重建下拉，排除自己與後代
    $('pjParent').value = p.parentId || '';
    workspaceProjectId = null;
    $('pjNotesBox').hidden = true;
    $('pjName').focus();
  } else if (ar) {
    const p = S.projects.find((x) => x.id === ar);
    await db.upsertProject({ ...p, archivedAt: p.archivedAt ? null : new Date().toISOString() });
    await load();
  } else if (dl) {
    const project = S.projects.find((item) => item.id === dl);
    if (!confirm(translate(currentLocale, 'common.confirmDelete', { name: project?.name || 'project' }))) return;
    await db.deleteProject(dl);
    await load();
  }
});

/* ---------------- Todo ---------------- */

/** Todo 列右側的累積工時；有預估時加上預估與進度條，超出就標紅 */
/** 累積工時要含正在計時的時段，和 popup 顯示一致 */
const workedEntries = () => withRunningEntry(S.entries, S.timer);

/*
 * 每個 Todo 的紀錄。原本每一列都把全部紀錄篩一遍（Todo 數 × 紀錄數），資料多時管理頁要好幾秒；
 * 改成分組一次。S 每次載入都整個換掉，所以用 S.entries／S.timer 是否換過判斷；計時中的時段算到現在，每分鐘重算。
 */
let taskEntryIndex = null;
function taskEntryGroups() {
  const minute = Math.floor(Date.now() / 60000);
  if (!taskEntryIndex || taskEntryIndex.entries !== S.entries || taskEntryIndex.timer !== S.timer || taskEntryIndex.minute !== minute) {
    const group = (entries) => {
      const map = new Map();
      for (const entry of entries) {
        if (!entry.taskId) continue;
        if (!map.has(entry.taskId)) map.set(entry.taskId, []);
        map.get(entry.taskId).push(entry);
      }
      return map;
    };
    taskEntryIndex = { entries: S.entries, timer: S.timer, minute, worked: group(workedEntries()), saved: group(S.entries) };
  }
  return taskEntryIndex;
}
/** 這張 Todo 的紀錄，含計時中的時段（算工時用） */
const taskWorkedEntries = (task) => taskEntryGroups().worked.get(task.id) || [];
/** 這張 Todo 已存的紀錄（列出工作紀錄用） */
const taskSavedEntries = (task) => taskEntryGroups().saved.get(task.id) || [];

function todoDurationHtml(task, metrics) {
  const worked = metrics.worked ? fmtHM(metrics.worked) : '—';
  const progress = estimateProgress(task.estimateMinutes, metrics.worked);
  if (!progress) return `<span class="num activity-duration" title="${esc(translateText('entry.duration'))}">${worked}</span>`;
  const title = translateText('todo.estimateTitle', {
    worked: fmtHM(progress.workedSeconds), estimate: fmtHM(progress.estimateSeconds), percent: progress.percent,
  });
  const note = progress.over
    ? translateText('todo.estimateOver', { duration: fmtHM(progress.overSeconds) })
    : translateText('todo.estimateOf', { duration: fmtHM(progress.estimateSeconds) });
  return `<span class="num activity-duration todo-estimate${progress.over ? ' is-over' : ''}" title="${esc(title)}">
    <span>${worked}</span>
    <span class="todo-estimate-note">${esc(note)}</span>
    <span class="todo-estimate-bar" role="img" aria-label="${esc(title)}"><span style="--bar-width:${Math.min(100, progress.percent)}%"></span></span>
  </span>`;
}

function renderTodos() {
  const noTodosLabel = translate(currentLocale, 'todo.noTodos');
  const tree = flattenTree(S.projects);
  const opts = (blank) => `<option value="">${blank}</option>` +
    tree.map((p) => `<option value="${p.id}">${esc(indentLabel(p.name, p.depth))}</option>`).join('');
  const priorityOpts = (blank = null) => (blank === null ? '' : `<option value="">${blank}</option>`) +
    TODO_PRIORITIES.map((p) => `<option value="${p.value}">${priorityLabel(p.value, currentLocale)}</option>`).join('');
  const statusOpts = TODO_STATUSES
    .map((item) => `<option value="${item.value}">${statusLabel(item.value, currentLocale)}</option>`).join('');

  const keepP = $('tdProject').value;
  $('tdProject').innerHTML = opts(translateText('common.uncategorizedOption'));
  $('tdProject').value = keepP;

  const keepParent = $('tdParent').value;
  const editingId = $('tdId').value;
  const descendants = new Set();
  const collectDescendants = (id) => S.tasks.forEach((task) => {
    if (task.parentId === id && !descendants.has(task.id)) {
      descendants.add(task.id);
      collectDescendants(task.id);
    }
  });
  if (editingId) collectDescendants(editingId);
  $('tdParent').innerHTML = `<option value="">${esc(translateText('common.topLevelTask'))}</option>` + S.tasks
    .filter((task) => task.status !== 'archived' && task.id !== editingId && !descendants.has(task.id))
    .sort((a, b) => a.title.localeCompare(b.title))
    .map((task) => `<option value="${task.id}">${esc(task.title)}</option>`).join('');
  $('tdParent').value = keepParent;

  const keepF = $('tdFilter').value;
  $('tdFilter').innerHTML = opts(translateText('common.projectOption'));
  $('tdFilter').value = keepF;

  const keepPriority = normalizePriority($('tdPriority').value);
  $('tdPriority').innerHTML = priorityOpts();
  $('tdPriority').value = keepPriority;

  const keepPriorityFilter = $('tdPriorityFilter').value;
  $('tdPriorityFilter').innerHTML = priorityOpts(translateText('todo.allPriorities'));
  $('tdPriorityFilter').value = keepPriorityFilter;
  const statusFilter = normalizeStatus($('tdStatusFilter').value);
  $('tdStatusFilter').innerHTML = statusOpts;
  $('tdStatusFilter').value = statusFilter;

  // 選了父專案時，子專案的 todo 也一起列出來
  const scope = keepF ? new Set([keepF, ...descendantSet(keepF)]) : null;

  const list = filterTasks(S.tasks, {
    projectScope: scope,
    priority: keepPriorityFilter,
    status: statusFilter,
    query: todoFocusId ? '' : $('tdSearch').value,
  })
    .filter((task) => !todoFocusId || task.id === todoFocusId)
    .sort(compareTodoTasks);

  const visibleTaskIds = new Set(list.map((task) => task.id));
  const orderedTasks = tree.flatMap((project) =>
    flattenTodoTree(S.tasks.filter((task) => task.projectId === project.id))
      .filter((task) => visibleTaskIds.has(task.id))
  ).concat(flattenTodoTree(S.tasks.filter((task) => !task.projectId))
    .filter((task) => visibleTaskIds.has(task.id)));

  $('tdCount').textContent = taskCountLabel(list, statusFilter === 'all', statusFilter, currentLocale);

  $('todoList').innerHTML = list.length
    ? orderedTasks.map((t, index) => {
        const p = S.projects.find((x) => x.id === t.projectId);
        const previous = orderedTasks[index - 1];
        const showProject = (t.projectId || null) !== (previous?.projectId || null);
        const done = t.status === 'done';
        const m = taskMetrics(t, taskWorkedEntries(t));
        const workEntries = entriesForTask(t, taskSavedEntries(t));
        const dl = dueLabel(m, done, currentLocale);
        let taskDepth = 0;
        let parent = t.parentId ? S.tasks.find((item) => item.id === t.parentId) : null;
        const seenParents = new Set();
        while (parent && !seenParents.has(parent.id)) {
          seenParents.add(parent.id);
          taskDepth += 1;
          parent = parent.parentId ? S.tasks.find((item) => item.id === parent.parentId) : null;
        }

        // 標題旁只留需要注意的：緊急／高優先、逾期或今天到期；其他都放灰字 meta 列
        const priority = normalizePriority(t.priority);
        const urgentDue = dl && !done && m.dueDelta !== null && m.dueDelta <= 0;
        const meta = [
          t.status === 'doing' ? translateText('todo.status.doing') : '',
          t.scheduleId ? `<span title="${translateText('todo.generatedBySchedule')}">${translateText('todo.schedule')}</span>` : '',
          dl && !urgentDue ? dl : '',
          `${translateText('todo.openedAt')} ${stampLabel(t.openedAt, currentLocale)}`,
          t.dueDate ? `${translateText('todo.dueDate')} ${t.dueDate}${t.dueTime ? ` ${t.dueTime}` : ''}` : '',
          t.completedAt ? `${translateText('todo.completedAt')} ${stampLabel(t.completedAt, currentLocale)}` : '',
          m.leadMs !== null ? translateText('summary.lead', { duration: leadLabel(m.leadMs, currentLocale) }) : '',
          t.reopenCount ? translateText('todo.reopened', { count: t.reopenCount }) : '',
        ].filter(Boolean).map((item) => `<span class="todo-meta-item">${item}</span>`).join(' · ');

        return `${showProject ? `<div class="task-project-heading"><span class="swatch" style="background:${p ? p.color : '#9a9898'}"></span>${p ? esc(pathOf(S.projects, p.id).join(' / ')) : translateText('todo.unclassified')}</div>` : ''}
        <div class="row-item todo-card task-item activity-row priority-${t.priority || 'normal'}${done ? ' done' : ''}" data-todo-id="${esc(t.id)}" style="--task-depth:${t.depth}">
          ${t.depth ? '<span class="task-branch" aria-hidden="true">↳</span>' : ''}
          <button class="todo-check activity-status${done ? ' is-done' : ''}" data-check="${t.id}" role="checkbox" aria-checked="${done}"
            title="${done ? translateText('todo.reopen') : translateText('todo.markDone')}" aria-label="${done ? translateText('todo.reopen') : translateText('todo.markDone')}"><span aria-hidden="true">${done ? '✓' : ''}</span></button>
          <span class="swatch activity-swatch" style="background:${p ? p.color : '#9a9898'}"></span>
          <div class="main">
            <div class="ellipsis">${esc(t.title)}
              ${priority === 'urgent' || priority === 'high' ? `<span class="badge priority-${priority}">${priorityLabel(priority, currentLocale)}</span>` : ''}
              ${urgentDue ? `<span class="badge${m.isLate ? ' overdue' : ' due-today'}">${dl}</span>` : ''}
            </div>
            <div class="sub todo-meta">${meta}</div>
            ${t.notes ? renderMarkdownPreview(t.notes, 'notes') : ''}
            ${workEntries.length ? `<details class="todo-worklog"><summary>${translateText('todo.workLog', { count: workEntries.length, duration: fmtHM(m.worked) })}</summary>
              <div class="todo-worklog-list">${workEntries.map((entry) => `<div class="todo-worklog-row">
                <span class="num mute">${fmtDate(entry.startedAt)}<br />${fmtClock(entry.startedAt)}–${fmtClock(entry.endedAt)}</span>
                <span class="grow">${esc(entry.description || translateText('common.noDescription'))}${entry.notes ? renderMarkdownPreview(entry.notes) : ''}</span>
                <span class="num">${fmtHM(db.durationSec(entry))}</span>
              </div>`).join('')}</div></details>` : ''}
          </div>
          ${todoDurationHtml(t, m)}
          <div class="act">
            ${done ? '' : `<button class="btn-sm" data-run="${t.id}" title="${translateText('todo.start')}">[&gt;]</button>`}
            <button class="btn-sm" data-add-subtask="${t.id}" title="${translateText('todo.addSubtask')}">＋${translateText('todo.addSubtask')}</button>
            <button class="btn-sm" data-edit-t="${t.id}">${translateText('project.edit')}</button>
            <button class="btn-sm btn-danger" data-del-t="${t.id}" title="${esc(translateText('common.delete'))}" aria-label="${esc(translateText('common.delete'))}">[x]</button>
          </div>
        </div>`;
      }).join('')
    : `<div class="empty">${esc($('tdSearch').value.trim()
      ? translateText('todo.noSearchResults', { query: $('tdSearch').value.trim() })
      : translateText('todo.noMatching'))}</div>`;
  initializeMarkdownPreviews($('todoList'));
}

function resetTodoForm() {
  $('tdId').value = ''; $('tdTitle').value = ''; $('tdNotes').value = '';
  syncMarkdownEditor($('tdNotes'));
  $('tdParent').value = '';
  $('tdStatus').value = 'todo'; $('tdPriority').value = 'normal'; $('tdDue').value = ''; $('tdDueTime').value = ''; $('tdEstimate').value = '';
  $('tdOpened').value = translateText('todo.openedAuto');
  $('tdDone').value = '—';
  $('tdWorked').value = '—';
  $('tdCancel').hidden = true;
  setTodoFormExpanded(false);
}

function setTodoFormExpanded(expanded) {
  $('todoForm').classList.toggle('is-compact', !expanded);
  $('tdMore').setAttribute('aria-expanded', String(expanded));
  $('tdMore').dataset.i18n = expanded ? 'todo.fewerFields' : 'todo.moreFields'; // 切換語言時才會翻對
  $('tdMore').textContent = translateText($('tdMore').dataset.i18n);
  if (expanded) $('tdNotes').dispatchEvent(new Event('input')); // 隱藏時量不到高度，展開後重算
}

$('todoForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!$('tdTitle').value.trim()) return;
  const old = S.tasks.find((t) => t.id === $('tdId').value);
  const savedTask = await db.upsertTask({
    ...(old || {}),
    id: $('tdId').value || undefined,
    title: $('tdTitle').value,
    projectId: $('tdProject').value || null,
    parentId: $('tdParent').value || null,
    status: $('tdStatus').value,
    priority: $('tdPriority').value,
    dueDate: $('tdDue').value || null,   // 開單／結案時間由 db.js 自己維護
    dueTime: $('tdDueTime').value || null,
    estimateMinutes: estimateMinutesFromHours($('tdEstimate').value),
    notes: $('tdNotes').value,
  });
  showToast(translateText(old ? 'toast.todoUpdated' : 'toast.todoCreated', { title: savedTask.title }));
  resetTodoForm();
  await load();
});

$('tdCancel').addEventListener('click', resetTodoForm);
$('tdMore').addEventListener('click', () => setTodoFormExpanded($('todoForm').classList.contains('is-compact')));
$('tdProject').addEventListener('change', renderTodos);
$('tdFilter').addEventListener('change', () => { clearFocusedReportTarget(); renderTodos(); });
$('tdSearch').addEventListener('input', () => { clearFocusedReportTarget(); renderTodos(); });
$('tdStatusFilter').addEventListener('change', () => { clearFocusedReportTarget(); renderTodos(); });
$('tdPriorityFilter').addEventListener('change', () => { clearFocusedReportTarget(); renderTodos(); });

$('todoList').addEventListener('click', async (e) => {
  const check = e.target.closest('[data-check]')?.dataset.check;
  const run = e.target.closest('[data-run]')?.dataset.run;
  const addSubtask = e.target.closest('[data-add-subtask]')?.dataset.addSubtask;
  const ed = e.target.closest('[data-edit-t]')?.dataset.editT;
  const del = e.target.closest('[data-del-t]')?.dataset.delT;

  if (check) {
    const t = S.tasks.find((x) => x.id === check);
    await db.upsertTask({ ...t, status: t.status === 'done' ? 'todo' : 'done' });
    showToast(translateText(t.status === 'done' ? 'toast.todoReopened' : 'toast.todoCompleted', { title: t.title }));
  } else if (run) {
    const t = S.tasks.find((x) => x.id === run);
    await db.startTimer({ projectId: t.projectId, taskId: t.id, description: t.title });
  } else if (addSubtask) {
    const parent = S.tasks.find((x) => x.id === addSubtask);
    if (!parent) return;
    resetTodoForm();
    $('tdProject').value = parent.projectId || '';
    $('tdParent').value = parent.id;
    $('tdPriority').value = parent.priority || 'normal';
    $('tdCancel').hidden = false;
    setTodoFormExpanded(true);
    $('tdTitle').focus();
    return;
  } else if (ed) {
    const t = S.tasks.find((x) => x.id === ed);
    $('tdId').value = t.id; $('tdTitle').value = t.title;
    $('tdProject').value = t.projectId || '';
    $('tdParent').value = t.parentId || '';
    $('tdStatus').value = t.status; $('tdNotes').value = t.notes || '';
    syncMarkdownEditor($('tdNotes'));
    $('tdPriority').value = normalizePriority(t.priority);
    $('tdDue').value = t.dueDate || '';
    $('tdDueTime').value = t.dueTime || '';
    $('tdEstimate').value = estimateHoursInput(t.estimateMinutes);
    $('tdOpened').value = stampLabel(t.openedAt, currentLocale);
    $('tdDone').value = stampLabel(t.completedAt, currentLocale);
    const m = taskMetrics(t, taskWorkedEntries(t));
    $('tdWorked').value = m.worked ? fmtHM(m.worked) : '—';
    $('tdCancel').hidden = false;
    setTodoFormExpanded(true); // 會順便讓備註重算高度
    $('tdTitle').focus();
    return;
  } else if (del) {
    const t = S.tasks.find((x) => x.id === del);
    if (!confirm(translateText('todo.deleteConfirm'))) return;
    await db.deleteTask(del);
    showToast(translateText('toast.todoDeleted', { title: t?.title || '' }));
  } else return;

  await load();
});

/* ---------------- 排程 ---------------- */

const DOW_NAME = [
  'schedule.days.sun', 'schedule.days.mon', 'schedule.days.tue',
  'schedule.days.wed', 'schedule.days.thu', 'schedule.days.fri', 'schedule.days.sat',
];
let scDays = new Set([1, 2, 3, 4, 5]);   // 預設平日

function paintDow() {
  $('scDow').querySelectorAll('[data-dow]').forEach((b) => {
    b.classList.toggle('on', scDays.has(Number(b.dataset.dow)));
  });
}

function dowLabel(days) {
  const s = [...days].sort();
  if (s.length === 7) return translateText('schedule.everyday');
  if (s.join() === '1,2,3,4,5') return translateText('schedule.weekdays');
  if (s.join() === '0,6') return translateText('schedule.weekends');
  return s.map((d) => translateText(DOW_NAME[d])).join(' · ');
}

function renderSchedules() {
  const noSchedulesLabel = translate(currentLocale, 'schedule.noSchedules');
  const keep = $('scProject').value;
  $('scProject').innerHTML = `<option value="">${esc(translateText('common.uncategorizedOption'))}</option>` +
    flattenTree(S.projects).map((p) =>
      `<option value="${p.id}">${esc(indentLabel(p.name, p.depth))}</option>`).join('');
  $('scProject').value = keep;

  const list = S.schedules || [];
  $('schList').innerHTML = list.length
    ? list.map((s) => {
        const p = S.projects.find((x) => x.id === s.projectId);
        const priority = normalizePriority(s.priority);
        const bits = [
          dowLabel(s.weekdays),
          translateText('schedule.createLabel', { time: s.createTime }),
          s.dueTime ? translateText('schedule.dueLabel', { time: s.dueTime }) : null,
          s.remindMinutes ? translateText('schedule.reminderLabel', { count: s.remindMinutes }) : null,
        ].filter(Boolean).join(' · ');
        return `<div class="row-item${s.enabled ? '' : ' done'}">
          <button class="btn-sm btn-ghost" data-sc-toggle="${s.id}" style="width:34px"
            title="${s.enabled ? translateText('common.disabled') : translateText('common.enabled')}">${translateText(s.enabled ? 'common.enabled' : 'common.disabled')}</button>
          <span class="swatch" style="background:${p ? p.color : '#9a9898'}"></span>
          <div class="main">
            <div class="ellipsis">${esc(s.title)}
              <span class="badge priority-${priority}">${priorityLabel(priority, currentLocale)}</span>
              ${s.enabled ? '' : `<span class="badge">${translateText('schedule.disabled')}</span>`}</div>
            <div class="sub num">${bits}</div>
            <div class="sub">${p ? esc(pathOf(S.projects, p.id).join(' / ')) : translateText('todo.unclassified')}${
              s.lastRunDate ? ` · ${translateText('schedule.lastRun', { date: s.lastRunDate })}` : ` · ${translateText('schedule.neverRun')}`}</div>
            ${s.notes ? `<div class="notes">${esc(s.notes)}</div>` : ''}
          </div>
          <div class="act">
            <button class="btn-sm" data-sc-edit="${s.id}">${translateText('project.edit')}</button>
            <button class="btn-sm btn-danger" data-sc-del="${s.id}" title="${esc(translateText('common.delete'))}" aria-label="${esc(translateText('common.delete'))}">[x]</button>
          </div>
        </div>`;
      }).join('')
    : `<div class="empty">${noSchedulesLabel}</div>`;
}

function resetSchForm() {
  $('scId').value = ''; $('scTitle').value = ''; $('scNotes').value = '';
  syncMarkdownEditor($('scNotes'));
  $('scPriority').value = 'normal';
  $('scCreate').value = '09:00'; $('scDue').value = ''; $('scRemind').value = '';
  $('scEnabled').value = '1'; $('scCancel').hidden = true;
  scDays = new Set([1, 2, 3, 4, 5]);
  paintDow();
  $('scNotes').dispatchEvent(new Event('input'));
}

$('scDow').addEventListener('click', (e) => {
  const d = e.target.dataset.dow;
  if (d === undefined) return;
  const n = Number(d);
  if (scDays.has(n)) scDays.delete(n); else scDays.add(n);
  paintDow();
});
$('scWeekdays').addEventListener('click', () => { scDays = new Set([1, 2, 3, 4, 5]); paintDow(); });
$('scEveryday').addEventListener('click', () => { scDays = new Set([0, 1, 2, 3, 4, 5, 6]); paintDow(); });

$('schForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!$('scTitle').value.trim()) return;
  if (!scDays.size) { alert(translateText('schedule.atLeastOneDay')); return; }
  const remind = $('scRemind').value;
  await db.upsertSchedule({
    id: $('scId').value || undefined,
    title: $('scTitle').value,
    projectId: $('scProject').value || null,
    priority: normalizePriority($('scPriority').value),
    notes: $('scNotes').value,
    weekdays: [...scDays],
    createTime: $('scCreate').value || '09:00',
    dueTime: $('scDue').value || null,
    remindMinutes: remind === '' ? null : Number(remind),
    enabled: $('scEnabled').value === '1',
  });
  resetSchForm();
  await load();
});

$('scCancel').addEventListener('click', resetSchForm);

$('scRunNow').addEventListener('click', async (e) => {
  const created = await db.runDueSchedules();
  const btn = e.currentTarget;
  btn.textContent = created.length ? translateText('schedule.createdCount', { count: created.length }) : translateText('schedule.noneDue');
  setTimeout(() => { btn.textContent = translateText('schedule.runNow'); }, 1800);
  await load();
});

$('schList').addEventListener('click', async (e) => {
  const tg = e.target.closest('[data-sc-toggle]')?.dataset.scToggle;
  const ed = e.target.closest('[data-sc-edit]')?.dataset.scEdit;
  const del = e.target.closest('[data-sc-del]')?.dataset.scDel;

  if (tg) {
    const s = S.schedules.find((x) => x.id === tg);
    await db.upsertSchedule({ ...s, enabled: !s.enabled });
  } else if (ed) {
    const s = S.schedules.find((x) => x.id === ed);
    $('scId').value = s.id; $('scTitle').value = s.title;
    $('scProject').value = s.projectId || '';
    $('scPriority').value = normalizePriority(s.priority);
    $('scNotes').value = s.notes || '';
    syncMarkdownEditor($('scNotes'));
    $('scCreate').value = s.createTime; $('scDue').value = s.dueTime || '';
    $('scRemind').value = s.remindMinutes ?? '';
    $('scEnabled').value = s.enabled ? '1' : '0';
    scDays = new Set(s.weekdays);
    paintDow();
    $('scCancel').hidden = false;
    $('scNotes').dispatchEvent(new Event('input'));
    $('scTitle').focus();
    return;
  } else if (del) {
    if (!confirm(translateText('schedule.deleteConfirm'))) return;
    await db.deleteSchedule(del);
  } else return;

  await load();
});

/* ---------------- 標籤 ---------------- */
function renderTags() {
  $('tagList').innerHTML = S.tags.length
    ? S.tags.map((t) => `<div class="row-item">
        <span class="swatch" style="background:${t.color}"></span>
        <div class="main">${esc(t.name)}</div>
        <div class="act"><button class="btn-sm btn-danger" data-del-t="${t.id}" title="${esc(translateText('common.delete'))}" aria-label="${esc(translateText('common.delete'))}">[x]</button></div>
      </div>`).join('')
    : `<div class="empty">${translateText('tag.noTags')}</div>`;
}
$('tagForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  await db.upsertTag({ name: $('tgName').value, color: $('tgColor').value });
  $('tgName').value = '';
  await load();
});
$('tagList').addEventListener('click', async (e) => {
  const id = e.target.dataset.delT;
  if (id) { await db.deleteTag(id); await load(); }
});

/* ---------------- 紀錄 ---------------- */
/* 紀錄分頁的篩選狀態 */
const enUI = { q: '', projectId: '', tagId: '', range: 'all', limit: 50, expanded: new Set(), allOpen: false, focusId: null };

function entriesRangeBounds() {
  const customBounds = enUI.range === 'custom' ? localDateRange(customRange.from, customRange.to) : null;
  if (customBounds) return customBounds;
  if (enUI.range === 'all') return { from: null, to: null };
  return reportRangeBounds(enUI.range, new Date(), S.settings.weekStartsOn);
}

/** 套用搜尋 / 專案 / 區間之後的紀錄，新的在前 */
function filteredEntries() {
  const { from, to } = entriesRangeBounds();

  // 選了父專案時，子專案的紀錄也一起算進來
  const scope = enUI.projectId
    ? new Set([enUI.projectId, ...descendantSet(enUI.projectId)])
    : null;

  const kw = enUI.q.trim().toLowerCase();

  return S.entries
    .filter((e) => e.endedAt && !e.deletedAt)
    .filter((e) => !from || entryOverlapsRange(e, from, to))
    .filter((e) => !scope || (e.projectId && scope.has(e.projectId)))
    .filter((e) => !enUI.tagId || matchesReportFilter(e, { tagId: enUI.tagId }))
    .filter((e) => !kw || `${e.description} ${e.notes || ''}`.toLowerCase().includes(kw))
    .filter((e) => !enUI.focusId || e.id === enUI.focusId)
    .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
}

function renderEntries() {
  const noEntriesLabel = translate(currentLocale, 'entry.noEntries');
  // 專案下拉
  const keep = $('enFilter').value;
  $('enFilter').innerHTML = `<option value="">${esc(translateText('common.projectOption'))}</option>` +
    flattenTree(S.projects).map((p) =>
      `<option value="${p.id}">${esc(indentLabel(p.name, p.depth))}</option>`).join('');
  $('enFilter').value = keep;
  // 選的標籤被刪掉了就回到全部
  if (enUI.tagId && enUI.tagId !== NO_TAG && !S.tags.some((tag) => tag.id === enUI.tagId)) enUI.tagId = '';
  $('enTag').innerHTML = [
    `<option value="">${esc(translateText('report.allTags'))}</option>`,
    ...S.tags.map((tag) => `<option value="${esc(tag.id)}">${esc(tag.name)}</option>`),
    `<option value="${NO_TAG}">${esc(translateText('report.noTag'))}</option>`,
  ].join('');
  $('enTag').value = enUI.tagId;
  $('enTag').hidden = !S.tags.length && enUI.tagId !== NO_TAG;

  const rows = filteredEntries();
  const { from, to } = entriesRangeBounds();
  const shown = rows.slice(0, enUI.limit)
    .map((entry) => (from ? clipEntryToRange(entry, from, to) : entry))
    .filter(Boolean);
  const totalSec = rows.reduce((s, e) => s + (from ? durationInRange(e, from, to) : db.durationSec(e)), 0);
  $('entryCount').textContent = `${translateText('report.entryCount', { count: rows.length })} · ${fmtHM(totalSec)}`;
  $('enExpandAll').textContent = enUI.allOpen ? translateText('entry.collapseAll') : translateText('entry.expandAll');

  // 依日期分組
  const byDay = new Map();
  for (const e of shown) {
    const d = fmtDate(e.startedAt);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(e);
  }

  $('entryList').innerHTML = shown.length
    ? [...byDay.entries()].map(([date, list]) => {
        const daySec = list.reduce((s, e) => s + db.durationSec(e), 0);
        return `<div class="day-group">
          <div class="day-head">
            <span class="num">${date}</span>
            <span class="grow"></span>
            <span class="num mute">${fmtHM(daySec)} · ${translateText('report.entryCount', { count: list.length })}</span>
          </div>
          ${list.map((e) => {
            const p = S.projects.find((x) => x.id === e.projectId);
            const task = S.tasks.find((x) => x.id === e.taskId);
            const tags = (e.tagIds || []).map((id) => S.tags.find((t) => t.id === id)?.name).filter(Boolean);
            const notes = e.notes || '';
            // 太長的工作紀錄預設收起來，不然一筆就吃掉整個畫面
            
            return `<div class="row-item activity-row entry-row" data-entry-id="${esc(e.id)}">
              <span class="activity-time num mute">
                ${fmtClock(e.startedAt)}–${fmtClock(e.endedAt)}</span>
              <span class="swatch activity-swatch" style="background:${p ? p.color : '#9a9898'}"></span>
              <div class="main">
                <div class="ellipsis">${esc(e.description || translateText('common.noDescription'))}
                  ${task && task.title !== e.description ? `<span class="badge">${esc(task.title)}</span>` : ''}
                  ${tags.map((t) => `<span class="badge">${esc(t)}</span>`).join(' ')}</div>
                <div class="sub">${p ? esc(pathOf(S.projects, p.id).join(' / ')) : translateText('todo.unclassified')}</div>
                ${notes ? renderMarkdownPreview(notes, 'notes') : ''}
                ${task?.notes?.trim() ? `<details class="entry-todo-note">
                  <summary>${translateText('entry.todoNotes')}</summary>
                  ${renderMarkdownPreview(task.notes, 'notes')}
                </details>` : ''}
              </div>
              <span class="num activity-duration">${fmtHM(db.durationSec(e))}</span>
              <div class="act">
                <button class="btn-sm" data-edit-e="${e.id}">${translateText('entry.edit')}</button>
                <button class="btn-sm btn-danger" data-del-e="${e.id}" title="${esc(translateText('common.delete'))}" aria-label="${esc(translateText('common.delete'))}">[x]</button>
              </div>
            </div>`;
          }).join('')}
        </div>`;
      }).join('')
    : `<div class="empty">${S.entries.length ? translateText('entry.noEntriesInCondition') : noEntriesLabel}</div>`;

  initializeMarkdownPreviews($('entryList'));
  $('entryMore').innerHTML = rows.length > enUI.limit
    ? `<button id="enMore">${translateText('entry.noMore', { count: rows.length - enUI.limit })}</button>`
    : '';
}

/* 篩選事件 */
$('enSearch').addEventListener('input', (e) => {
  clearFocusedReportTarget();
  enUI.q = e.target.value; enUI.limit = 50; renderEntries();
});
$('enFilter').addEventListener('change', (e) => {
  clearFocusedReportTarget();
  enUI.projectId = e.target.value; enUI.limit = 50; renderEntries();
});
$('enTag').addEventListener('change', (e) => {
  clearFocusedReportTarget();
  enUI.tagId = e.target.value; enUI.limit = 50; renderEntries();
});
$('enRange').addEventListener('click', (e) => {
  const r = e.target.dataset.erange;
  if (!r) return;
  clearFocusedReportTarget();
  if (r === 'back') { closeCustomRange(); return; }
  if (r === 'custom') { openCustomRange(); return; }
  enUI.range = r; enUI.limit = 50;
  customRangeOpen = false;
  syncRangeControls();
  renderEntries();
});
$('entriesApplyRange').addEventListener('click', () => { clearFocusedReportTarget(); applyCustomRange('entries'); });
$('enExpandAll').addEventListener('click', () => {
  clearFocusedReportTarget();
  enUI.allOpen = !enUI.allOpen;
  enUI.expanded.clear();
  renderEntries();
});
$('entryMore').addEventListener('click', (e) => {
  if (e.target.id === 'enMore') { clearFocusedReportTarget(); enUI.limit += 50; renderEntries(); }
});

$('entryList').addEventListener('click', async (e) => {
  const toggle = e.target.closest('[data-toggle-notes]')?.dataset.toggleNotes;
  if (toggle) {
    if (enUI.expanded.has(toggle)) enUI.expanded.delete(toggle);
    else enUI.expanded.add(toggle);
    renderEntries();
    return;
  }
  const ed = e.target.dataset.editE, dl = e.target.dataset.delE;
  if (ed) openEntryDialog(S.entries.find((x) => x.id === ed));
  else if (dl) {
    await db.deleteEntry(dl);
    await load();
    showToast(translateText('toast.entryDeleted'), {
      action: {
        label: translateText('common.undo'),
        onClick: async () => { await db.restoreEntry(dl); await load(); },
      },
    });
  }
});

/* 一鍵複製 Markdown 總結 */
async function copySummary(btn, dates, entries = S.entries) {
  const md = buildSummary({ dates, entries, projects: S.projects, tasks: S.tasks, locale: currentLocale });
  const label = btn.textContent;
  if (!md) btn.textContent = translateText('entry.noRecords');
  else btn.textContent = (await copyToClipboard(md)) ? translateText('common.copied') + ' ✓' : translateText('entry.copyFailed');
  setTimeout(() => { btn.textContent = label; }, 1500);
}

// 報表與紀錄共用同一個匯出選單；各自跟著該分頁目前的區間與篩選
document.addEventListener('click', (e) => {
  document.querySelectorAll('.export-menu[open]').forEach((menu) => {
    if (!menu.contains(e.target)) menu.open = false;
  });
  const button = e.target.closest('[data-export]');
  if (!button) return;
  const menu = button.closest('.export-menu');
  const isReport = menu.dataset.exportScope === 'report';
  const rows = isReport ? inRange() : filteredEntries();
  if (button.dataset.export === 'today') copySummary(button, [fmtDate(new Date().toISOString())], isReport ? S.entries.filter(reportMatches) : S.entries);
  if (button.dataset.export === 'range') copySummary(button, [...new Set(rows.map((x) => fmtDate(x.startedAt)))].sort(), rows);
  if (button.dataset.export === 'csv') {
    exportCsvOf(rows, isReport ? range : 'filtered');
    menu.open = false;
  }
});

$('addEntry').addEventListener('click', () => {
  const now = new Date();
  openEntryDialog({
    id: null, description: '', projectId: null, taskId: null,
    startedAt: new Date(now.getTime() - 3600e3).toISOString(),
    endedAt: now.toISOString(),
  });
});

function openEntryDialog(e) {
  $('dlgTitle').textContent = e.id ? translateText('dialog.edit') : translateText('dialog.manual');
  $('enId').value = e.id || '';
  $('enDesc').value = e.description || '';
  $('enProject').innerHTML = `<option value="">${esc(translateText('dialog.noProject'))}</option>` +
    flattenTree(S.projects).map((p) =>
      `<option value="${p.id}">${esc(indentLabel(p.name, p.depth))}</option>`).join('');
  $('enProject').value = e.projectId || '';
  $('enTaskIncludeDone').checked = S.tasks.some((task) => task.id === e.taskId && task.status === 'done');
  renderEntryTasks(e.taskId || '');
  $('enStart').value = toLocalInput(e.startedAt);
  $('enEnd').value = toLocalInput(e.endedAt);
  entryDialogTags = [...(e.tagIds || [])];
  renderEntryTags();
  $('enNotes').value = e.notes || '';
  syncMarkdownEditor($('enNotes'));
  $('entryDlg').showModal();
  growNotes();   // dialog 開啟後才量得到高度
  entryDialogSnapshot = entryDialogValues();
}

let entryDialogSnapshot = '';
let entryDialogTags = [];
const entryDialogValues = () => JSON.stringify([...['enDesc', 'enProject', 'enTask', 'enStart', 'enEnd', 'enNotes'].map((id) => $(id).value), entryDialogTags]);

function renderEntryTags() {
  $('enTags').innerHTML = S.tags.length
    ? S.tags.map((tag) => {
      const on = entryDialogTags.includes(tag.id);
      return `<button type="button" class="timer-tag${on ? ' on' : ''}" aria-pressed="${on}"
        data-entry-tag="${tag.id}">${esc(tag.name)}</button>`;
    }).join('')
    : `<span class="cap">${esc(translateText('tag.noTags'))}</span>`;
}
$('enTags').addEventListener('click', (event) => {
  const id = event.target.closest('[data-entry-tag]')?.dataset.entryTag;
  if (!id) return;
  entryDialogTags = entryDialogTags.includes(id)
    ? entryDialogTags.filter((tagId) => tagId !== id)
    : [...entryDialogTags, id];
  renderEntryTags();
});
// Esc 很容易誤按，有改過才多問一次
$('entryDlg').addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
  if (entryDialogValues() === entryDialogSnapshot) return;
  event.preventDefault();
  if (confirm(translateText('dialog.discardConfirm'))) $('entryDlg').close('cancel');
});

$('entryCancel').addEventListener('click', () => $('entryDlg').close('cancel'));

$('entryForm').addEventListener('submit', async (ev) => {
  if (ev.submitter?.value !== 'save') return;
  const start = fromLocalInput($('enStart').value);
  const end = fromLocalInput($('enEnd').value);
  if (new Date(end) <= new Date(start)) { alert(translateText('entry.endMustFollowStart')); return; }
  const id = $('enId').value;
  const old = S.entries.find((x) => x.id === id);
  await db.upsertEntry({
    ...(old || {}),
    id: id || undefined,
    description: $('enDesc').value,
    projectId: $('enProject').value || null,
    taskId: $('enTask').value || null,
    notes: $('enNotes').value,
    // 沒顯示出來的標籤 id（例如已刪除的）原樣保留，只改使用者點選的
    tagIds: [...entryDialogTags],
    startedAt: start, endedAt: end,
    source: id ? old.source : 'manual',
  });
  await load();
});

/* ---------------- 設定 ---------------- */
function renderSettings() {
  $('stIdle').value = S.settings.idleThresholdMin;
  $('stRound').value = String(S.settings.roundToMin);
  $('stGoal').value = S.settings.dailyGoalHours;
  $('stDigest').value = S.settings.dailyDigestTime || '';
  $('stLongTimer').value = S.settings.longTimerHours;
  renderNotificationStatus();
  $('stNotesEditor').value = normalizeMarkdownEditorMode(S.settings.notesEditor);
  $('stLanguage').value = normalizeLanguagePreference(S.settings.language);
  $('stTheme').value = normalizeTheme(S.settings.theme);
  initializeMarkdownEditors(S.settings.notesEditor);
  renderShortcuts();
  renderBackupState();
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function renderStorageUsage() {
  const bytes = await Promise.resolve(chrome.storage.local.getBytesInUse?.(null)).catch(() => null);
  $('stStorageUsage').textContent = typeof bytes === 'number'
    ? translateText('settings.storageUsage', { size: formatBytes(bytes) })
    : '';
}

function renderBackupState() {
  renderDriveBackup();
  renderStorageUsage();
  const { lastBackupAt = null, snoozeUntil = null } = S.backup || {};
  $('stLastBackup').textContent = lastBackupAt
    ? translateText('settings.lastBackup', { date: fmtDate(lastBackupAt) })
    : translateText('settings.neverBackedUp');
  const oldestEntryAt = S.entries.reduce((oldest, entry) => (!oldest || entry.startedAt < oldest ? entry.startedAt : oldest), null);
  const reminder = backupReminder({ lastBackupAt, snoozeUntil, oldestEntryAt });
  $('backupBanner').hidden = !reminder;
  if (reminder) {
    $('backupBannerText').textContent = reminder.days === null
      ? translateText('backup.reminderNever')
      : translateText('backup.reminder', { days: reminder.days });
  }
}

async function renderShortcuts() {
  const commands = await chrome.commands?.getAll?.();
  $('stShortcutsRow').hidden = !commands;
  if (!commands) return;
  const label = { 'toggle-timer': 'settings.shortcutToggle', _execute_action: 'settings.shortcutPopup', 'open-side-panel': 'settings.shortcutPanel' };
  $('stShortcuts').textContent = commands
    .filter((command) => label[command.name])
    .map((command) => `${translateText(label[command.name])} ${command.shortcut || translateText('settings.shortcutUnset')}`)
    .join(' · ');
}
$('stShortcutsEdit').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));
$('saveSettings').addEventListener('click', async () => {
  await db.saveSettings({
    idleThresholdMin: Math.max(1, Number($('stIdle').value) || 15),
    roundToMin: Number($('stRound').value) || 0,
    dailyGoalHours: Math.max(0, Number($('stGoal').value) || 0),
    dailyDigestTime: $('stDigest').value || '',
    longTimerHours: Math.min(24, Math.max(0, Number($('stLongTimer').value) || 0)),
    notesEditor: normalizeMarkdownEditorMode($('stNotesEditor').value),
    language: normalizeLanguagePreference($('stLanguage').value),
    theme: normalizeTheme($('stTheme').value),
  });
  await load();
  showToast(translate(currentLocale, 'settings.saved'));
});

/* ---------------- 通知 ---------------- */
/** 系統關掉 Chrome 通知時提醒不會出現，先在設定頁講清楚 */
function renderNotificationStatus(message = '') {
  const status = $('stNotificationStatus');
  if (!chrome.notifications?.getPermissionLevel) {
    status.textContent = message || translateText('settings.notificationsUnavailable');
    status.classList.toggle('is-warning', !message);
    $('stTestNotification').disabled = true;
    return;
  }
  chrome.notifications.getPermissionLevel((level) => {
    const denied = level === 'denied';
    status.textContent = denied ? translateText('settings.notificationsDenied') : message;
    status.classList.toggle('is-warning', denied);
  });
}
$('stTestNotification').addEventListener('click', () => {
  if (!chrome.notifications?.create) return;
  chrome.notifications.create(`ts-test-${Date.now()}`, {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icons/icon128.png'),
    title: translateText('notification.testTitle'),
    message: translateText('notification.testBody'),
    priority: 1,
  }, () => renderNotificationStatus(translateText('settings.notificationSent')));
});

/* ---------------- 匯出 / 匯入 ---------------- */
function download(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  URL.revokeObjectURL(url);
}

function exportCsvOf(rows, tag) {
  const head = ['date', 'start', 'end', 'seconds', 'hours', 'project', 'task', 'description', 'notes', 'tags'];
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = rows.map((e) => {
    const p = S.projects.find((x) => x.id === e.projectId);
    const t = S.tasks.find((x) => x.id === e.taskId);
    const sec = db.durationSec(e);
    return [
      fmtDate(e.startedAt), fmtClock(e.startedAt), fmtClock(e.endedAt),
      sec, (sec / 3600).toFixed(2),
      p ? pathOf(S.projects, p.id).join(' / ') : '', t?.title || '',
      e.description || '', e.notes || '',
      (e.tagIds || []).map((id) => S.tags.find((x) => x.id === id)?.name).filter(Boolean).join('|'),
    ].map(q).join(',');
  });
  // BOM 讓 Excel 正確辨識 UTF-8
  download(`todotracker-${tag}-${fmtDate(new Date().toISOString())}.csv`,
    '﻿' + [head.join(','), ...lines].join('\n'), 'text/csv;charset=utf-8');
}

async function downloadBackup(tag = 'backup', snapshot) {
  const data = snapshot ?? await db.exportAll();
  download(`todotracker-${tag}-${fmtDate(new Date().toISOString())}.json`,
    JSON.stringify(data, null, 2), 'application/json');
  await db.markBackedUp();
  S.backup = await db.getBackupState();
  renderBackupState();
}

// 匯入和清空都無法復原，有資料就先留一份
async function backupBeforeOverwrite(tag) {
  const data = await db.exportAll();
  await downloadBackup(tag, data);
}

$('backup').addEventListener('click', () => downloadBackup());
$('backupBannerNow').addEventListener('click', () => downloadBackup());
$('backupBannerLater').addEventListener('click', async () => {
  await db.snoozeBackupReminder(backupSnoozeUntil());
  S.backup = await db.getBackupState();
  renderBackupState();
});

async function restoreBackup(data) {
  db.assertBackup(data);
  if (!confirm(`${translateText('settings.importConfirm')}\n${translateText('settings.autoBackupNote')}`)) return;
  await backupBeforeOverwrite('before-import');
  await db.importAll(data);
  await load();
  showToast(translateText('settings.imported'));
}

let driveBackupState = {};
let driveBackupBusy = false;
const driveBackupButtons = ['Connect', 'Disconnect', 'Now', 'List', 'Restore'];
const driveBackupNode = (suffix) => $('driveBackup' + suffix);

async function driveBackupRequest(action, id) {
  const response = await chrome.runtime.sendMessage({ type: 'drive-backup', action, id });
  if (!response?.ok) throw new Error(response?.error || 'backupFailed');
  return response.value;
}

function renderDriveBackup() {
  const { configured, enabled, lastBackupAt, error } = driveBackupState;
  driveBackupNode('Connect').hidden = !configured || (enabled && error !== 'authorizationRequired');
  for (const suffix of ['Disconnect', 'Now', 'List']) driveBackupNode(suffix).hidden = !enabled;
  for (const suffix of driveBackupButtons) driveBackupNode(suffix).disabled = driveBackupBusy;
  const messages = [];
  if (!configured) messages.push(translateText('driveBackup.setupRequired'));
  else if (!enabled) messages.push(translateText('driveBackup.disconnected'));
  else {
    messages.push(translateText('driveBackup.connected', { account: driveBackupState.email || 'Google Drive' }));
    messages.push(lastBackupAt
      ? translateText('settings.lastBackup', { date: new Date(lastBackupAt).toLocaleString(currentLocale) })
      : translateText('settings.neverBackedUp'));
    if (error) messages.push(translateText(`driveBackup.${error}`));
  }
  driveBackupNode('Status').textContent = messages.join(' ');
}

async function refreshDriveBackup() {
  try {
    driveBackupState = await driveBackupRequest('status');
    renderDriveBackup();
  } catch {
    driveBackupNode('Status').textContent = translateText('driveBackup.backupFailed');
  }
}

function driveBackupAction(suffix, action) {
  driveBackupNode(suffix).addEventListener('click', async () => {
    driveBackupBusy = true;
    driveBackupNode('Feedback').textContent = '';
    renderDriveBackup();
    try {
      await action();
    } catch (error) {
      const code = ['authorizationRequired', 'invalidBackup', 'setupRequired'].includes(error.message)
        ? error.message : 'backupFailed';
      driveBackupNode('Feedback').textContent = translateText(`driveBackup.${code}`);
      if (code === 'authorizationRequired') {
        driveBackupNode('RestoreControls').hidden = true;
        await refreshDriveBackup();
        driveBackupState.error = code;
      }
    } finally {
      driveBackupBusy = false;
      renderDriveBackup();
    }
  });
}

function clearDriveBackupHistory() {
  driveBackupNode('RestoreControls').hidden = true;
  driveBackupNode('Version').replaceChildren();
}

driveBackupAction('Connect', async () => {
  await driveBackupRequest('connect');
  clearDriveBackupHistory();
  await refreshDriveBackup();
});
driveBackupAction('Disconnect', async () => {
  await driveBackupRequest('disconnect');
  clearDriveBackupHistory();
  await refreshDriveBackup();
});
driveBackupAction('Now', async () => {
  await driveBackupRequest('backup');
  clearDriveBackupHistory();
  await refreshDriveBackup();
  driveBackupNode('Feedback').textContent = translateText('driveBackup.upToDate');
  S.backup = await db.getBackupState();
  renderBackupState();
});
driveBackupAction('List', async () => {
  clearDriveBackupHistory();
  const files = await driveBackupRequest('list');
  if (!files.length) {
    driveBackupNode('Feedback').textContent = translateText('driveBackup.empty');
    return;
  }
  driveBackupNode('Version').replaceChildren(...files.map(({ id, createdTime }) =>
    new Option(new Date(createdTime).toLocaleString(currentLocale), id)));
  driveBackupNode('RestoreControls').hidden = false;
});
driveBackupAction('Restore', async () => {
  const id = driveBackupNode('Version').value;
  if (!id) return;
  const data = await driveBackupRequest('download', id);
  try {
    await restoreBackup(data);
  } catch (error) {
    alert(`${translateText('settings.importFailed')}: ${error.message}`);
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.driveBackupState) return;
  if (!changes.driveBackupState.newValue?.enabled) clearDriveBackupHistory();
  refreshDriveBackup();
});
refreshDriveBackup();

$('restoreBtn').addEventListener('click', () => $('restoreFile').click());
$('restoreFile').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    await restoreBackup(JSON.parse(await f.text()));
  } catch (err) {
    alert(`${translateText('settings.importFailed')}: ${err.message}`);
  } finally {
    e.target.value = '';   // 同一個檔案才能再選一次
  }
});

$('wipe').addEventListener('click', async () => {
  if (!confirm(`${translateText('settings.wipeConfirm')}\n${translateText('settings.autoBackupNote')}`)) return;
  await backupBeforeOverwrite('before-wipe');
  await chrome.storage.local.clear();
  await load();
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
    if (hadFocusedTarget) { renderEntries(); renderTodos(); }
  }
  syncTabs($('tabs'), name);
  // 窄寬度時分頁列會橫向捲動，把目前分頁捲到看得見的位置
  const tabs = $('tabs');
  const activeTab = tabs.querySelector('.tab.active');
  if (activeTab) {
    const offset = activeTab.getBoundingClientRect().left - tabs.getBoundingClientRect().left;
    tabs.scrollLeft += offset - (tabs.clientWidth - activeTab.offsetWidth) / 2;
  }
  OPTIONS_TABS.forEach((n) => { $('p-' + n).hidden = n !== name; });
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
  renderEntries();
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
  renderTodos();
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
$('reportProject').addEventListener('change', (e) => { reportFilter.projectId = e.target.value; renderReport(); });
$('reportTag').addEventListener('change', (e) => { reportFilter.tagId = e.target.value; renderReport(); });
$('reportFilterClear').addEventListener('click', () => { reportFilter = { projectId: '', tagId: '' }; renderReport(); });
$('reportGaps').addEventListener('click', (e) => {
  const hideDay = e.target.closest('[data-gaps-hide]')?.dataset.gapsHide;
  if (hideDay) {
    try { localStorage.setItem(GAPS_HIDDEN_KEY, hideDay); } catch {}
    $('reportGaps').innerHTML = '';
    return;
  }
  const gap = e.target.closest('[data-gap-start]');
  if (!gap) return;
  openEntryDialog({
    id: null, description: '', projectId: null, taskId: null,
    startedAt: gap.dataset.gapStart, endedAt: gap.dataset.gapEnd,
  });
});
$('byProject').addEventListener('click', (e) => {
  const tag = e.target.closest('[data-report-tag]')?.dataset.reportTag;
  if (!tag) return;
  // 點標籤列就用它篩選整份報表，再點一次取消
  reportFilter.tagId = reportFilter.tagId === tag ? '' : tag;
  renderReport();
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
  renderReport();
});
$('rangePrev').addEventListener('click', () => { rangeOffset -= 1; renderReport(); });
$('rangeNext').addEventListener('click', () => { rangeOffset = Math.min(0, rangeOffset + 1); renderReport(); });
$('reportApplyRange').addEventListener('click', () => applyCustomRange('report'));

// 進頁預設本週
range = 'week';
document.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.range === 'week'));
initCollapse();
syncRangeControls();
resetTodoForm();
resetSchForm();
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
    openEntry: (id) => { const entry = S.entries.find((item) => item.id === id); if (entry) openEntryDialog(entry); else selectTab('timer'); },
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
  if (noteUi.editingId) return true;
  const active = document.activeElement;
  return Boolean(active?.matches('input, textarea, select, [contenteditable="true"]')
    && active.closest('#byProject, #projList, #pjNoteList, #projectWorkspace, #todoList, #schList, #tagList, #entryList'));
}

function renderDataLists() {
  renderReport(); renderProjects(); renderTodos(); renderSchedules(); renderTags(); renderEntries();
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
  if (area === 'local' && ['calendarPlans', 'projects', 'tags', 'tasks', 'entries', 'schedules', 'timer', 'settings'].some(key => key in changes)) scheduleDataRefresh();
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
