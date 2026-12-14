/**
 * projects.js — 管理頁的「專案」分頁：專案樹、專案工作區（目標／筆記時間軸、Todo、工作紀錄）。
 * 從 options.js 拆出來，寫法同 schedules.js。
 */
import * as db from '../lib/db.js';
import { translate } from '../lib/i18n.js';
import { fmtClock, fmtDate } from '../lib/time.js';
import { childrenOf, flattenTree, indentLabel, pathOf, rollup } from '../lib/tree.js';
import { groupCompletedTasks } from '../lib/workspace-history.js';
import { orderProjectNotes, splitNoteTitle } from '../lib/project-notes.js';
import { lineSVG } from '../lib/charts.js';
import { entriesForTask, taskMetrics } from '../lib/tasks.js';
import { renderMarkdown } from '../lib/markdown.js';
import { mountMarkdownEditor, normalizeMarkdownEditorMode } from '../lib/markdown-editor.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function createProjectsController({ getState, getLocale, load, showToast, fmtHM, renderMarkdownPreview, markdownEditors, syncMarkdownEditor, initializeMarkdownPreviews, taskWorkedEntries, taskSavedEntries, descendantSet }) {
  const translateText = (key, variables) => translate(getLocale(), key, variables);

  function renderProjects() {
    const own = db.secondsByProject(getState().entries.filter((e) => e.endedAt));
    const roll = rollup(getState().projects, own);
    const tree = flattenTree(getState().projects);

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
          const open = getState().tasks.filter((x) => x.projectId === p.id && x.status !== 'done' && x.status !== 'archived').length;
          const r = roll.get(p.id) || { own: 0, total: 0 };
          const kids = childrenOf(getState().projects, p.id).length;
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
    const project = getState().projects.find((item) => item.id === workspaceProjectId);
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
        mode: normalizeMarkdownEditorMode(getState().settings.notesEditor),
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
      const note = getState().projects.find((item) => item.id === pid)?.notes?.find((item) => item.id === pin);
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
        const project = getState().projects.find((item) => item.id === task.projectId);
        return renderWorkspaceTodo(task, project, allTasks);
      }).join('') : `<div class="empty">${translateText('project.noItems')}</div>`;
    if (status === 'done') {
      const total = items.reduce((sum, task) => sum + taskMetrics(task, taskWorkedEntries(task)).worked, 0);
      return `<details class="workspace-todo-group${doneClass}" data-workspace-todo-group="done">
        <summary class="workspace-todo-group-head"><span>${label}</span><span class="badge">${items.length}</span><span class="workspace-todo-group-stats">${fmtHM(total)}</span></summary>
        <div class="workspace-history-toolbar"><input type="search" data-workspace-history-filter placeholder="${esc(translateText('project.historySearch'))}" aria-label="${esc(translateText('project.historySearch'))}"></div>
        <div class="workspace-todo-group-content">${items.length ? groupCompletedTasks(items).map(({ month, tasks: monthTasks }) => `<section class="workspace-history-month"><h4>${esc(month || translateText('project.historyUndated'))} <span>${monthTasks.length}</span></h4>${monthTasks.map((task) => renderWorkspaceTodo(task, getState().projects.find((project) => project.id === task.projectId), allTasks)).join('')}</section>`).join('') : body}<div class="workspace-history-empty" hidden>${translateText('project.historyNoResults')}</div></div>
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
    const project = getState().projects.find((item) => item.id === id);
    if (!project) return;
    const notesBox = $('pjNotesBox');
    workspaceProjectId = id;
    const ids = new Set([id, ...descendantSet(id)]);
    const tasks = getState().tasks.filter((task) => task.projectId && ids.has(task.projectId));
    const taskIds = new Set(tasks.map((task) => task.id));
    const entries = getState().entries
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
      <div class="workspace-section" data-workspace-section="process"><div class="workspace-section-head"><h3>${translateText('project.process')}</h3><span class="cap">${translateText('project.byDate')}</span></div><div class="workspace-process">${dailyChartRows.length ? lineSVG({ dates: dailyChartRows.map(([date]) => date), values: dailyChartRows.map(([, value]) => value) }, getLocale()) : `<div class="empty">${translateText('project.noWorkData')}</div>`}</div></div>`;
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
      const task = getState().tasks.find((item) => item.id === taskId);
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
      const p = getState().projects.find((x) => x.id === ed);
      $('pjId').value = p.id; $('pjName').value = p.name; $('pjColor').value = p.color;
      $('pjCancel').hidden = false;
      renderProjects();                      // 重建下拉，排除自己與後代
      $('pjParent').value = p.parentId || '';
      workspaceProjectId = null;
      $('pjNotesBox').hidden = true;
      $('pjName').focus();
    } else if (ar) {
      const p = getState().projects.find((x) => x.id === ar);
      await db.upsertProject({ ...p, archivedAt: p.archivedAt ? null : new Date().toISOString() });
      await load();
    } else if (dl) {
      const project = getState().projects.find((item) => item.id === dl);
      if (!confirm(translate(getLocale(), 'common.confirmDelete', { name: project?.name || 'project' }))) return;
      await db.deleteProject(dl);
      await load();
    }
  });

  return { render: renderProjects, measureNoteBodies, isEditingNote: () => Boolean(noteUi.editingId) };
}
