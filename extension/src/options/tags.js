/**
 * tags.js — 管理頁的「標籤」區。
 * 從 options.js 拆出來，寫法同 schedules.js。
 */
import * as db from '../lib/db.js';
import { translate } from '../lib/i18n.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function createTagsController({ getState, getLocale, load }) {
  const translateText = (key, variables) => translate(getLocale(), key, variables);

  function renderTags() {
    $('tagList').innerHTML = getState().tags.length
      ? getState().tags.map((t) => `<div class="row-item">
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

  return { render: renderTags };
}
