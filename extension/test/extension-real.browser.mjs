// Run with: node --test extension/test/extension-real.browser.mjs
// Loads the real unpacked extension. Requires Playwright's Chromium (or PLAYWRIGHT_MODULE pointing to an installed copy).
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const extension = fileURLToPath(new URL('../', import.meta.url));

let context;
let profile;
let worker;
let id;

test.before(async () => {
  profile = await mkdtemp(path.join(tmpdir(), 'todotracker-real-'));
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true, ignoreDefaultArgs: ['--disable-extensions'],
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  id = new URL(worker.url()).host;
});

test.after(async () => {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
});

async function openPage(file) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/src/${file}`);
  await page.locator('#initialLoading').waitFor({ state: 'hidden' });
  return page;
}

test('simultaneous writes from two pages all survive', async () => {
  const [options, popup] = [await openPage('options/options.html'), await openPage('popup/popup.html')];
  const write = (page, prefix) => page.evaluate(async (name) => {
    const db = await import('/src/lib/db.js');
    await Promise.all(Array.from({ length: 15 }, (_, i) => db.upsertTask({ id: `${name}${i}`, title: `${name} ${i}` })));
  }, prefix);
  await Promise.all([write(options, 'options'), write(popup, 'popup')]);
  const { tasks } = await worker.evaluate(() => chrome.storage.local.get('tasks'));
  assert.equal(tasks.length, 30);
  await options.close();
  await popup.close();
});

test('side panel page follows real storage changes and fills its width', async () => {
  const panel = await context.newPage();
  await panel.setViewportSize({ width: 520, height: 800 });
  await panel.goto(`chrome-extension://${id}/src/popup/popup.html?view=panel`);
  await panel.locator('#initialLoading').waitFor({ state: 'hidden' });
  assert.equal(await panel.locator('body').evaluate((body) => Math.round(body.getBoundingClientRect().width)), 520);
  await worker.evaluate(() => chrome.storage.local.set({ timer: {
    entryId: 'real', clientEntryId: 'real', projectId: null, taskId: null, description: 'Started by the worker',
    notes: '', tagIds: [], startedAt: new Date(Date.now() - 60000).toISOString(), planId: null, idleSince: null,
  } }));
  await panel.waitForFunction(() => document.getElementById('toggle').dataset.state === 'running');
  assert.match(await panel.locator('#ctx').textContent(), /Started by the worker/);
  await worker.evaluate(() => chrome.storage.local.remove('timer'));
  await panel.waitForFunction(() => document.getElementById('toggle').dataset.state === 'idle');
  await panel.close();
});

test('the manifest registers the side panel and its shortcut', async () => {
  const { panel, commands } = await worker.evaluate(async () => ({
    panel: await chrome.sidePanel.getOptions({}),
    commands: await chrome.commands.getAll(),
  }));
  assert.match(panel.path, /popup\.html\?view=panel$/);
  assert.equal(panel.enabled, true);
  // Chrome 依平台顯示快捷鍵：Windows/Linux 是 Alt+Shift+L，macOS 是 ⌥⇧L
  assert.match(commands.find((command) => command.name === 'open-side-panel').shortcut, /^(Alt\+Shift\+L|⌥⇧L)$/);
});

const readTimer = async () => (await worker.evaluate(() => chrome.storage.local.get('timer'))).timer;
const setTimer = (extra = {}) => worker.evaluate((patch) => chrome.storage.local.set({ timer: {
  entryId: 'live', clientEntryId: 'live', projectId: null, taskId: null, description: '', notes: '', tagIds: [],
  startedAt: new Date(Date.now() - 3600e3).toISOString(), planId: null, idleSince: null, ...patch,
} }), extra);

test('notes typed right before the popup closes are kept', async () => {
  await setTimer();
  const popup = await openPage('popup/popup.html');
  await popup.locator('#liveText').fill('last words');
  await popup.close();
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal((await readTimer()).notes, 'last words');
});

test('a stale popup does not overwrite notes written elsewhere', async () => {
  await setTimer({ notes: 'old' });
  const popup = await openPage('popup/popup.html');
  await popup.locator('#liveText').focus();
  await worker.evaluate(async () => {
    const { timer } = await chrome.storage.local.get('timer');
    await chrome.storage.local.set({ timer: { ...timer, notes: 'newer, from the management page' } });
  });
  await popup.waitForFunction(() => document.getElementById('liveText').value.startsWith('newer'));
  await popup.locator('#toggle').click();
  await popup.locator('#logBox').waitFor({ state: 'visible' });
  assert.equal(await popup.locator('#logText').inputValue(), 'newer, from the management page');
  await popup.close();
});

test('Enter that confirms an input method candidate does not add the Todo', async () => {
  const popup = await openPage('popup/popup.html');
  await popup.locator('[data-tab="todo"]').click();
  await popup.locator('#newTodo').fill('寫文件');
  const count = async () => (await worker.evaluate(() => chrome.storage.local.get('tasks'))).tasks.filter((task) => task.title === '寫文件').length;
  await popup.locator('#newTodo').dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true });
  await popup.waitForTimeout(300);
  assert.equal(await count(), 0);
  await popup.locator('#newTodo').press('Enter');
  await popup.waitForFunction(() => document.getElementById('newTodo').value === '');
  assert.equal(await count(), 1);
  await popup.close();
});

test('saving an edit leaves untouched times and a status changed elsewhere alone', async () => {
  await worker.evaluate(() => chrome.storage.local.remove('timer'));
  const options = await openPage('options/options.html');
  const startedAt = new Date(Date.now() - 50e3).toISOString(), endedAt = new Date(Date.now() - 20e3).toISOString();
  await options.evaluate(async (times) => {
    const db = await import('/src/lib/db.js');
    await db.upsertEntry({ id: 'short', description: 'Short call', ...times });
    await db.upsertTask({ id: 'edited', title: 'Edited while finished' });
  }, { startedAt, endedAt });
  await options.reload();
  await options.locator('#initialLoading').waitFor({ state: 'hidden' });

  await options.locator('[data-tab="entries"]').click();
  await options.locator('[data-edit-e="short"]').first().click();
  await options.locator('#enDesc').fill('Short call, edited');
  await options.locator('#entryForm button[value="save"]').click();
  await options.waitForFunction(async () => (await (await import('/src/lib/db.js')).listEntries()).some((entry) => entry.description === 'Short call, edited'));
  const entry = await options.evaluate(async () => (await (await import('/src/lib/db.js')).listEntries()).find((item) => item.id === 'short'));
  assert.deepEqual([entry.startedAt, entry.endedAt], [startedAt, endedAt]);

  await options.locator('[data-tab="todos"]').click();
  await options.locator('[data-edit-t="edited"]').click();
  await options.locator('#tdTitle').fill('Renamed');
  await worker.evaluate(async () => {
    const { tasks } = await chrome.storage.local.get('tasks');
    await chrome.storage.local.set({ tasks: tasks.map((task) => (task.id === 'edited' ? { ...task, status: 'done', completedAt: new Date().toISOString() } : task)) });
  });
  await options.waitForTimeout(500);
  await options.locator('#todoForm button[type="submit"]').click();
  await options.waitForFunction(async () => (await (await import('/src/lib/db.js')).listTasks()).some((task) => task.title === 'Renamed'));
  const task = await options.evaluate(async () => (await (await import('/src/lib/db.js')).listTasks()).find((item) => item.id === 'edited'));
  assert.equal(task.status, 'done');
  await options.close();
});

for (const language of ['zh-TW', 'en', 'ja']) {
  test(`popup header fits its width with the side panel button (${language})`, async () => {
    await worker.evaluate((value) => chrome.storage.local.set({ settings: { language: value } }), language);
    const popup = await openPage('popup/popup.html');
    await popup.setViewportSize({ width: 380, height: 600 });
    await popup.locator('#openSidePanel').waitFor({ state: 'visible' });
    const { overflow, tops } = await popup.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      tops: new Set([...document.querySelectorAll('header button')].map((button) => Math.round(button.getBoundingClientRect().top))).size,
    }));
    assert.deepEqual({ overflow, tops }, { overflow: 0, tops: 1 });
    await popup.close();
  });
}

test('choosing a Todo brings its project, and dropping idle time updates the clock at once', async () => {
  await worker.evaluate(() => chrome.storage.local.set({
    settings: { language: 'en' },
    projects: [{ id: 'site', name: 'Site', color: '#427bba', parentId: null, notes: [] }],
    tasks: [{ id: 'fix', title: 'Fix it', projectId: 'site', status: 'todo', priority: 'normal' }],
  }));
  const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60e3).toISOString();
  await setTimer({ startedAt: minutesAgo(80), idlePeriods: [{ since: minutesAgo(35), until: minutesAgo(10) }] });
  const popup = await openPage('popup/popup.html');
  await popup.locator('[data-tab="track"]').click();
  await popup.locator('#idleDrop').click();
  await popup.locator('#idleBar').waitFor({ state: 'hidden' });
  assert.match(await popup.locator('#clock').textContent(), /^00:55:/);
  await popup.locator('#toggleDetails').click();
  await popup.locator('#task').selectOption('fix');
  await popup.waitForFunction(() => document.getElementById('project').value === 'site');
  const timer = await readTimer();
  assert.deepEqual([timer.taskId, timer.projectId], ['fix', 'site']);
  await popup.close();

  await setTimer();
  const options = await openPage('options/options.html');
  await options.locator('[data-tab="timer"]').click();
  await options.locator('#mgTimerTask').selectOption('fix');
  await options.waitForFunction(() => document.getElementById('mgTimerProject').value === 'site');
  assert.equal((await readTimer()).projectId, 'site');

  // 專案封存後不在下拉裡；拿掉 Todo 不能連專案一起拿掉
  await worker.evaluate(async () => {
    const { projects } = await chrome.storage.local.get('projects');
    await chrome.storage.local.set({ projects: projects.map((project) => ({ ...project, archivedAt: new Date().toISOString(), archived: true })) });
  });
  await options.reload();
  await options.locator('#initialLoading').waitFor({ state: 'hidden' });
  await options.locator('[data-tab="timer"]').click();
  await options.locator('#mgTimerTask').selectOption('');
  await options.waitForFunction(async () => (await chrome.storage.local.get('timer')).timer.taskId === null);
  assert.equal((await readTimer()).projectId, 'site');
  await options.close();
});
