/**
 * projects.js — 管理頁的「專案」分頁：專案樹、專案工作區（目標／筆記時間軸、Todo、工作紀錄）。
 * 從 options.js 拆出來，寫法同 schedules.js。
 */
import * as db from '../lib/db.js';
import { translate } from '../lib/i18n.js';
import { fmtClock, fmtDate } from '../lib/time.js';
import { childrenOf, flattenTree, indentLabel, pathOf, rollup } from '../lib/tree.js';
import { groupCompletedTasks } from '../lib/workspace-history.js';
import { linkNoteHost, orderProjectNotes, splitNoteTitle } from '../lib/project-notes.js';
import { projectListRows } from '../lib/project-list.js';
import { lineSVG } from '../lib/charts.js';
import { entriesForTask, isDueIn, orderOpenTodos, taskMetrics } from '../lib/tasks.js';
import { renderMarkdown } from '../lib/markdown.js';
import { mountMarkdownEditor, normalizeMarkdownEditorMode } from '../lib/markdown-editor.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const COLLAPSED_KEY = 'projectListCollapsed';

export function createProjectsController({ getState, getLocale, load, showToast, fmtHM, renderMarkdownPreview, markdownEditors, syncMarkdownEditor, initializeMarkdownPreviews, taskWorkedEntries, taskSavedEntries, descendantSet }) {
  const translateText = (key, variables) => translate(getLocale(), key, variables);

  // 收合狀態只影響這台瀏覽器的畫面，不進備份
  let collapsedProjects = new Set();
  try { collapsedProjects = new Set(JSON.parse(localStorage.getItem(COLLAPSED_KEY)) || []); } catch {}
  let projectQuery = '';

  function saveCollapsedProjects() {
    const existing = new Set(getState().projects.map((project) => project.id));
    collapsedProjects = new Set([...collapsedProjects].filter((id) => existing.has(id)));
    try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsedProjects])); } catch {}
  }

  function parentProjectIds() {
    return projectListRows(flattenTree(getState().projects)).filter((row) => row.hasChildren).map((row) => row.id);
  }

  function renderProjectToolbar() {
    const parents = parentProjectIds();
    $('projToolbar').hidden = !getState().projects.length;
    const button = $('projToggleAll');
    button.hidden = !parents.length || Boolean(projectQuery.trim());
    button.textContent = translateText(parents.some((id) => !collapsedProjects.has(id)) ? 'project.collapseAll' : 'project.expandAll');
  }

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

    renderProjectToolbar();
    const searching = Boolean(projectQuery.trim());
    const rows = projectListRows(tree, { collapsed: collapsedProjects, query: projectQuery });
    $('projList').innerHTML = tree.length && !rows.length
      ? `<div class="empty">${esc(translateText('project.noProjectMatches'))}</div>`
      : tree.length
      ? `<div class="project-list-head" aria-hidden="true">
          <span>${translateText('project.project')}</span><span>${translateText('report.totalWork')}</span><span>${translateText('project.directWork')}</span><span>${translateText('common.actions')}</span>
        </div>
        ${rows.map((p) => {
          // 收合時子專案看不到，待辦數改算整棵，才不會漏看
          const counted = p.hasChildren && !p.open ? new Set([p.id, ...descendantSet(p.id)]) : new Set([p.id]);
          const open = getState().tasks.filter((x) => counted.has(x.projectId) && x.status !== 'done' && x.status !== 'archived').length;
          const r = roll.get(p.id) || { own: 0, total: 0 };
          const kids = childrenOf(getState().projects, p.id).length;
          const color = esc(p.color || '#9a9898');
          const archiveLabel = p.archivedAt ? translateText('common.restore') : translateText('common.archive');
          return `<div class="row-item project-row" data-workspace-p="${p.id}"
            style="--project-color:${color};--project-depth:${p.depth}">
            <div class="project-info">
              ${p.hasChildren && !searching
                ? `<button type="button" class="project-fold" data-fold-p="${p.id}" aria-expanded="${p.open}" aria-label="${esc(`${translateText('project.children')}：${p.name}`)}">${p.open ? '▾' : '▸'}</button>`
                : `<span class="tree-branch" aria-hidden="true">${p.depth ? '└' : ''}</span>`}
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
  const freshNoteUi = (projectId = null) => ({ projectId, composing: false, openId: null, editingId: null, editedFromWall: false, query: '' });
  let noteUi = freshNoteUi();

  function setWorkspaceToggle(button, collapsed) {
    button.textContent = translateText(collapsed ? 'project.sectionExpand' : 'project.sectionCollapse');
    button.setAttribute('aria-expanded', String(!collapsed));
  }

  // 牆上的卡片只給預覽；open 是疊在上面的大卡片，全文和編輯都在那裡
  function renderNoteCard(note, { open = false, editingText } = {}) {
    const editing = open && noteUi.editingId === note.id;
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
    const { title, parts, body: rest } = splitNoteTitle(note.text);
    const titleHTML = parts.map(({ text, url }) => (url
      ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`
      : esc(text))).join('');
    const host = linkNoteHost({ parts, body: rest });
    const body = editing
      ? `<textarea data-note-input="${esc(note.id)}" data-markdown-editor-input aria-label="${esc(`${translateText('common.edit')}：${title || translateText('project.goalsNotes')}`)}">${esc(editingText ?? note.text)}</textarea>`
      : rest
        ? `<div class="note-body markdown-preview" data-note-body><div data-markdown-content>${renderMarkdown(rest)}</div></div>`
        : '';
    return `<article class="note-card${note.pinned ? ' is-pinned' : ''}${body ? '' : ' is-title-only'}${open ? ' is-open' : ''}" data-note-id="${esc(note.id)}">
      ${title || open ? `<div class="note-card-head">
        ${title ? `<h5 class="note-title" title="${esc(title)}" data-note-title>${titleHTML}</h5>` : ''}
        ${host && !editing ? `<span class="note-host cap">${esc(host)}</span>` : ''}
        ${open && !editing ? `<button type="button" class="btn-sm note-close" data-note-close>${esc(translateText('common.close'))}</button>` : ''}
      </div>` : ''}
      ${body}
      <div class="note-card-foot">
        ${open
          ? `<span class="note-meta cap"><span class="num">${stamp(note.createdAt)}</span>${edited}</span>`
          : `<span class="note-meta cap num" title="${esc(stamp(note.createdAt) + (note.updatedAt ? ` ${translateText('project.edited')}` : ''))}">${fmtDate(note.createdAt)}</span>`}
        <div class="note-actions">
          ${open ? '' : `<button type="button" class="note-action" data-note-expand="${esc(note.id)}" aria-haspopup="dialog" hidden>${esc(translateText('project.noteExpand'))}</button>`}
          ${actions}
        </div>
      </div>
    </article>`;
  }

  // 卡片高度固定，標題或內文被切掉的才需要點開；要在畫面上量，所以 render 後才跑
  function measureNoteCards() {
    const list = $('pjNoteList');
    if (!list.offsetParent) return;
    const cards = [...list.querySelectorAll('.note-card')];
    // 先全部量完再改 class，避免每張卡片都重新排版一次
    const clipped = cards.map((card) => [...card.querySelectorAll('[data-note-title], [data-note-body], [data-markdown-content], pre')]
      .some((part) => part.scrollHeight > part.clientHeight + 1 || part.scrollWidth > part.clientWidth + 1));
    cards.forEach((card, index) => {
      card.classList.toggle('is-expandable', clipped[index]);
      card.querySelector('[data-note-expand]').hidden = !clipped[index];
    });
  }

  function destroyNoteEditor() {
    const input = $('pjNoteDialog').querySelector('[data-note-input]');
    if (input) { markdownEditors.get(input)?.destroy(); markdownEditors.delete(input); }
  }

  function renderOpenNote(project) {
    const dialog = $('pjNoteDialog');
    const note = project.notes?.find((item) => item.id === noteUi.openId);
    if (!note) { closeNote(); return; }
    // 重畫會換掉編輯框，先接住還沒存的字
    const previous = dialog.querySelector('[data-note-input]');
    const editingText = previous?.dataset.noteInput === noteUi.editingId ? previous.value : undefined;
    const scrollTop = dialog.querySelector('[data-note-body]')?.scrollTop || 0;
    destroyNoteEditor();
    dialog.innerHTML = renderNoteCard(note, { open: true, editingText });
    dialog.setAttribute('aria-label', splitNoteTitle(note.text).title || translateText('project.goalsNotes'));
    if (!dialog.open) dialog.showModal();

    const input = dialog.querySelector('[data-note-input]');
    if (input) {
      markdownEditors.set(input, mountMarkdownEditor(input, {
        mode: normalizeMarkdownEditorMode(getState().settings.notesEditor),
        translate: (key) => translateText(`editor.${key}`),
      }));
      markdownEditors.get(input).focus();
      return;
    }
    const body = dialog.querySelector('[data-note-body]');
    if (body) body.scrollTop = scrollTop;
    dialog.querySelector('[data-note-close]').focus();
  }

  function openNote(id, { edit = false } = {}) {
    noteUi.editedFromWall = edit && !$('pjNoteDialog').open;
    noteUi.openId = id;
    noteUi.editingId = edit ? id : null;
    renderProjectNotes();
  }

  function closeNote() {
    const dialog = $('pjNoteDialog');
    const id = noteUi.openId;
    noteUi.openId = null;
    noteUi.editingId = null;
    if (!dialog.open && !dialog.firstChild) return;
    destroyNoteEditor();
    dialog.close();
    dialog.innerHTML = '';
    // 牆可能重畫過，瀏覽器記得的焦點已經不在，改放回同一張卡片
    const card = id && $('pjNoteList').querySelector(`[data-note-id="${CSS.escape(id)}"]`);
    card?.querySelector('[data-note-expand]:not([hidden]), [data-note-edit]')?.focus({ preventScroll: true });
  }

  // 從牆上直接編輯的，結束就回到牆；讀到一半才編輯的，回到全文。先畫好牆再關，才不會閃一下舊內容
  function finishEditingNote() {
    noteUi.editingId = null;
    renderProjectNotes();
    if (noteUi.editedFromWall) closeNote();
  }

  function renderProjectNotes() {
    const box = $('pjNotesBox');
    const project = getState().projects.find((item) => item.id === workspaceProjectId);
    if (!project) { closeNote(); box.hidden = true; return; }
    if (noteUi.projectId !== project.id) {
      noteUi = freshNoteUi(project.id);
      $('pjNoteSearch').value = '';
    }
    box.hidden = false;
    setWorkspaceToggle(box.querySelector('[data-workspace-toggle]'), box.classList.contains('is-collapsed'));

    const list = $('pjNoteList');
    const { pinned, timeline, total, matched } = orderProjectNotes(project.notes, noteUi.query);
    $('pjNotesCount').textContent = total ? `(${total})` : '';
    // 只有幾則時一眼就看完，不需要搜尋
    $('pjNoteSearch').hidden = total <= 5 && !noteUi.query;
    $('pjNoteComposer').hidden = !noteUi.composing;
    const cards = (notes) => `<div class="note-grid">${notes.map((note) => renderNoteCard(note)).join('')}</div>`;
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

    measureNoteCards();
    renderOpenNote(project);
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

    if (e.target.closest('[data-note-close]')) { closeNote(); return; }
    const expand = e.target.closest('[data-note-expand]');
    const card = e.target.closest('#pjNoteList .note-card.is-expandable');
    if (expand || (card && !e.target.closest('a, button, input') && window.getSelection().isCollapsed)) {
      openNote(card.dataset.noteId);
      return;
    }
    if (ed) { openNote(ed, { edit: true }); return; }
    if (e.target.closest('[data-note-cancel]')) { finishEditingNote(); return; }

    if (save) {
      const ta = $('pjNoteDialog').querySelector(`[data-note-input="${save}"]`);
      await db.updateProjectNote(pid, save, ta.value);
      await load();
      finishEditingNote();
      return;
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

  const noteDialog = $('pjNoteDialog');
  noteDialog.addEventListener('keydown', (e) => {
    if (!noteUi.editingId) return;
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      noteDialog.querySelector('[data-note-save]')?.click();
    } else if (e.key === 'Escape') {
      // 有改過就不讓 Esc 丟掉還沒存的字；輸入法選字和編輯器選單的 Esc 也不該關視窗
      const handled = e.defaultPrevented || e.isComposing;
      e.preventDefault();
      const note = getState().projects.find((item) => item.id === workspaceProjectId)?.notes?.find((item) => item.id === noteUi.editingId);
      if (!handled && noteDialog.querySelector('[data-note-input]')?.value === note?.text) noteDialog.querySelector('[data-note-cancel]').click();
    }
  });
  noteDialog.addEventListener('click', (e) => {
    if (e.target === noteDialog && !noteUi.editingId && window.getSelection().isCollapsed) closeNote();
  });
  noteDialog.addEventListener('cancel', (e) => { e.preventDefault(); if (!noteUi.editingId) closeNote(); });
  // 瀏覽器自己關掉時（例如連按兩次返回鍵）也要清掉狀態
  noteDialog.addEventListener('close', () => { if (!noteDialog.open && noteUi.openId) closeNote(); });

  function renderWorkspaceTodoLog(task) {
    const workEntries = entriesForTask(task, taskSavedEntries(task));
    if (!workEntries.length) return '';
    return `<div class="workspace-todo-log">
      <div class="workspace-todo-log-head">${translateText('project.workLog')} · ${translateText('report.entryCount', { count: workEntries.length })}</div>
      <div class="workspace-log-list workspace-todo-log-list">${workEntries.map((entry) => renderWorkspaceLogEntry(entry, task)).join('')}</div>
    </div>`;
  }

  // 重畫時要維持展開的列；直接畫成 open 才不會再播一次展開動畫
  let expandedTodos = { ids: new Set(), done: false };

  // 一筆 Todo 一行，只列有內容的資訊；備註和工作日誌點開才看得到
  function renderWorkspaceTodo(task) {
    const done = task.status === 'done';
    const project = getState().projects.find((item) => item.id === task.projectId);
    const { worked } = taskMetrics(task, taskWorkedEntries(task));
    const late = isDueIn(task, 'overdue');
    const date = done
      ? (task.completedAt ? fmtDate(task.completedAt) : '')
      : task.dueDate ? `${translateText('todo.dueDate')} ${task.dueDate}${task.dueTime ? ` ${task.dueTime}` : ''}` : '';
    const noteLabel = translateText('todo.notes');
    const facts = [
      task.status === 'doing' ? `<span class="badge">${translateText('todo.status.doing')}</span>` : '',
      date ? `<span class="${late ? 'is-late' : ''}">${esc(date)}</span>` : '',
      project && project.id !== workspaceProjectId ? `<span>${esc(project.name)}</span>` : '',
      task.notes?.trim() ? `<span>${esc(translateText('project.hasNote'))}</span>` : '',
    ].join('');
    return `<article class="workspace-todo-card${done ? ' is-done' : ''}" data-workspace-history-search="${esc(`${task.title} ${task.notes || ''} ${project?.name || ''}`.toLowerCase())}" style="--workspace-task-depth:${task.depth || 0}">
      <button type="button" class="workspace-todo-check" data-workspace-todo-check="${esc(task.id)}" aria-label="${esc(`${translateText(done ? 'todo.reopen' : 'todo.markDone')}：${task.title}`)}" aria-pressed="${done}">${done ? '✓' : ''}</button>
      <details class="workspace-todo-detail" data-workspace-todo-detail="${esc(task.id)}"${expandedTodos.ids.has(task.id) ? ' open' : ''}>
        <summary>
          <span class="workspace-todo-main"><strong class="workspace-todo-title">${esc(task.title)}</strong>${facts}</span>
          <span class="workspace-todo-time">${worked ? fmtHM(worked) : ''}</span>
        </summary>
        <div class="workspace-todo-content">
          <div class="workspace-todo-note-editor">
            <textarea data-workspace-todo-note-input="${esc(task.id)}" aria-label="${esc(noteLabel)}" placeholder="${esc(translateText('todo.notesPlaceholder'))}">${esc(task.notes || '')}</textarea>
            <button type="button" class="btn-sm" data-workspace-todo-save="${esc(task.id)}">${translateText('project.saveNote')}</button>
          </div>
          ${renderWorkspaceTodoLog(task)}
        </div>
      </details>
    </article>`;
  }

  function renderWorkspaceDoneTodos(items) {
    const total = items.reduce((sum, task) => sum + taskMetrics(task, taskWorkedEntries(task)).worked, 0);
    const months = groupCompletedTasks(items).map(({ month, tasks: monthTasks }) => `<section class="workspace-history-month"><h4>${esc(month || translateText('project.historyUndated'))} <span>${monthTasks.length}</span></h4>${monthTasks.map(renderWorkspaceTodo).join('')}</section>`).join('');
    return `<details class="workspace-todo-group-done" data-workspace-todo-group="done"${expandedTodos.done ? ' open' : ''}>
      <summary><span>${translateText('todo.status.done')} ${items.length}</span><span class="workspace-todo-time">${total ? fmtHM(total) : ''}</span></summary>
      <div class="workspace-history-toolbar"><input type="search" data-workspace-history-filter placeholder="${esc(translateText('project.historySearch'))}" aria-label="${esc(translateText('project.historySearch'))}"></div>
      ${months}<div class="workspace-history-empty" hidden>${translateText('project.historyNoResults')}</div>
    </details>`;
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

  function renderProjectWorkspace(id, { openSections, openTodoIds = [], openDone = false } = {}) {
    const project = getState().projects.find((item) => item.id === id);
    if (!project) return;
    const notesBox = $('pjNotesBox');
    workspaceProjectId = id;
    expandedTodos = { ids: new Set(openTodoIds), done: openDone };
    const ids = new Set([id, ...descendantSet(id)]);
    const tasks = getState().tasks.filter((task) => task.projectId && ids.has(task.projectId));
    const taskIds = new Set(tasks.map((task) => task.id));
    const entries = getState().entries
      .filter((entry) => !entry.deletedAt && ((entry.projectId && ids.has(entry.projectId)) || (entry.taskId && taskIds.has(entry.taskId))))
      .filter((entry) => entry.endedAt)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    const unlinkedEntries = entries.filter((entry) => !entry.taskId || !taskIds.has(entry.taskId));
    const seconds = entries.reduce((sum, entry) => sum + db.durationSec(entry), 0);
    // 封存的 Todo 不列出也不算進總數，但記在上面的時間還是專案的工時
    const shownTasks = tasks.filter((task) => task.status !== 'archived');
    const openTodos = orderOpenTodos(shownTasks);
    const doneTodos = shownTasks.filter((task) => task.status === 'done');
    const daily = new Map();
    for (const entry of entries) {
      const date = fmtDate(entry.startedAt);
      daily.set(date, (daily.get(date) || 0) + db.durationSec(entry));
    }
    const dailyRows = [...daily.entries()].sort((a, b) => b[0].localeCompare(a[0]));
    const dailyChartRows = [...dailyRows].reverse();
    $('projectWorkspace').hidden = false;
    const unlinked = unlinkedEntries.length ? `<div class="workspace-todo-unlinked"><div class="workspace-todo-unlinked-head"><strong>${translateText('entry.uncategorized')}</strong><span class="cap">${translateText('report.entryCount', { count: unlinkedEntries.length })}</span></div><div class="workspace-log-groups">${renderWorkspaceLog(unlinkedEntries, [])}</div></div>` : '';
    const board = (openTodos.length ? `<div data-workspace-todo-group="open">${openTodos.map(renderWorkspaceTodo).join('')}</div>` : '')
      + (doneTodos.length ? renderWorkspaceDoneTodos(doneTodos) : '') + unlinked;
    const summary = [
      `${translateText('report.totalWork')} ${fmtHM(seconds)}`,
      `${translateText('report.todoCompleted')} ${doneTodos.length}/${shownTasks.length}`,
      `${entries.length} ${translateText('report.workEntries')}`,
      ...(ids.size > 1 ? [translateText('project.includesChildren')] : []),
    ];
    $('projectWorkspace').innerHTML = `<button type="button" class="workspace-back" data-close-workspace data-i18n="project.backToList">${translateText('project.backToList')}</button>
      <h2>${esc(project.name)} ${translateText('project.workspace')}</h2>
      <p class="workspace-summary" data-workspace-summary>${summary.map((item) => `<span>${esc(item)}</span>`).join('')}</p>
      <div class="workspace-section" data-workspace-section="todo"><div class="workspace-section-head"><h3>Todo</h3><span class="cap">${translateText('project.todoProgress', { open: openTodos.length, total: shownTasks.length })}</span></div><div class="workspace-todo-board">${board || `<div class="empty">${translateText('project.noItems')}</div>`}</div></div>
      <div class="workspace-section" data-workspace-section="process"><div class="workspace-section-head"><h3>${translateText('project.process')}</h3><span class="cap">${translateText('project.byDate')}</span></div><div class="workspace-process">${dailyChartRows.length ? lineSVG({ dates: dailyChartRows.map(([date]) => date), values: dailyChartRows.map(([, value]) => value) }, getLocale()) : `<div class="empty">${translateText('project.noWorkData')}</div>`}</div></div>`;
    if (notesBox) {
      // 筆記最常查，緊接在摘要後面，不必捲過 Todo 和歷程
      $('projectWorkspace').querySelector('[data-workspace-summary]').after(notesBox);
      notesBox.hidden = false;
      notesBox.removeAttribute('hidden');
      renderProjectNotes();
    }
    initializeMarkdownPreviews($('projectWorkspace'));
    // 還有沒做完的 Todo 就直接攤開，其他區塊要看再開
    const open = openSections || (openTodos.length ? ['todo'] : []);
    $('projectWorkspace').querySelectorAll('.workspace-section').forEach((section) => {
      section.classList.toggle('is-collapsed', !open.includes(section.dataset.workspaceSection));
      const head = section.querySelector('.workspace-section-head');
      head.insertAdjacentHTML('beforeend', '<button type="button" class="btn-sm workspace-toggle" data-workspace-toggle></button>');
      setWorkspaceToggle(head.lastElementChild, section.classList.contains('is-collapsed'));
    });
  }

  function scrollToProjectWorkspace() {
    requestAnimationFrame(() => $('projectWorkspace')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  // 專案一多，工作區排在清單下面會很難找；開啟時只顯示工作區，返回時回到清單原本的位置
  let listScrollY = 0;
  function showProjectList(show) {
    if (!show) listScrollY = window.scrollY;
    $('p-projects').classList.toggle('is-project-view', !show);
    if (show) window.scrollTo(0, listScrollY);
  }

  document.getElementById('projList').addEventListener('click', (event) => {
    const row = event.target.closest('[data-workspace-p]');
    if (row && !event.target.closest('button')) {
      renderProjectWorkspace(row.dataset.workspaceP);
      showProjectList(false);
      measureNoteCards();
      scrollToProjectWorkspace();
    }
  });
  $('projList').addEventListener('click', (event) => {
    const id = event.target.closest('[data-fold-p]')?.dataset.foldP;
    if (!id) return;
    if (!collapsedProjects.delete(id)) collapsedProjects.add(id);
    saveCollapsedProjects();
    renderProjects();
    $('projList').querySelector(`[data-fold-p="${CSS.escape(id)}"]`)?.focus();
  });
  $('projToggleAll').addEventListener('click', () => {
    const parents = parentProjectIds();
    collapsedProjects = new Set(parents.some((id) => !collapsedProjects.has(id)) ? parents : []);
    saveCollapsedProjects();
    renderProjects();
  });
  $('projSearch').addEventListener('input', (event) => {
    projectQuery = event.target.value;
    renderProjects();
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
      if (section.id === 'pjNotesBox') measureNoteCards();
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
      const openSections = [...$('projectWorkspace').querySelectorAll('.workspace-section:not(.is-collapsed)')].map((item) => item.dataset.workspaceSection);
      const historyGroup = section?.querySelector('[data-workspace-todo-group="done"]');
      const historyOpen = historyGroup?.open;
      const historyQuery = historyGroup?.querySelector('[data-workspace-history-filter]')?.value || '';
      // 重畫會收起展開的列、換掉輸入框，先記下來再還原
      const openTodoIds = [...section.querySelectorAll('[data-workspace-todo-detail][open]')].map((item) => item.dataset.workspaceTodoDetail)
        .filter((id) => id !== checkId);
      const drafts = new Map([...section.querySelectorAll('[data-workspace-todo-note-input]')]
        .filter((input) => input.value !== input.defaultValue).map((input) => [input.dataset.workspaceTodoNoteInput, input.value]));
      if (checkId) {
        await db.upsertTask({ ...task, status: task.status === 'done' ? 'todo' : 'done' });
        showToast(translateText(task.status === 'done' ? 'toast.todoReopened' : 'toast.todoCompleted', { title: task.title }));
      } else {
        const textarea = section?.querySelector(`[data-workspace-todo-note-input="${saveNoteId}"]`);
        if (!textarea) return;
        await db.upsertTask({ ...task, notes: textarea.value });
        drafts.delete(taskId);
        showToast(translateText('toast.todoUpdated', { title: task.title }));
      }
      await load();
      if (workspaceProjectId === projectId) {
        renderProjectWorkspace(projectId, { openSections, openTodoIds, openDone: historyOpen });
        const group = $('projectWorkspace').querySelector('[data-workspace-todo-group="done"]');
        if (group && historyOpen) {
          const filter = group.querySelector('[data-workspace-history-filter]');
          filter.value = historyQuery;
          filter.dispatchEvent(new Event('input', { bubbles: true }));
        }
        $('projectWorkspace').querySelectorAll('[data-workspace-todo-note-input]').forEach((input) => {
          if (drafts.has(input.dataset.workspaceTodoNoteInput)) input.value = drafts.get(input.dataset.workspaceTodoNoteInput);
        });
      }
      return;
    }
    if (event.target.closest('[data-close-workspace]')) {
      document.getElementById('projectWorkspace').hidden = true;
      $('pjNotesBox').hidden = true;
      workspaceProjectId = null;
      showProjectList(true);
    }
  });


  $('projForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const parentId = $('pjParent').value || null;
    try {
      await db.upsertProject({
        id: $('pjId').value || undefined,
        parentId,
        name: $('pjName').value,
        color: $('pjColor').value,
      });
    } catch (err) {
      alert(err.message);
      return;
    }
    // 剛存的專案要看得到：清掉搜尋，並展開它的上層
    projectQuery = '';
    $('projSearch').value = '';
    for (let parent = parentId, seen = new Set(); parent && !seen.has(parent); parent = getState().projects.find((p) => p.id === parent)?.parentId) {
      seen.add(parent);
      collapsedProjects.delete(parent);
    }
    saveCollapsedProjects();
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

  return { render: renderProjects, measureNoteCards, isEditingNote: () => Boolean(noteUi.editingId) };
}
