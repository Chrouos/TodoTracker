// Run with: node --test extension/test/popup-options-ux.browser.mjs
// Requires Playwright (or PLAYWRIGHT_MODULE pointing to an installed copy).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { storedEntries, seedEntries } from './storage-fake.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const POPUP = '/extension/src/popup/popup.html';
const OPTIONS = '/extension/src/options/options.html';
const MIME = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2' };
const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
// datetime-local takes browser-local time; the browser context uses the system time zone like Node.
const localInput = (iso) => {
  const date = new Date(iso);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

const seed = () => ({
  settings: { language: 'zh-TW', weekStartsOn: 1, notesEditor: 'toolbar', dailyGoalHours: 8, idleThresholdMin: 5, roundToMin: 0 },
  projects: [{ id: 'web', name: 'Web', color: '#427bba', notes: [] }],
  tags: [],
  tasks: [
    { id: 'parent', title: 'Parent', projectId: 'web', status: 'todo', priority: 'normal', openedAt: ago(600), createdAt: ago(600), sortOrder: 1 },
    { id: 'other', title: 'Other', projectId: 'web', status: 'todo', priority: 'normal', openedAt: ago(500), createdAt: ago(500), sortOrder: 2 },
  ],
  entries: [
    { id: 'e1', clientEntryId: 'e1', projectId: 'web', taskId: null, description: 'First entry', notes: '', tagIds: [], startedAt: ago(5), endedAt: ago(1), createdAt: ago(5), deletedAt: null },
  ],
  schedules: [],
  calendarPlans: [],
});

const running = (extra = {}) => ({
  entryId: 'run', clientEntryId: 'run', projectId: 'web', taskId: null, description: 'Running work',
  notes: '', tagIds: [], startedAt: ago(30), planId: null, idleSince: null, ...extra,
});

let server;
let base;
let browser;

test.before(async () => {
  server = createServer(async (req, res) => {
    try {
      const path = join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
      const body = await readFile(path);
      res.setHeader('Content-Type', MIME[extname(path)] || 'application/octet-stream');
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ channel: 'chrome', headless: true });
});

test.after(async () => {
  await browser.close();
  server.close();
});

async function open(url, storage, viewport = { width: 380, height: 600 }, { now, install } = {}) {
  const context = await browser.newContext({ viewport });
  // 固定頁面時間，讓依「今天幾點」判斷的測試不受執行時間影響
  if (now) await context.clock.setFixedTime(now);
  // 計時器也換成假的，測試自己推進時間
  if (install) await context.clock.install({ time: install });
  await context.exposeBinding('__get', (_, key) => {
    if (key == null) return structuredClone(storage);
    const keys = Array.isArray(key) ? key : [key];
    return structuredClone(Object.fromEntries(keys.map((name) => [name, storage[name]])));
  });
  await context.exposeBinding('__set', (_, patch) => { Object.assign(storage, patch); });
  await context.exposeBinding('__remove', (_, key) => { for (const k of [].concat(key)) delete storage[k]; });
  await context.exposeBinding('__clear', () => { Object.keys(storage).forEach((key) => delete storage[key]); });
  await context.addInitScript(() => {
    const listeners = [];
    const event = { addListener() {}, removeListener() {} };
    window.__storageChanged = (keys) => {
      const changes = Object.fromEntries(keys.map((key) => [key, {}]));
      listeners.forEach((listener) => listener(changes, 'local'));
    };
    window.chrome = {
      storage: {
        local: { get: (key) => window.__get(key), set: (patch) => window.__set(patch), remove: (key) => window.__remove(key), clear: () => window.__clear(), getBytesInUse: async () => 2.5 * 1024 * 1024 },
        onChanged: { addListener: (listener) => listeners.push(listener), removeListener() {} },
      },
      i18n: { getUILanguage: () => 'zh-TW' },
      runtime: { getManifest: () => ({ version: '0.0.0' }), openOptionsPage() {}, sendMessage: async () => ({}), onMessage: event, getURL: (path) => path },
      alarms: { create() {}, clear: async () => {}, onAlarm: event },
      tabs: { create() {}, query: async () => [] },
      action: { setBadgeText() {} },
      notifications: {
        getPermissionLevel: (callback) => callback(window.__notifyLevel || 'granted'),
        create: (id, options, callback) => { (window.__notifications ||= []).push({ id, ...options }); callback?.(id); },
      },
    };
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(base + url);
  await page.waitForFunction(() => document.getElementById('initialLoading')?.hidden);
  return { context, page, errors };
}

// A toast lasts 1.5 seconds, so a slow step could finish after it has gone. Record every message instead.
const recordToasts = (page) => page.evaluate(() => {
  window.__toasts = [];
  const toast = document.getElementById('appToast');
  new MutationObserver(() => {
    if (toast.textContent) window.__toasts.push(toast.textContent);
  }).observe(toast, { childList: true });
});
// 頁面寫入 storage 是非同步的；等 Node 這邊的 storage 出現預期的值
async function waitForStored(check) {
  for (let i = 0; i < 60 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(check(), `not stored: ${check}`);
}
const waitForToast = (page, text) => page.waitForFunction((expected) => window.__toasts.includes(expected), text);

test('popup: Space on a focused button does that button\'s job, not the timer', async () => {
  const storage = seed();
  const { context, page, errors } = await open(POPUP, storage);
  await page.locator('[data-tab="todo"]').focus();
  await page.keyboard.press('Space');
  assert.equal(await page.locator('#tab-todo').isVisible(), true);
  assert.equal(storage.timer, undefined);

  await page.locator('[data-check="other"]').focus();
  await page.keyboard.press('Space');
  await page.waitForFunction(() => !document.querySelector('[data-check="other"]'));
  assert.equal(storage.tasks.find((task) => task.id === 'other').status, 'done');
  assert.equal(storage.timer, undefined);
  assert.deepEqual(errors, []);
  await context.close();
});

test('popup: the description is written once typing pauses and before the timer starts or stops', async () => {
  const storage = seed();
  const { context, page, errors } = await open(POPUP, storage);
  await page.evaluate(() => {
    window.__draftWrites = 0;
    const { set } = chrome.storage.local;
    chrome.storage.local.set = (patch) => { if ('draft' in patch) window.__draftWrites += 1; return set(patch); };
  });
  await page.locator('#desc').pressSequentially('Write docs');
  await page.waitForFunction(() => window.__draftWrites > 0);
  await page.waitForTimeout(600);
  assert.equal(await page.evaluate(() => window.__draftWrites), 1, 'one write for the whole phrase');
  assert.equal(storage.draft.description, 'Write docs');

  await page.locator('#desc').pressSequentially(' now');
  await page.locator('#toggle').click();
  await page.waitForFunction(() => document.getElementById('toggle').dataset.state === 'running');
  assert.equal(storage.timer.description, 'Write docs now');

  const { entryId } = storage.timer;
  await page.locator('#toggleDetails').click();
  await page.locator('#desc').fill('Renamed while running');
  await page.locator('#toggle').click();
  await page.locator('#logText').waitFor();
  assert.equal(storedEntries(storage).find((entry) => entry.id === entryId).description, 'Renamed while running');
  assert.deepEqual(errors, []);
  await context.close();
});

test('popup: a description typed right before leaving the field or closing is saved', async () => {
  const storage = seed();
  // 假時鐘不推進，500ms 後的自動存檔不會發生，只剩離開欄位與關閉時的存檔
  const { context, page } = await open(POPUP, storage, undefined, { install: new Date() });
  const stored = async (text) => {
    for (let i = 0; i < 100 && storage.draft?.description !== text; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(storage.draft?.description, text);
  };
  await page.locator('#desc').fill('kept on blur');
  await page.locator('#desc').blur();
  await stored('kept on blur');
  await page.locator('#desc').fill('kept on close');
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
  await stored('kept on close');
  await context.close();
});

test('popup: finishing a Todo from the keyboard keeps focus on it', async () => {
  const storage = { ...seed(), popupUi: { tab: 'todo', project: '', priority: '', status: 'all' } };
  const { context, page } = await open(POPUP, storage);
  await page.locator('[data-check="parent"]').focus();
  await page.keyboard.press('Space');
  await page.waitForFunction(() => document.querySelector('[data-check="parent"]')?.getAttribute('aria-checked') === 'true');
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.check), 'parent');
  await context.close();
});

test('popup: tag chips announce their state and keep focus when toggled', async () => {
  const storage = { ...seed(), tags: [{ id: 'dev', name: 'Dev', color: '#427bba' }] };
  const { context, page } = await open(POPUP, storage);
  const chip = page.locator('[data-tag="dev"]');
  assert.equal(await chip.getAttribute('aria-pressed'), 'false');
  await chip.focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-tag="dev"]').getAttribute('aria-pressed') === 'true');
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.tag), 'dev');
  assert.deepEqual(storage.draft.tagIds, ['dev']);
  await context.close();
});

test('side panel: the minute tick leaves the Todo list alone until the date changes', async () => {
  const storage = { ...seed(), popupUi: { tab: 'todo', project: '', priority: '', status: 'active' } };
  const start = new Date();
  start.setHours(23, 58, 0, 0);
  const { context, page, errors } = await open(`${POPUP}?view=panel`, storage, { width: 520, height: 900 }, { install: start });
  await page.locator('[data-check="other"]').focus();
  await page.evaluate(() => { window.__row = document.querySelector('[data-check="other"]'); });
  await page.clock.runFor(60_000);
  assert.equal(await page.evaluate(() => window.__row.isConnected), true, 'same day: the list is not rebuilt');
  await page.clock.runFor(60_000);
  await page.waitForFunction(() => !window.__row.isConnected);
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.check), 'other', 'the rebuilt list keeps focus');
  assert.deepEqual(errors, []);
  await context.close();
});

test('popup: Space with nothing focused still toggles the timer', async () => {
  const storage = seed();
  const { context, page } = await open(POPUP, storage);
  await page.keyboard.press('Space');
  await page.waitForFunction(() => document.getElementById('toggle').dataset.state === 'running');
  assert.ok(storage.timer);
  await context.close();
});

test('popup: text written after stopping survives closing the popup', async () => {
  const storage = { ...seed(), timer: running() };
  const { context, page } = await open(POPUP, storage);
  await page.locator('#toggle').click();
  await page.locator('#logText').waitFor();
  await page.locator('#logText').fill('written after stop');
  await page.waitForFunction(() => document.getElementById('logText').value === 'written after stop');

  await page.reload();
  await page.waitForFunction(() => document.getElementById('initialLoading')?.hidden);
  assert.equal(await page.locator('#logBox').isVisible(), true);
  assert.equal(await page.locator('#logText').inputValue(), 'written after stop');

  await page.locator('#logSave').click();
  await page.waitForFunction(() => document.getElementById('logBox').hidden);
  assert.equal(storedEntries(storage).find((entry) => entry.id === 'run').notes, 'written after stop');
  assert.equal(storage.logDraft, undefined);
  await context.close();
});

test('popup: skipping a written log discards the draft', async () => {
  const storage = { ...seed(), timer: running() };
  const { context, page } = await open(POPUP, storage);
  await page.locator('#toggle').click();
  await page.locator('#logText').fill('discard me');
  await page.locator('#logSkip').click();
  await page.waitForFunction(() => document.getElementById('logBox').hidden);
  assert.equal(storage.logDraft, undefined);
  assert.equal(storedEntries(storage).find((entry) => entry.id === 'run').notes, '');
  await context.close();
});

test('popup: logging another entry saves the unfinished draft first', async () => {
  const storage = { ...seed(), timer: running() };
  const { context, page } = await open(POPUP, storage);
  await page.locator('#toggle').click();
  await page.locator('#logText').fill('kept for run');
  await page.locator('#recent .item[data-entry="e1"]').hover();
  await page.locator('[data-log="e1"]').click();
  await page.waitForFunction(() => document.getElementById('logText').value === '');
  assert.equal(storedEntries(storage).find((entry) => entry.id === 'run').notes, 'kept for run');
  assert.equal(storage.logDraft, undefined);
  await context.close();
});

test('popup: deleting a Todo asks first and cancelling keeps it', async () => {
  const storage = seed();
  const { context, page } = await open(POPUP, storage);
  const answers = [false, true];
  let asked = 0;
  page.on('dialog', async (dialog) => {
    asked += 1;
    await (answers.shift() ? dialog.accept() : dialog.dismiss());
  });
  await page.locator('[data-tab="todo"]').click();
  await page.locator('#todoList .item', { hasText: 'Other' }).hover();
  await page.locator('[data-del-task="other"]').click();
  await page.waitForTimeout(100);
  assert.equal(asked, 1);
  assert.ok(storage.tasks.some((task) => task.id === 'other'));

  await page.locator('[data-del-task="other"]').click();
  await page.waitForFunction(() => !document.querySelector('[data-del-task="other"]'));
  assert.equal(asked, 2);
  assert.ok(!storage.tasks.some((task) => task.id === 'other'));
  await context.close();
});

test('popup: closing the advanced panel stops its hidden values applying', async () => {
  const storage = seed();
  const { context, page } = await open(POPUP, storage);
  await page.locator('[data-tab="todo"]').click();
  await page.locator('#todoList .item', { hasText: 'Parent' }).hover();
  await page.locator('[data-add-subtask="parent"]').click();
  await page.locator('#todoDue').fill('2030-01-02');

  await page.locator('#newTodo').fill('Visible child');
  await page.locator('#newTodo').press('Enter');
  await page.waitForFunction(() => document.getElementById('newTodo').value === '');
  const child = storage.tasks.find((task) => task.title === 'Visible child');
  assert.equal(child.parentId, 'parent');
  assert.equal(child.dueDate, '2030-01-02');

  await page.locator('#todoMore').click();
  await page.locator('#newTodo').fill('Plain todo');
  await page.locator('#newTodo').press('Enter');
  await page.waitForFunction(() => document.getElementById('newTodo').value === '');
  const plain = storage.tasks.find((task) => task.title === 'Plain todo');
  assert.equal(plain.parentId, null);
  assert.equal(plain.dueDate, null);
  assert.equal(plain.projectId, null);
  await context.close();
});

test('options: changes made elsewhere reach every list without touching forms', async () => {
  const storage = seed();
  const { context, page, errors } = await open(OPTIONS, storage, { width: 1280, height: 860 });
  await page.locator('[data-tab="todos"]').click();
  await page.locator('#tdTitle').fill('half typed');

  storage.tasks.push({ id: 'new', title: 'From popup', projectId: 'web', status: 'todo', priority: 'normal', openedAt: ago(1), createdAt: ago(1), sortOrder: 9 });
  storedEntries(storage).push({ id: 'e2', clientEntryId: 'e2', projectId: 'web', taskId: null, description: 'Stopped in popup', notes: '', tagIds: [], startedAt: ago(70), endedAt: ago(10), createdAt: ago(70), deletedAt: null });
  await page.evaluate(() => window.__storageChanged(['tasks', 'entries']));

  await page.locator('#todoList', { hasText: 'From popup' }).waitFor();
  assert.equal(await page.locator('#tdTitle').inputValue(), 'half typed');
  await page.locator('[data-tab="entries"]').click();
  await page.locator('#entryList', { hasText: 'Stopped in popup' }).waitFor();
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: refresh waits while a row is being edited', async () => {
  const storage = seed();
  const { context, page } = await open(OPTIONS, storage, { width: 1280, height: 860 });
  await page.locator('[data-tab="todos"]').click();
  // A row-level field stands in for any inline editor inside the list.
  await page.evaluate(() => {
    const input = document.createElement('input');
    input.id = 'rowEditor';
    document.getElementById('todoList').append(input);
    input.focus();
  });
  storage.tasks.push({ id: 'new', title: 'From popup', projectId: 'web', status: 'todo', priority: 'normal', openedAt: ago(1), createdAt: ago(1), sortOrder: 9 });
  await page.evaluate(() => window.__storageChanged(['tasks']));
  await page.waitForTimeout(250);
  assert.equal(await page.locator('#rowEditor').count(), 1);

  await page.locator('#rowEditor').blur();
  await page.locator('#todoList', { hasText: 'From popup' }).waitFor();
  await context.close();
});

test('options: a deleted entry can be restored from the toast', async () => {
  const storage = seed();
  const { context, page } = await open(OPTIONS, storage, { width: 1280, height: 860 });
  await page.locator('[data-tab="entries"]').click();
  await page.locator('[data-del-e="e1"]').click({ force: true });
  await page.locator('#appToast .app-toast-action').waitFor();
  assert.ok(storedEntries(storage).find((entry) => entry.id === 'e1').deletedAt);
  assert.doesNotMatch(await page.locator('#entryList').textContent(), /First entry/);

  await page.locator('#appToast .app-toast-action').click();
  await page.locator('#entryList', { hasText: 'First entry' }).waitFor();
  assert.equal(storedEntries(storage).find((entry) => entry.id === 'e1').deletedAt, null);
  await context.close();
});

test('popup: the start time of a running timer can be corrected', async () => {
  const storage = { ...seed(), timer: running({ idleSince: ago(10) }) };
  const { context, page } = await open(POPUP, storage);
  const input = page.locator('#timerStart');
  assert.equal(await input.isVisible(), false);
  await page.locator('#toggleDetails').click();

  await input.fill(localInput(ago(5)));
  await input.blur();
  await page.waitForFunction(() => document.getElementById('clock').textContent.startsWith('00:0'));
  assert.ok(Math.abs(Date.now() - new Date(storage.timer.startedAt)) < 6.5 * 60000);
  assert.equal(storage.timer.idleSince, null, 'idle before the new start no longer needs an answer');

  const before = storage.timer.startedAt;
  await recordToasts(page);
  await input.fill(localInput(new Date(Date.now() + 3600000).toISOString()));
  await input.blur();
  await waitForToast(page, '開始時間必須早於現在');
  assert.equal(storage.timer.startedAt, before);
  assert.equal(await input.inputValue(), localInput(before));
  await context.close();
});

test('popup: filters sit outside the create panel and survive reopening', async () => {
  const storage = seed();
  storage.tasks.push(
    { id: 'child', title: 'Child', projectId: 'web', parentId: 'parent', status: 'todo', priority: 'normal', dueDate: '2020-01-01', openedAt: ago(100), createdAt: ago(100), sortOrder: 3 },
    { id: 'calm', title: 'Calm subtask', projectId: 'web', parentId: 'parent', status: 'todo', priority: 'normal', openedAt: ago(100), createdAt: ago(100), sortOrder: 3 },
    { id: 'finished', title: 'Finished', projectId: 'web', status: 'done', priority: 'normal', openedAt: ago(100), completedAt: ago(50), createdAt: ago(100), sortOrder: 4 },
  );
  const { context, page } = await open(POPUP, storage);
  await page.locator('[data-tab="todo"]').click();
  assert.equal(await page.locator('#todoAdvanced').isVisible(), false);
  assert.equal(await page.locator('#todoStatusFilter').isVisible(), true);
  assert.equal(await page.locator('#todoStatusFilter').inputValue(), 'active');
  const titles = await page.locator('#todoList .t1').allTextContents();
  assert.ok(!titles.some((title) => title.includes('Finished')), 'completed Todos stay out by default');
  const parentAt = titles.findIndex((title) => title.includes('Parent'));
  assert.match(titles[parentAt + 1], /Calm subtask/, 'a subtask follows its parent');
  assert.match(titles[0], /Child/, 'an overdue subtask moves to the top');
  assert.equal(await page.locator('#todoList .todo-branch').count(), 1);
  assert.equal(await page.locator('#todoList .badge.overdue').count(), 1);
  storage.tasks.find((task) => task.id === 'child').title = 'A very long subtask title '.repeat(6);
  await page.evaluate(() => window.__storageChanged(['tasks']));
  await page.waitForFunction(() => document.querySelector('.todo-title-text')?.parentElement && [...document.querySelectorAll('.todo-title-text')].some((node) => node.textContent.startsWith('A very long')));
  const clipped = await page.locator('#todoList .badge.overdue').evaluate((badge) => {
    const row = badge.closest('.item').getBoundingClientRect();
    return badge.getBoundingClientRect().right > row.right;
  });
  assert.equal(clipped, false, 'a long title must not push the overdue badge out of the row');

  await page.locator('#todoStatusFilter').selectOption('done');
  await page.locator('#todoList', { hasText: 'Finished' }).waitFor();
  await page.reload();
  await page.waitForFunction(() => document.getElementById('initialLoading')?.hidden);
  assert.equal(await page.locator('#tab-todo').isVisible(), true);
  assert.equal(await page.locator('#todoStatusFilter').inputValue(), 'done');
  assert.match(await page.locator('#todoList').textContent(), /Finished/);
  await context.close();
});

test('popup: the due summary counts every open Todo and filters the list to match', async () => {
  const storage = seed();
  const now = new Date(2026, 11, 16, 10); // 星期三
  const due = (id, dueDate, extra = {}) => ({ id, title: id, projectId: 'web', status: 'todo', priority: 'normal', dueDate, openedAt: ago(100), createdAt: ago(100), sortOrder: 5, ...extra });
  storage.tasks.push(due('Late', '2026-12-10'), due('Today', '2026-12-16', { projectId: null }), due('Friday', '2026-12-18'),
    due('Next week', '2026-12-22'), due('Shipped', '2026-12-16', { status: 'done', completedAt: ago(50) }));
  storage.popupUi = { tab: 'todo', project: 'web', priority: 'high', status: 'done' };
  const { context, page } = await open(POPUP, storage, undefined, { now });
  const button = (scope) => page.locator(`#todoDueFilter [data-due="${scope}"]`);
  const titles = () => page.locator('#todoList .todo-title-text').allTextContents();
  assert.deepEqual(await page.locator('#todoDueFilter button').allTextContents(), ['今日 1', '逾期 1', '本週 2']);

  await button('week').click();
  assert.deepEqual((await titles()).sort(), ['Friday', 'Today'], 'other filters are cleared so the list matches the number');
  assert.equal(await page.locator('#todoStatusFilter').inputValue(), 'active');
  await button('overdue').click();
  assert.deepEqual(await titles(), ['Late']);
  assert.equal(await button('week').getAttribute('aria-pressed'), 'false');

  await page.locator('#todoList [data-check="Late"]').click();
  await page.locator('#todoDueFilter', { hasText: '逾期 0' }).waitFor();
  assert.equal(await button('overdue').isEnabled(), true, 'a pressed filter can still be turned off at zero');
  await button('overdue').click();
  assert.equal((await titles()).length, 5, 'turning it off shows all open Todos again');
  assert.equal(await button('overdue').isEnabled(), false);

  await button('today').click();
  await page.locator('#todoStatusFilter').selectOption('done');
  assert.equal(await button('today').getAttribute('aria-pressed'), 'false');
  assert.deepEqual((await titles()).sort(), ['Late', 'Shipped']);
  await context.close();
});

// 到期提醒：頁面時間固定在 2026-12-16 09:00，11:00 還不到最後一小時
const dueNow = new Date(2026, 11, 16, 9);
const dueTodo = (id, dueDate, extra = {}) => ({ id, title: id, projectId: 'web', status: 'todo', priority: 'normal', dueDate, openedAt: ago(100), createdAt: ago(100), sortOrder: 5, ...extra });
const late = dueTodo('Late', '2026-12-10');
const today = dueTodo('Today', '2026-12-16');
const timed = dueTodo('Timed', '2026-12-16', { dueTime: '11:00' });

test('popup: the timer tab names overdue and due-today Todos, and nothing else', async () => {
  const calm = [dueTodo('Tomorrow', '2026-12-17'), dueTodo('Urgent', null, { priority: 'urgent' }), dueTodo('Shipped', '2026-12-10', { status: 'done', completedAt: ago(5) })];
  for (const [language, tasks, tags, name] of [
    ['zh-TW', [late], ['overdue 逾期 1'], '逾期 1 查看 Todo'],
    ['zh-TW', [today], ['due-today 今天到期 1'], '今天到期 1 查看 Todo'],
    ['zh-TW', [timed], ['due-today 今天 11:00'], '今天 11:00 查看 Todo'],
    ['zh-TW', [timed, today], ['due-today 今天到期 2'], '今天到期 2 查看 Todo'],
    ['zh-TW', [late, today], ['overdue 逾期 1', 'due-today 今天到期 1'], '逾期 1 今天到期 1 查看 Todo'],
    ['en', [late, timed], ['overdue Overdue 1', 'due-today Today 11:00'], 'Overdue 1 Today 11:00 View Todos'],
    ['ja', [late, today], ['overdue 超過 1', 'due-today 今日が期限 1'], '超過 1 今日が期限 1 Todoを見る'],
    ['zh-TW', [], [], null],
  ]) {
    const storage = seed();
    storage.settings.language = language;
    storage.tasks.push(...calm, ...tasks);
    const { context, page, errors } = await open(POPUP, storage, undefined, { now: dueNow });
    assert.deepEqual(await page.locator('#dueReminder .badge').evaluateAll((nodes) => nodes.map((node) => `${node.classList[1]} ${node.textContent}`)), tags);
    if (name) assert.equal(await page.getByRole('button', { name, exact: true }).count(), 1, name);
    else assert.equal(await page.locator('#dueReminder').isVisible(), false, 'no row when nothing is due');
    assert.deepEqual(errors, []);
    await context.close();
  }
});

test('popup: the due reminder sits between the tabs and the first field and leaves the timer alone', async () => {
  for (const [url, size] of [[POPUP, { width: 380, height: 600 }], [`${POPUP}?view=panel`, { width: 320, height: 700 }]]) {
    for (const timer of [null, running({ startedAt: new Date(+dueNow - 30 * 60000).toISOString() })]) {
      const toggleBox = async (tasks) => {
        const storage = seed();
        storage.tasks.push(...tasks);
        if (timer) storage.timer = timer;
        const { context, page } = await open(url, storage, size, { now: dueNow });
        const box = (id) => page.locator(id).boundingBox();
        const boxes = { toggle: await box('#toggle'), row: await box('#dueReminder'), tabs: await box('#tabs'), next: await box(timer ? '#toggleDetails' : '#desc') };
        await context.close();
        return boxes;
      };
      const without = await toggleBox([]);
      const { toggle, row, tabs, next } = await toggleBox([late, today]);
      assert.deepEqual(toggle, without.toggle, 'the start/stop button does not move');
      assert.equal(without.row, null);
      assert.ok(row.y >= tabs.y + tabs.height && row.y + row.height <= next.y, JSON.stringify({ row, tabs, next }));
      assert.ok(row.y + row.height <= size.height, 'visible without scrolling');
      assert.ok(row.height <= 36, 'one line');
    }
  }
});

test('popup: the due reminder opens the Todo tab with those Todos first', async () => {
  const storage = seed();
  storage.tasks.push(late, today, timed, dueTodo('Urgent', null, { priority: 'urgent' }), dueTodo('Child', '2026-12-15', { parentId: 'parent' }));
  storage.popupUi = { tab: 'track', project: '', priority: 'low', status: 'done' };
  const { context, page, errors } = await open(POPUP, storage, undefined, { now: dueNow });
  await page.locator('#dueReminder').focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#tab-todo').isVisible(), true);
  assert.equal(await page.locator('#tab-btn-todo').getAttribute('aria-selected'), 'true');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'tab-btn-todo', 'keyboard focus is not lost');
  assert.deepEqual((await page.locator('#todoList .todo-title-text').allTextContents()).slice(0, 5), ['Late', 'Child', 'Timed', 'Today', 'Urgent'], 'old filters do not hide them');
  assert.match(await page.locator('#todoList .item', { hasText: 'Child' }).locator('.t2').textContent(), /^Web · 2026-12-15 · 父任務 Parent$/);
  assert.equal(await page.locator('#todoList .item', { hasText: 'Timed' }).locator('.t2').textContent(), 'Web', 'the tag already gives the date');
  assert.equal(storage.timer, undefined);

  for (const id of ['Late', 'Child', 'Timed']) {
    await page.locator(`#todoList [data-check="${id}"]`).click();
    await page.locator(`#todoList [data-check="${id}"]`).waitFor({ state: 'detached' });
  }
  await page.locator('[data-tab="track"]').click();
  assert.deepEqual(await page.locator('#dueReminder .badge').allTextContents(), ['今天到期 1']);

  Object.assign(storage.tasks.find((task) => task.id === 'Today'), { status: 'done', completedAt: ago(0) });
  await page.evaluate(() => window.__storageChanged(['tasks']));
  await page.locator('#dueReminder').waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: the report steps through past periods', async () => {
  const lastWeekDay = new Date(Date.now() - 7 * 86400000);
  lastWeekDay.setHours(9, 0, 0, 0);
  const iso = (date) => date.toISOString();
  const storage = seed();
  storedEntries(storage).push({ id: 'old', clientEntryId: 'old', projectId: 'web', taskId: null, description: 'Last week work', notes: '', tagIds: [], startedAt: iso(lastWeekDay), endedAt: iso(new Date(lastWeekDay.getTime() + 3600000)), createdAt: iso(lastWeekDay), deletedAt: null });
  const { context, page, errors } = await open(OPTIONS, storage, { width: 1280, height: 860 });
  assert.equal(await page.locator('#rangeNext').isDisabled(), true);
  const current = await page.locator('#rangeStepLabel').textContent();

  await page.locator('#rangePrev').click();
  assert.notEqual(await page.locator('#rangeStepLabel').textContent(), current);
  assert.equal(await page.locator('#kCount').textContent(), '1');

  await page.locator('#rangeNext').click();
  assert.equal(await page.locator('#rangeStepLabel').textContent(), current);
  await page.locator('#rangePrev').click();
  await page.locator('[data-range="month"]').click();
  assert.equal(await page.locator('#rangeNext').isDisabled(), true, 'choosing a range returns to the current period');
  await page.locator('[data-range="all"]').click();
  assert.equal(await page.locator('#rangeStep').isVisible(), false);
  await page.locator('[data-tab="entries"]').click();
  await page.locator('#entryList').getByText('Last week work', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: the start time of a running timer can be corrected', async () => {
  const storage = { ...seed(), timer: running() };
  const { context, page } = await open(OPTIONS, storage, { width: 1280, height: 860 });
  await page.locator('[data-tab="timer"]').click();
  await page.locator('#mgTimerStart').fill(localInput(ago(5)));
  await page.locator('#mgTimerStart').blur();
  await page.waitForFunction(() => document.getElementById('mgTimerClock').textContent.startsWith('00:0'));
  assert.ok(Math.abs(Date.now() - new Date(storage.timer.startedAt)) < 6.5 * 60000);
  await context.close();
});

test('side panel: fills its width and follows changes made elsewhere', async () => {
  const storage = seed();
  const { context, page, errors } = await open(`${POPUP}?view=panel`, storage, { width: 520, height: 900 });
  assert.equal(await page.locator('body').evaluate((body) => Math.round(body.getBoundingClientRect().width)), 520);
  assert.equal(await page.locator('#openSidePanel').isVisible(), false);

  storage.timer = running({ description: 'Started elsewhere' });
  await page.evaluate(() => window.__storageChanged(['timer']));
  await page.waitForFunction(() => document.getElementById('toggle').dataset.state === 'running');
  assert.match(await page.locator('#ctx').textContent(), /Started elsewhere/);

  await page.locator('[data-tab="todo"]').click();
  await page.locator('#todoPriorityFilter').focus();
  storage.tasks.push({ id: 'late', title: 'Added elsewhere', projectId: 'web', status: 'todo', priority: 'normal', openedAt: ago(1), createdAt: ago(1), sortOrder: 9 });
  await page.evaluate(() => window.__storageChanged(['tasks']));
  await page.waitForTimeout(250);
  assert.doesNotMatch(await page.locator('#todoList').textContent(), /Added elsewhere/, 'an open dropdown is left alone');
  await page.locator('#todoPriorityFilter').blur();
  await page.locator('#todoList', { hasText: 'Added elsewhere' }).waitFor();
  assert.deepEqual(errors, []);
  await context.close();
});

test('popup: keeps its fixed width and offers the side panel when available', async () => {
  const { context, page } = await open(POPUP, seed());
  assert.equal(await page.locator('body').evaluate((body) => Math.round(body.getBoundingClientRect().width)), 380);
  assert.equal(await page.locator('#openSidePanel').isVisible(), false, 'hidden where the API is missing');
  await context.close();
});

test('options: Esc only asks before closing an entry dialog with changes', async () => {
  const storage = seed();
  const { context, page } = await open(OPTIONS, storage, { width: 1280, height: 860 });
  const answers = [false, true];
  let asked = 0;
  page.on('dialog', async (dialog) => {
    asked += 1;
    await (answers.shift() ? dialog.accept() : dialog.dismiss());
  });
  await page.locator('[data-tab="entries"]').click();
  const isOpen = () => page.locator('#entryDlg').evaluate((dialog) => dialog.open);

  await page.locator('#addEntry').click();
  await page.locator('#enDesc').focus();
  await page.keyboard.press('Escape');
  assert.equal(await isOpen(), false, 'an untouched dialog closes straight away');
  assert.equal(asked, 0);

  await page.locator('#addEntry').click();
  await page.locator('#enDesc').fill('half written');
  await page.keyboard.press('Escape');
  assert.equal(asked, 1);
  assert.equal(await isOpen(), true, 'declining keeps the dialog and its text');
  assert.equal(await page.locator('#enDesc').inputValue(), 'half written');

  await page.keyboard.press('Escape');
  assert.equal(asked, 2);
  assert.equal(await isOpen(), false);
  await context.close();
});

test('options: saving settings shows a toast instead of a browser dialog', async () => {
  const storage = seed();
  const { context, page } = await open(OPTIONS, storage, { width: 1280, height: 860 });
  let asked = 0;
  page.on('dialog', async (dialog) => { asked += 1; await dialog.accept(); });
  await page.locator('[data-tab="settings"]').click();
  await recordToasts(page);
  await page.locator('#stRound').selectOption('15');
  await waitForToast(page, '設定已儲存');
  assert.equal(storage.settings.roundToMin, 15, 'a change is saved without a save button');
  assert.equal(storage.settings.idleThresholdMin, 5, 'other settings keep their stored value');
  await page.locator('#stLanguage').selectOption('en');
  await page.locator('#tab-btn-settings', { hasText: 'Settings' }).waitFor();
  assert.equal(storage.settings.language, 'en');
  assert.equal(await page.locator('#stRound option:checked').textContent(), '15 minutes');
  const theme = page.getByRole('radio', { name: 'Dark' });
  await page.locator('.seg-radio', { hasText: 'Light' }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  assert.equal(storage.settings.theme, 'dark');
  assert.equal(await theme.evaluate((radio) => radio === document.activeElement && radio.checked), true, 'the radio keeps focus after saving');
  assert.notEqual(await page.locator('.seg:has([name="stTheme"])').evaluate((node) => getComputedStyle(node).outlineStyle), 'none', 'keyboard focus is visible');
  assert.equal(asked, 0);
  await context.close();
});

test('options: a Todo title hint asks what to do, not what is happening now', async () => {
  const { context, page } = await open(OPTIONS, seed(), { width: 1280, height: 860 });
  assert.equal(await page.locator('#tdTitle').getAttribute('placeholder'), '要做什麼？');
  await context.close();
});

test('options: importing downloads the current data first', async () => {
  const storage = seed();
  const { context, page } = await open(OPTIONS, storage, { width: 1280, height: 860 });
  const messages = [];
  page.on('dialog', async (dialog) => { messages.push(dialog.message()); await dialog.accept(); });
  await page.locator('[data-tab="settings"]').click();
  await recordToasts(page);
  // 無頭 Chrome 的下載不會存完，download.path() 會一直等；改成攔下要下載的 blob 內容
  await page.evaluate(() => {
    const create = URL.createObjectURL.bind(URL);
    window.__downloads = [];
    URL.createObjectURL = (blob) => { window.__downloads.push(blob.text()); return create(blob); };
  });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#restoreFile').setInputFiles({
      name: 'backup.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ version: 1, projects: [], tags: [], tasks: [{ id: 'imported', title: 'Imported', status: 'todo' }], entries: [] })),
    }),
  ]);
  assert.match(download.suggestedFilename(), /^todotracker-before-import-/);
  const saved = JSON.parse(await page.evaluate(() => window.__downloads[0]));
  assert.ok(saved.tasks.some((task) => task.id === 'parent'), 'the backup holds the data being replaced');
  await waitForToast(page, '資料已匯入');
  assert.deepEqual(storage.tasks.map((task) => task.id), ['imported']);
  assert.equal(messages.length, 1, 'success is a toast, only the confirmation is a dialog');
  await context.close();
});

test('options: an unusable backup file changes nothing and downloads nothing', async () => {
  const storage = seed();
  const { context, page } = await open(OPTIONS, storage, { width: 1280, height: 860 });
  const messages = [];
  let downloads = 0;
  page.on('dialog', async (dialog) => { messages.push(dialog.message()); await dialog.accept(); });
  page.on('download', () => { downloads += 1; });
  await page.locator('[data-tab="settings"]').click();
  await page.locator('#restoreFile').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{"version":2}') });
  await page.waitForFunction(() => document.getElementById('restoreFile').value === '');
  assert.equal(messages.length, 1);
  assert.match(messages[0], /匯入失敗|失敗/);
  assert.equal(downloads, 0);
  assert.ok(storage.tasks.some((task) => task.id === 'parent'));
  await context.close();
});

test('options: clearing all data downloads a backup, and declining keeps everything', async () => {
  const storage = seed();
  const { context, page } = await open(OPTIONS, storage, { width: 1280, height: 860 });
  const answers = [false, true];
  page.on('dialog', async (dialog) => { await (answers.shift() ? dialog.accept() : dialog.dismiss()); });
  await page.locator('[data-tab="settings"]').click();
  await page.locator('#wipe').click();
  await page.waitForTimeout(100);
  assert.ok(storage.tasks.length, 'declining keeps the data');

  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#wipe').click()]);
  assert.match(download.suggestedFilename(), /^todotracker-before-wipe-/);
  for (let i = 0; i < 40 && storage.tasks !== undefined; i += 1) await page.waitForTimeout(50);
  assert.equal(storage.tasks, undefined);
  // 看不到的分頁切過去才重畫
  await page.locator('[data-tab="todos"]').click();
  await page.waitForFunction(() => !document.querySelector('[data-check]'));
  await context.close();
});

test('options: reminds about old unbacked data until backed up or snoozed', async () => {
  const storage = seed();
  storedEntries(storage)[0].startedAt = ago(30 * 24 * 60);
  const { context, page } = await open(OPTIONS, storage, { width: 1280, height: 860 });
  await page.locator('#backupBanner').waitFor();
  await page.locator('#backupBannerLater').click();
  await page.waitForFunction(() => document.getElementById('backupBanner').hidden);
  assert.ok(new Date(storage.backupState.snoozeUntil) > new Date());

  await page.reload();
  await page.waitForFunction(() => document.getElementById('initialLoading')?.hidden);
  assert.equal(await page.locator('#backupBanner').isVisible(), false, 'a snooze survives reopening');

  delete storage.backupState;
  await page.reload();
  await page.locator('#backupBanner').waitFor();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#backupBannerNow').click()]);
  assert.match(download.suggestedFilename(), /^todotracker-backup-/);
  await page.waitForFunction(() => document.getElementById('backupBanner').hidden);
  assert.ok(storage.backupState.lastBackupAt);
  await context.close();
});

test('options: [x] only marks delete and schedule toggles use words', async () => {
  const storage = seed();
  storage.schedules = [{ id: 's1', title: 'Standup', projectId: 'web', priority: 'normal', weekdays: [1], createTime: '09:00', enabled: true }];
  const { context, page } = await open(OPTIONS, storage, { width: 1280, height: 860 });
  await page.locator('[data-tab="todos"]').click();
  const rowButtons = await page.locator('#schList button').evaluateAll((buttons) => buttons.map((button) => button.textContent.trim()));
  assert.equal(rowButtons.filter((text) => text === '[x]').length, 1, rowButtons.join(' | '));
  assert.ok(!rowButtons.includes('[ ]'));
  await context.close();
});

test('options: idle time can be discarded from any tab', async () => {
  const startedAt = ago(60);
  const storage = { ...seed(), timer: running({ startedAt, idleSince: ago(20) }) };
  const { context, page } = await open(OPTIONS, storage, { width: 1280, height: 860 });
  await page.locator('#idleBanner').waitFor();
  assert.match(await page.locator('#idleBannerText').textContent(), /20/);

  await page.locator('#idleBannerDrop').click();
  await page.waitForFunction(() => document.getElementById('idleBanner').hidden);
  assert.equal(storage.timer.idleSince, null);
  const shiftedMinutes = (new Date(storage.timer.startedAt) - new Date(startedAt)) / 60000;
  assert.ok(Math.abs(shiftedMinutes - 20) < 1, `start moved ${shiftedMinutes} minutes`);
  await context.close();
});

test('options: keeping idle time only clears the prompt', async () => {
  const startedAt = ago(60);
  const storage = { ...seed(), timer: running({ startedAt, idleSince: ago(20) }) };
  const { context, page } = await open(OPTIONS, storage, { width: 1280, height: 860 });
  await page.locator('#idleBannerKeep').click();
  await page.waitForFunction(() => document.getElementById('idleBanner').hidden);
  assert.equal(storage.timer.idleSince, null);
  assert.equal(storage.timer.startedAt, startedAt);
  await context.close();
});

test('options: notes typed before starting are kept, later edits saved, and stopping clears the field', async () => {
  const storage = seed();
  const { context, page, errors } = await open(OPTIONS, storage, { width: 1200, height: 800 });
  await page.locator('[data-tab="timer"]').click();
  const notes = page.locator('#mgTimerNotes');
  await notes.fill('before start');
  await page.locator('#mgTimerToggle').click();
  await page.waitForFunction(() => document.getElementById('mgTimerStatus').closest('#managementTimer').classList.contains('is-running'));
  assert.equal(storage.timer.notes, 'before start');
  const entryId = storage.timer.entryId;

  await page.locator('#mgTimerNotesPreview').click();
  await notes.press('Control+End');
  await page.keyboard.type(' after');
  await page.waitForTimeout(800);
  assert.equal(storage.timer.notes, 'before start after');

  await page.locator('#mgTimerToggle').click();
  await page.waitForFunction(() => !document.getElementById('managementTimer').classList.contains('is-running'));
  assert.equal(await notes.inputValue(), '');
  assert.equal(storedEntries(storage).find((entry) => entry.id === entryId).notes, 'before start after');

  await page.locator('#mgTimerToggle').click();
  await page.waitForFunction(() => document.getElementById('managementTimer').classList.contains('is-running'));
  assert.equal(storage.timer.notes, '', 'the next timer must not inherit the previous notes');
  assert.deepEqual(errors, []);
  await context.close();
});

test('popup: stopping a Todo timer can complete the Todo from the log box', async () => {
  const storage = { ...seed(), timer: running({ taskId: 'parent' }) };
  const { context, page, errors } = await open(POPUP, storage);
  await page.locator('#toggle').click();
  await page.waitForFunction(() => !document.getElementById('logBox').hidden);
  assert.equal(await page.locator('#logCompleteRow').isVisible(), true);
  assert.match(await page.locator('#logCompleteText').textContent(), /Parent/);
  await page.locator('#logComplete').check();
  await page.locator('#logSave').click();
  await page.waitForFunction(() => document.getElementById('logBox').hidden);
  assert.equal(storage.tasks.find((task) => task.id === 'parent').status, 'done');
  assert.equal(storage.tasks.find((task) => task.id === 'other').status, 'todo');
  assert.deepEqual(errors, []);
  await context.close();
});

test('popup: the complete checkbox stays hidden without an open Todo, and tabs use arrow keys', async () => {
  const storage = { ...seed(), timer: running() };
  const { context, page, errors } = await open(POPUP, storage);
  await page.locator('#toggle').click();
  await page.waitForFunction(() => !document.getElementById('logBox').hidden);
  assert.equal(await page.locator('#logCompleteRow').isVisible(), false);
  await page.locator('#logSkip').click();
  await page.locator('#tab-btn-track').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.locator('#tab-btn-todo').getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('#tab-todo').isVisible(), true);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'tab-btn-todo');
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: Todo search matches titles and notes and says when nothing matches', async () => {
  const storage = seed();
  storage.tasks[1].notes = 'Check the Figma link';
  const { context, page, errors } = await open(OPTIONS, storage, { width: 1280, height: 860 });
  await page.locator('[data-tab="todos"]').click();
  await page.locator('#tdSearch').fill('figma');
  assert.deepEqual(await page.locator('#todoList [data-todo-id]').evaluateAll((rows) => rows.map((row) => row.dataset.todoId)), ['other']);
  await page.locator('#tdSearch').fill('nothing here');
  assert.match(await page.locator('#todoList').textContent(), /沒有符合「nothing here」的 Todo/);
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: remembers the last tab and opens a notified Todo', async () => {
  const storage = seed();
  const first = await open(OPTIONS, storage, { width: 1280, height: 860 });
  await first.page.locator('[data-tab="entries"]').click();
  assert.match(first.page.url(), /#entries$/);
  await first.page.reload();
  await first.page.waitForFunction(() => document.getElementById('initialLoading')?.hidden);
  await first.page.waitForFunction(() => !document.getElementById('p-entries').hidden);
  assert.equal(await first.page.locator('[data-tab="entries"]').getAttribute('aria-selected'), 'true');
  await first.context.close();

  storage.optionsNav = { tab: 'todos', todoId: 'other' };
  const { context, page, errors } = await open(OPTIONS, storage, { width: 1280, height: 860 });
  await page.waitForFunction(() => !document.getElementById('p-todos').hidden);
  assert.deepEqual(await page.locator('#todoList [data-todo-id]').evaluateAll((rows) => rows.map((row) => row.dataset.todoId)), ['other']);
  assert.equal('optionsNav' in storage, false, 'the navigation request is used once');
  assert.deepEqual(errors, []);
  await context.close();
});

// 報表測試的紀錄在今天 00:10–02:40，頁面時間固定在下午才不會在凌晨跑測試時失敗
const reportNow = () => { const d = new Date(); d.setHours(15, 0, 0, 0); return d; };

const reportSeed = () => {
  const storage = seed();
  const today = new Date();
  const at = (h, m = 0) => new Date(today.getFullYear(), today.getMonth(), today.getDate(), h, m).toISOString();
  storage.projects.push({ id: 'ops', name: 'Ops', color: '#c25b3c', notes: [] });
  storage.tags = [{ id: 'meet', name: 'Meeting', color: '#8a5cc2' }, { id: 'dev', name: 'Dev', color: '#3c8a5c' }];
  seedEntries(storage, [
    { id: 'a', clientEntryId: 'a', projectId: 'web', taskId: null, description: 'Build', notes: '', tagIds: ['dev'], startedAt: at(0, 10), endedAt: at(1, 10), createdAt: at(1, 10), deletedAt: null },
    { id: 'b', clientEntryId: 'b', projectId: 'ops', taskId: null, description: 'Standup', notes: '', tagIds: ['meet'], startedAt: at(2, 10), endedAt: at(2, 40), createdAt: at(2, 40), deletedAt: null },
  ]);
  return storage;
};

test('options: the report filters by project and tag and shows time by tag', async () => {
  const storage = reportSeed();
  const { context, page, errors } = await open(OPTIONS, storage, { width: 1280, height: 860 }, { now: reportNow() });
  await page.locator('[data-range="today"]').click();
  assert.equal(await page.locator('#kCount').textContent(), '2');
  await page.locator('[data-collapse="rep-tags"]').click();
  assert.deepEqual(await page.locator('#tagShare [data-report-tag]').evaluateAll((rows) => rows.map((row) => row.dataset.reportTag)), ['dev', 'meet']);
  await page.locator('#reportProject').selectOption('ops');
  assert.equal(await page.locator('#kCount').textContent(), '1');
  assert.equal(await page.locator('#reportFilterClear').isVisible(), true);
  await page.locator('#reportFilterClear').click();
  await page.locator('#tagShare [data-report-tag="dev"]').click();
  assert.equal(await page.locator('#reportTag').inputValue(), 'dev');
  assert.equal(await page.locator('#kCount').textContent(), '1');
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: untracked gaps today open a prefilled entry and can be hidden', async () => {
  const storage = reportSeed();
  const { context, page, errors } = await open(OPTIONS, storage, { width: 1280, height: 860 }, { now: reportNow() });
  await page.locator('[data-range="today"]').click();
  assert.equal(await page.locator('#reportGaps .report-gap').count(), 1);
  await page.locator('#reportGaps .report-gap').click();
  assert.equal(await page.locator('#entryDlg').isVisible(), true);
  assert.match(await page.locator('#enStart').inputValue(), /T01:10$/);
  assert.match(await page.locator('#enEnd').inputValue(), /T02:10$/);
  await page.locator('#entryCancel').click();
  await page.locator('[data-gaps-hide]').click();
  assert.equal(await page.locator('#reportGaps .report-gap').count(), 0);
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: a Todo estimate is saved in minutes, shown on the row and kept by other edits', async () => {
  const storage = seed();
  storedEntries(storage).push({ id: 'w1', clientEntryId: 'w1', projectId: 'web', taskId: 'parent', description: 'Work', notes: '', tagIds: [], startedAt: ago(200), endedAt: ago(110), createdAt: ago(110), deletedAt: null });
  const { context, page, errors } = await open(OPTIONS, storage, { width: 1280, height: 860 });
  await page.locator('[data-tab="todos"]').click();
  await page.locator('#todoList [data-edit-t="parent"]').click();
  await page.locator('#tdEstimate').fill('1');
  await page.locator('#todoForm button[type="submit"]').click();
  await page.waitForFunction(() => document.querySelector('#todoList [data-todo-id="parent"] .todo-estimate'));
  assert.equal(storage.tasks.find((task) => task.id === 'parent').estimateMinutes, 60);
  const row = page.locator('#todoList [data-todo-id="parent"] .todo-estimate');
  assert.match(await row.textContent(), /超出預估 0 小時 30 分/);
  assert.equal(await row.evaluate((node) => node.classList.contains('is-over')), true);

  // 列表上的完成按鈕只改狀態，預估要留著
  await page.locator('#todoList [data-check="parent"]').click();
  await page.waitForFunction(() => !document.querySelector('#todoList [data-check="parent"]'));
  assert.equal(storage.tasks.find((task) => task.id === 'parent').status, 'done');
  assert.equal(storage.tasks.find((task) => task.id === 'parent').estimateMinutes, 60);

  await page.locator('[data-tab="report"]').click();
  await page.locator('[data-range="today"]').click();
  await page.locator('[data-collapse="rep-insights"]').click();
  assert.match(await page.locator('.report-estimates').textContent(), /實際 1h 30m／預估 1h（150%）/);
  assert.deepEqual(errors, []);
  await context.close();
});

test('popup: a running Todo with an estimate shows time used against it', async () => {
  const storage = { ...seed(), timer: running({ taskId: 'parent', startedAt: ago(30) }) };
  storage.tasks[0].estimateMinutes = 120;
  // 很久以前的紀錄也要算進已用時間，不能只看 popup 載入的本週紀錄
  storedEntries(storage).push({ id: 'old', clientEntryId: 'old', projectId: 'web', taskId: 'parent', description: 'Old', notes: '', tagIds: [], startedAt: ago(60 * 24 * 30 + 60), endedAt: ago(60 * 24 * 30), createdAt: ago(60 * 24 * 30), deletedAt: null });
  const { context, page, errors } = await open(POPUP, storage);
  assert.equal(await page.locator('#estimateLine').isVisible(), true);
  assert.match(await page.locator('#estimateText').textContent(), /已用 1 小時 30 分／預估 2 小時 00 分/);
  storage.tasks[0].estimateMinutes = null;
  await page.reload();
  await page.waitForFunction(() => document.getElementById('initialLoading')?.hidden);
  assert.equal(await page.locator('#estimateLine').isVisible(), false);
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: notification settings save, and the test button reports a blocked system', async () => {
  const storage = seed();
  const { context, page, errors } = await open(OPTIONS, storage, { width: 1280, height: 860 });
  await page.locator('[data-tab="settings"]').click();
  await recordToasts(page);
  await page.locator('#stDigest').fill('08:30');
  await page.locator('#stLongTimer').fill('99');
  await page.locator('#stLongTimer').press('Tab');
  await waitForToast(page, '設定已儲存');
  await waitForStored(() => storage.settings.longTimerHours === 24 && storage.settings.dailyDigestTime === '08:30');
  assert.equal(await page.locator('#stLongTimer').inputValue(), '24', 'the clamped value is written back');
  assert.equal(await page.locator('#stNotificationStatus').textContent(), '已允許');

  await page.locator('#stTestNotification').click();
  const sent = await page.evaluate(() => window.__notifications);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, 'TodoTracker 測試通知');
  assert.match(await page.locator('#stNotificationStatus').textContent(), /已送出測試通知/);

  await page.evaluate(() => { window.__notifyLevel = 'denied'; });
  await page.locator('#stTestNotification').click();
  await page.waitForFunction(() => /通知目前被關閉/.test(document.getElementById('stNotificationStatus').textContent));
  assert.equal(await page.locator('#stNotificationStatus').evaluate((node) => node.classList.contains('is-warning')), true);
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: editing an entry can change its tags and keeps tags it does not show', async () => {
  const storage = seed();
  storage.tags = [{ id: 'dev', name: 'Dev', color: '#2f8f5b' }, { id: 'meet', name: 'Meeting', color: '#7a5bd6' }];
  storedEntries(storage)[0].tagIds = ['dev', 'gone'];
  const { context, page, errors } = await open(`${OPTIONS}#entries`, storage, { width: 1280, height: 860 });
  await page.locator('[data-edit-e="e1"]').click();
  assert.equal(await page.locator('[data-entry-tag="dev"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('[data-entry-tag="meet"]').getAttribute('aria-pressed'), 'false');
  await page.locator('[data-entry-tag="dev"]').click();
  await page.locator('[data-entry-tag="meet"]').click();
  await page.locator('#entrySave').click();
  for (let i = 0; i < 50 && !storedEntries(storage)[0].tagIds.includes('meet'); i += 1) await page.waitForTimeout(50);
  assert.deepEqual(storedEntries(storage)[0].tagIds, ['gone', 'meet']);
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: project actions are labelled in words and an archived project offers Restore', async () => {
  const storage = seed();
  storage.projects.push({ id: 'old', name: 'Old', color: '#999999', notes: [], archivedAt: ago(100) });
  const { context, page, errors } = await open(`${OPTIONS}#projects`, storage, { width: 1280, height: 860 });
  assert.equal((await page.locator('[data-edit-p="web"]').textContent()).trim(), '編輯');
  assert.equal(await page.locator('[data-edit-p="web"]').getAttribute('aria-label'), '編輯：Web');
  assert.equal((await page.locator('[data-arch-p="web"]').textContent()).trim(), '封存');
  if (await page.locator('[data-arch-p="old"]').count()) {
    assert.equal((await page.locator('[data-arch-p="old"]').textContent()).trim(), '還原');
  }
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: a Todo\'s worked time includes the timer running on it', async () => {
  const storage = { ...seed(), timer: running({ taskId: 'parent', startedAt: ago(45) }) };
  storedEntries(storage).push({ id: 'e2', clientEntryId: 'e2', projectId: 'web', taskId: 'parent', description: 'Earlier', notes: '', tagIds: [], startedAt: ago(120), endedAt: ago(90), createdAt: ago(120), deletedAt: null });
  const { context, page, errors } = await open(`${OPTIONS}#todos`, storage, { width: 1280, height: 860 });
  const row = page.locator('#todoList [data-edit-t="parent"]').locator('xpath=ancestor::*[contains(@class,"todo-card") or contains(@class,"row-item")][1]');
  assert.match(await row.locator('.activity-duration').first().textContent(), /1 小時 15 分|1h 15m/);
  assert.equal(storedEntries(storage).length, 2, 'the running time is not written as an entry');
  assert.deepEqual(errors, []);
  await context.close();
});

test('popup: an entry across midnight counts only its part today', async () => {
  const storage = seed();
  const now = new Date(); now.setHours(15, 0, 0, 0);
  const at = (dayOffset, h, m) => { const d = new Date(now); d.setDate(d.getDate() + dayOffset); d.setHours(h, m, 0, 0); return d.toISOString(); };
  seedEntries(storage, [{ id: 'night', clientEntryId: 'night', projectId: 'web', taskId: null, description: 'Night', notes: '', tagIds: [], startedAt: at(-1, 23, 30), endedAt: at(0, 0, 30), createdAt: at(0, 0, 30), deletedAt: null }]);
  const { context, page, errors } = await open(POPUP, storage, undefined, { now });
  assert.equal(await page.locator('#stToday').textContent(), '0 小時 30 分');
  assert.equal(await page.locator('#stCount').textContent(), '1');
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: project notes open a composer on demand, pin, search and fold long notes', async () => {
  const storage = seed();
  const hosts = Array.from({ length: 30 }, (_, i) => `- host ${i}: 10.0.0.${i}`).join('\n');
  storage.projects[0].notes = [
    { id: 'goal', text: `Goal: ship the new version ${'and keep every customer workflow working '.repeat(4)}`, createdAt: ago(5000), updatedAt: null },
    { id: 'hosts', text: `## Hosts\n${hosts}`, createdAt: ago(4000), updatedAt: null },
    { id: 'db', text: 'Switched to **Postgres** for transactions', createdAt: ago(3000), updatedAt: ago(100) },
    { id: 'meeting', text: 'Client asked for an export', createdAt: ago(2000), updatedAt: null },
  ];
  const { context, page, errors } = await open(`${OPTIONS}#projects`, storage, { width: 1280, height: 900 });
  const openWorkspace = () => page.locator('[data-workspace-p="web"]').click();
  const cardIds = () => page.locator('#pjNoteList [data-note-id]:visible').evaluateAll((cards) => cards.map((card) => card.dataset.noteId));
  await openWorkspace();

  assert.equal(await page.locator('#pjNoteComposer').isVisible(), false, 'the editor stays out of the way until asked for');
  assert.equal((await page.locator('#pjNotesCount').textContent()).trim(), '(4)');
  assert.deepEqual(await cardIds(), ['meeting', 'db', 'hosts', 'goal']);
  assert.equal(await page.locator('.note-group-title').count(), 0, 'no group headings without pinned notes');

  const titleOf = (id) => page.locator(`[data-note-id="${id}"] [data-note-title]`).textContent();
  assert.equal(await titleOf('hosts'), 'Hosts', 'the first line becomes the title without its heading marker');
  assert.equal(await titleOf('db'), 'Switched to Postgres for transactions', 'inline markers are stripped from the title');
  const hostsText = await page.locator('[data-note-id="hosts"] [data-note-body]').textContent();
  assert.ok(hostsText.trim().startsWith('host 0'), 'the body starts after the title instead of repeating it');
  assert.equal(await page.locator('[data-note-id="hosts"] [data-note-body] h2').count(), 0);
  assert.equal(await page.locator('[data-note-id="goal"] [data-note-body]').count(), 0, 'a single-line note has no body');
  const goalTitle = page.locator('[data-note-id="goal"] [data-note-title]');
  const goalFits = () => goalTitle.evaluate((title) => title.scrollWidth <= title.clientWidth && title.scrollHeight <= title.clientHeight + 1);
  assert.equal(await goalFits(), false, 'a very long single-line note is cut to fit its card');
  await page.locator('[data-note-expand="goal"]').click();
  assert.match(await page.locator('#pjNoteDialog [data-note-title]').textContent(), /customer workflow working$/, 'opening the card shows the whole line');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#pjNoteDialog').isVisible(), false);

  const opacity = (selector) => page.locator(selector).evaluate((element) => {
    let value = 1;
    for (let node = element; node; node = node.parentElement) value *= Number(getComputedStyle(node).opacity);
    return value;
  });
  assert.equal(await opacity('[data-note-edit="goal"]'), 1, 'edit is visible without hovering');
  assert.equal(await opacity('[data-note-del="goal"]'), 1, 'delete is visible without hovering');
  assert.equal((await page.locator('[data-note-del="goal"]').textContent()).trim(), '刪除');
  for (const action of ['pin', 'edit', 'del']) {
    const border = await page.locator(`[data-note-${action}="goal"]`).evaluate((button) => getComputedStyle(button).borderTopWidth);
    assert.equal(border, '0px', `${action} reads as a quiet text link, not a boxed button`);
  }
  assert.equal((await page.locator('#pjNotesBox [data-workspace-toggle]').textContent()).trim(), '▾ 收合');

  const longToggle = page.locator('[data-note-expand="hosts"]');
  assert.equal(await longToggle.isVisible(), true);
  assert.equal((await longToggle.textContent()).trim(), '展開');
  assert.equal(await page.locator('[data-note-expand="meeting"]').isVisible(), false, 'short notes have no fold toggle');
  const hostsBody = page.locator('#pjNoteList [data-note-id="hosts"] [data-note-body]');
  const foldedHeight = await hostsBody.evaluate((body) => body.clientHeight);
  const foldedLines = await hostsBody.evaluate((body) => body.clientHeight / (parseFloat(getComputedStyle(body).fontSize) * 1.65));
  assert.ok(foldedLines > 4.5 && foldedLines < 5.5, `a long note previews about five lines, got ${foldedLines}`);
  await longToggle.click();
  assert.ok(await page.locator('#pjNoteDialog [data-note-body]').evaluate((body) => body.clientHeight) > foldedHeight * 2, 'opening shows the whole note');
  await page.locator('#pjNoteDialog [data-note-close]').click();

  await page.locator('.notes-head [data-note-compose]').click();
  assert.equal(await page.locator('#pjNoteComposer').isVisible(), true);
  assert.equal(await page.evaluate(() => Boolean(document.activeElement.closest('#pjNoteComposer'))), true, 'the composer takes focus');
  await page.keyboard.type('Decided on weekly releases');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#pjNoteComposer').isVisible(), false);
  await page.locator('.notes-head [data-note-compose]').click();
  assert.equal(await page.locator('#pjNoteDraft').inputValue(), 'Decided on weekly releases', 'closing keeps the draft');

  const more = page.locator('#pjNoteComposer .markdown-editor-more');
  const moreOpen = () => more.evaluate((details) => details.open);
  await more.locator('summary').click();
  assert.equal(await moreOpen(), true);
  await page.keyboard.press('Escape');
  assert.equal(await moreOpen(), false, 'Esc on the menu closes the menu');
  assert.equal(await page.locator('#pjNoteComposer').isVisible(), true, 'the same Esc leaves the composer open');
  await more.locator('summary').click();
  await page.locator('#pjNoteDraft').focus();
  await page.keyboard.press('Escape');
  assert.equal(await moreOpen(), false, 'Esc in the textarea closes the menu');
  assert.equal(await page.locator('#pjNoteComposer').isVisible(), true, 'and leaves the composer open');
  await page.locator('#pjNoteDraft').focus();
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => document.getElementById('pjNoteComposer').hidden);
  assert.equal(storage.projects[0].notes.length, 5);
  assert.equal(await page.locator('#pjNoteDraft').inputValue(), '');

  await page.locator('[data-note-pin="hosts"]').click();
  await page.waitForFunction(() => document.querySelector('.note-group [data-note-id="hosts"]'));
  const pinned = storage.projects[0].notes.find((note) => note.id === 'hosts');
  assert.equal(pinned.pinned, true);
  assert.equal(pinned.updatedAt, null, 'pinning is not an edit');
  assert.deepEqual(await page.locator('.note-group-title').allTextContents(), ['置頂', '時間軸']);
  assert.equal((await page.locator('[data-note-pin="hosts"]').textContent()).trim(), '取消置頂');

  assert.equal(await page.locator('#pjNoteSearch').isVisible(), false, 'a few notes do not need a search box');
  storage.projects[0].notes.push({ id: 'extra', text: 'Sixth note', createdAt: ago(6000), updatedAt: null });
  await page.reload();
  await page.waitForFunction(() => document.getElementById('initialLoading')?.hidden);
  await openWorkspace();
  const ids = await cardIds();
  assert.equal(ids[0], 'hosts', 'the pin survives a reload');
  assert.equal(ids.length, 6);

  const search = page.locator('#pjNoteSearch');
  await search.click();
  await page.keyboard.type('postgres');
  assert.deepEqual(await cardIds(), ['db']);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'pjNoteSearch', 'typing keeps focus in the search box');
  await search.fill('host 17');
  assert.deepEqual(await cardIds(), ['hosts'], 'search still looks past the title into the body');
  await search.fill('postgres');
  await page.keyboard.type('zzz');
  assert.deepEqual(await cardIds(), []);
  assert.equal((await page.locator('#pjNoteList .empty').textContent()).trim(), '沒有符合的筆記');
  await search.fill('');
  assert.equal((await cardIds()).length, 6);

  await page.locator('#pjNotesBox [data-workspace-toggle]').click();
  assert.equal((await page.locator('#pjNotesBox [data-workspace-toggle]').textContent()).trim(), '▸ 展開');
  assert.equal(await page.locator('#pjNoteList').isVisible(), false);
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: a project workspace opens from the keyboard', async () => {
  const { context, page, errors } = await open(`${OPTIONS}#projects`, seed(), { width: 1280, height: 900 });
  await page.locator('[data-workspace-p="web"] .project-name').focus();
  await page.keyboard.press('Enter');
  await page.locator('#projectWorkspace').waitFor();
  assert.equal(await page.locator('#p-projects').evaluate((panel) => panel.classList.contains('is-project-view')), true);
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: project notes sit right under the summary and a link-only note can be opened', async () => {
  const storage = seed();
  storage.projects[0].notes = [
    { id: 'link', text: '[Overview](https://example.com/docs/#pages)', createdAt: ago(100), updatedAt: null },
  ];
  const { context, page, errors } = await open(`${OPTIONS}#projects`, storage, { width: 1280, height: 900 });
  await page.locator('[data-workspace-p="web"]').click();
  const order = () => page.locator('#projectWorkspace > :is(.workspace-section, #pjNotesBox)')
    .evaluateAll((sections) => sections.map((section) => section.dataset.workspaceSection || section.id));
  assert.deepEqual(await order(), ['pjNotesBox', 'todo', 'process']);
  const link = page.locator('[data-note-id="link"] [data-note-title] a');
  assert.equal(await link.textContent(), 'Overview');
  assert.equal(await link.getAttribute('href'), 'https://example.com/docs/#pages');
  assert.equal(await link.getAttribute('target'), '_blank');
  assert.equal(await link.getAttribute('rel'), 'noopener noreferrer');
  assert.equal(await page.locator('[data-note-id="link"] .note-host').textContent(), 'example.com');
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: project notes are a card wall that stays put while one card opens above it', async () => {
  const storage = seed();
  const table = ['# Environments', '', '| host | address | database | owner | purpose |', '| --- | --- | --- | --- | --- |',
    ...Array.from({ length: 12 }, (_, i) => `| app${i}.internal.example.com | 10.0.0.${i} | postgres_${i} | team ${i} | verification environment |`)].join('\n');
  storage.projects[0].notes = [
    { id: 'link', text: '[Overview](https://example.com/docs/#pages)', createdAt: ago(100), updatedAt: ago(50), pinned: true },
    { id: 'short', text: 'Weekly sync\nMove to Thursday', createdAt: ago(200), updatedAt: null },
    { id: 'table', text: table, createdAt: ago(300), updatedAt: null },
    { id: 'goal', text: 'Goal: ship the new version', createdAt: ago(400), updatedAt: null },
    { id: 'last', text: 'Release\n- tag\n- upload', createdAt: ago(500), updatedAt: null },
  ];
  const { context, page, errors } = await open(`${OPTIONS}#projects`, storage, { width: 1280, height: 900 });
  await page.locator('[data-workspace-p="web"]').click();
  const shot = async (name) => { if (process.env.NOTES_SHOTS) await page.screenshot({ path: `${process.env.NOTES_SHOTS}/${name}.png`, fullPage: true }); };
  const card = (id) => page.locator(`#pjNoteList [data-note-id="${id}"]`);
  const dialog = page.locator('#pjNoteDialog');
  const box = (id) => card(id).boundingBox();
  const wall = () => page.locator('#pjNoteList .note-card').evaluateAll((cards) => cards.map((item) => {
    const { x, y, width, height } = item.getBoundingClientRect();
    return [item.dataset.noteId, x, y + scrollY, width, height];
  }));
  // 打開專案時頁面會平滑捲動，要一次量完；分開量會量到不同時間的位置
  const closed = new Map((await wall()).map(([id, , y, width, height]) => [id, { y, width, height }]));
  const [short, tableCard, goal, link] = ['short', 'table', 'goal', 'link'].map((id) => closed.get(id));
  assert.equal(short.y, tableCard.y, 'cards share a row');
  assert.equal(tableCard.y, goal.y, 'three cards fit in a row');
  assert.deepEqual([tableCard.height, goal.height, link.height], Array(3).fill(short.height), 'every closed card has the same height');
  await shot('wall');

  const before = await wall();
  await card('short').locator('[data-note-body]').click();
  assert.equal(await dialog.isVisible(), false, 'a card with nothing hidden has nothing to open');
  await card('table').locator('[data-note-body]').click();
  assert.equal(await dialog.isVisible(), true, 'clicking a clipped card opens it');
  assert.match(await dialog.textContent(), /app11\.internal\.example\.com/);
  assert.deepEqual(await wall(), before, 'the wall behind does not move');
  assert.ok((await dialog.boundingBox()).width > tableCard.width * 2.5);
  if (process.env.NOTES_SHOTS) await page.screenshot({ path: `${process.env.NOTES_SHOTS}/open.png` });
  await dialog.locator('[data-note-body]').click();
  assert.equal(await dialog.isVisible(), true, 'clicking the text keeps it open');
  await page.mouse.click(10, 450);
  assert.equal(await dialog.isVisible(), false, 'clicking beside the card closes it');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.noteExpand), 'table', 'focus returns to the card');
  await page.keyboard.press('Enter');
  assert.equal(await dialog.isVisible(), true, 'the keyboard can open it too');

  await dialog.locator('[data-note-pin]').click();
  await page.waitForFunction(() => document.querySelector('#pjNoteDialog [data-note-pin]')?.getAttribute('aria-pressed') === 'true');
  await dialog.locator('[data-note-edit]').click();
  if (process.env.NOTES_SHOTS) await page.screenshot({ path: `${process.env.NOTES_SHOTS}/edit.png` });
  await page.keyboard.press('Escape');
  assert.equal(await dialog.locator('[data-note-input]').count(), 0, 'Esc leaves an unchanged editor');
  assert.equal(await dialog.isVisible(), true, 'and goes back to reading');
  await page.keyboard.press('Escape');
  assert.equal(await dialog.isVisible(), false);

  await card('goal').locator('[data-note-edit]').click();
  await dialog.locator('[data-note-input]').evaluate((input) => input.setSelectionRange(input.value.length, input.value.length));
  await page.keyboard.type(' today');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.mouse.click(10, 450);
  assert.equal(await dialog.locator('[data-note-input]').inputValue(), 'Goal: ship the new version today', 'unsaved text survives Esc and outside clicks');
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => !document.getElementById('pjNoteDialog').open);
  assert.equal(await card('goal').locator('[data-note-title]').textContent(), 'Goal: ship the new version today', 'saving an edit started on the wall returns to the wall');

  // 返回再進來，不會留著上次打開的卡片
  await card('table').locator('[data-note-expand]').click();
  await dialog.locator('[data-note-close]').click();
  await page.locator('[data-close-workspace]').click();
  await page.locator('[data-workspace-p="web"]').click();
  assert.equal(await dialog.isVisible(), false);

  await page.setViewportSize({ width: 420, height: 900 });
  await page.waitForTimeout(200);
  assert.ok((await box('goal')).y > (await box('short')).y, 'a narrow window stacks the cards');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the cards do not cause sideways scrolling');
  await shot('narrow');
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: the project workspace leads with unfinished Todos and ignores archived ones', async () => {
  const storage = seed();
  const task = (id, status, extra = {}) => ({ ...storage.tasks[0], id, title: id, projectId: 'web', parentId: null, status, notes: '', completedAt: status === 'done' ? ago(60) : null, ...extra });
  const day = (offset) => { const d = new Date(); d.setDate(d.getDate() + offset); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  storage.projects.push({ ...storage.projects[0], id: 'web-child', name: 'Child', parentId: 'web', notes: [] });
  storage.tasks = [
    task('next', 'todo', { priority: 'urgent', dueDate: day(-1), projectId: 'web-child', notes: 'Remember this' }),
    task('now', 'doing', { dueDate: null }), task('shipped', 'done'), task('dropped', 'archived'),
  ];
  storedEntries(storage).length = 0;
  storedEntries(storage).push({ id: 'e1', clientEntryId: 'e1', projectId: 'web', taskId: 'dropped', description: 'Old', notes: '', tagIds: [], startedAt: ago(120), endedAt: ago(60), createdAt: ago(120), deletedAt: null });
  storedEntries(storage).push({ id: 'e2', clientEntryId: 'e2', projectId: 'web', taskId: 'now', description: 'Compared models', notes: '', tagIds: [], startedAt: ago(50), endedAt: ago(20), createdAt: ago(50), deletedAt: null });
  storage.projects[0].notes = [
    { id: 'api', text: '# Test API\n## Retrieval\nEndpoint: `retrieve`\n- [one](http://10.0.0.1:1)\n- [two](http://10.0.0.2:2)\n- [three](http://10.0.0.3:3)', createdAt: ago(100), updatedAt: ago(50) },
    { id: 'sql', text: 'Tail\n```\nselect count(*) as total,\n       count(*) filter (where response_time_s > 5) as gt5\nfrom app_retrieval_logs\nwhere status = 1\norder by created_at\nlimit 10\n```', createdAt: ago(900), updatedAt: null },
  ];
  const { context, page, errors } = await open(`${OPTIONS}#projects`, storage, { width: 1280, height: 900 });
  await page.locator('[data-workspace-p="web"]').click();
  const summary = (await page.locator('[data-workspace-summary]').textContent());
  assert.match(summary, /Todo 完成 1\/3/);
  assert.match(summary, /1 小時 30 分/, 'time spent on an archived Todo still counts');
  const todo = page.locator('[data-workspace-section="todo"]');
  assert.equal((await todo.locator('.workspace-section-head .cap').textContent()).trim(), '2 個未完成 · 共 3 個');
  assert.equal(await todo.getByText('next', { exact: true }).isVisible(), true, 'unfinished Todos show without expanding');
  assert.equal(await todo.getByText('shipped', { exact: true }).isVisible(), false, 'finished Todos stay folded');
  assert.equal(await page.locator('.workspace-process').isVisible(), false);
  const rows = () => todo.locator('[data-workspace-todo-group="open"] .workspace-todo-title').allTextContents();
  assert.deepEqual(await rows(), ['now', 'next'], 'work in progress comes first even when something else is more urgent');
  const row = (id) => todo.locator(`.workspace-todo-card:has([data-workspace-todo-check="${id}"])`);
  assert.ok((await row('now').boundingBox()).height < 50, 'a Todo takes one line');
  const nowText = await row('now').locator('summary').innerText();
  assert.match(nowText, /進行中[\s\S]*0 小時 30 分/);
  assert.doesNotMatch(nowText, /Web|無期限|備註/, 'the row skips the current project and empty facts');
  const nextText = await row('next').locator('summary').innerText();
  assert.match(nextText, /Child[\s\S]*有備註/);
  assert.doesNotMatch(nextText, /0 小時/);
  assert.equal(await row('next').locator('.is-late').count(), 1, 'an overdue date stands out');
  const size = (selector) => page.locator(selector).evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
  assert.ok(await size('#pjNoteList [data-note-id="api"] [data-note-body] h2') < await size('#pjNoteList [data-note-id="api"] [data-note-title]'), 'a heading in the preview stays below the note title');
  const borders = await page.locator('#projectWorkspace > :is(.workspace-section, #pjNotesBox)').evaluateAll((items) => items.map((item) => getComputedStyle(item).borderTopColor));
  assert.equal(new Set(borders).size, 1, 'sections share one border colour');
  await page.waitForTimeout(400);
  if (process.env.NOTES_SHOTS) await page.screenshot({ path: `${process.env.NOTES_SHOTS}/workspace.png`, fullPage: true });

  await row('now').locator('summary').click();
  await row('now').getByText('Compared models').waitFor({ timeout: 3000 });
  await page.waitForTimeout(300);
  if (process.env.NOTES_SHOTS) await page.screenshot({ path: `${process.env.NOTES_SHOTS}/workspace-open.png`, fullPage: true });
  await row('next').locator('summary').click();
  assert.equal(await row('next').locator('.workspace-todo-log').count(), 0, 'no empty work log');
  await row('next').locator('textarea').fill('Unsaved draft');
  await row('now').locator('textarea').fill('Saved note');
  await row('now').locator('[data-workspace-todo-save]').click();
  await page.waitForFunction(() => /有備註/.test(document.querySelector('[data-workspace-todo-detail="now"] summary')?.textContent));
  assert.equal(storage.tasks.find((item) => item.id === 'now').notes, 'Saved note');
  assert.equal(await row('now').locator('textarea').isVisible(), true, 'saving keeps the row open');
  assert.equal(await row('next').locator('textarea').inputValue(), 'Unsaved draft', 'saving one note keeps the draft of another');

  await page.locator('[data-workspace-section="process"] [data-workspace-toggle]').click();
  await page.locator('[data-workspace-todo-check="now"]').click();
  await page.waitForFunction(() => /1 個未完成/.test(document.querySelector('[data-workspace-section="todo"] .cap')?.textContent));
  assert.equal(await page.locator('.workspace-process').isVisible(), true, 'finishing a Todo leaves open sections open');
  await page.locator('[data-workspace-todo-check="next"]').click();
  await page.waitForFunction(() => /0 個未完成/.test(document.querySelector('[data-workspace-section="todo"] .cap')?.textContent));
  assert.equal(await todo.locator('[data-workspace-todo-group]').evaluateAll((groups) => groups.map((item) => item.dataset.workspaceTodoGroup).join()), 'done', 'empty groups are not drawn');
  await page.locator('[data-close-workspace]').click();
  await page.locator('[data-workspace-p="web"]').click();
  assert.equal(await page.locator('.workspace-todo-board').isVisible(), false, 'nothing left to do, so the section starts folded');
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: a long project list folds, searches and steps aside for the open project', async () => {
  const storage = seed();
  const project = (id, name, parentId = null) => ({ id, name, parentId, color: '#427bba', notes: [], createdAt: ago(9000) });
  storage.projects = Array.from({ length: 14 }, (_, i) => [
    project(`p${i}`, `Client ${String(i).padStart(2, '0')}`), project(`p${i}a`, `Api ${i}`, `p${i}`), project(`p${i}b`, `Site ${i}`, `p${i}`),
  ]).flat();
  storage.tasks = [{ ...storage.tasks[0], id: 'open', projectId: 'p0a', status: 'todo', parentId: null }];
  const { context, page, errors } = await open(`${OPTIONS}#projects`, storage, { width: 1280, height: 900 });
  const shot = async (name) => { if (process.env.NOTES_SHOTS) await page.screenshot({ path: `${process.env.NOTES_SHOTS}/${name}.png` }); };
  const rows = () => page.locator('#projList [data-workspace-p]').evaluateAll((items) => items.map((item) => item.dataset.workspaceP));
  const fold = (id) => page.locator(`[data-fold-p="${id}"]`);
  assert.equal((await rows()).length, 42);
  assert.ok((await page.locator('[data-workspace-p="p1"]').boundingBox()).height <= 46, 'a project takes one short line');
  await shot('projects-all');

  await fold('p0').click();
  assert.equal((await rows()).length, 40);
  assert.equal(await page.locator('#projectWorkspace').isVisible(), false, 'folding does not open the project');
  assert.equal(await fold('p0').getAttribute('aria-expanded'), 'false');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.foldP), 'p0', 'focus stays on the fold button');
  assert.match(await page.locator('[data-workspace-p="p0"] .sub').textContent(), /1 個待辦/, 'a folded project counts the Todos it hides');
  await page.locator('#projToggleAll').click();
  assert.equal((await rows()).length, 14);
  await shot('projects-folded');
  await page.reload();
  await page.waitForFunction(() => document.getElementById('initialLoading')?.hidden);
  assert.equal((await rows()).length, 14, 'folding survives a reload');
  assert.equal((await page.locator('#projToggleAll').textContent()).trim(), '全部展開');

  await page.locator('#projSearch').click();
  await page.keyboard.type('site 13');
  assert.deepEqual(await rows(), ['p13', 'p13b'], 'search finds folded projects and shows their parent');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'projSearch');
  await page.locator('#projSearch').fill('zzz');
  assert.equal((await page.locator('#projList .empty').textContent()).trim(), '沒有符合的專案');
  await page.locator('#projSearch').fill('');
  await page.locator('#projToggleAll').click();
  assert.equal((await rows()).length, 42);

  await page.locator('[data-workspace-p="p12"]').scrollIntoViewIfNeeded();
  const before = await page.evaluate(() => window.scrollY);
  assert.ok(before > 0);
  await page.locator('[data-workspace-p="p12"] .main').click();
  assert.equal(await page.locator('#projList').isVisible(), false, 'the open project replaces the list');
  assert.equal(await page.locator('#projForm').isVisible(), false);
  assert.equal(await page.locator('#pjNotesBox').isVisible(), true);
  await page.waitForTimeout(600);
  await shot('project-view');
  await page.locator('[data-close-workspace]').click();
  assert.equal(await page.locator('#projList').isVisible(), true);
  await page.waitForTimeout(100);
  assert.ok(Math.abs(await page.evaluate(() => window.scrollY) - before) < 2, 'returning keeps the place in the list');

  await fold('p12').click();
  await page.locator('#pjName').fill('Fresh');
  await page.selectOption('#pjParent', 'p12');
  await page.locator('#projForm [type="submit"]').click();
  await page.locator('#projList').getByText('Fresh').waitFor();
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: the entry list filters by tag, including entries without tags', async () => {
  const storage = seed();
  storage.tags = [{ id: 'dev', name: 'Dev', color: '#2f8f5b' }];
  storedEntries(storage)[0].tagIds = ['dev'];
  storedEntries(storage).push({ id: 'e2', clientEntryId: 'e2', projectId: 'web', taskId: null, description: 'Untagged entry', notes: '', tagIds: [], startedAt: ago(30), endedAt: ago(20), createdAt: ago(30), deletedAt: null });
  const { context, page, errors } = await open(`${OPTIONS}#entries`, storage, { width: 1280, height: 860 });
  const rows = () => page.locator('#entryList .entry-row').evaluateAll((items) => items.map((item) => item.dataset.entryId));
  assert.deepEqual(await rows(), ['e1', 'e2']);
  await page.selectOption('#enTag', 'dev');
  assert.deepEqual(await rows(), ['e1']);
  await page.selectOption('#enTag', '__none');
  assert.deepEqual(await rows(), ['e2']);
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: settings show how much local storage is used', async () => {
  const { context, page, errors } = await open(`${OPTIONS}#settings`, seed(), { width: 1280, height: 860 });
  await page.waitForFunction(() => document.getElementById('stStorageUsage').textContent);
  assert.equal(await page.locator('#stStorageUsage').textContent(), '2.5 MB');
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: a long note inside a folded Todo work log gets its expand control when opened', async () => {
  const storage = seed();
  storedEntries(storage)[0].taskId = 'parent';
  storedEntries(storage)[0].notes = Array.from({ length: 60 }, (_, i) => `- line ${i}`).join('\n');
  const { context, page, errors } = await open(`${OPTIONS}#todos`, storage, { width: 1280, height: 860 });
  const log = page.locator('details.todo-worklog').first();
  assert.equal(await log.locator('[data-markdown-toggle]').count(), 0, 'not measured while folded');
  await log.locator('summary').click();
  await log.locator('[data-markdown-toggle]').first().waitFor();
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: schedules can be created, paused, edited and deleted', async () => {
  const storage = seed();
  const { context, page, errors } = await open(`${OPTIONS}#todos`, storage, { width: 1280, height: 860 });
  page.on('dialog', (dialog) => dialog.accept());
  const heading = page.locator('[data-collapse="todo-schedules"]');
  if (!(await page.locator('#scTitle').isVisible())) await heading.click();
  await page.locator('#scTitle').fill('週會');
  await page.locator('#scDow [data-dow="1"]').click(); // 取消週一
  await page.locator('#schForm button[type="submit"]').click();
  await page.locator('#schList', { hasText: '週會' }).waitFor();
  assert.deepEqual(storage.schedules[0].weekdays.sort(), [2, 3, 4, 5]);
  await page.locator(`[data-sc-toggle="${storage.schedules[0].id}"]`).click();
  for (let i = 0; i < 40 && storage.schedules[0].enabled; i += 1) await page.waitForTimeout(50);
  assert.equal(storage.schedules[0].enabled, false);
  await page.locator(`[data-sc-edit="${storage.schedules[0].id}"]`).click();
  assert.equal(await page.locator('#scTitle').inputValue(), '週會');
  await page.locator('#scTitle').fill('站會');
  await page.locator('#schForm button[type="submit"]').click();
  await page.locator('#schList', { hasText: '站會' }).waitFor();
  assert.equal(storage.schedules.length, 1);
  await page.locator(`[data-sc-del="${storage.schedules[0].id}"]`).click();
  for (let i = 0; i < 40 && storage.schedules.length; i += 1) await page.waitForTimeout(50);
  assert.equal(storage.schedules.length, 0);
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: tags, JSON backup and CSV export work from their split modules', async () => {
  const storage = seed();
  const { context, page, errors } = await open(`${OPTIONS}#settings`, storage, { width: 1280, height: 860 });
  // 標籤：新增、刪除
  if (!(await page.locator('#tgName').isVisible())) await page.locator('[data-collapse="set-tags"]').click();
  await page.locator('#tgName').fill('會議');
  await page.locator('#tagForm button[type="submit"]').click();
  await page.locator('#tagList', { hasText: '會議' }).waitFor();
  assert.deepEqual(storage.tags.map((tag) => tag.name), ['會議']);
  // 刪標籤會把它從每筆紀錄拿掉，跟其他刪除一樣先問；第一次取消、第二次確定
  const answers = [false, true];
  const asked = [];
  page.on('dialog', async (dialog) => {
    asked.push(dialog.message());
    await (answers.shift() ? dialog.accept() : dialog.dismiss());
  });
  await page.locator(`[data-del-t="${storage.tags[0].id}"]`).click();
  await page.waitForTimeout(100);
  assert.equal(storage.tags.length, 1);
  await page.locator(`[data-del-t="${storage.tags[0].id}"]`).click();
  await page.locator('#tagList .empty').waitFor();
  assert.equal(storage.tags.length, 0);
  assert.equal(asked.length, 2);
  assert.match(asked[0], /會議/);
  // 備份 JSON：內容是完整資料，並記下備份時間
  const [backup] = await Promise.all([page.waitForEvent('download'), page.locator('#backup').click()]);
  const data = JSON.parse(await (await import('node:fs/promises')).readFile(await backup.path(), 'utf8'));
  assert.equal(data.version, 1);
  assert.deepEqual(data.entries.map((entry) => entry.id), ['e1']);
  for (let i = 0; i < 40 && !storage.backupState?.lastBackupAt; i += 1) await page.waitForTimeout(50);
  assert.ok(storage.backupState?.lastBackupAt);
  await page.locator('#stLastBackup', { hasText: /\d/ }).waitFor();
  // CSV：紀錄分頁的匯出選單
  await page.locator('#tab-btn-entries').click();
  await page.locator('[data-export-scope="entries"] summary').click();
  const [csv] = await Promise.all([page.waitForEvent('download'), page.locator('[data-export-scope="entries"] [data-export="csv"]').click()]);
  const text = await (await import('node:fs/promises')).readFile(await csv.path(), 'utf8');
  assert.match(text, /^﻿date,start,end,seconds,hours,project,task,description,notes,tags/);
  assert.match(text, /"Web",""?,?"First entry"/);
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: a setting switch stores off, hides its value and restores the default', async () => {
  const storage = seed();
  const { context, page, errors } = await open(`${OPTIONS}#settings`, storage, { width: 1280, height: 860 });
  for (const { id, key, off, initial, restored } of [
    { id: 'stGoal', key: 'dailyGoalHours', off: 0, initial: '8', restored: 8 },
    { id: 'stDigest', key: 'dailyDigestTime', off: '', initial: '09:00', restored: '09:00' },
    { id: 'stLongTimer', key: 'longTimerHours', off: 0, initial: '4', restored: 4 },
  ]) {
    const toggle = page.locator(`#${id}On`);
    const input = page.locator(`#${id}`);
    assert.equal(await input.inputValue(), initial);
    await toggle.focus();
    await page.keyboard.press('Space');
    await waitForStored(() => storage.settings[key] === off);
    await input.waitFor({ state: 'hidden' });
    assert.equal(await toggle.isChecked(), false);
    await page.keyboard.press('Space');
    await waitForStored(() => storage.settings[key] === restored);
    await input.waitFor({ state: 'visible' });
    assert.equal(await input.inputValue(), String(restored));
    assert.equal(await page.evaluate(() => document.activeElement.id), `${id}On`, 'the switch keeps focus');
  }

  // 輸入 0 跟關掉開關一樣；清空不算關閉，離開時放回原值
  await page.locator('#stGoal').fill('');
  await page.locator('#stGoal').press('Tab');
  assert.equal(await page.locator('#stGoal').inputValue(), '8');
  await page.locator('#stGoal').fill('0');
  await page.locator('#stGoal').press('Enter');
  await waitForStored(() => storage.settings.dailyGoalHours === 0);
  await page.locator('#stGoal').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#stGoalOn').isChecked(), false);
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: saving one setting leaves the field being typed alone', async () => {
  const storage = seed();
  const { context, page, errors } = await open(`${OPTIONS}#settings`, storage, { width: 1280, height: 860 });
  await page.locator('#stIdle').fill('42');
  // 別處的變更觸發重畫時，焦點還在這一欄
  await page.evaluate(() => {
    const round = document.getElementById('stRound');
    round.value = '30';
    round.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await waitForStored(() => storage.settings.roundToMin === 30);
  await page.waitForTimeout(200);
  assert.equal(await page.locator('#stIdle').inputValue(), '42');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'stIdle');
  assert.equal(storage.settings.idleThresholdMin, 5, 'not saved until the edit is finished');
  await page.locator('#stIdle').press('Tab');
  await waitForStored(() => storage.settings.idleThresholdMin === 42);
  assert.equal(storage.settings.roundToMin, 30);
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: a digest time is not saved half typed', async () => {
  const storage = seed();
  const { context, page } = await open(`${OPTIONS}#settings`, storage, { width: 1280, height: 860 });
  await page.evaluate(() => {
    const input = document.getElementById('stDigest');
    input.focus();
    for (const value of ['01:00', '', '14:00']) {
      input.value = value;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  await page.waitForTimeout(100);
  assert.equal(storage.settings.dailyDigestTime, undefined, 'a passing time could send a summary at once');
  await page.locator('#stDigest').blur();
  await waitForStored(() => storage.settings.dailyDigestTime === '14:00');
  await context.close();
});

const day = (offset) => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return localInput(date.toISOString()).slice(0, 10);
};
// 今天 11:00 還不到最後一小時
const morning = new Date();
morning.setHours(8, 0, 0, 0);
const attentionSeed = () => {
  const storage = seed();
  const base = storage.tasks[1];
  storage.tasks = [
    { ...base, id: 'normal', title: 'Normal' },
    { ...base, id: 'late', title: 'Late', dueDate: day(-4) },
    { ...base, id: 'urgent', title: 'Urgent', priority: 'urgent' },
    { ...base, id: 'today', title: 'Today', dueDate: day(0), dueTime: '11:00' },
    { ...base, id: 'child', title: 'Child', parentId: 'normal' },
    { ...base, id: 'done', title: 'Done', status: 'done', priority: 'urgent', dueDate: day(-9), completedAt: ago(60) },
  ];
  return storage;
};

test('options: Todo rows that need attention stand out from normal ones', async () => {
  const storage = attentionSeed();
  storage.tasks.push({ ...storage.tasks[0], id: 'soon', title: 'Soon', dueDate: day(3), dueTime: '11:00' });
  const { context, page, errors } = await open(`${OPTIONS}#todos`, storage, { width: 1280, height: 860 }, { now: morning });
  await page.locator('#tdStatusFilter').selectOption('all');
  const look = (id) => page.locator(`#todoList [data-todo-id="${id}"]`).evaluate((row) => {
    const tag = row.querySelector('.badge');
    return {
      row: getComputedStyle(row, '::before').backgroundColor,
      bar: getComputedStyle(row.querySelector('.todo-attention')).backgroundColor,
      tag: tag && getComputedStyle(tag).backgroundColor,
      title: Math.round(row.querySelector('.todo-title').getBoundingClientRect().left),
      text: row.querySelector('.todo-meta').textContent,
      tags: [...row.querySelectorAll('.badge')].map((node) => node.textContent),
      duration: row.querySelector('.activity-duration')?.textContent ?? null,
    };
  });
  const [normal, late, urgent, today, child, soon, done] = await Promise.all(['normal', 'late', 'urgent', 'today', 'child', 'soon', 'done'].map(look));
  assert.notEqual(late.row, normal.row, 'an overdue row is tinted');
  assert.equal(today.row, normal.row, 'due today only gets a bar');
  assert.deepEqual([urgent.row, urgent.bar, urgent.tag], [normal.row, late.bar, late.tag], 'urgent but not overdue keeps the red bar and tag without the tint');
  assert.equal(new Set([normal.bar, late.bar, today.bar]).size, 3);
  assert.equal(normal.tag, null);
  assert.notEqual(late.tag, today.tag);
  assert.deepEqual([done.row, done.bar, done.tag], [normal.row, normal.bar, null], 'a finished Todo no longer asks for attention');
  assert.equal(late.title, normal.title, 'tinted rows keep their text aligned');
  assert.ok(child.title > normal.title, 'a subtask is indented');
  assert.match(soon.text, /^截止日期 \d{4}-\d{2}-\d{2} 11:00 還有 3 天 歷時/, 'outside the attention group the due date leads');
  assert.match(late.text, new RegExp(`^Web 截止日期 ${day(-4)} 歷時`), 'how late it is does not give the date');
  assert.deepEqual(today.tags, ['今天 11:00']);
  assert.match(today.text, /^Web 歷時/, 'the tag already says the whole due date');
  assert.doesNotMatch(normal.text, /開單/);
  assert.match(await page.locator('[data-todo-id="normal"] .todo-meta [title]').first().getAttribute('title'), /^開單時間 /);
  assert.equal(normal.duration, null, 'no placeholder when nothing was worked');
  assert.deepEqual(errors, []);
  await context.close();
});

/** 清單由上到下：標題列是字串，Todo 列是 [id, meta 的前幾項] */
const todoOutline = (page) => page.locator('#todoList').evaluate((list) => [...list.children].map((node) => (
  node.dataset.todoId
    ? [node.dataset.todoId, ...[...node.querySelectorAll('.todo-meta-item')].map((item) => item.textContent).filter((text) => !/歷時|Elapsed|経過/.test(text))]
    : node.textContent.replace(/\s+/g, ' ').trim()
)));

test('options: Todos that need attention come first, counted, and are not repeated below', async () => {
  const storage = attentionSeed();
  storage.projects.push({ id: 'api', name: 'API', color: '#c25b3c', parentId: 'web', notes: [] });
  const base = storage.tasks.find((task) => task.id === 'normal');
  storage.tasks.push(
    { ...base, id: 'nested', title: 'Nested', parentId: 'child', priority: 'high' },
    { ...base, id: 'calm-child', title: 'Calm child', parentId: 'urgent' },
    { ...base, id: 'api-late', title: 'API late', projectId: 'api', dueDate: day(-9) },
    { ...base, id: 'loose', title: 'Loose', projectId: null, dueDate: day(0) },
    { ...base, id: 'soon', title: 'Soon', dueDate: day(3), dueTime: '11:00' },
  );
  const { context, page, errors } = await open(`${OPTIONS}#todos`, storage, { width: 1280, height: 900 }, { now: morning });
  assert.deepEqual(await todoOutline(page), [
    '需要注意 6',
    ['api-late', 'Web / API', `截止日期 ${day(-9)}`],
    ['late', 'Web', `截止日期 ${day(-4)}`],
    ['today', 'Web'],
    ['loose', '未分類'],
    ['urgent', 'Web'],
    ['nested', 'Web', '父任務 Child'],
    'Web',
    ['soon', `截止日期 ${day(3)} 11:00`, '還有 3 天'],
    ['normal'],
    ['child'],
    ['calm-child', '父任務 Urgent'],
  ]);

  await page.locator('#tdSearch').fill('late');
  assert.equal((await todoOutline(page))[0], '需要注意 2', 'the count follows the filters');
  await page.locator('#tdSearch').fill('Normal');
  assert.deepEqual(await todoOutline(page), ['Web', ['normal']], 'no empty group');
  await page.locator('#tdSearch').fill('');
  await page.locator('#todoList [data-check="late"]').click();
  await page.locator('#todoList .task-project-heading', { hasText: '需要注意 5' }).waitFor();
  assert.deepEqual(errors, []);
  await context.close();

  for (const [language, heading, tag, parent] of [['en', 'Needs attention 6', 'Today 11:00', 'Parent Todo Child'], ['ja', '要注意 6', '今日 11:00', '親Todo Child']]) {
    const translated = structuredClone(storage);
    translated.settings.language = language;
    Object.assign(translated.tasks.find((task) => task.id === 'late'), { status: 'todo', completedAt: null });
    const view = await open(`${OPTIONS}#todos`, translated, { width: 1280, height: 900 }, { now: morning });
    const outline = await todoOutline(view.page);
    assert.equal(outline[0], heading);
    assert.equal(outline.find(([id]) => id === 'nested')[2], parent);
    assert.equal(await view.page.locator('[data-todo-id="today"] .badge').textContent(), tag);
    await view.context.close();
  }
});

test('options: a wrapped Todo meta line neither starts nor ends with a separator', async () => {
  const storage = attentionSeed();
  storage.projects[0].name = 'A project with quite a long name';
  Object.assign(storage.tasks.find((task) => task.id === 'normal'), { title: 'A parent title that is also rather long to read' });
  Object.assign(storage.tasks.find((task) => task.id === 'child'), { priority: 'urgent', status: 'doing', dueDate: day(8), reopenCount: 2 });
  const { context, page } = await open(`${OPTIONS}#todos`, storage, { width: 420, height: 860 });
  const meta = page.locator('[data-todo-id="child"] .todo-meta');
  await meta.scrollIntoViewIfNeeded();
  const box = await meta.boundingBox();
  const pad = 8; // 連框外一起拍，畫到外面的點也看得到；再寬會拍到列首的色條
  const shot = await page.screenshot({ clip: { x: box.x - pad, y: box.y, width: box.width + pad * 2, height: box.height } });
  // 每一行：文字的左右界線，和畫面上真正有墨色的左右界線
  const lines = await meta.evaluate(async (node, { png, padding }) => {
    const image = await createImageBitmap(await (await fetch(png)).blob());
    const canvas = new OffscreenCanvas(image.width, image.height);
    const draw = canvas.getContext('2d');
    draw.drawImage(image, 0, 0);
    const { data } = draw.getImageData(0, 0, image.width, image.height);
    const scale = image.width / (node.getBoundingClientRect().width + padding * 2);
    const origin = node.getBoundingClientRect();
    const range = document.createRange();
    const rects = [...node.querySelectorAll('.todo-meta-item')].flatMap((item) => { range.selectNodeContents(item); return [...range.getClientRects()]; });
    const byLine = Map.groupBy(rects, (rect) => Math.round(rect.top));
    return [...byLine.values()].map((line) => {
      const top = Math.round((Math.min(...line.map((r) => r.top)) - origin.top) * scale);
      const bottom = Math.min(image.height, Math.round((Math.max(...line.map((r) => r.bottom)) - origin.top) * scale));
      const inked = [];
      for (let x = 0; x < image.width; x += 1) {
        for (let y = top; y < bottom; y += 1) {
          const i = (y * image.width + x) * 4;
          if (Math.max(...[0, 1, 2].map((c) => Math.abs(data[i + c] - data[c]))) > 60) { inked.push(x / scale - padding + origin.left); break; }
        }
      }
      return { textLeft: Math.min(...line.map((r) => r.left)), textRight: Math.max(...line.map((r) => r.right)), inkLeft: inked[0], inkRight: inked.at(-1) };
    });
  }, { png: `data:image/png;base64,${shot.toString('base64')}`, padding: pad });
  assert.ok(lines.length >= 3, `the line wraps: ${JSON.stringify(lines)}`);
  for (const line of lines) {
    assert.ok(line.inkLeft >= line.textLeft - 1 && line.inkRight <= line.textRight + 1, JSON.stringify(line));
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await context.close();
});

test('options: the add-Todo form fits on one line on a desktop and keeps every field', async () => {
  for (const language of ['zh-TW', 'en', 'ja']) {
    const storage = seed();
    storage.settings.language = language;
    storage.projects[0].name = 'A project name much longer than its menu';
    const { context, page } = await open(`${OPTIONS}#todos`, storage, { width: 1280, height: 900 });
    await page.locator('#tdProject').selectOption('web');
    for (const width of [1280, 880]) {
      await page.setViewportSize({ width, height: 900 });
      const boxes = await Promise.all(['#tdTitle', '#tdProject', '#tdStatus', '#todoForm [type="submit"]', '#tdMore'].map((id) => page.locator(id).boundingBox()));
      const middles = boxes.map((box) => box.y + box.height / 2);
      assert.ok(Math.max(...middles) - Math.min(...middles) <= 2, `${language} ${width}: ${middles}`);
      assert.ok(boxes.every((box, i) => !i || box.x >= boxes[i - 1].x + boxes[i - 1].width), `${language} ${width}: no overlap`);
      assert.ok(boxes[0].width >= 200, `${language} ${width}: the title stays usable`);
    }
    await page.locator('#tdMore').click();
    for (const id of ['#tdParent', '#tdPriority', '#tdDue', '#tdDueTime', '#tdEstimate']) assert.equal(await page.locator(id).isVisible(), true, id);
    await context.close();
  }
});

test('options: the digest, idle and long-timer settings are visible without scrolling', async () => {
  for (const language of ['zh-TW', 'en', 'ja']) {
    const storage = seed();
    storage.settings.language = language;
    const { context, page } = await open(`${OPTIONS}#settings`, storage, { width: 1280, height: 900 });
    // 真的擴充功能會多一列快捷鍵
    await context.addInitScript(() => { window.chrome.commands = { getAll: async () => [{ name: 'toggle-timer', shortcut: '⌥⇧K' }, { name: '_execute_action', shortcut: '⌥⇧J' }, { name: 'open-side-panel', shortcut: '' }] }; });
    await page.reload();
    await page.locator('#stShortcutsRow').waitFor();
    for (const id of ['#stDigestOn', '#stIdle', '#stLongTimerOn']) {
      const box = await page.locator('.set-row', { has: page.locator(id) }).boundingBox();
      assert.ok(box.y >= 0 && box.y + box.height <= 900, `${language} ${id} ends at ${box.y + box.height}`);
      assert.ok(box.height >= 44, `${language} ${id} is ${box.height}px high`);
    }
    const group = (id) => page.locator('.set-list', { has: page.locator(id) }).evaluate((list) => list.previousElementSibling.dataset.i18n);
    assert.deepEqual(await Promise.all(['#stLongTimerOn', '#stDigestOn'].map(group)), ['settings.timing', 'settings.notificationsGroup']);
    await context.close();
  }
});

test('options: links in notes are underlined and readable in light and dark', async () => {
  for (const theme of ['light', 'dark']) {
    const storage = seed();
    storage.settings.theme = theme;
    storage.tasks[0].notes = '[Link](https://example.com)';
    const { context, page } = await open(`${OPTIONS}#todos`, storage, { width: 1280, height: 900 });
    const { ratio, line, color, browserDefault } = await page.locator('[data-todo-id="parent"] a').evaluate((link) => {
      const channels = (color) => color.match(/[\d.]+/g).slice(0, 3).map((value) => value / 255);
      const luminance = (color) => channels(color).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
      const [low, high] = [luminance(getComputedStyle(link).color), luminance(getComputedStyle(document.body).backgroundColor)].sort((a, b) => a - b);
      const plain = document.body.appendChild(document.createElement('a'));
      plain.href = link.href;
      return { ratio: (high + 0.05) / (low + 0.05), color: getComputedStyle(link).color, browserDefault: getComputedStyle(plain).color, line: getComputedStyle(link).textDecorationLine };
    });
    assert.ok(ratio >= 4.5, `${theme}: ${ratio}`);
    assert.notEqual(color, browserDefault, theme);
    assert.equal(line, 'underline');
    await context.close();
  }
});

test('options: the overdue tint covers the title only, however long the note is', async () => {
  for (const width of [1280, 420]) {
    const storage = attentionSeed();
    const late = storage.tasks.find((task) => task.id === 'late');
    storage.tasks.push(
      { ...late, id: 'late-short', title: 'Late short', notes: 'One line' },
      { ...late, id: 'late-long', title: 'Late long', notes: Array.from({ length: 60 }, (_, i) => `- line ${i}`).join('\n') },
    );
    const { context, page, errors } = await open(`${OPTIONS}#todos`, storage, { width, height: 860 });
    const red = (id) => page.locator(`#todoList [data-todo-id="${id}"]`).evaluate((row) => ({
      tint: getComputedStyle(row, '::before').height,
      bar: row.querySelector('.todo-attention').getBoundingClientRect().height,
      row: row.getBoundingClientRect().height,
    }));
    const plain = await red('late');
    const short = await red('late-short');
    await page.locator('[data-todo-id="late-long"] [data-markdown-toggle]').click();
    await page.waitForFunction(() => !document.querySelector('[data-todo-id="late-long"] [data-markdown-content]').getAnimations().length);
    const long = await red('late-long');
    assert.ok(Number.parseFloat(plain.tint) > 40 && long.row > plain.row + 500, JSON.stringify({ plain, long }));
    assert.deepEqual([short.tint, long.tint], [plain.tint, plain.tint], `${width}px`);
    assert.deepEqual([short.bar, long.bar], [plain.bar, plain.bar], `${width}px`);
    assert.deepEqual(errors, []);
    await context.close();
  }
});

test('options: the report says each due date once and keeps the date in the tooltip', async () => {
  const { context, page, errors } = await open(`${OPTIONS}#report`, attentionSeed(), { width: 1280, height: 860 }, { now: morning });
  const rows = page.locator('#reportDueAlerts [data-report-task-id]');
  assert.deepEqual(await rows.evaluateAll((nodes) => nodes.map((node) => node.textContent.replace(/\s+/g, ' ').trim())),
    ['LateWeb 逾期 4 天', 'TodayWeb 今天 11:00']);
  assert.equal(await rows.first().getAttribute('title'), day(-4).replaceAll('-', '/'));
  await rows.first().click();
  await page.locator('[data-todo-id="late"].report-focus').waitFor();
  assert.deepEqual(errors, []);
  await context.close();
});

// 一小時內截止：11:00 在 10:00 整剛好剩 60 分鐘
const tenOClock = new Date(2026, 11, 16, 10);
const hourAhead = dueTodo('Hour ahead', '2026-12-16', { dueTime: '11:00' });
const minuteMore = dueTodo('Minute more', '2026-12-16', { dueTime: '11:01' });
const passed = dueTodo('Passed', '2026-12-16', { dueTime: '09:30' });
const notSoon = [today, dueTodo('Next day', '2026-12-17', { dueTime: '10:30' }), dueTodo('Finished', '2026-12-16', { dueTime: '10:30', status: 'done', completedAt: tenOClock.toISOString() })];
const soonSeed = () => {
  const storage = seed();
  storage.tasks.push(late, ...notSoon, minuteMore, hourAhead, passed);
  return storage;
};
const tagsOf = (rows) => rows.evaluateAll((nodes) => nodes.map((row) => {
  const tag = row.querySelector('.badge');
  const bar = row.querySelector('.todo-attention');
  const paint = (node, pseudo) => node && getComputedStyle(node, pseudo).backgroundColor;
  return { title: (row.querySelector('.todo-title-text, strong')).textContent, tag: tag?.textContent ?? null, color: paint(tag), bar: paint(bar), tint: paint(row, '::before') };
}));

test('options: a Todo due within the hour comes before overdue ones with the same red tag and bar', async () => {
  const { context, page, errors } = await open(`${OPTIONS}#todos`, soonSeed(), { width: 1280, height: 900 }, { now: tenOClock });
  const rows = await tagsOf(page.locator('#todoList [data-todo-id]'));
  assert.deepEqual(rows.slice(0, 5).map(({ title, tag }) => [title, tag]), [
    ['Passed', '今天 09:30'], ['Hour ahead', '今天 11:00'], ['Late', '逾期 6 天'], ['Minute more', '今天 11:01'], ['Today', '今天到期'],
  ]);
  const [first, second, overdue, amber, untimed] = rows;
  for (const row of [first, second]) {
    assert.deepEqual([row.color, row.bar], [overdue.color, overdue.bar], row.title);
    assert.equal(row.tint, amber.tint, 'only overdue rows are tinted');
  }
  assert.notEqual(overdue.tint, amber.tint);
  assert.notEqual(amber.color, overdue.color);
  assert.deepEqual([amber.color, amber.bar], [untimed.color, untimed.bar]);

  await page.locator('[data-tab="report"]').click();
  const alerts = await tagsOf(page.locator('#reportDueAlerts [data-report-task-id]'));
  assert.deepEqual(alerts.map(({ title, tag, color }) => [title, tag, color]), [
    ['Passed', '今天 09:30', overdue.color], ['Hour ahead', '今天 11:00', overdue.color], ['Late', '逾期 6 天', overdue.color],
  ]);
  assert.deepEqual(errors, []);
  await context.close();
});

test('popup: a Todo due within the hour turns red in the reminder and leads the list', async () => {
  for (const [tasks, reminder] of [
    [[late, minuteMore], ['逾期 1', '今天 11:01']],
    [[late, hourAhead], ['今天 11:00', '逾期 1']],
    [[late, today, minuteMore, hourAhead], ['今天 11:00', '逾期 1']],
    [[hourAhead, passed], ['今天 09:30']],
    [notSoon, ['今天到期 1']],
  ]) {
    const storage = seed();
    storage.tasks.push(...tasks);
    const { context, page } = await open(POPUP, storage, undefined, { now: tenOClock });
    const badges = await page.locator('#dueReminder .badge').evaluateAll((nodes) => nodes.map((node) => [node.textContent, getComputedStyle(node).fontWeight]));
    assert.deepEqual(badges.map(([text]) => text), reminder);
    const soon = tasks.includes(hourAhead);
    assert.equal(badges.filter(([, weight]) => weight === '700').length, Number(soon) + Number(tasks.includes(late)), `solid red tags: ${reminder}`);
    await context.close();
  }
  const { context, page, errors } = await open(POPUP, soonSeed(), undefined, { now: tenOClock });
  await page.locator('[data-tab="todo"]').click();
  const rows = await tagsOf(page.locator('#todoList .item'));
  assert.deepEqual(rows.slice(0, 5).map(({ title }) => title), ['Passed', 'Hour ahead', 'Late', 'Minute more', 'Today']);
  assert.deepEqual([rows[0].color, rows[1].color], [rows[2].color, rows[2].color]);
  assert.notEqual(rows[3].color, rows[2].color);
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: an open page turns a Todo red at the hour mark without disturbing the user', async () => {
  const storage = seed();
  storage.tasks.push(late, hourAhead, dueTodo('Noted', null, { priority: 'high', notes: Array.from({ length: 40 }, (_, i) => `- line ${i}`).join('\n') }));
  const { context, page, errors } = await open(`${OPTIONS}#todos`, storage, { width: 1280, height: 900 }, { install: new Date(2026, 11, 16, 9, 55) });
  const first = () => page.locator('#todoList .todo-title-text').first().textContent();
  const mark = () => page.evaluate(() => { window.__row = document.querySelector('#todoList [data-todo-id]'); });
  const kept = () => page.evaluate(() => window.__row.isConnected);
  assert.equal(await first(), 'Late');
  await mark();
  await page.clock.runFor(3 * 60_000);
  assert.equal(await kept(), true, 'nothing crossed: nothing is redrawn');

  await page.locator('#tdTitle').fill('half typed');
  await page.clock.runFor(4 * 60_000);
  assert.equal(await kept(), true, 'not while typing');
  await page.locator('#tdTitle').blur();
  await page.locator('[data-todo-id="Noted"] [data-markdown-toggle]').click();
  await page.evaluate(() => document.activeElement.blur());
  await page.clock.runFor(2 * 60_000);
  assert.equal(await kept(), true, 'not while a note is expanded');
  await page.locator('[data-todo-id="Noted"] [data-markdown-toggle]').click();
  await page.evaluate(() => document.activeElement.blur());
  await page.clock.runFor(60_000);
  assert.equal(await first(), 'Hour ahead');
  assert.equal(await page.locator('[data-todo-id="Hour ahead"] .badge.due-soon').textContent(), '今天 11:00');
  assert.equal(await page.locator('#tdTitle').inputValue(), 'half typed');
  await mark();
  await page.clock.runFor(3 * 60_000);
  assert.equal(await kept(), true, 'drawn once');
  assert.deepEqual(errors, []);
  await context.close();
});

test('options: an open report moves a Todo up at the hour mark and leaves an open menu alone', async () => {
  const storage = seed();
  storage.tasks.push(late, hourAhead);
  const { context, page, errors } = await open(`${OPTIONS}#report`, storage, { width: 1280, height: 900 }, { install: new Date(2026, 11, 16, 9, 58) });
  const titles = () => page.locator('#reportDueAlerts strong').allTextContents();
  const before = await titles();
  assert.deepEqual(before.slice(1), ['Late', 'Hour ahead']);
  await page.locator('[data-export-scope="report"] summary').click();
  await page.clock.runFor(4 * 60_000);
  assert.deepEqual(await titles(), before);
  await page.locator('[data-export-scope="report"] summary').click();
  await page.evaluate(() => document.activeElement.blur());
  await page.clock.runFor(60_000);
  assert.deepEqual((await titles()).slice(1), ['Hour ahead', 'Late']);
  assert.deepEqual(errors, []);
  await context.close();
});

test('popup and side panel: a Todo turns red at the hour mark while open, and typed text stays', async () => {
  for (const url of [POPUP, `${POPUP}?view=panel`]) {
    const storage = seed();
    storage.tasks.push(late, hourAhead);
    const { context, page, errors } = await open(url, storage, undefined, { install: new Date(2026, 11, 16, 9, 58) });
    const reminder = () => page.locator('#dueReminder .badge').allTextContents();
    await page.locator('[data-tab="todo"]').click();
    await page.locator('#newTodo').fill('half typed');
    await page.clock.runFor(4 * 60_000);
    assert.equal(await page.locator('#todoList .todo-title-text').first().textContent(), 'Late', 'not while typing');
    await page.locator('#newTodo').blur();
    await page.clock.runFor(60_000);
    assert.equal(await page.locator('#todoList .todo-title-text').first().textContent(), 'Hour ahead');
    assert.equal(await page.locator('#newTodo').inputValue(), 'half typed');
    assert.deepEqual(await reminder(), ['今天 11:00', '逾期 1']);
    await page.evaluate(() => { window.__row = document.querySelector('#todoList .item'); });
    await page.clock.runFor(3 * 60_000);
    assert.equal(await page.evaluate(() => window.__row.isConnected), true, 'drawn once');
    assert.deepEqual(errors, []);
    await context.close();
  }
});

test('options: the report toolbar stays on one row in every range and language', async () => {
  for (const language of ['zh-TW', 'en', 'ja']) {
    const storage = reportSeed();
    storage.settings.language = language;
    const { context, page } = await open(`${OPTIONS}#report`, storage, { width: 1058, height: 860 });
    await page.locator('#reportProject').selectOption('ops');   // 連「清除篩選」都在時最擠
    for (const range of ['today', 'week', 'month', 'all', 'custom']) {
      await page.locator(`#range [data-range="${range}"]`).click();
      const { rows, overflow, clipped, selects } = await page.locator('#p-report > .toolbar').evaluate((bar) => {
        const boxes = [...bar.querySelectorAll('button, input, select, summary')].filter((node) => node.checkVisibility()).map((node) => node.getBoundingClientRect());
        const outer = bar.getBoundingClientRect();
        return {
          rows: new Set(boxes.map((box) => Math.round((box.top + box.height / 2) / 8))).size,
          overflow: Math.max(...boxes.map((box) => box.right)) > outer.right + 1,
          clipped: [...bar.querySelectorAll('.seg')].some((node) => node.scrollWidth > node.clientWidth),
          selects: [...bar.querySelectorAll('select')].map((node) => node.getBoundingClientRect().width),
        };
      });
      assert.equal(rows, 1, `${language} ${range} is one row`);
      assert.equal(overflow, false, `${language} ${range} fits`);
      assert.equal(clipped, false, `${language} ${range} buttons are not cut off`);
      assert.ok(Math.min(...selects) >= 100, `${language} ${range} filters stay readable: ${selects}`);
    }
    assert.ok(await page.locator('[data-export-scope="report"] summary').getAttribute('aria-label'));
    assert.ok(await page.locator('#reportFilterClear').getAttribute('aria-label'));
    await context.close();
  }
});
