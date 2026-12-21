/**
 * reports.js — 管理頁的「報表」分頁：總覽數字、圖表、專案趨勢與明細、Todo 追蹤、洞察。
 * 從 options.js 拆出來，寫法同 schedules.js；區間、篩選、聚焦的 Todo 由 options.js 管，這裡只透過 getter 讀。
 */
import * as db from '../lib/db.js';
import { translate } from '../lib/i18n.js';
import { addDays, clipEntryToRange, dailySeries, durationInRange, entryOverlapsRange, fmtClock, fmtDate, localDateRange, runningSecondsSince, splitEntryByDay, startOfDay } from '../lib/time.js';
import { stackedBarSVG } from '../lib/charts.js';
import { flattenTree, indentLabel, pathOf } from '../lib/tree.js';
import { dueLabel, dueTodoAlerts, estimateSummary } from '../lib/tasks.js';
import { statusLabel } from '../lib/todo-filter.js';
import { buildTodoTrackerData, syncTodoTrackerCollapseState, trackerLevel } from '../lib/todo-tracker.js';
import { comparisonBounds, deltaPercent, trendDateBounds } from '../lib/report-range.js';
import { buildProjectDetailData, buildProjectShare, buildProjectTrendData, reportProjectColors } from '../lib/project-trend.js';
import { reportActionTarget } from '../lib/report-navigation.js';
import { NO_TAG, buildProjectHealthRows, buildProjectTaskMetrics, buildReportActionItems, buildReportQuality, buildTagShare, buildWorkspaceTodoProgress, findUntrackedGaps } from '../lib/report-metrics.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function createReportsController({ getState, getLocale, fmtShort, slashDate, displayClock, shortDate, UNCLASSIFIED, GAPS_HIDDEN_KEY, customRange, rangeAnchor, rangeStart, rangeEnd, reportFilterActive, reportMatches, reportTimer, reportTasks, inRange, renderRangeStep, renderIdleBanner, renderMarkdownPreview, initializeMarkdownPreviews, getRangeOffset, getReportFilter, getTodoFocusId, getRange, workedEntries }) {
  const translateText = (key, variables) => translate(getLocale(), key, variables);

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
    const rows = getState().entries.filter((e) => entryOverlapsRange(e, from, to) && reportMatches(e));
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
    const bounds = comparisonBounds(getRange(), { from, to }, new Date());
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
    if (getState().timer && !$('p-report').hidden) renderReportKpis(rangeStart(), rangeEnd());
  }, 60000);

  function renderReportFilters() {
    const projectOptions = [
      `<option value="">${esc(translateText('report.allProjects'))}</option>`,
      ...flattenTree(getState().projects).map((p) => `<option value="${esc(p.id)}">${esc(indentLabel(p.name, p.depth))}</option>`),
      `<option value="${UNCLASSIFIED}">${esc(translateText('todo.unclassified'))}</option>`,
    ];
    const tagOptions = [
      `<option value="">${esc(translateText('report.allTags'))}</option>`,
      ...getState().tags.map((tag) => `<option value="${esc(tag.id)}">${esc(tag.name)}</option>`),
      `<option value="${NO_TAG}">${esc(translateText('report.noTag'))}</option>`,
    ];
    // 選的專案或標籤被刪掉了就回到全部
    if (getReportFilter().projectId && getReportFilter().projectId !== UNCLASSIFIED && !getState().projects.some((p) => p.id === getReportFilter().projectId)) getReportFilter().projectId = '';
    if (getReportFilter().tagId && getReportFilter().tagId !== NO_TAG && !getState().tags.some((tag) => tag.id === getReportFilter().tagId)) getReportFilter().tagId = '';
    $('reportProject').innerHTML = projectOptions.join('');
    $('reportProject').value = getReportFilter().projectId;
    $('reportTag').innerHTML = tagOptions.join('');
    $('reportTag').value = getReportFilter().tagId;
    $('reportTag').hidden = !getState().tags.length && getReportFilter().tagId !== NO_TAG;
    $('reportProject').classList.toggle('is-active', Boolean(getReportFilter().projectId));
    $('reportTag').classList.toggle('is-active', Boolean(getReportFilter().tagId));
    $('reportFilterClear').hidden = !reportFilterActive();
  }

  function renderReportGaps(from, to) {
    const mount = $('reportGaps');
    const day = fmtDate(from);
    let hiddenDay = null;
    try { hiddenDay = localStorage.getItem(GAPS_HIDDEN_KEY); } catch {}
    // 只看單日；有篩選時其他專案的時間看起來會像空檔，所以不提示
    const singleDay = getRange() === 'today' || (getRange() === 'custom' && to && fmtDate(new Date(to.getTime() - 1)) === day);
    if (!singleDay || reportFilterActive() || hiddenDay === day) { mount.innerHTML = ''; return; }
    const dayEntries = getState().entries.filter((e) => entryOverlapsRange(e, from, to));
    const timer = getState().timer && new Date(getState().timer.startedAt) < (to || new Date()) ? getState().timer : null;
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
    const customBounds = getRange() === 'custom' ? localDateRange(customRange.from, customRange.to) : null;
    const quickBounds = getRange() === 'today' || getRange() === 'week'
      ? trendDateBounds(getRange(), rangeAnchor(), getState().settings.weekStartsOn)
      : null;
    const lineFrom = customBounds
      ? customBounds.from
      : quickBounds?.from
        ?? (getRange() === 'month' ? from : new Date(today.getTime() - 29 * 864e5));
    const lineTo = customBounds
      ? new Date(customBounds.to.getTime() - 864e5)
      : getRangeOffset() < 0 && getRange() !== 'today'
        ? new Date(to.getTime() - 864e5)   // 過去的週、月要畫到最後一天
        : quickBounds?.to ?? new Date();
    const trendEndExclusive = new Date(lineTo.getTime() + 864e5);
    const trendEntries = getState().entries.filter((e) => entryOverlapsRange(e, lineFrom, trendEndExclusive) && reportMatches(e));
    const trackerEntries = getState().entries.filter((e) => e.endedAt && !e.deletedAt && reportMatches(e));
    const series = dailySeries(
      trendEntries,
      lineFrom, lineTo, db.durationSec,
    );
    const trendDates = series.map((day) => day.date);
    renderProjectTrend(trendEntries, trendDates, trackerEntries, rows);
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
      const project = task.projectId && getState().projects.find((item) => item.id === task.projectId);
      const projectLabel = project ? pathOf(getState().projects, project.id).join(' / ') : '';
      const title = task.title?.trim() || translateText('report.dueAlertsNoTitle');
      const due = `${slashDate(task.dueDate)}${task.dueTime ? ` ${task.dueTime}` : ''}`;
      return `<button type="button" class="report-due-alert report-due-alert-${task.alertKind}" data-report-task-id="${esc(task.id)}">
        <span class="report-due-alert-main"><strong>${esc(title)}</strong>${projectLabel ? `<span class="sub">${esc(projectLabel)}</span>` : ''}</span>
        <span class="report-due-alert-meta"><span class="badge report-due-alert-badge">${esc(dueLabel(task, false, getLocale()))}</span><span class="report-due-alert-date">${esc(due)}</span></span>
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
      projects: getState().projects,
      tasks: getState().tasks,
      projectId,
      durationSec: db.durationSec,
    });
    const project = getState().projects.find((item) => item.id === projectId);
    if (!project) return;
    const projectPath = pathOf(getState().projects, project.id).join(' / ');
    const maxProjectSeconds = Math.max(...detail.projectSeries.map((series) => series.seconds), 0);
    const projectMarkup = detail.projectSeries.map((series) => {
      const seriesProject = getState().projects.find((item) => item.id === series.id);
      const seriesPath = seriesProject ? pathOf(getState().projects, seriesProject.id).join(' / ') : series.name;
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
    return statusLabel(status, getLocale());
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
      const project = projectId && getState().projects.find((item) => item.id === projectId);
      return project ? pathOf(getState().projects, project.id).join(' / ') : translateText('todo.unclassified');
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
      const idSet = new Set(ids);
      const matchingEntries = target.type === 'entry' ? rows.filter((entry) => idSet.has(entry.id)) : [];
      const details = target.type === 'entry'
        ? matchingEntries.slice(0, 2).map((entry) =>
          `<button type="button" class="report-action-detail" data-report-entry-id="${esc(entry.id)}">${esc(entry.description || translateText('common.unnamedWork'))} · ${esc(slashDate(fmtDate(entry.startedAt)))} · ${esc(fmtShort(durationInRange(entry, from, to)))}</button>`
        ).join('')
        : ids.map((id) => getState().tasks.find((task) => task.id === id)).filter(Boolean).slice(0, 2).map((task) =>
          `<button type="button" class="report-action-detail" data-report-task-id="${esc(task.id)}">${esc(task.title)} · ${translateText('todo.dueDate')} ${esc(task.dueDate ? slashDate(task.dueDate) : translateText('common.notSet'))}</button>`
        ).join('');
      const matchingCount = target.type === 'entry'
        ? matchingEntries.length
        : ids.filter((id) => getState().tasks.some((task) => task.id === id)).length;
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
      { label: translate(getLocale(), 'report.completed'), value: todoProgress.done, kind: 'done' },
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
      { label: translate(getLocale(), 'report.completed'), value: `${todoProgress.done} / ${todoProgress.total}`, tone: 'success' },
      { label: translateText('report.inProgress'), value: todoStatusCounts.doing, tone: 'info' },
      { label: translateText('todo.status.todo'), value: todoStatusCounts.todo, tone: 'muted' },
      { label: translateText('report.overdue'), value: quality.overdueTodoCount, tone: quality.overdueTodoCount ? 'danger' : 'muted' },
    ].map((item) => `<div class="report-status-metric report-status-metric-${item.tone}"><span>${esc(item.label)}</span><strong class="num">${esc(item.value)}</strong></div>`).join('');
    // 逾期已經在上方的截止提醒列出，這裡只放資料品質問題
    const attentionItems = actionItems.filter((item) => !['overdue', 'clear'].includes(item.kind));
    const actionMarkup = attentionItems.map((item) => {
      const details = actionDetails(item);
      return `
      <div class="report-action report-action-${item.tone}">
        <span class="report-action-label">${esc(translateText(actionLabels[item.kind]))}</span>
        <strong>${esc(actionValue(item))}</strong>
        <span class="report-action-hint">${item.kind === 'clear' ? translateText('report.canContinue') : translateText('report.organize')}</span>
        ${details ? `<div class="report-action-details">${details}</div>` : ''}
      </div>`;
    }).join('');
    const attentionMarkup = !attentionItems.length ? '' : `
    <section class="report-attention" aria-label="${esc(translateText('report.attention'))}">
      <div class="report-section-heading"><strong>${translateText('report.attention')}</strong></div>
      <div class="report-action-grid">${actionMarkup}</div>
    </section>`;
    const projectMarkup = healthRows.length
      ? healthRows.map((row) => {
        const label = projectLabel(row.projectId);
        const project = row.projectId && getState().projects.find((item) => item.id === row.projectId);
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

    const task = getState().tasks.find((candidate) => candidate.id === item.id);
    const project = item.projectId && getState().projects.find((candidate) => candidate.id === item.projectId);
    const projectPath = project ? pathOf(getState().projects, project.id).join(' / ') : translateText('project.uncategorized');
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
      tasks: getState().tasks,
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
        tasks: getState().tasks,
        entries,
        dates: trackerDates,
        now: new Date(),
        durationSec: db.durationSec,
        untitled: translateText('report.dueAlertsNoTitle'),
      });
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
      const project = item.projectId && getState().projects.find((candidate) => candidate.id === item.projectId);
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
    mount.innerHTML = stackedBarSVG(projectTrendState, getLocale(), {
      width: trendChartWidth || 760,
      goalHours: getState().settings.dailyGoalHours,
    });
    applyTrendHighlight();
  }
  new ResizeObserver(() => {
    const width = $('projectTrend')?.clientWidth;
    if (width && width !== trendChartWidth) paintTrendChart();
  }).observe($('byProject'));

  function renderProjectShare(rows, labels, projects) {
    const from = rangeStart();
    const to = rangeEnd();
    const now = new Date();
    // 和 KPI 總時數同一個算法，計時中的時間也算進去
    const items = rows.map((entry) => ({ projectId: entry.projectId, seconds: durationInRange(entry, from, to) }));
    const running = runningSecondsSince(reportTimer(), from, to && to < now ? to : now);
    if (running) items.push({ projectId: getState().timer.projectId, seconds: running });
    const share = buildProjectShare({ items, projects, labels });
    if (!share.total) return '';
    const maxSeconds = Math.max(...share.rows.map((row) => row.seconds));
    const lastDay = to ? fmtDate(new Date(to.getTime() - 1)) : null;
    const firstDay = fmtDate(from);
    const rangeLabel = !lastDay
      ? translateText('common.all')
      : firstDay === lastDay ? slashDate(firstDay) : todoTrackerRangeLabel(firstDay, lastDay);
    const shareRows = share.rows.map((row) => {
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
      ${shareRows}
    </section>`;
  }

  function renderTagShare(rows) {
    if (!getState().tags.length) return '';
    const from = rangeStart();
    const to = rangeEnd();
    const now = new Date();
    const items = rows.map((entry) => ({ tagIds: entry.tagIds, seconds: durationInRange(entry, from, to) }));
    const timer = reportTimer();
    const running = runningSecondsSince(timer, from, to && to < now ? to : now);
    if (running) items.push({ tagIds: timer.tagIds, seconds: running });
    const share = buildTagShare({ items, tags: getState().tags, untaggedLabel: translateText('report.noTag') });
    if (!share.total) return '';
    const maxSeconds = Math.max(...share.rows.map((row) => row.seconds));
    const multiTagged = items.some((item) => (item.tagIds || []).length > 1);
    const shareRows = share.rows.map((row) => {
      const color = /^#[0-9a-f]{6}$/i.test(row.color || '') ? row.color : '#9a9898';
      return `<button class="report-share-row" type="button" data-report-tag="${esc(row.id)}" aria-pressed="${getReportFilter().tagId === row.id}">
        <span class="report-share-name"><span class="swatch" style="background:${esc(color)}"></span><span>${esc(row.name)}</span></span>
        <span class="report-share-track"><span style="--bar-width:${Math.max(1, Math.round((row.seconds / maxSeconds) * 100))}%;--project-color:${esc(color)}"></span></span>
        <span class="num report-share-value">${fmtShort(row.seconds)}</span>
        <span class="num report-share-pct">${Math.round(row.share * 100)}%</span>
      </button>`;
    }).join('');
    return `<section class="report-share" aria-label="${esc(translateText('report.tagShare'))}">
      <div class="project-trend-toolbar"><strong class="report-chart-heading">${esc(translateText('report.tagShare'))}</strong></div>
      ${shareRows}
      ${multiTagged ? `<p class="cap report-share-note">${esc(translateText('report.tagShareNote'))}</p>` : ''}
    </section>`;
  }

  function renderProjectTrend(entries, dates, trackerEntries, rangeRows) {
    const report = $('byProject');
    const todoTrackerMount = report.querySelector('#todoTracker');
    const todoTrackerDetail = report.querySelector('#todoTrackerDetail');
    const neutralLabels = { unclassified: translateText('todo.unclassified'), other: translateText('report.otherProjects') };
    const projects = reportProjectColors(getState().projects);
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
    const chartLabel = getRange() === 'today' || getRange() === 'all'
      ? `${translateText('report.dailyHours')} · ${translateText('report.lastDays', { days: dates.length })}`
      : translateText('report.dailyHours');

    $('byProject').innerHTML = `<div class="project-trend-wrap">
      <div class="project-trend-toolbar"><strong class="report-chart-heading">${esc(chartLabel)}</strong><span class="cap">${dates.length ? esc(todoTrackerRangeLabel(dates[0], dates[dates.length - 1])) : ''}</span></div>
      <div id="projectTrend"></div>
      <div id="projectTrendTooltip" class="project-trend-tooltip"></div>
      <div class="trend-legend">${projectLinks || `<span class="mute">${translateText('report.noFocusableProject')}</span>`}</div>
      <div id="projectShare">${renderProjectShare(rangeRows, neutralLabels, projects)}</div>
      <div id="tagShare">${renderTagShare(rangeRows)}</div>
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

  return { render: renderReport };
}
