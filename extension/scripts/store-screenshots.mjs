// Renders Chrome Web Store screenshots (1280x800) from the real extension pages with demo data.
// Usage (from the repository root):
//   node extension/scripts/store-screenshots.mjs [locale] [outDir]
// locale defaults to zh-TW; outDir defaults to extension/store-assets/screenshots.
// Requires Playwright (or PLAYWRIGHT_MODULE pointing to an installed copy) and Google Chrome.
import { readFile, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const [LOCALE = 'zh-TW', OUT = fileURLToPath(new URL('../store-assets/screenshots', import.meta.url))] = process.argv.slice(2);
const POPUP = '/extension/src/popup/popup.html';
const OPTIONS = '/extension/src/options/options.html';
const MIME = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };

const NOW = new Date(2026, 11, 10, 16, 20);
const day = (offset, h, m = 0) => new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + offset, h, m).toISOString();
const ymd = (offset) => { const d = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + offset); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

const zh = LOCALE === 'zh-TW';
const T = (zhText, enText) => (zh ? zhText : enText);

function seed() {
  const projects = [
    { id: 'web', name: T('網站改版', 'Website redesign'), color: '#427bba', notes: [], createdAt: day(-40, 9) },
    { id: 'fe', parentId: 'web', name: T('前端', 'Frontend'), color: '#5b8fd0', notes: [], createdAt: day(-40, 9) },
    { id: 'research', name: T('研究整理', 'Research'), color: '#6f8a4e', notes: [], createdAt: day(-40, 9) },
    { id: 'ops', name: T('團隊營運', 'Team ops'), color: '#c2773c', notes: [], createdAt: day(-40, 9) },
  ];
  const tags = [
    { id: 'dev', name: T('開發', 'Dev'), color: '#3c8a5c' },
    { id: 'meet', name: T('會議', 'Meeting'), color: '#8a5cc2' },
    { id: 'doc', name: T('文件', 'Docs'), color: '#c25b3c' },
  ];
  const task = (id, title, projectId, extra = {}) => ({ id, title, projectId, status: 'todo', priority: 'normal', notes: '', openedAt: day(-12, 9), createdAt: day(-12, 9), ...extra });
  const tasks = [
    task('t1', T('整理產品需求', 'Consolidate product requirements'), 'web', { status: 'doing', priority: 'urgent', dueDate: ymd(-2), estimateMinutes: 240 }),
    task('t2', T('RWD 響應式問題修正', 'Fix responsive layout issues'), 'fe', { status: 'doing', priority: 'high', dueDate: ymd(0), dueTime: '18:00', estimateMinutes: 900 }),
    task('t3', T('準備 beta 測試', 'Prepare beta testing'), 'fe', { dueDate: ymd(1), estimateMinutes: 360 }),
    task('t4', T('首頁動畫效能調校', 'Tune homepage animation'), 'fe', { parentId: 't2', priority: 'low' }),
    task('t5', T('文獻閱讀與重點整理', 'Literature review notes'), 'research', { status: 'doing' }),
    task('t6', T('撰寫實驗設計', 'Draft experiment design'), 'research', { dueDate: ymd(4) }),
    task('t7', T('週會議程', 'Weekly meeting agenda'), 'ops', { status: 'done', doneAt: day(-1, 10) }),
    task('t8', T('新人導覽文件', 'Onboarding guide'), 'ops', { priority: 'high', dueDate: ymd(6) }),
    task('t9', T('設計系統元件盤點', 'Audit design system components'), 'web', { status: 'done', doneAt: day(-3, 17) }),
  ];
  const plan = [
    // [dayOffset, startH, startM, endH, endM, project, task, desc, tags]
    [-10, 9, 0, 11, 30, 'fe', 't2', T('切版調整', 'Layout fixes'), ['dev']],
    [-10, 13, 30, 15, 0, 'research', 't5', T('閱讀論文', 'Read papers'), ['doc']],
    [-9, 10, 0, 12, 0, 'web', 't1', T('需求訪談整理', 'Interview notes'), ['meet']],
    [-8, 9, 30, 12, 30, 'fe', 't2', T('修正 RWD', 'Responsive fixes'), ['dev']],
    [-7, 14, 0, 17, 0, 'research', 't6', T('實驗設計草稿', 'Experiment draft'), ['doc']],
    [-3, 9, 0, 10, 0, 'ops', 't7', T('週會', 'Weekly meeting'), ['meet']],
    [-3, 10, 15, 12, 30, 'fe', 't2', T('修正導覽列斷點', 'Fix nav breakpoints'), ['dev']],
    [-3, 13, 30, 16, 0, 'web', 't9', T('元件盤點', 'Component audit'), ['doc']],
    [-2, 9, 30, 11, 45, 'research', 't5', T('文獻閱讀', 'Literature review'), ['doc']],
    [-2, 13, 0, 14, 0, 'ops', null, T('一對一', '1:1'), ['meet']],
    [-2, 14, 15, 17, 30, 'fe', 't3', T('beta 測試清單', 'Beta checklist'), ['dev']],
    [-1, 9, 0, 9, 30, 'ops', 't7', T('準備週會議程', 'Meeting agenda'), ['meet']],
    [-1, 9, 45, 12, 15, 'web', 't1', T('整理產品需求', 'Requirements'), ['doc']],
    [-1, 13, 30, 15, 30, 'fe', 't2', T('表格捲動修正', 'Table scrolling fix'), ['dev']],
    [-1, 15, 45, 17, 45, 'research', 't6', T('實驗設計', 'Experiment design'), ['doc']],
    [0, 9, 0, 10, 40, 'fe', 't2', T('手機版選單', 'Mobile menu'), ['dev']],
    [0, 10, 50, 11, 20, 'ops', null, T('站立會議', 'Stand-up'), ['meet']],
    [0, 13, 0, 14, 30, 'research', 't5', T('整理重點', 'Summarise findings'), ['doc']],
  ];
  const entries = plan.map(([offset, sh, sm, eh, em, projectId, taskId, description, tagIds], i) => ({
    id: `e${i}`, clientEntryId: `e${i}`, projectId, taskId, description, tagIds,
    notes: i === plan.length - 3 ? T('- 修好漢堡選單\n- **待確認**：iOS Safari 捲動', '- Fixed burger menu\n- **Check**: iOS Safari scroll') : '',
    startedAt: day(offset, sh, sm), endedAt: day(offset, eh, em), createdAt: day(offset, eh, em), deletedAt: null,
  }));
  const calendarPlans = [
    { id: 'p4', title: T('週會', 'Weekly meeting'), projectId: 'ops', taskId: 't7', notes: '', allDay: false, startedAt: day(-3, 9, 0), endedAt: day(-3, 10, 0), createdAt: day(-4, 9), updatedAt: day(-4, 9) },
    { id: 'p5', title: T('導覽列斷點', 'Nav fixes'), projectId: 'fe', taskId: 't2', notes: '', allDay: false, startedAt: day(-3, 10, 0), endedAt: day(-3, 12, 0), createdAt: day(-4, 9), updatedAt: day(-4, 9) },
    { id: 'p6', title: T('元件盤點', 'Component audit'), projectId: 'web', taskId: 't9', notes: '', allDay: false, startedAt: day(-3, 13, 30), endedAt: day(-3, 15, 30), createdAt: day(-4, 9), updatedAt: day(-4, 9) },
    { id: 'p7', title: T('文獻閱讀', 'Literature'), projectId: 'research', taskId: 't5', notes: '', allDay: false, startedAt: day(-2, 9, 0), endedAt: day(-2, 11, 0), createdAt: day(-4, 9), updatedAt: day(-4, 9) },
    { id: 'p8', title: T('一對一', '1:1'), projectId: 'ops', taskId: null, notes: '', allDay: false, startedAt: day(-2, 13, 0), endedAt: day(-2, 14, 0), createdAt: day(-4, 9), updatedAt: day(-4, 9) },
    { id: 'p9', title: T('beta 清單', 'Beta checklist'), projectId: 'fe', taskId: 't3', notes: '', allDay: false, startedAt: day(-2, 14, 0), endedAt: day(-2, 16, 30), createdAt: day(-4, 9), updatedAt: day(-4, 9) },
    { id: 'p10', title: T('產品需求', 'Requirements'), projectId: 'web', taskId: 't1', notes: '', allDay: false, startedAt: day(-1, 9, 30), endedAt: day(-1, 11, 30), createdAt: day(-4, 9), updatedAt: day(-4, 9) },
    { id: 'p11', title: T('表格捲動', 'Table fix'), projectId: 'fe', taskId: 't2', notes: '', allDay: false, startedAt: day(-1, 13, 0), endedAt: day(-1, 15, 0), createdAt: day(-4, 9), updatedAt: day(-4, 9) },
    { id: 'p12', title: T('手機版選單', 'Mobile menu'), projectId: 'fe', taskId: 't2', notes: '', allDay: false, startedAt: day(0, 9, 0), endedAt: day(0, 10, 30), createdAt: day(-4, 9), updatedAt: day(-4, 9) },
    { id: 'p13', title: T('整理重點', 'Summary'), projectId: 'research', taskId: 't5', notes: '', allDay: false, startedAt: day(0, 13, 0), endedAt: day(0, 14, 30), createdAt: day(-4, 9), updatedAt: day(-4, 9) },
    { id: 'p1', title: T('beta 測試準備', 'Beta prep'), projectId: 'fe', taskId: 't3', notes: '', allDay: false, startedAt: day(1, 9, 30), endedAt: day(1, 12, 0), createdAt: day(-1, 9), updatedAt: day(-1, 9) },
    { id: 'p2', title: T('實驗設計審閱', 'Design review'), projectId: 'research', taskId: 't6', notes: '', allDay: false, startedAt: day(1, 14, 0), endedAt: day(1, 16, 0), createdAt: day(-1, 9), updatedAt: day(-1, 9) },
    { id: 'p3', title: T('新人導覽', 'Onboarding'), projectId: 'ops', taskId: 't8', notes: '', allDay: false, startedAt: day(0, 15, 0), endedAt: day(0, 17, 30), createdAt: day(-1, 9), updatedAt: day(-1, 9) },
  ];
  return {
    settings: { language: LOCALE, weekStartsOn: 1, notesEditor: 'toolbar', dailyGoalHours: 8, idleThresholdMin: 15, roundToMin: 0, theme: 'light' },
    projects, tags, tasks, entries, schedules: [], calendarPlans,
    backupState: { lastBackupAt: day(-1, 18) },
    timer: { entryId: 'run', clientEntryId: 'run', projectId: 'fe', taskId: 't2', description: T('RWD 響應式問題修正', 'Fix responsive layout issues'), notes: '', tagIds: ['dev'], startedAt: day(0, 15, 10), planId: null, idleSince: null },
  };
}

const server = createServer(async (req, res) => {
  try {
    const path = join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    res.setHeader('Content-Type', MIME[extname(path)] || 'application/octet-stream');
    res.end(await readFile(path));
  } catch { res.writeHead(404).end(); }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
await mkdir(OUT, { recursive: true });

async function open(url, viewport, storage = seed(), { deviceScaleFactor = 1 } = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor, locale: LOCALE });
  await context.clock.setFixedTime(NOW);
  await context.exposeBinding('__get', (_, key) => {
    if (key == null) return structuredClone(storage);
    const keys = Array.isArray(key) ? key : [key];
    return structuredClone(Object.fromEntries(keys.map((name) => [name, storage[name]])));
  });
  await context.exposeBinding('__set', (_, patch) => { Object.assign(storage, patch); });
  await context.exposeBinding('__remove', (_, key) => { (Array.isArray(key) ? key : [key]).forEach((k) => delete storage[k]); });
  await context.addInitScript((lang) => {
    const event = { addListener() {}, removeListener() {} };
    window.chrome = {
      storage: { local: { get: (k) => window.__get(k), set: (p) => window.__set(p), remove: (k) => window.__remove(k), clear: async () => {} }, onChanged: event },
      i18n: { getUILanguage: () => lang },
      runtime: { getManifest: () => ({ version: '0.0.0' }), openOptionsPage() {}, sendMessage: async () => ({}), onMessage: event, getURL: (p) => p },
      alarms: { create() {}, clear: async () => {}, onAlarm: event },
      tabs: { create() {}, query: async () => [] },
      commands: { getAll: async () => [] },
      action: { setBadgeText() {} },
    };
  }, LOCALE);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base + url);
  await page.waitForFunction(() => document.getElementById('initialLoading')?.hidden);
  await page.evaluate(() => document.fonts.ready);
  return { context, page, errors };
}

const shots = [];
const name = (n) => join(OUT, `${n}-${LOCALE.toLowerCase()}.png`);

// 1. Popup while the timer runs, centred on a soft background.
{
  const { context, page, errors } = await open(POPUP, { width: 380, height: 640 }, seed(), { deviceScaleFactor: 2 });
  const popupPng = await page.screenshot({ type: 'png' });
  await context.close();
  const wrap = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const p = await wrap.newPage();
  await p.setContent(`<html><body style="margin:0;height:800px;display:flex;align-items:center;justify-content:center;background:#efeeec">
    <img src="data:image/png;base64,${popupPng.toString('base64')}" style="width:380px;height:640px;border-radius:10px;box-shadow:0 18px 50px rgba(32,29,29,.16)"></body></html>`);
  await p.screenshot({ path: name('1-popup') });
  await wrap.close();
  shots.push(['1-popup', errors]);
}

// 2. Weekly report with filters, KPIs and the daily trend.
{
  const { context, page, errors } = await open(OPTIONS, { width: 1280, height: 800 });
  await page.locator('[data-range="week"]').click();
  await page.evaluate(() => {
    const tabs = document.getElementById('tabs');
    window.scrollTo(0, tabs.getBoundingClientRect().top + window.scrollY - 20);
  });
  await page.screenshot({ path: name('2-report') });
  shots.push(['2-report', errors]);
  // 3. Time by project and tag.
  await page.evaluate(() => {
    const share = document.getElementById('projectShare');
    window.scrollTo(0, share.getBoundingClientRect().top + window.scrollY - 2);
  });
  await page.screenshot({ path: name('3-share') });
  shots.push(['3-share', errors]);
  await context.close();
}

// 4. Todo list grouped by project.
{
  const { context, page, errors } = await open(OPTIONS, { width: 1280, height: 800 });
  await page.locator('[data-tab="todos"]').click();
  await page.locator('#tdFilter').selectOption('web');
  await page.evaluate(() => {
    const tabs = document.getElementById('tabs');
    window.scrollTo(0, tabs.getBoundingClientRect().top + window.scrollY - 20);
  });
  await page.screenshot({ path: name('4-todos') });
  shots.push(['4-todos', errors]);
  await context.close();
}

// 5. Calendar week: plans next to tracked time.
{
  const { context, page, errors } = await open(OPTIONS, { width: 1280, height: 800 });
  await page.locator('[data-tab="calendar"]').click();
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    document.querySelector('.cal-time-scroll').scrollTop = 8.5 * 64;
    const tabs = document.getElementById('tabs');
    window.scrollTo(0, tabs.getBoundingClientRect().top + window.scrollY - 12);
  });
  await page.screenshot({ path: name('5-calendar') });
  shots.push(['5-calendar', errors]);
  await context.close();
}

await browser.close();
server.close();
console.log(JSON.stringify(shots));
