// 巡檢：載入真實 extension，放進涵蓋邊界情況的資料，打開每個畫面（淺色／深色），
// 收集 console error、未處理的例外，並用 axe-core 做無障礙檢查。
// Run with: AXE_PATH=/path/to/axe-core/axe.min.js node --test extension/test/audit.browser.mjs
// 沒給 AXE_PATH 時只檢查錯誤。Requires Playwright's Chromium (or PLAYWRIGHT_MODULE).
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const extension = fileURLToPath(new URL('../', import.meta.url));
const axeSource = process.env.AXE_PATH ? await readFile(process.env.AXE_PATH, 'utf8') : null;

const now = new Date();
const at = (dayOffset, h, m = 0) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset, h, m).toISOString();
const ymd = (dayOffset) => at(dayOffset, 12).slice(0, 10);

function seed() {
  const projects = [
    { id: 'client', name: '客戶 A', color: '#427bba', parentId: null, notes: [{ id: 'n1', text: '# API\n- [內網](http://10.0.0.1:7155/docs)\n- [外網](https://example.com)', createdAt: at(-2, 9), pinned: true }] },
    { id: 'site', name: '官網改版', color: '#c9503c', parentId: 'client', notes: [] },
    { id: 'front', name: '前端', color: '#2f8f5b', parentId: 'site', notes: [] },
    { id: 'orphan', name: '孤兒專案', color: '#7a5bd6', parentId: 'deleted', notes: [] },
    { id: 'old', name: '封存專案', color: '#9a9898', parentId: null, archivedAt: at(-30, 9), notes: [] },
  ];
  const tags = [{ id: 'meet', name: '會議', color: '#7a5bd6' }, { id: 'dev', name: '開發', color: '#2f8f5b' }];
  const task = (id, title, extra = {}) => ({ id, title, projectId: 'front', parentId: null, status: 'todo', priority: 'normal', notes: '', openedAt: at(-10, 9), createdAt: at(-10, 9), updatedAt: at(-1, 9), sortOrder: 1, ...extra });
  const tasks = [
    task('late', '逾期的工作', { dueDate: ymd(-2), priority: 'urgent' }),
    task('today', '今天到期', { dueDate: ymd(0), dueTime: '17:00', estimateMinutes: 120 }),
    task('soon', '一小時內截止', { dueDate: ymd(0), dueTime: '00:00' }),
    task('sub', '子任務', { parentId: 'today' }),
    task('done', '已完成', { status: 'done', completedAt: at(-1, 18) }),
    task('lost', '指到不存在專案', { projectId: 'deleted' }),
    task('closed', '已結案專案的工作', { projectId: 'orphan', status: 'done', completedAt: at(-1, 18) }),
  ];
  const entry = (id, start, end, extra = {}) => ({ id, clientEntryId: id, projectId: 'front', taskId: null, description: id, notes: '', tagIds: [], startedAt: start, endedAt: end, createdAt: start, updatedAt: end, deletedAt: null, ...extra });
  const entries = [
    entry('overnight', at(-1, 23, 30), at(0, 1, 30), { tagIds: ['dev'], notes: '- 跨午夜' }),
    entry('meeting', at(0, 9), at(0, 10), { tagIds: ['meet', 'gone-tag'], taskId: 'today' }),
    entry('unclassified', at(0, 10), at(0, 10, 45), { projectId: null }),
    entry('orphan-work', at(-3, 14), at(-3, 16), { projectId: 'orphan' }),
    entry('deleted', at(-1, 9), at(-1, 10), { deletedAt: at(-1, 11) }),
  ];
  const calendarPlans = [{ id: 'plan', title: '規劃', allDay: false, startedAt: at(0, 14), endedAt: at(0, 15), projectId: 'front', taskId: null, notes: '', createdAt: at(-1, 9), updatedAt: at(-1, 9) }];
  return {
    settings: { language: 'zh-TW', weekStartsOn: 1, notesEditor: 'toolbar', dailyGoalHours: 8, idleThresholdMin: 5, roundToMin: 0 },
    projects, tags, tasks, entries, calendarPlans, schedules: [],
    timer: { entryId: 'run', clientEntryId: 'run', projectId: 'front', taskId: 'today', description: '計時中', notes: '', tagIds: [], startedAt: at(0, 11), planId: null, idleSince: null },
    backupState: { lastBackupAt: at(-1, 9) },
  };
}

let context;
let profile;
let worker;
let id;
const report = [];

test.before(async () => {
  profile = await mkdtemp(path.join(tmpdir(), 'todotracker-audit-'));
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true, ignoreDefaultArgs: ['--disable-extensions'],
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  id = new URL(worker.url()).host;
  await worker.evaluate((data) => chrome.storage.local.set(data), seed());
});

test.after(async () => {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
  if (report.length) console.log(report.join('\n'));
});

async function visit(file, { width = 1280, height = 900, colorScheme = 'light', tab = null } = {}) {
  const page = await context.newPage();
  await page.emulateMedia({ colorScheme });
  await page.setViewportSize({ width, height });
  const problems = [];
  page.on('console', (msg) => { if (msg.type() === 'error') problems.push(`console: ${msg.text()}`); });
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('requestfailed', (request) => problems.push(`requestfailed: ${request.url()}`));
  await page.goto(`chrome-extension://${id}/src/${file}${tab ? `#${tab}` : ''}`);
  await page.locator('#initialLoading').waitFor({ state: 'hidden' });
  if (tab) await page.locator(`#p-${tab}`).waitFor({ state: 'visible' });
  await page.waitForTimeout(300);
  let violations = [];
  if (axeSource) {
    // 擴充頁的 CSP 不允許插入 script；evaluate 走 DevTools 協定，不受 CSP 限制
    await page.evaluate(axeSource);
    const result = await page.evaluate(() => window.axe.run(document, { resultTypes: ['violations'] }));
    violations = result.violations.map((v) => ({ id: v.id, impact: v.impact, count: v.nodes.length, sample: `${v.nodes[0]?.target.join(' ')} — ${v.nodes[0]?.any?.[0]?.message || v.nodes[0]?.all?.[0]?.message || ''}` }));
  }
  const label = `${file}${tab ? `#${tab}` : ''} (${colorScheme}, ${width}px)`;
  for (const v of violations) report.push(`axe ${v.impact} ${v.id} ×${v.count} @ ${label}: ${v.sample}`);
  return { page, problems, violations, label };
}

const views = [
  ['popup/popup.html', { width: 380, height: 600 }],
  ['popup/popup.html?view=panel', { width: 520, height: 800 }],
  ...['report', 'timer', 'calendar', 'projects', 'todos', 'entries', 'settings'].map((tab) => ['options/options.html', { tab }]),
];

for (const colorScheme of ['light', 'dark']) {
  for (const [file, options] of views) {
    test(`${file}${options.tab ? `#${options.tab}` : ''} (${colorScheme}) has no errors or serious accessibility problems`, async () => {
      const { page, problems, violations, label } = await visit(file, { ...options, colorScheme });
      // axe 不檢查隱藏的元素，所以確認到期提醒真的在畫面上
      if (file.startsWith('popup/')) assert.equal(await page.locator('#dueReminder .badge').count(), 2, label);
      assert.deepEqual(problems, [], label);
      const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      assert.deepEqual(serious, [], label);
      await page.close();
    });
  }
}

for (const colorScheme of ['light', 'dark']) {
  test(`an open project, its note card and a Todo row (${colorScheme}) have no serious accessibility problems`, async () => {
    const { page, problems } = await visit('options/options.html', { tab: 'projects', colorScheme });
    const check = async (label) => {
      if (!axeSource) return;
      await page.waitForTimeout(400);
      const { violations } = await page.evaluate(() => window.axe.run(document, { resultTypes: ['violations'] }));
      const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      assert.deepEqual(serious.map((v) => `${v.id}: ${v.nodes[0]?.target.join(' ')} ${v.nodes[0]?.any?.[0]?.message || ''}`), [], label);
    };
    await page.locator('[data-workspace-p="client"] .project-info .main').click();
    await page.locator('#pjNotesBox').waitFor();
    await page.locator('[data-workspace-todo-detail] > summary').first().click();
    await check('workspace');
    await page.locator('#pjNoteList [data-note-edit]').first().click();
    await check('note editor');
    await page.locator('#pjNoteDialog [data-note-cancel]').click();
    assert.deepEqual(problems, []);
    await page.close();
  });
}

test('the orphan project and its hours are visible', async () => {
  const { page, problems } = await visit('options/options.html', { tab: 'projects' });
  await page.locator('#projList').getByText('孤兒專案').waitFor();
  assert.match(await page.locator('#projList').textContent(), /2 小時|2h/, 'its two hours are counted');
  assert.deepEqual(problems, []);
  await page.close();
});

test('the entry dialog opens without errors', async () => {
  const { page, problems } = await visit('options/options.html', { tab: 'entries' });
  await page.locator('[data-edit-e="meeting"]').click();
  await page.locator('#entrySave').waitFor({ state: 'visible' });
  if (axeSource) {
    if (!(await page.evaluate(() => Boolean(window.axe)))) await page.evaluate(axeSource);
    const result = await page.evaluate(() => window.axe.run(document.querySelector('dialog[open]') || document, { resultTypes: ['violations'] }));
    const serious = result.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id);
    assert.deepEqual(serious, []);
  }
  assert.deepEqual(problems, []);
  await page.close();
});

// axe 不檢查隱藏的元素，收起來的面板要打開再檢查
async function axeSerious(page) {
  if (!axeSource) return [];
  if (!(await page.evaluate(() => Boolean(window.axe)))) await page.evaluate(axeSource);
  const result = await page.evaluate(() => window.axe.run(document, { resultTypes: ['violations'] }));
  return result.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

for (const colorScheme of ['light', 'dark']) {
  test(`the folded report sections have no serious accessibility problems when opened (${colorScheme})`, async () => {
    const { page, problems } = await visit('options/options.html', { tab: 'report', colorScheme });
    // 展開狀態會記住，light 打開過的 dark 就不用再點
    for (const id of ['rep-tags', 'rep-tracker', 'rep-insights']) {
      const heading = page.locator(`[data-collapse="${id}"]`);
      if (await heading.getAttribute('aria-expanded') === 'false') await heading.click();
    }
    await page.locator('#tagShare').waitFor();
    await page.locator('#todoTrackerSection').waitFor();
    await page.locator('.report-projects-done > summary').click();
    await page.locator('.report-projects-done .report-project-row').first().waitFor();
    await page.waitForTimeout(400);
    assert.deepEqual(await axeSerious(page), []);
    assert.deepEqual(problems, []);
    await page.close();
  });
}

test('popup panels that start collapsed have no serious accessibility problems', async () => {
  const { page, problems } = await visit('popup/popup.html', { width: 380, height: 600 });
  await page.locator('#toggleDetails').click();
  assert.deepEqual(await axeSerious(page), [], 'timer details');
  await page.locator('#tab-btn-todo').click();
  await page.locator('#todoMore').click();
  assert.deepEqual(await axeSerious(page), [], 'Todo create panel');
  assert.deepEqual(problems, []);
  await page.close();
});

test('the full Todo form has no serious accessibility problems', async () => {
  const { page, problems } = await visit('options/options.html', { tab: 'todos' });
  await page.locator('#tdMore').click();
  assert.deepEqual(await axeSerious(page), []);
  assert.deepEqual(problems, []);
  await page.close();
});
