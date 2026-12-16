// 網頁版巡檢：載入真實 extension，網頁開在 localhost:3000（先 `npm run dev`，或設 WEB_URL），
// 打開每一頁收集錯誤、跑 axe，並實際走一次「刪除紀錄 → 復原」與「改計時開始時間」。
// 測試載入的是未封裝的 extension（ID lpjffffopipgkkodjjljkhnfdpppbgml），不是商店版，網頁要用這個 ID 建置：
//   cd web && NEXT_PUBLIC_EXTENSION_ID=lpjffffopipgkkodjjljkhnfdpppbgml npm run build && npm run start
// Run with: AXE_PATH=/path/to/axe.min.js node --test extension/test/web-audit.browser.mjs
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { storedEntries } from './storage-fake.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const extension = fileURLToPath(new URL('../', import.meta.url));
const WEB = process.env.WEB_URL || 'http://localhost:3000';
const axeSource = process.env.AXE_PATH ? await readFile(process.env.AXE_PATH, 'utf8') : null;

const now = new Date();
const at = (dayOffset, h, m = 0) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset, h, m).toISOString();

let context;
let profile;
let worker;

test.before(async () => {
  profile = await mkdtemp(path.join(tmpdir(), 'todotracker-web-audit-'));
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true, ignoreDefaultArgs: ['--disable-extensions'],
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const entry = (id, start, end, extra = {}) => ({ id, clientEntryId: id, projectId: 'p', taskId: null, description: id, notes: '', tagIds: [], startedAt: start, endedAt: end, createdAt: start, updatedAt: end, deletedAt: null, ...extra });
  await worker.evaluate((data) => chrome.storage.local.set(data), {
    settings: { language: 'zh-TW', weekStartsOn: 1, dailyGoalHours: 8, idleThresholdMin: 5, roundToMin: 0 },
    projects: [{ id: 'p', name: '網站', color: '#427bba', parentId: null, notes: [] }, { id: 'orphan', name: '孤兒專案', color: '#7a5bd6', parentId: 'gone', notes: [] }],
    tags: [{ id: 'dev', name: '開發', color: '#2f8f5b' }],
    tasks: [{ id: 't', title: '寫測試', projectId: 'p', status: 'todo', priority: 'urgent', dueDate: at(-1, 12).slice(0, 10), openedAt: at(-5, 9), createdAt: at(-5, 9), updatedAt: at(-1, 9), sortOrder: 1 }],
    entries: [entry('早上', at(0, 9), at(0, 10), { tagIds: ['dev'] }), entry('跨午夜', at(-1, 23, 30), at(0, 1, 30))],
    calendarPlans: [], schedules: [],
  });
});

test.after(async () => {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
});

async function open(route) {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 900 });
  const problems = [];
  page.on('console', (msg) => { if (msg.type() === 'error') problems.push(`console: ${msg.text()}`); });
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  await page.goto(WEB + route);
  await page.waitForFunction(() => document.body.innerText.includes('已連線擴充'), null, { timeout: 15000 });
  await page.waitForTimeout(500);
  return { page, problems };
}

async function axeSerious(page) {
  if (!axeSource) return [];
  await page.evaluate(axeSource);
  const result = await page.evaluate(() => window.axe.run(document, { resultTypes: ['violations'] }));
  return result.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => `${n.target.join(' ')} ${n.any?.[0]?.message || ''}`).join(' | ')}`);
}

for (const route of ['/', '/log', '/reports', '/projects', '/todos', '/schedules', '/settings']) {
  test(`web ${route} has no errors or serious accessibility problems`, async () => {
    const { page, problems } = await open(route);
    assert.deepEqual(await axeSerious(page), [], route);
    assert.deepEqual(problems, [], route);
    await page.close();
  });
}

test('web: a deleted entry comes back with Undo', async () => {
  const { page, problems } = await open('/reports');
  const row = page.locator('.item', { hasText: '早上' }).first();
  await row.getByRole('button', { name: '刪除' }).click();
  await page.locator('.app-toast').getByRole('button', { name: '復原' }).click();
  // 復原是另一個 RPC，要等它寫完；等不到就是真的沒復原
  let restored;
  for (let i = 0; i < 50; i += 1) {
    restored = storedEntries(await worker.evaluate(() => chrome.storage.local.get(null))).find((e) => e.id === '早上');
    if (restored.deletedAt === null) break;
    await page.waitForTimeout(100);
  }
  assert.equal(restored.deletedAt, null);
  assert.deepEqual(problems, []);
  await page.close();
});

test('web: the running timer start time can be corrected and a future time is refused', async () => {
  await worker.evaluate(() => chrome.storage.local.set({ timer: { entryId: 'run', clientEntryId: 'run', projectId: 'p', taskId: null, description: '計時中', notes: '', tagIds: [], startedAt: new Date(Date.now() - 10 * 60000).toISOString(), planId: null, idleSince: null } }));
  const { page, problems } = await open('/');
  const input = page.locator('.timer-panel input[type="datetime-local"]');
  await input.waitFor();
  const local = (date) => { const p = (n) => String(n).padStart(2, '0'); return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}`; };
  const earlier = new Date(Date.now() - 90 * 60000);
  await input.fill(local(earlier));
  for (let i = 0; i < 40; i += 1) {
    const { timer } = await worker.evaluate(() => chrome.storage.local.get('timer'));
    if (local(new Date(timer.startedAt)) === local(earlier)) break;
    await page.waitForTimeout(100);
  }
  const { timer } = await worker.evaluate(() => chrome.storage.local.get('timer'));
  assert.equal(local(new Date(timer.startedAt)), local(earlier));
  await input.fill(local(new Date(Date.now() + 2 * 3600e3)));
  await page.locator('.app-toast', { hasText: '開始時間必須早於現在' }).waitFor();
  const after = (await worker.evaluate(() => chrome.storage.local.get('timer'))).timer;
  assert.equal(after.startedAt, timer.startedAt);
  assert.deepEqual(problems, []);
  await page.close();
});

test('web: the dashboard number opens the matching Todos, and a focus Todo can be completed', async () => {
  const { page, problems } = await open('/');
  await page.getByRole('heading', { name: '今天有 1 項待辦' }).waitFor();
  await page.getByRole('link', { name: /逾期\s*1/ }).click();
  await page.waitForURL('**/todos?due=overdue');
  assert.equal(await page.getByLabel('依到期日篩選').inputValue(), 'overdue');
  await page.locator('.item', { hasText: '寫測試' }).waitFor();
  await page.goBack();
  await page.getByRole('button', { name: '標記完成：寫測試' }).click();
  await page.getByRole('heading', { name: '今天沒有待辦' }).waitFor();
  const { tasks } = await worker.evaluate(() => chrome.storage.local.get('tasks'));
  assert.equal(tasks[0].status, 'done');
  assert.equal(tasks[0].priority, 'urgent', 'completing from the web keeps the priority');
  assert.deepEqual(problems, []);
  await page.close();
});

test('web: the orphan project is listed', async () => {
  const { page } = await open('/projects');
  // 下拉選單的 <option> 永遠不算可見，要在專案列表的連結裡找
  await page.getByRole('link', { name: '孤兒專案' }).waitFor({ state: 'visible' });
  await page.close();
});
