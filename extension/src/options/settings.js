/**
 * settings.js — 管理頁的「設定」分頁：偏好設定、通知狀態、備份（下載／匯入／清空／Google Drive）、CSV 匯出。
 * 從 options.js 拆出來，寫法同 schedules.js；getState() 回傳的 S 物件可以直接改屬性（例如 backup）。
 */
import * as db from '../lib/db.js';
import { normalizeLanguagePreference, translate } from '../lib/i18n.js';
import { normalizeTheme } from '../lib/theme.js';
import { fmtClock, fmtDate } from '../lib/time.js';
import { pathOf } from '../lib/tree.js';
import { backupReminder, backupSnoozeUntil } from '../lib/backup.js';
import { normalizeMarkdownEditorMode } from '../lib/markdown-editor.js';

const $ = (id) => document.getElementById(id);

/*
 * 每個欄位對應一個設定；parse 是存檔前的整理。
 * 有 off 的欄位旁邊多一個開關（id 加 On）：開關只是「值是不是 off」的樣子，不另外存。
 */
const FIELDS = [
  { id: 'stLanguage', key: 'language', parse: normalizeLanguagePreference },
  { id: 'stNotesEditor', key: 'notesEditor', parse: normalizeMarkdownEditorMode },
  { id: 'stRound', key: 'roundToMin', parse: (value) => Number(value) || 0 },
  { id: 'stIdle', key: 'idleThresholdMin', parse: (value) => Math.max(1, Number(value) || 15) },
  { id: 'stGoal', key: 'dailyGoalHours', off: 0, parse: (value) => Math.max(0, Number(value) || 0) },
  { id: 'stDigest', key: 'dailyDigestTime', off: '', parse: (value) => value },
  { id: 'stLongTimer', key: 'longTimerHours', off: 0, parse: (value) => Math.min(24, Math.max(0, Number(value) || 0)) },
];
const hasSwitch = (field) => field.off !== undefined;

export function createSettingsController({ getState, getLocale, load, showToast, initializeMarkdownEditors }) {
  const translateText = (key, variables) => translate(getLocale(), key, variables);

  function renderField(field) {
    const control = $(field.id);
    const value = getState().settings[field.key];
    if (hasSwitch(field)) {
      const toggle = $(`${field.id}On`);
      const box = control.closest('.set-value');
      toggle.checked = Boolean(value);
      if (!value && box.contains(document.activeElement)) toggle.focus();   // 輸入 0 關閉時，焦點跟著回到開關
      box.hidden = !value;
    }
    // 正在輸入的欄位不蓋掉
    if (control !== document.activeElement) control.value = String(field.parse(value ?? ''));
  }

  function renderSettings() {
    $('stRound').querySelectorAll('option:not([data-i18n])').forEach((option) => {
      option.textContent = translateText('settings.roundOption', { count: option.value });
    });
    FIELDS.forEach(renderField);
    document.querySelector(`[name="stTheme"][value="${normalizeTheme(getState().settings.theme)}"]`).checked = true;
    renderNotificationStatus();
    initializeMarkdownEditors(getState().settings.notesEditor);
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
      ? formatBytes(bytes)
      : '—';
  }

  function renderBackupState() {
    renderDriveBackup();
    renderStorageUsage();
    const { lastBackupAt = null, snoozeUntil = null } = getState().backup || {};
    $('stLastBackup').textContent = lastBackupAt
      ? translateText('settings.lastBackup', { date: fmtDate(lastBackupAt) })
      : translateText('settings.neverBackedUp');
    const oldestEntryAt = getState().entries.reduce((oldest, entry) => (!oldest || entry.startedAt < oldest ? entry.startedAt : oldest), null);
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
    $('stShortcuts').replaceChildren(...commands
      .filter((command) => label[command.name])
      .map((command) => {
        const item = document.createElement('span');
        const key = document.createElement('kbd');
        key.textContent = command.shortcut || translateText('settings.shortcutUnset');
        item.append(translateText(label[command.name]), ' ', key);
        return item;
      }));
  }
  $('stShortcutsEdit').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));

  /** 只存改到的欄位；連續改好幾個時，等最後一個存完再重畫，畫面才不會跳回舊值 */
  let lastSave = 0;
  let shownSave = 0;
  const isSaving = () => shownSave !== lastSave;
  async function save(patch) {
    const id = ++lastSave;
    try {
      await db.saveSettings(patch);
    } finally {
      if (id === lastSave) { await load(); shownSave = id; }
    }
    if (id === lastSave) showToast(translateText('settings.saved'));
  }

  function saveField(field) {
    const control = $(field.id);
    // 清空不等於關閉（改時間時會先清掉一格），關閉要用開關或輸入 0；離開欄位就放回原值
    if (hasSwitch(field) && control.value === '') { renderField(field); return; }
    const value = field.parse(control.value);
    if (control.value !== String(value)) control.value = String(value);
    if (isSaving() || value !== getState().settings[field.key]) save({ [field.key]: value });
  }

  for (const field of FIELDS) {
    const control = $(field.id);
    if (control.type === 'time') {
      // 打字時每一格都會觸發 change；中途的時間不能存，不然可能馬上發出一則摘要
      let typing = null;
      const commit = () => { clearTimeout(typing); saveField(field); };
      control.addEventListener('change', () => { clearTimeout(typing); typing = setTimeout(commit, 800); });
      control.addEventListener('blur', commit);
    } else {
      control.addEventListener('change', () => saveField(field));
      // 輸入期間略過的更新，離開欄位時補上
      control.addEventListener('blur', () => { if (!isSaving()) renderField(field); });
    }
    if (hasSwitch(field)) {
      $(`${field.id}On`).addEventListener('change', (event) =>
        save({ [field.key]: event.target.checked ? db.DEFAULT_SETTINGS[field.key] : field.off }));
    }
  }
  document.querySelectorAll('[name="stTheme"]').forEach((radio) =>
    radio.addEventListener('change', () => save({ theme: normalizeTheme(radio.value) })));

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
      status.textContent = denied ? translateText('settings.notificationsDenied') : message || translateText('settings.notificationsAllowed');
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
      const p = getState().projects.find((x) => x.id === e.projectId);
      const t = getState().tasks.find((x) => x.id === e.taskId);
      const sec = db.durationSec(e);
      return [
        fmtDate(e.startedAt), fmtClock(e.startedAt), fmtClock(e.endedAt),
        sec, (sec / 3600).toFixed(2),
        p ? pathOf(getState().projects, p.id).join(' / ') : '', t?.title || '',
        e.description || '', e.notes || '',
        (e.tagIds || []).map((id) => getState().tags.find((x) => x.id === id)?.name).filter(Boolean).join('|'),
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
    getState().backup = await db.getBackupState();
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
    getState().backup = await db.getBackupState();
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
        ? translateText('settings.lastBackup', { date: new Date(lastBackupAt).toLocaleString(getLocale()) })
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
    getState().backup = await db.getBackupState();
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
      new Option(new Date(createdTime).toLocaleString(getLocale()), id)));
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

  return { render: renderSettings, exportCsv: exportCsvOf };
}
