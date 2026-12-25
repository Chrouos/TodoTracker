/**
 * entries.js — 管理頁的「紀錄」分頁：紀錄清單、篩選、區間、手動補登／編輯對話框、匯出選單。
 * 從 options.js 拆出來，寫法同 schedules.js；報表區間（range、自訂區間）由 options.js 管，這裡只讀或透過注入的函式改。
 */
import * as db from '../lib/db.js';
import { translate } from '../lib/i18n.js';
import { clipEntryToRange, durationInRange, entryOverlapsRange, fmtClock, fmtDate, fromLocalInput, localDateRange, toLocalInput } from '../lib/time.js';
import { flattenTree, indentLabel, pathOf } from '../lib/tree.js';
import { buildSummary, copyToClipboard } from '../lib/summary.js';
import { reportRangeBounds } from '../lib/report-range.js';
import { matchesReportFilter, NO_TAG } from '../lib/report-metrics.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function createEntriesController({ getState, getLocale, load, showToast, fmtHM, growNotes, renderMarkdownPreview, syncMarkdownEditor, initializeMarkdownPreviews, setMarkdownPreviewExpanded, renderEntryTasks, customRange, reportMatches, inRange, syncRangeControls, openCustomRange, closeCustomRange, applyCustomRange, setCustomRangeOpen, clearFocusedReportTarget, descendantSet, getRange, exportCsv }) {
  const translateText = (key, variables) => translate(getLocale(), key, variables);

  /* 紀錄分頁的篩選狀態 */
  const enUI = { q: '', projectId: '', tagId: '', range: 'all', limit: 50, allOpen: false, focusId: null };

  function entriesRangeBounds() {
    const customBounds = enUI.range === 'custom' ? localDateRange(customRange.from, customRange.to) : null;
    if (customBounds) return customBounds;
    if (enUI.range === 'all') return { from: null, to: null };
    return reportRangeBounds(enUI.range, new Date(), getState().settings.weekStartsOn);
  }

  /** 套用搜尋 / 專案 / 區間之後的紀錄，新的在前 */
  function filteredEntries() {
    const { from, to } = entriesRangeBounds();

    // 選了父專案時，子專案的紀錄也一起算進來
    const scope = enUI.projectId
      ? new Set([enUI.projectId, ...descendantSet(enUI.projectId)])
      : null;

    const kw = enUI.q.trim().toLowerCase();

    return getState().entries
      .filter((e) => e.endedAt && !e.deletedAt)
      .filter((e) => !from || entryOverlapsRange(e, from, to))
      .filter((e) => !scope || (e.projectId && scope.has(e.projectId)))
      .filter((e) => !enUI.tagId || matchesReportFilter(e, { tagId: enUI.tagId }))
      .filter((e) => !kw || `${e.description} ${e.notes || ''}`.toLowerCase().includes(kw))
      .filter((e) => !enUI.focusId || e.id === enUI.focusId)
      .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
  }

  function syncExpandAll() {
    $('enExpandAll').textContent = enUI.allOpen ? translateText('entry.collapseAll') : translateText('entry.expandAll');
    $('enExpandAll').setAttribute('aria-expanded', String(enUI.allOpen));
  }

  function renderEntries() {
    const noEntriesLabel = translate(getLocale(), 'entry.noEntries');
    // 專案下拉
    const keep = $('enFilter').value;
    $('enFilter').innerHTML = `<option value="">${esc(translateText('common.projectOption'))}</option>` +
      flattenTree(getState().projects).map((p) =>
        `<option value="${p.id}">${esc(indentLabel(p.name, p.depth))}</option>`).join('');
    $('enFilter').value = keep;
    // 選的標籤被刪掉了就回到全部
    if (enUI.tagId && enUI.tagId !== NO_TAG && !getState().tags.some((tag) => tag.id === enUI.tagId)) enUI.tagId = '';
    $('enTag').innerHTML = [
      `<option value="">${esc(translateText('report.allTags'))}</option>`,
      ...getState().tags.map((tag) => `<option value="${esc(tag.id)}">${esc(tag.name)}</option>`),
      `<option value="${NO_TAG}">${esc(translateText('report.noTag'))}</option>`,
    ].join('');
    $('enTag').value = enUI.tagId;
    $('enTag').hidden = !getState().tags.length && enUI.tagId !== NO_TAG;

    const rows = filteredEntries();
    const { from, to } = entriesRangeBounds();
    const shown = rows.slice(0, enUI.limit)
      .map((entry) => (from ? clipEntryToRange(entry, from, to) : entry))
      .filter(Boolean);
    const totalSec = rows.reduce((s, e) => s + (from ? durationInRange(e, from, to) : db.durationSec(e)), 0);
    $('entryCount').textContent = `${translateText('report.entryCount', { count: rows.length })} · ${fmtHM(totalSec)}`;
    syncExpandAll();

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
              const p = getState().projects.find((x) => x.id === e.projectId);
              const task = getState().tasks.find((x) => x.id === e.taskId);
              const tags = (e.tagIds || []).map((id) => getState().tags.find((t) => t.id === id)?.name).filter(Boolean);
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
                  <div class="sub">${p ? esc(pathOf(getState().projects, p.id).join(' / ')) : translateText('todo.unclassified')}</div>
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
      : `<div class="empty">${getState().entries.length ? translateText('entry.noEntriesInCondition') : noEntriesLabel}</div>`;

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
    setCustomRangeOpen(false);
    syncRangeControls();
    renderEntries();
  });
  $('entriesApplyRange').addEventListener('click', () => { clearFocusedReportTarget(); applyCustomRange('entries'); });
  $('enExpandAll').addEventListener('click', () => {
    const wasFocused = Boolean(enUI.focusId);
    clearFocusedReportTarget();
    enUI.allOpen = !enUI.allOpen;
    if (wasFocused) { renderEntries(); return; }
    // 不重畫清單，已經打開的 Todo 備註才不會被關起來
    $('entryList').querySelectorAll('.is-collapsible').forEach((preview) => setMarkdownPreviewExpanded(preview, enUI.allOpen));
    syncExpandAll();
  });
  $('entryMore').addEventListener('click', (e) => {
    if (e.target.id === 'enMore') { clearFocusedReportTarget(); enUI.limit += 50; renderEntries(); }
  });

  $('entryList').addEventListener('click', async (e) => {
    const ed = e.target.dataset.editE, dl = e.target.dataset.delE;
    if (ed) openEntryDialog(getState().entries.find((x) => x.id === ed));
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
  async function copySummary(btn, dates, entries = getState().entries) {
    const md = buildSummary({ dates, entries, projects: getState().projects, tasks: getState().tasks, locale: getLocale() });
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
    if (button.dataset.export === 'today') copySummary(button, [fmtDate(new Date().toISOString())], isReport ? getState().entries.filter(reportMatches) : getState().entries);
    if (button.dataset.export === 'range') copySummary(button, [...new Set(rows.map((x) => fmtDate(x.startedAt)))].sort(), rows);
    if (button.dataset.export === 'csv') {
      exportCsv(rows, isReport ? getRange() : 'filtered');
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
      flattenTree(getState().projects).map((p) =>
        `<option value="${p.id}">${esc(indentLabel(p.name, p.depth))}</option>`).join('');
    $('enProject').value = e.projectId || '';
    $('enTaskIncludeDone').checked = getState().tasks.some((task) => task.id === e.taskId && task.status === 'done');
    renderEntryTasks(e.taskId || '');
    $('enStart').value = toLocalInput(e.startedAt);
    $('enEnd').value = toLocalInput(e.endedAt);
    entryDialogTimes = { startedAt: e.startedAt, endedAt: e.endedAt };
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
  let entryDialogTimes = {};
  // 欄位只到分鐘；沒改過就用原本的時間，不要把秒數吃掉
  const dialogTime = (id, original) => ($(id).value === toLocalInput(original) ? original : fromLocalInput($(id).value));
  const entryDialogValues = () => JSON.stringify([...['enDesc', 'enProject', 'enTask', 'enStart', 'enEnd', 'enNotes'].map((id) => $(id).value), entryDialogTags]);

  function renderEntryTags() {
    $('enTags').innerHTML = getState().tags.length
      ? getState().tags.map((tag) => {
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
    const start = dialogTime('enStart', entryDialogTimes.startedAt);
    const end = dialogTime('enEnd', entryDialogTimes.endedAt);
    if (new Date(end) <= new Date(start)) { alert(translateText('entry.endMustFollowStart')); return; }
    const id = $('enId').value;
    const old = getState().entries.find((x) => x.id === id);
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

  return { render: renderEntries, ui: enUI, openDialog: openEntryDialog };
}
