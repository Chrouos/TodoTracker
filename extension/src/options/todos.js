/**
 * todos.js — 管理頁的「Todo」分頁：清單、篩選、表單，以及每個 Todo 的工時索引（專案工作區與報表共用）。
 * 從 options.js 拆出來，寫法同 schedules.js；todoFocusId 由 options.js 管，這裡只讀。
 */
import * as db from '../lib/db.js';
import { translate } from '../lib/i18n.js';
import { fmtClock, fmtDate } from '../lib/time.js';
import { flattenTree, indentLabel, pathOf } from '../lib/tree.js';
import { attentionLevel, attentionTodos, dueLabel, dueSoonKey, entriesForTask, estimateHoursInput, estimateMinutesFromHours, estimateProgress, flattenTodoTree, isDueSoon, leadLabel, stampLabel, taskMetrics, withRunningEntry } from '../lib/tasks.js';
import { TODO_PRIORITIES, TODO_STATUSES, filterTasks, normalizePriority, normalizeStatus, priorityLabel, statusLabel, taskCountLabel } from '../lib/todo-filter.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function createTodosController({ getState, getLocale, load, showToast, fmtHM, renderMarkdownPreview, syncMarkdownEditor, initializeMarkdownPreviews, descendantSet, clearFocusedReportTarget, getTodoFocusId }) {
  const translateText = (key, variables) => translate(getLocale(), key, variables);


  /** Todo 列右側的累積工時；有預估時加上預估與進度條，超出就標紅 */
  /** 累積工時要含正在計時的時段，和 popup 顯示一致 */
  const workedEntries = () => withRunningEntry(getState().entries, getState().timer);

  /*
   * 每個 Todo 的紀錄。原本每一列都把全部紀錄篩一遍（Todo 數 × 紀錄數），資料多時管理頁要好幾秒；
   * 改成分組一次。S 每次載入都整個換掉，所以用 getState().entries／getState().timer 是否換過判斷；計時中的時段算到現在，每分鐘重算。
   */
  let taskEntryIndex = null;
  function taskEntryGroups() {
    const minute = Math.floor(Date.now() / 60000);
    if (!taskEntryIndex || taskEntryIndex.entries !== getState().entries || taskEntryIndex.timer !== getState().timer || taskEntryIndex.minute !== minute) {
      const group = (entries) => {
        const map = new Map();
        for (const entry of entries) {
          if (!entry.taskId) continue;
          if (!map.has(entry.taskId)) map.set(entry.taskId, []);
          map.get(entry.taskId).push(entry);
        }
        return map;
      };
      taskEntryIndex = { entries: getState().entries, timer: getState().timer, minute, worked: group(workedEntries()), saved: group(getState().entries) };
    }
    return taskEntryIndex;
  }
  /** 這張 Todo 的紀錄，含計時中的時段（算工時用） */
  const taskWorkedEntries = (task) => taskEntryGroups().worked.get(task.id) || [];
  /** 這張 Todo 已存的紀錄（列出工作紀錄用） */
  const taskSavedEntries = (task) => taskEntryGroups().saved.get(task.id) || [];

  function todoDurationHtml(task, metrics) {
    const progress = estimateProgress(task.estimateMinutes, metrics.worked);
    if (!progress && !metrics.worked) return '';
    const worked = metrics.worked ? fmtHM(metrics.worked) : '—';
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

  let drawnDueSoon = null;
  function refreshDueSoon(isInUse) {
    if (drawnDueSoon !== null && dueSoonKey(getState().tasks) !== drawnDueSoon && !isInUse($('todoList'))) renderTodos();
  }

  function renderTodos() {
    drawnDueSoon = dueSoonKey(getState().tasks);
    const noTodosLabel = translate(getLocale(), 'todo.noTodos');
    const tree = flattenTree(getState().projects);
    const opts = (blank) => `<option value="">${blank}</option>` +
      tree.map((p) => `<option value="${p.id}">${esc(indentLabel(p.name, p.depth))}</option>`).join('');
    const priorityOpts = (blank = null) => (blank === null ? '' : `<option value="">${blank}</option>`) +
      TODO_PRIORITIES.map((p) => `<option value="${p.value}">${priorityLabel(p.value, getLocale())}</option>`).join('');
    const statusOpts = TODO_STATUSES
      .map((item) => `<option value="${item.value}">${statusLabel(item.value, getLocale())}</option>`).join('');

    const keepP = $('tdProject').value;
    $('tdProject').innerHTML = opts(translateText('common.uncategorizedOption'));
    $('tdProject').value = keepP;

    const keepParent = $('tdParent').value;
    const editingId = $('tdId').value;
    const descendants = new Set();
    const collectDescendants = (id) => getState().tasks.forEach((task) => {
      if (task.parentId === id && !descendants.has(task.id)) {
        descendants.add(task.id);
        collectDescendants(task.id);
      }
    });
    if (editingId) collectDescendants(editingId);
    $('tdParent').innerHTML = `<option value="">${esc(translateText('common.topLevelTask'))}</option>` + getState().tasks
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

    const list = filterTasks(getState().tasks, {
      projectScope: scope,
      priority: keepPriorityFilter,
      status: statusFilter,
      query: getTodoFocusId() ? '' : $('tdSearch').value,
    })
      .filter((task) => !getTodoFocusId() || task.id === getTodoFocusId());

    // 需要注意的集中在最上面，不再列在專案底下；上層不在同一組的子 Todo 排成第一層，meta 會寫出父任務
    const projectPath = (project) => project ? esc(pathOf(getState().projects, project.id).join(' / ')) : translateText('todo.unclassified');
    const attentionTasks = attentionTodos(list);
    const attentionIds = new Set(attentionTasks.map((task) => task.id));
    const groups = [
      {
        heading: `${translateText('todo.needsAttention')} <span class="num">${attentionTasks.length}</span>`,
        rows: attentionTasks.map((task) => ({ ...task, depth: 0 })),
      },
      ...[...tree, null].map((project) => ({
        heading: `<span class="swatch" style="background:${project ? project.color : '#9a9898'}"></span>${projectPath(project)}`,
        rows: flattenTodoTree(list.filter((task) => !attentionIds.has(task.id) && (task.projectId || null) === (project?.id ?? null))),
      })),
    ];
    const orderedTasks = groups.flatMap(({ heading, rows }) => rows.map((task, index) => ({ ...task, heading: index ? '' : heading })));

    $('tdCount').textContent = taskCountLabel(list, statusFilter === 'all', statusFilter, getLocale());

    $('todoList').innerHTML = list.length
      ? orderedTasks.map((t) => {
          const done = t.status === 'done';
          const m = taskMetrics(t, taskWorkedEntries(t));
          const workEntries = entriesForTask(t, taskSavedEntries(t));
          const dl = dueLabel(m, done, getLocale());
          const separatedParent = !t.depth && t.parentId ? getState().tasks.find((item) => item.id === t.parentId) : null;

          // 標題旁只留需要注意的：緊急／高優先、逾期或今天到期；其他都放灰字 meta 列
          const priority = normalizePriority(t.priority);
          const urgentDue = dl && !done && m.dueDelta <= 0;
          const attention = attentionLevel(t, m);
          const dueToday = !done && m.dueDelta === 0; // 標籤已經寫了今天幾點，meta 不再重複
          const meta = [
            attention ? projectPath(getState().projects.find((item) => item.id === t.projectId)) : '',
            separatedParent ? `${translateText('todo.parent')} ${esc(separatedParent.title)}` : '',
            t.dueDate && !dueToday ? `${translateText('todo.dueDate')} ${t.dueDate}${t.dueTime ? ` ${t.dueTime}` : ''}` : '',
            dl && !urgentDue ? dl : '',
            t.completedAt ? `${translateText('todo.completedAt')} ${stampLabel(t.completedAt, getLocale())}` : '',
            m.leadMs !== null ? `<span title="${esc(`${translateText('todo.openedAt')} ${stampLabel(t.openedAt, getLocale())}`)}">${translateText('summary.lead', { duration: leadLabel(m.leadMs, getLocale()) })}</span>` : '',
            t.status === 'doing' ? translateText('todo.status.doing') : '',
            t.scheduleId ? `<span title="${translateText('todo.generatedBySchedule')}">${translateText('todo.schedule')}</span>` : '',
            t.reopenCount ? translateText('todo.reopened', { count: t.reopenCount }) : '',
          ].filter(Boolean).map((item) => `<span class="todo-meta-item">${item}</span>`).join(' ');

          return `${t.heading ? `<div class="task-project-heading">${t.heading}</div>` : ''}
          <div class="row-item todo-card task-item activity-row${attention ? ` is-${attention}` : ''}${done ? ' done' : ''}" data-todo-id="${esc(t.id)}" style="--task-depth:${t.depth}">
            ${t.depth ? '<span class="task-branch" aria-hidden="true">↳</span>' : ''}
            <button class="todo-check activity-status${done ? ' is-done' : ''}" data-check="${t.id}" role="checkbox" aria-checked="${done}"
              title="${done ? translateText('todo.reopen') : translateText('todo.markDone')}" aria-label="${done ? translateText('todo.reopen') : translateText('todo.markDone')}"><span aria-hidden="true">${done ? '✓' : ''}</span></button>
            <span class="todo-attention" aria-hidden="true"></span>
            <div class="main">
              <div class="todo-title"><span class="todo-title-text">${esc(t.title)}</span>
                ${!done && (priority === 'urgent' || priority === 'high') ? `<span class="badge priority-${priority}">${priorityLabel(priority, getLocale())}</span>` : ''}
                ${urgentDue ? `<span class="badge${m.isLate ? ' overdue' : isDueSoon(t) ? ' due-soon' : ' due-today'}">${esc(dl)}</span>` : ''}
              </div>
              <div class="sub todo-meta">${meta}</div>
            </div>
            ${t.notes || workEntries.length ? `<div class="todo-body">
              ${t.notes ? renderMarkdownPreview(t.notes, 'notes') : ''}
              ${workEntries.length ? `<details class="todo-worklog"><summary>${translateText('todo.workLog', { count: workEntries.length, duration: fmtHM(m.worked) })}</summary>
                <div class="todo-worklog-list">${workEntries.map((entry) => `<div class="todo-worklog-row">
                  <span class="num mute">${fmtDate(entry.startedAt)}<br />${fmtClock(entry.startedAt)}–${fmtClock(entry.endedAt)}</span>
                  <span class="grow">${esc(entry.description || translateText('common.noDescription'))}${entry.notes ? renderMarkdownPreview(entry.notes) : ''}</span>
                  <span class="num">${fmtHM(db.durationSec(entry))}</span>
                </div>`).join('')}</div></details>` : ''}
            </div>` : ''}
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

  let openedStatus = null;   // 開始編輯時的狀態

  function resetTodoForm() {
    openedStatus = null;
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
    const old = getState().tasks.find((t) => t.id === $('tdId').value);
    const savedTask = await db.upsertTask({
      ...(old || {}),
      id: $('tdId').value || undefined,
      title: $('tdTitle').value,
      projectId: $('tdProject').value || null,
      parentId: $('tdParent').value || null,
      // 沒動過狀態就用最新的，編輯期間在別處結案的 Todo 才不會被重新打開
      status: old && $('tdStatus').value === openedStatus ? old.status : $('tdStatus').value,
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
      const t = getState().tasks.find((x) => x.id === check);
      await db.upsertTask({ ...t, status: t.status === 'done' ? 'todo' : 'done' });
      showToast(translateText(t.status === 'done' ? 'toast.todoReopened' : 'toast.todoCompleted', { title: t.title }));
    } else if (run) {
      const t = getState().tasks.find((x) => x.id === run);
      await db.startTimer({ projectId: t.projectId, taskId: t.id, description: t.title });
    } else if (addSubtask) {
      const parent = getState().tasks.find((x) => x.id === addSubtask);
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
      const t = getState().tasks.find((x) => x.id === ed);
      $('tdId').value = t.id; $('tdTitle').value = t.title;
      $('tdProject').value = t.projectId || '';
      $('tdParent').value = t.parentId || '';
      $('tdStatus').value = t.status; openedStatus = t.status; $('tdNotes').value = t.notes || '';
      syncMarkdownEditor($('tdNotes'));
      $('tdPriority').value = normalizePriority(t.priority);
      $('tdDue').value = t.dueDate || '';
      $('tdDueTime').value = t.dueTime || '';
      $('tdEstimate').value = estimateHoursInput(t.estimateMinutes);
      $('tdOpened').value = stampLabel(t.openedAt, getLocale());
      $('tdDone').value = stampLabel(t.completedAt, getLocale());
      const m = taskMetrics(t, taskWorkedEntries(t));
      $('tdWorked').value = m.worked ? fmtHM(m.worked) : '—';
      $('tdCancel').hidden = false;
      setTodoFormExpanded(true); // 會順便讓備註重算高度
      $('tdTitle').focus();
      return;
    } else if (del) {
      const t = getState().tasks.find((x) => x.id === del);
      if (!confirm(translateText('todo.deleteConfirm'))) return;
      await db.deleteTask(del);
      showToast(translateText('toast.todoDeleted', { title: t?.title || '' }));
    } else return;

    await load();
  });

  return { render: renderTodos, refreshDueSoon, reset: resetTodoForm, workedEntries, taskWorkedEntries, taskSavedEntries };
}
