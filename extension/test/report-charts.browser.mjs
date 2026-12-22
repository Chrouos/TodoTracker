// Run with: node --test extension/test/report-charts.browser.mjs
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
const OPTIONS = '/extension/src/options/options.html';
const MIME = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2' };
const pad = (value) => String(value).padStart(2, '0');
const dayKey = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const daysAgo = (days, hour = 9) => {
  const date = new Date();
  date.setDate(date.getDate() - days);
  date.setHours(hour, 0, 0, 0);
  return date;
};
const entry = (id, projectId, days, hours) => ({
  id, clientEntryId: id, projectId, taskId: null, description: id, notes: '', tagIds: [],
  startedAt: daysAgo(days).toISOString(),
  endedAt: new Date(daysAgo(days).getTime() + hours * 3600000).toISOString(),
  createdAt: daysAgo(days).toISOString(),
  deletedAt: null,
});
const seed = () => ({
  settings: { language: 'zh-TW', weekStartsOn: 1, notesEditor: 'toolbar', dailyGoalHours: 8, idleThresholdMin: 5, roundToMin: 0 },
  projects: [
    { id: 'a', name: 'Alpha', color: '#427bba', notes: [] },
    { id: 'b', name: 'Beta', color: '#c9503c', notes: [] },
  ],
  tags: [],
  tasks: [{ id: 't', title: 'Task', projectId: 'a', status: 'todo', priority: 'normal', openedAt: daysAgo(20).toISOString(), createdAt: daysAgo(20).toISOString(), sortOrder: 1 }],
  schedules: [],
  calendarPlans: [],
  entries: [
    entry('older-a', 'a', 3, 3),
    entry('older-b', 'b', 3, 2),
    entry('older-none', null, 3, 1),
    entry('long-ago', 'a', 45, 4),
  ],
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

async function open(storage, width = 1200, colorScheme = 'light', options = {}) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme, ...options });
  await context.exposeBinding('__get', (_, key) => {
    if (key == null) return structuredClone(storage);
    const keys = Array.isArray(key) ? key : [key];
    return structuredClone(Object.fromEntries(keys.map((name) => [name, storage[name]])));
  });
  await context.exposeBinding('__set', (_, patch) => { Object.assign(storage, patch); });
  await context.exposeBinding('__remove', (_, key) => { for (const k of [].concat(key)) delete storage[k]; });
  await context.addInitScript(() => {
    const event = { addListener() {}, removeListener() {} };
    window.chrome = {
      storage: { local: { get: (key) => window.__get(key), set: (patch) => window.__set(patch), remove: (key) => window.__remove(key) }, onChanged: event },
      i18n: { getUILanguage: () => 'zh-TW' },
      runtime: { getManifest: () => ({ version: '0.0.0' }), openOptionsPage() {}, sendMessage: async () => ({}), onMessage: event, getURL: (path) => path },
      alarms: { create() {}, clear: async () => {}, onAlarm: event },
      tabs: { create() {}, query: async () => [] },
      action: { setBadgeText() {} },
    };
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(base + OPTIONS);
  await page.waitForFunction(() => document.getElementById('initialLoading')?.hidden);
  return { context, page, errors };
}

const pickRange = async (page, name) => {
  await page.locator(`#range [data-range="${name}"]`).click();
  await page.locator(`#range [data-range="${name}"].active`).waitFor();
};

const pickDays = async (page, from, to) => {
  await page.locator('#range [data-range="custom"]').click();
  await page.locator('#reportRangeFrom').fill(dayKey(daysAgo(from)));
  await page.locator('#reportRangeTo').fill(dayKey(daysAgo(to)));
  await page.locator('#reportApplyRange').click();
};
const headings = (page) => page.locator('#byProject h2').allTextContents();

test('headings name a period only where the chart covers other days than the selected range', async () => {
  const storage = seed();
  storedEntries(storage).push({ ...entry('now', 'a', 0, 0), startedAt: new Date(Date.now() - 1000).toISOString(), endedAt: new Date().toISOString() });
  const { context, page, errors } = await open(storage);
  await pickRange(page, 'today');
  assert.deepEqual(await headings(page), ['每日工時 · 最近 6 天', '專案時間分配 · 今天']);
  await pickRange(page, 'all');
  assert.deepEqual(await headings(page), ['每日工時 · 最近 30 天', '專案時間分配 · 全部']);
  await pickRange(page, 'week');
  assert.equal((await headings(page))[0], '每日工時');
  await pickDays(page, 5, 1);
  assert.deepEqual(await headings(page), ['每日工時', '專案時間分配']);

  // 往前翻一天後「最近 6 天」就不對了，改寫實際日期
  await page.locator('#range [data-range="back"]').click();
  await pickRange(page, 'today');
  for (let i = 0; i < 3; i += 1) await page.locator('#rangePrev').click();
  const slash = (days) => dayKey(daysAgo(days)).replaceAll('-', '/');
  assert.deepEqual(await headings(page), [`每日工時 · ${slash(8)} ～ ${slash(3)}`, `專案時間分配 · ${slash(3)}`]);
  assert.deepEqual(errors, []);
  await context.close();
});

test('the default view shows the chart and the project share with the other three sections closed', async () => {
  const storage = seed();
  storage.tags = [{ id: 'dev', name: 'Dev', color: '#3c8a5c' }];
  const { context, page, errors } = await open(storage);
  await pickRange(page, 'all');
  assert.equal(await page.locator('.project-trend-svg').isVisible(), true);
  assert.equal(await page.locator('#projectShare').isVisible(), true);
  const sections = page.locator('#p-report [data-collapse]');
  assert.deepEqual(await sections.locator('span:last-child').allTextContents(), ['標籤時間分配', 'Todo Tracker', '工作區狀態']);
  for (const id of ['rep-tags', 'rep-tracker', 'rep-insights']) {
    assert.equal(await page.locator(`[data-collapse="${id}"]`).getAttribute('aria-expanded'), 'false', id);
    assert.equal(await page.locator(`[data-collapse-body="${id}"]`).isVisible(), false, id);
  }

  // 打開過的區塊下次還是開著
  await page.locator('[data-collapse="rep-tags"]').press('Enter');
  await page.locator('#tagShare').waitFor();
  await page.waitForFunction(async () => !(await chrome.storage.local.get('uiCollapsed')).uiCollapsed.includes('rep-tags'));
  await page.reload();
  await page.waitForFunction(() => document.getElementById('initialLoading')?.hidden);
  await pickRange(page, 'all');
  assert.equal(await page.locator('#tagShare').isVisible(), true);
  assert.equal(await page.locator('#todoTracker').isVisible(), false);
  assert.deepEqual(errors, []);
  await context.close();
});

test('the tag section is left out when there is nothing to show', async () => {
  const { context, page, errors } = await open(seed());
  await pickRange(page, 'all');
  assert.equal(await page.locator('[data-collapse="rep-tags"]').isVisible(), false);
  assert.equal(await page.locator('[data-collapse="rep-tracker"]').isVisible(), true);
  assert.deepEqual(errors, []);
  await context.close();
});

/** 圖上每個顏色，和分配清單、圖例裡看得見的顏色方塊 */
const colourKeys = (page) => page.evaluate(() => {
  const colours = (selector, property) => [...document.querySelectorAll(selector)]
    .filter((node) => node.getClientRects().length).map((node) => getComputedStyle(node)[property]);
  return {
    chart: [...new Set(colours('.project-trend-svg .trend-segment', 'fill'))],
    share: colours('#projectShare .swatch', 'backgroundColor'),
    legend: colours('#trendLegend .swatch', 'backgroundColor'),
  };
});

test('every colour on the chart has exactly one key, whatever the range', async () => {
  const storage = seed();
  // 超過圖表上限，才會有「其他」；各區間的前幾名不同
  for (let i = 0; i < 9; i += 1) {
    storage.projects.push({ id: `p${i}`, name: `P${i}`, color: `#${(0x203050 + i * 0x141a0b).toString(16)}`, notes: [] });
    storedEntries(storage).push(entry(`p${i}-recent`, `p${i}`, 4, 0.2 + i / 10), entry(`p${i}-old`, `p${i}`, 50, 9 - i));
  }
  const { context, page, errors } = await open(storage);
  const expectKeys = async (label, { legend }) => {
    const { chart, share, legend: shown } = await colourKeys(page);
    assert.ok(chart.length > 1, `${label}: the chart needs colours to check`);
    const keys = [...share, ...shown];
    chart.forEach((colour) => assert.equal(keys.filter((key) => key === colour).length, 1, `${label}: ${colour} in ${JSON.stringify({ share, shown })}`));
    assert.equal(shown.length > 0, legend, `${label}: the legend only fills in what the list leaves out`);
  };
  await pickRange(page, 'today');
  await expectKeys('today', { legend: true });
  await pickRange(page, 'all');
  await expectKeys('all', { legend: true });
  await pickDays(page, 5, 1);
  await page.waitForFunction(() => !document.querySelector('#trendLegend').childElementCount);
  await expectKeys('custom', { legend: false });
  assert.deepEqual(errors, []);
  await context.close();
});

const layoutOf = (page) => page.evaluate(() => ['trendHeading', 'projectTrend', 'projectShare', 'reportInsights']
  .map((id) => JSON.stringify(document.getElementById(id).getBoundingClientRect())).concat(document.documentElement.scrollHeight));
const tooltipInViewport = (page) => page.locator('#projectTrendTooltip').evaluate((tooltip) => {
  const rect = tooltip.getBoundingClientRect();
  return rect.left >= 0 && rect.top >= 0 && rect.right <= document.documentElement.clientWidth && rect.bottom <= innerHeight;
});

for (const width of [1200, 420]) test(`hovering or focusing a day shows its total beside the bar without moving the page (${width}px)`, async () => {
  const { context, page, errors } = await open(seed(), width);
  await pickRange(page, 'all');
  const tooltip = page.locator('#projectTrendTooltip');
  const bar = page.locator(`.trend-segment[data-trend-date="${dayKey(daysAgo(3))}"]`).first();
  await bar.scrollIntoViewIfNeeded();
  const before = await layoutOf(page);
  assert.equal(await tooltip.isVisible(), false);

  await bar.hover();
  assert.match(await tooltip.textContent(), /當日總計 6h/);
  assert.match(await tooltip.locator('strong').last().textContent(), /Alpha 3h \(50%\)/, 'the project under the pointer stands out');
  assert.equal(await tooltipInViewport(page), true);
  assert.deepEqual(await layoutOf(page), before, 'nothing moves');
  const gap = await tooltip.evaluate((node, day) => {
    const tops = [...document.querySelectorAll(`.trend-segment[data-trend-date="${day}"]`)].map((segment) => segment.getBoundingClientRect().top);
    return Math.min(...tops) - node.getBoundingClientRect().bottom;
  }, dayKey(daysAgo(3)));
  assert.ok(gap >= 0 && gap < 24, `the tooltip sits just above the bar: ${gap}`);
  await page.mouse.move(2, 2);
  assert.equal(await tooltip.isVisible(), false);

  // 第一天和最後一天最靠近視窗邊緣
  for (const day of [29, 3, 0]) {
    await page.locator(`.trend-hover-zone[data-trend-date="${dayKey(daysAgo(day))}"]`).focus();
    assert.match(await tooltip.textContent(), day === 3 ? /當日總計 6h/ : /當日總計 0m/);
    assert.equal(await tooltipInViewport(page), true, `day ${day}`);
  }
  await page.keyboard.press('Shift+Tab');
  assert.match(await tooltip.textContent(), new RegExp(dayKey(daysAgo(1)).replaceAll('-', '/')), 'the keyboard moves between days');
  await page.locator('#reportProject').focus();
  assert.equal(await tooltip.isVisible(), false);
  assert.deepEqual(errors, []);
  await context.close();
});

test('tapping a bar keeps the day detail open until something else is tapped', async () => {
  const { context, page, errors } = await open(seed(), 420, 'light', { hasTouch: true });
  await pickRange(page, 'all');
  const tooltip = page.locator('#projectTrendTooltip');
  await page.locator(`.trend-segment[data-trend-date="${dayKey(daysAgo(3))}"]`).first().tap();
  assert.match(await tooltip.textContent(), /當日總計 6h/);
  assert.equal(await tooltip.isVisible(), true);
  await page.locator('#trendHeading').tap();
  assert.equal(await tooltip.isVisible(), false);
  assert.deepEqual(errors, []);
  await context.close();
});

for (const width of [1200, 420]) test(`Todo Tracker fits the page the first time it is opened (${width}px)`, async () => {
  const storage = seed();
  storedEntries(storage).push({ ...entry('tracked', 'a', 1, 1), taskId: 't' });
  const { context, page, errors } = await open(storage, 800);
  await pickRange(page, 'all');   // 週一的「本週」還沒有紀錄，圖會是空的
  // 收合時改變寬度，展開後要照新的寬度排
  await page.setViewportSize({ width, height: 900 });
  await page.waitForFunction(() => Math.abs(document.querySelector('.project-trend-svg').getBoundingClientRect().width - document.getElementById('byProject').clientWidth) < 2);
  await page.locator('[data-collapse="rep-tracker"]').click();
  await page.locator('.todo-tracker-work').waitFor();
  const shown = await page.locator('.todo-tracker').evaluate((tracker) => ({
    days: [...tracker.querySelectorAll('.todo-tracker-axis > div > span')].map((day) => day.textContent),
    cell: tracker.querySelector('.todo-tracker-work').getBoundingClientRect().width,
    fits: tracker.getBoundingClientRect().width <= document.getElementById('byProject').clientWidth,
  }));
  assert.equal(shown.days.length, width === 1200 ? 9 : 5, JSON.stringify(shown));
  assert.equal(shown.days.at(-1), dayKey(new Date()).slice(5).replace('-', '/'), 'the latest day stays in view');
  assert.ok(shown.cell > 30 && shown.fits, JSON.stringify(shown));

  await page.locator('.todo-tracker-work').click();
  assert.match(await page.locator('#todoTrackerDetail').textContent(), /Task[\s\S]*1h/);
  assert.deepEqual(errors, []);
  await context.close();
});

test('Todo Tracker defaults to work in the visible dates and can show unfinished Todos', async () => {
  const storage = seed();
  storedEntries(storage).push({ ...entry('tracked', 'a', 14, 1), taskId: 't' });
  const { context, page } = await open(storage);
  await page.locator('[data-collapse="rep-tracker"]').click();
  const tracker = page.locator('#todoTracker');
  const filter = tracker.locator('select');
  assert.equal(await filter.inputValue(), 'worked');
  assert.equal(await tracker.locator('.todo-tracker-row').count(), 0);
  assert.equal(await tracker.locator('.todo-tracker-filter-empty').textContent(), '這段日期沒有工時');
  await filter.selectOption('active');
  assert.equal(await tracker.locator('.todo-tracker-row').count(), 1);
  await filter.selectOption('worked');
  await tracker.locator('[data-todo-tracker-shift="-7"]').click();
  assert.equal(await tracker.locator('.todo-tracker-row').count(), 1);
  assert.equal(await tracker.locator('.todo-tracker-work').count(), 1);
  await context.close();
});

test('similar gray projects use distinct colors on the chart and in the share list', async () => {
  const storage = seed();
  storage.projects[0].color = '#a8a8a8';
  storage.projects[1].color = '#a0a0a0';
  const { context, page } = await open(storage);
  await pickRange(page, 'all');
  const colour = (selector, property) => page.locator(selector).first().evaluate((node, name) => getComputedStyle(node)[name], property);
  const bar = (id) => colour(`.trend-segment[data-project-id="${id}"]`, 'fill');
  const swatch = (id) => colour(`#projectShare [data-trend-project="${id}"] .swatch`, 'backgroundColor');
  const first = await bar('a');
  const second = await bar('b');
  assert.equal(first, 'rgb(168, 168, 168)');
  assert.notEqual(second, first);
  assert.notEqual(second, 'rgb(160, 160, 160)');
  assert.equal(await swatch('a'), first);
  assert.equal(await swatch('b'), second);
  assert.equal(storage.projects[1].color, '#a0a0a0');
  await context.close();
});

test('a one-day range draws visible bars, a goal line and a complete colour key', async () => {
  const { context, page, errors } = await open(seed());
  await page.locator('#range [data-range="custom"]').click();
  const day = dayKey(daysAgo(3));
  await page.locator('#reportRangeFrom').fill(day);
  await page.locator('#reportRangeTo').fill(day);
  await page.locator('#reportApplyRange').click();
  await page.waitForFunction(() => document.getElementById('kTime').textContent.includes('6h'));

  const widths = await page.locator('.project-trend-svg .trend-segment').evaluateAll((bars) => bars.map((bar) => bar.getBoundingClientRect().width));
  assert.equal(widths.length, 3);
  assert.ok(widths.every((width) => width > 10), `bars should be visible: ${widths}`);
  assert.equal(await page.locator('.project-trend-svg .trend-goal-line').count(), 1);
  assert.match(await page.locator('.project-trend-svg').textContent(), /目標 8h/);

  assert.match(await page.locator('#projectShare').textContent(), /未分類/, 'every colour on the chart needs a name');
  assert.equal(await page.locator('#projectShare button').count(), 2, 'only real projects can be focused');
  assert.deepEqual(errors, []);
  await context.close();
});

test('all time: the share matches the KPI while the chart is labelled as the last 30 days', async () => {
  const { context, page, errors } = await open(seed());
  await pickRange(page, 'all');
  assert.match(await page.locator('#kTime').textContent(), /10h/);
  const share = await page.locator('.report-share').textContent();
  assert.match(share, /Alpha[\s\S]*7h[\s\S]*70%/);
  assert.match(share, /全部/);
  assert.match(await page.locator('#trendHeading').textContent(), /最近 30 天/);
  assert.equal(await page.locator('.report-share-row.is-static').count(), 1);

  await page.locator('.report-share-row[data-trend-project="a"]').click();
  await page.locator('#projectTrendDetail').waitFor();
  assert.equal(await page.locator('.report-share-row[data-trend-project="a"]').getAttribute('aria-pressed'), 'true');
  const detail = await page.locator('#projectTrendDetail').evaluate((box) => ({
    top: box.getBoundingClientRect().top,
    listBottom: document.getElementById('projectShare').getBoundingClientRect().bottom,
    nextTop: document.querySelector('[data-collapse="rep-tracker"]').getBoundingClientRect().top,
    text: box.textContent,
  }));
  assert.ok(detail.top >= detail.listBottom && detail.top - detail.listBottom < 40 && detail.top < detail.nextTop, `the detail opens right under the list: ${JSON.stringify(detail)}`);
  assert.match(detail.text, /最近 30 天[\s\S]*3h/, 'its hours cover the chart days, not all time, so it says which');
  assert.deepEqual(errors, []);
  await context.close();
});

test('workspace status leads with completion on one line above the full-width progress bar', async () => {
  const { context, page, errors } = await open(seed());
  await page.locator('[data-collapse="rep-insights"]').click();
  const box = await page.locator('.report-status').evaluate((status) => {
    const rect = (selector) => status.querySelector(selector).getBoundingClientRect();
    return {
      statusWidth: status.getBoundingClientRect().width,
      barWidth: rect('.report-status-bar').width,
      barTop: rect('.report-status-bar').top,
      rateBottom: rect('.report-status-rate').bottom,
      rateHeight: rect('.report-status-rate').height,
    };
  });
  assert.ok(box.rateHeight < 50, `the completion line should not wrap: ${JSON.stringify(box)}`);
  assert.match(await page.locator('.report-status-rate').textContent(), /^0% 已完成 · 0 \/ 1$/);
  assert.equal(await page.locator('.report-status-counts').textContent(), '待辦 1', 'zero counts are left out');
  assert.ok(box.barTop >= box.rateBottom, 'the bar should sit below the status text');
  assert.ok(box.barWidth > box.statusWidth * 0.8, 'the bar should span the panel');
  assert.deepEqual(errors, []);
  await context.close();
});

for (const colorScheme of ['light', 'dark']) test(`Todo progress shows done, in progress and not started as separate steps (${colorScheme})`, async () => {
  const storage = seed();
  const task = (id, status) => ({ id, title: id, projectId: 'a', status, priority: 'normal', openedAt: daysAgo(20).toISOString(), createdAt: daysAgo(20).toISOString(), sortOrder: 1 });
  storage.tasks = [task('d1', 'done'), task('p1', 'doing'), task('p2', 'doing'), task('t1', 'todo'), task('t2', 'todo'), task('t3', 'todo')];
  const { context, page, errors } = await open(storage, 1200, colorScheme);
  await page.locator('[data-collapse="rep-insights"]').click();
  const segments = await page.locator('.report-status-bar > span').evaluateAll((items) => items.map((item) => ({
    name: item.className,
    width: item.getBoundingClientRect().width,
    color: getComputedStyle(item).backgroundColor,
  })));
  const canvas = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  assert.deepEqual(segments.map((segment) => segment.name), ['report-status-bar-done', 'report-status-bar-doing', 'report-status-bar-todo']);
  assert.ok(segments[0].width < segments[1].width && segments[1].width < segments[2].width, JSON.stringify(segments));
  const [done, doing, todo] = segments.map((segment) => luminance(toRgb(segment.color)));
  const page_ = luminance(toRgb(canvas));
  const distance = (value) => Math.abs(value - page_);
  assert.ok(distance(done) > distance(doing) && distance(doing) > distance(todo), `steps should fade from done to not started: ${JSON.stringify(segments)}`);
  assert.ok(contrast(toRgb(segments[1].color), toRgb(segments[2].color)) >= 1.3, `in progress and not started should be distinct: ${JSON.stringify(segments)}`);
  assert.ok(contrast(toRgb(segments[2].color), toRgb(canvas)) >= 1.05, `not started should remain visible: ${segments[2].color} on ${canvas}`);
  assert.deepEqual(errors, []);
  await context.close();
});

test('work without a Todo or notes is not reported as a problem', async () => {
  const storage = seed();
  storage.tasks = [];
  seedEntries(storage, [entry('quick-look', 'a', 3, 1)]);
  const { context, page, errors } = await open(storage);
  await pickRange(page, 'all');
  await page.locator('[data-collapse="rep-insights"]').click();
  const insights = await page.locator('#reportInsights').textContent();
  assert.doesNotMatch(insights, /未綁定|未填寫/);
  assert.equal(insights.trim(), '目前沒有 Todo', 'nothing here needs attention, and one line says there are no Todos');
  assert.equal(await page.locator('.report-attention').count(), 0);
  assert.deepEqual(errors, []);
  await context.close();
});

test('project status lists unfinished projects first and folds completed ones into one line', async () => {
  const storage = seed();
  const task = (id, projectId, extra = {}) => ({ id, title: id, projectId, status: 'todo', priority: 'normal', openedAt: daysAgo(40).toISOString(), createdAt: daysAgo(40).toISOString(), sortOrder: 1, ...extra });
  const done = { status: 'done', completedAt: daysAgo(10).toISOString() };
  storage.projects.push({ id: 'c', name: 'Gamma', color: '#2f8f5b', notes: [] }, { id: 'd', name: 'Delta', color: '#7a5bd6', notes: [] });
  storage.tasks = [
    task('a1', 'a', done), task('a2', 'a'), task('a3', 'a'), task('a4', 'a'),
    task('b1', 'b', done), task('b2', 'b', { dueDate: dayKey(daysAgo(2)) }),
    task('c1', 'c', done), task('d1', 'd', done),
  ];
  const { context, page, errors } = await open(storage);
  await pickRange(page, 'all');
  await page.locator('[data-collapse="rep-insights"]').click();
  const visibleNames = () => page.locator('.report-project-row').evaluateAll((rows) => rows.filter((row) => row.checkVisibility()).map((row) => row.querySelector('.ellipsis').textContent));
  assert.deepEqual(await visibleNames(), ['Beta', 'Alpha'], 'the overdue project comes first and completed ones are folded');
  const rows = page.locator('.report-project-row');
  assert.equal(await rows.nth(0).locator('.badge.overdue').textContent(), '逾期');
  assert.equal(await rows.nth(1).locator('.badge').count(), 0);
  assert.match(await rows.nth(1).getAttribute('title'), /週期偏長/);

  const summary = page.locator('.report-projects-done > summary');
  assert.equal(await summary.textContent(), '另有 2 個專案已全部完成');
  await summary.press('Enter');
  await page.waitForFunction(() => [...document.querySelectorAll('.report-project-row')].every((row) => row.checkVisibility()));
  assert.deepEqual((await visibleNames()).slice(2).sort(), ['Delta', 'Gamma']);
  assert.doesNotMatch(await page.locator('#reportInsights').innerText(), /週期偏長/);
  assert.equal(await page.locator('.report-projects-done [title*="週期偏長"]').count(), 0, 'a completed project is not marked slow');
  assert.equal(await page.locator('.report-project-work').count(), 2, 'hours only show where there are some');

  // 未分類的紀錄仍可點過去
  await page.locator('.report-attention [data-report-entry-id="older-none"]').click();
  await page.locator('#entryList [data-entry-id="older-none"].report-focus').waitFor();
  assert.deepEqual(errors, []);
  await context.close();
});

test('when every Todo is done, project status is a single line', async () => {
  const storage = seed();
  Object.assign(storage.tasks[0], { status: 'done', completedAt: daysAgo(1).toISOString() });
  const { context, page, errors } = await open(storage);
  await page.locator('[data-collapse="rep-insights"]').click();
  assert.equal(await page.locator('.report-status-counts').count(), 0);
  assert.equal(await page.locator('.report-projects-done > summary').textContent(), '1 個專案已完成');
  assert.equal(await page.locator('.report-projects > .report-project-row').count(), 0);
  assert.deepEqual(errors, []);
  await context.close();
});

test('collapsed section headings align', async () => {
  const storage = seed();
  storage.tags = [{ id: 'dev', name: 'Dev', color: '#3c8a5c' }];
  const { context, page, errors } = await open(storage);
  await pickRange(page, 'all');
  const rows = await page.locator('#p-report h2.sec').evaluateAll((headings) => headings.map((heading) => {
    const mark = heading.querySelector('.mark');
    const style = getComputedStyle(mark);
    return {
      height: heading.getBoundingClientRect().height,
      markLeft: mark.getBoundingClientRect().left,
      titleLeft: mark.nextElementSibling.getBoundingClientRect().left,
      markColor: style.color,
      markWeight: style.fontWeight,
    };
  }));
  assert.equal(rows.length, 3);
  const same = (key) => assert.equal(new Set(rows.map((row) => row[key])).size, 1, `${key}: ${JSON.stringify(rows)}`);
  ['height', 'markLeft', 'titleLeft', 'markColor', 'markWeight'].forEach(same);
  assert.deepEqual(errors, []);
  await context.close();
});

test('report sections animate height in both directions and respect reduced motion', async () => {
  const { context, page } = await open(seed());
  for (const [id, bodyId] of [['rep-tracker', 'todoTrackerSection'], ['rep-insights', 'reportInsights']]) {
    const body = page.locator(`#${bodyId}`);
    const heading = page.locator(`[data-collapse="${id}"]`);
    const animated = () => page.waitForFunction((name) => {
      const element = document.getElementById(name);
      return element.getAnimations().length > 0 && element.offsetHeight < element.scrollHeight;
    }, bodyId);
    await heading.click();
    await animated();
    await page.waitForFunction((name) => !document.getElementById(name).getAnimations().length, bodyId);
    assert.equal(await body.isVisible(), true);
    await heading.click();
    await animated();
    await body.waitFor({ state: 'hidden' });
  }

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('[data-collapse="rep-tracker"]').click();
  await page.locator('#todoTrackerSection').waitFor();
  assert.equal(await page.locator('#todoTrackerSection').evaluate((body) => body.getAnimations().length), 0);
  await context.close();
});

const CHANNELS = /^(?:rgba?\(|color\(srgb )([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)/;
const toRgb = (color, isUnit = color.startsWith('color(')) => {
  const match = color.match(CHANNELS);
  assert.ok(match, `unparsed colour: ${color}`);
  return match.slice(1, 4).map((value) => Number(value) * (isUnit ? 255 : 1));
};
const luminance = (rgb) => {
  const [r, g, b] = rgb.map((value) => {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (left, right) => {
  const [dark, light] = [luminance(left), luminance(right)].sort((a, b) => a - b);
  return (light + 0.05) / (dark + 0.05);
};

for (const colorScheme of ['light', 'dark']) test(`KPI changes stay readable and only overdue work is red (${colorScheme})`, async () => {
  const storage = seed();
  storedEntries(storage).push(entry('previous-day', 'a', 4, 2), entry('two-days-before', 'a', 5, 8));
  const { context, page, errors } = await open(storage, 1200, colorScheme);
  const pickDay = async (days, total) => {
    await page.locator('#range [data-range="custom"]').click();
    const day = dayKey(daysAgo(days));
    await page.locator('#reportRangeFrom').fill(day);
    await page.locator('#reportRangeTo').fill(day);
    await page.locator('#reportApplyRange').click();
    await page.waitForFunction((expected) => document.getElementById('kTime').textContent.includes(expected), total);
  };
  const colours = (selector) => page.locator(selector).evaluate((element) => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--danger)';
    document.body.append(probe);
    const danger = getComputedStyle(probe).color;
    probe.remove();
    return { text: getComputedStyle(element).color, danger, canvas: getComputedStyle(document.body).backgroundColor };
  });
  const expectReadable = async (selector) => {
    const { text, danger, canvas } = await colours(selector);
    assert.notEqual(text, danger, 'a change is not a warning');
    const ratio = contrast(toRgb(text), toRgb(canvas));
    assert.ok(ratio >= 4.5, `${selector} contrast ${ratio.toFixed(2)} on ${canvas}`);
    return text;
  };

  await pickDay(3, '6h');
  assert.match(await page.locator('#kTimeDelta').textContent(), /▲ 200%/);
  const up = await expectReadable('#kTimeDelta .kpi-delta-up');

  await page.locator('#range [data-range="back"]').click({ timeout: 2000 }).catch(() => {});
  await pickDay(4, '2h');
  assert.match(await page.locator('#kTimeDelta').textContent(), /▼ 75%/);
  assert.notEqual(await expectReadable('#kTimeDelta .kpi-delta-down'), up, 'up and down should look different');
  const secondary = (id) => page.locator(`.kpi:has(#${id})`);
  assert.equal(await secondary('kDays').getAttribute('title'), '有紀錄的日子平均 2h · 與上一期持平', 'the average per recorded day, then an unchanged value without an arrow');
  assert.match(await secondary('kAvg').getAttribute('title'), /^▼ \d+% 較上一期$/);
  assert.equal(await secondary('kAvg').locator('.kpi-delta').count(), 0, 'only the total time shows its change on the page');
  assert.deepEqual(errors, []);
  await context.close();
});

test('chart text keeps its size in a narrow window and redraws when resized', async () => {
  const { context, page, errors } = await open(seed(), 640);
  // 「本週」在週一只有今天，種子資料不在裡面；用「全部」確保圖一定畫得出來
  await pickRange(page, 'all');
  const fontSize = () => page.locator('.project-trend-svg .axis-label').first().evaluate((label) => {
    const svg = label.ownerSVGElement;
    return parseFloat(getComputedStyle(label).fontSize) * svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
  });
  assert.equal(Math.round(await fontSize()), 11);
  const fits = () => page.locator('.project-trend-svg').evaluate((svg) => svg.getBoundingClientRect().width <= svg.parentElement.clientWidth + 1);
  assert.equal(await fits(), true);

  const narrow = await page.locator('.project-trend-svg').evaluate((svg) => svg.viewBox.baseVal.width);
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.waitForFunction((width) => document.querySelector('.project-trend-svg').viewBox.baseVal.width > width, narrow);
  assert.equal(Math.round(await fontSize()), 11);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.deepEqual(errors, []);
  await context.close();
});
