/**
 * schedules.js — 管理頁的「排程」區：週期排程的清單與表單。
 * 從 options.js 拆出來；跟 calendar.js 一樣用 factory 注入 options.js 的狀態與動作。
 */
import * as db from '../lib/db.js';
import { translate } from '../lib/i18n.js';
import { flattenTree, indentLabel, pathOf } from '../lib/tree.js';
import { normalizePriority, priorityLabel } from '../lib/todo-filter.js';

const DOW_NAME = [
  'schedule.days.sun', 'schedule.days.mon', 'schedule.days.tue',
  'schedule.days.wed', 'schedule.days.thu', 'schedule.days.fri', 'schedule.days.sat',
];

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * @param {object} o
 * @param {() => object} o.getState   目前的資料快照（options.js 的 S，會整個換掉所以用 getter）
 * @param {() => string} o.getLocale
 * @param {() => Promise<void>} o.load  寫入後重新載入
 * @param {(textarea: HTMLTextAreaElement) => void} o.syncMarkdownEditor
 */
export function createSchedulesController({ getState, getLocale, load, syncMarkdownEditor }) {
  const translateText = (key, variables) => translate(getLocale(), key, variables);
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
    const noSchedulesLabel = translate(getLocale(), 'schedule.noSchedules');
    const keep = $('scProject').value;
    $('scProject').innerHTML = `<option value="">${esc(translateText('common.uncategorizedOption'))}</option>` +
      flattenTree(getState().projects).map((p) =>
        `<option value="${p.id}">${esc(indentLabel(p.name, p.depth))}</option>`).join('');
    $('scProject').value = keep;

    const list = getState().schedules || [];
    $('schList').innerHTML = list.length
      ? list.map((s) => {
          const p = getState().projects.find((x) => x.id === s.projectId);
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
              <div class="todo-title"><span class="todo-title-text">${esc(s.title)}</span>
                <span class="badge priority-${priority}">${priorityLabel(priority, getLocale())}</span>
                ${s.enabled ? '' : `<span class="badge">${translateText('schedule.disabled')}</span>`}</div>
              <div class="sub num">${bits}</div>
              <div class="sub">${p ? esc(pathOf(getState().projects, p.id).join(' / ')) : translateText('todo.unclassified')}${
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
      const s = getState().schedules.find((x) => x.id === tg);
      await db.upsertSchedule({ ...s, enabled: !s.enabled });
    } else if (ed) {
      const s = getState().schedules.find((x) => x.id === ed);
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

  return { render: renderSchedules, reset: resetSchForm };
}
