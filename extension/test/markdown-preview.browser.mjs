// Run with: node --test extension/test/markdown-preview.browser.mjs
// Requires Playwright (or PLAYWRIGHT_MODULE pointing to an installed copy).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { storedEntries } from './storage-fake.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const OPTIONS = '/extension/src/options/options.html';
const MIME = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2' };
const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
const LONG_NOTES = Array.from({ length: 40 }, (_, index) => `line ${index}`).join('\n\n');

const entry = (id, notes, minutes) => ({
  id, clientEntryId: id, projectId: null, taskId: null, description: id, notes, tagIds: [],
  startedAt: ago(minutes + 5), endedAt: ago(minutes), createdAt: ago(minutes + 5), deletedAt: null,
});
const seed = () => ({
  settings: { language: 'zh-TW', weekStartsOn: 1, notesEditor: 'toolbar', dailyGoalHours: 8, idleThresholdMin: 5, roundToMin: 0 },
  projects: [], tags: [], tasks: [], schedules: [], calendarPlans: [],
  entries: [entry('long', LONG_NOTES, 10), entry('other', 'Other notes', 20)],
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

async function open(storage) {
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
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
      storage: {
        local: { get: (key) => window.__get(key), set: (patch) => window.__set(patch), remove: (key) => window.__remove(key) },
        onChanged: event,
      },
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

test('settings controls share one right edge and stay inside narrow screens', async () => {
  const { context, page } = await open(seed());
  await page.locator('[data-tab="settings"]').click();
  const layout = () => page.evaluate(() => [...document.querySelectorAll('#p-settings .set-row')]
    .filter((row) => row.offsetParent)
    .map((row) => {
      const control = row.querySelector('.set-control').getBoundingClientRect();
      return { right: Math.round(control.right), left: control.left, rowLeft: row.getBoundingClientRect().left };
    }));
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    const rows = await layout();
    assert.ok(rows.length > 8);
    assert.equal(new Set(rows.map((row) => row.right)).size, 1, `one right edge at ${width}px`);
    assert.ok(rows.every((row) => row.left >= row.rowLeft), `controls stay in their row at ${width}px`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `no sideways scroll at ${width}px`);
  }
  await context.close();
});

test('todo notes: click outside previews, click preview edits, Ctrl+E toggles', async () => {
  const { context, page, errors } = await open(seed());
  await page.locator('[data-tab="todos"]').click();
  await page.locator('#tdMore').click();
  const notes = page.locator('#tdNotes');
  const preview = page.locator('#todoForm .markdown-text-preview');

  await page.locator('#tdTitle').click();
  assert.equal(await preview.isVisible(), false, 'an editor the user never entered stays in edit mode');

  await notes.click();
  await page.locator('#tdTitle').click();
  assert.equal(await notes.isVisible(), true, 'empty notes keep their placeholder');

  await notes.fill('**bold** text');
  await page.locator('#todoForm .markdown-editor-toolbar [data-markdown-wrap]').click();
  assert.equal(await notes.isVisible(), true, 'the editor toolbar is not outside the editor');

  await page.locator('#tdTitle').click();
  await preview.waitFor();
  assert.equal(await notes.isVisible(), false);
  assert.equal(await preview.locator('strong').textContent(), 'bold');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'tdTitle', 'the clicked field keeps focus');

  await preview.locator('strong').click();
  await notes.waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'tdNotes');

  await page.keyboard.press('Control+e');
  await preview.waitFor();
  await page.keyboard.press('Control+e');
  await notes.waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'tdNotes');
  assert.equal(await notes.inputValue(), '**bold** text');
  assert.deepEqual(errors, []);
  await context.close();
});

test('a data reload keeps focus in the notes editor unless the editor setting changes', async () => {
  const storage = seed();
  const { context, page, errors } = await open(storage);
  await page.locator('[data-tab="todos"]').click();
  await page.locator('#tdMore').click();
  const notes = page.locator('#tdNotes');
  await notes.fill('draft');
  // 改設定會走 load()；直接觸發 change 不會移動焦點
  const change = (id, value) => page.evaluate(async ([id, value]) => {
    const control = document.getElementById(id);
    control.value = value;
    control.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 200));
  }, [id, value]);
  await change('stRound', '15');
  assert.equal(storage.settings.roundToMin, 15);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'tdNotes');
  assert.equal(await notes.inputValue(), 'draft');

  await change('stNotesEditor', 'source');
  assert.equal(storage.settings.notesEditor, 'source');
  assert.equal(await page.locator('#tdNotes').evaluate((textarea) => textarea.closest('.markdown-editor')?.classList.contains('is-source')), true);
  assert.deepEqual(errors, []);
  await context.close();
});

test('dragging a selection out of the editor does not open the preview', async () => {
  const { context, page, errors } = await open(seed());
  await page.locator('[data-tab="todos"]').click();
  await page.locator('#tdMore').click();
  const notes = page.locator('#tdNotes');
  await notes.fill('Some text to select');
  const box = await notes.boundingBox();
  await page.mouse.move(box.x + 10, box.y + 12);
  await page.mouse.down();
  await page.mouse.move(box.x + 10, box.y - 60);
  await page.mouse.up();
  assert.equal(await notes.isVisible(), true);
  assert.deepEqual(errors, []);
  await context.close();
});

test('long entry previews transition back to their collapsed height', async () => {
  const { context, page } = await open(seed());
  await page.locator('[data-tab="entries"]').click();
  const preview = page.locator('#entryList [data-markdown-preview]').filter({ hasText: 'line 39' });
  const toggle = preview.locator('[data-markdown-toggle]');
  const content = preview.locator('[data-markdown-content]');
  const collapsedHeight = (await content.boundingBox()).height;
  await toggle.click();
  await content.evaluate(async (element) => {
    await Promise.all(element.getAnimations().map((animation) => animation.finished));
  });
  const expandedHeight = (await content.boundingBox()).height;
  assert.ok(expandedHeight > collapsedHeight);

  const heights = await content.evaluate(async (element) => {
    // 在同一次呼叫裡點擊，才不會等到 180ms 的過場已經結束
    element.parentElement.querySelector('[data-markdown-toggle]').click();
    const [animation] = element.getAnimations();
    const start = element.getBoundingClientRect().height;
    animation.currentTime = 90;
    const middle = element.getBoundingClientRect().height;
    await animation.finished;
    return { start, middle, end: element.getBoundingClientRect().height };
  });
  assert.ok(heights.start > heights.middle && heights.middle > heights.end);
  assert.equal(heights.end, collapsedHeight);
  await context.close();
});

const TABLE_NOTE = `# Findings\n\n${'Some words before the table. '.repeat(3)}\n\n## Input\n\n| Field | Use |\n| --- | --- |\n${Array.from({ length: 12 }, (_, i) => `| field ${i} | use ${i} |`).join('\n')}`;
const CODE_NOTE = `\`\`\`json\n{ "text": "${'long value '.repeat(40)}" }\n${Array.from({ length: 20 }, (_, i) => `// ${i}`).join('\n')}\n\`\`\`\n\n# Source`;
const SPARSE_NOTE = Array.from({ length: 14 }, (_, i) => `- ${i}`).join('\n');
for (const [tab, list, row] of [['todos', '#todoList', 'data-todo-id'], ['entries', '#entryList', 'data-entry-id']]) {
  test(`${tab}: long notes collapse to a short faded preview with the control below, short notes show whole`, async () => {
    const storage = seed();
    const notes = { table: TABLE_NOTE, code: CODE_NOTE, sparse: SPARSE_NOTE, short: '# Heading\n\nOne line' };
    if (tab === 'todos') storage.tasks = Object.entries(notes).map(([id, text], i) => ({ id, title: id, projectId: null, status: 'todo', priority: 'normal', notes: text, openedAt: ago(60), createdAt: ago(60), sortOrder: i }));
    else storage.entries = Object.entries(notes).map(([id, text], i) => entry(id, text, 10 + i * 10));
    const { context, page, errors } = await open(storage);
    await page.locator(`[data-tab="${tab}"]`).click();
    const look = (id) => page.locator(`${list} [${row}="${id}"]`).evaluate((node) => {
      const content = node.querySelector('[data-markdown-content]');
      const toggle = node.querySelector('[data-markdown-toggle]');
      const title = getComputedStyle(node.querySelector('.todo-title-text, .main > .ellipsis'));
      return {
        height: content.getBoundingClientRect().height,
        clipped: content.scrollHeight > content.clientHeight + 1,
        faded: getComputedStyle(content).maskImage !== 'none',
        toggleBelow: toggle && toggle.getBoundingClientRect().top >= content.getBoundingClientRect().bottom,
        expanded: toggle?.getAttribute('aria-expanded') ?? null,
        titleSize: Number.parseFloat(title.fontSize),
        titleWeight: Number(title.fontWeight),
        headings: [...content.querySelectorAll('h1, h2')].map((heading) => Number.parseFloat(getComputedStyle(heading).fontSize)),
        sideways: [...content.querySelectorAll('pre')].some((pre) => pre.scrollWidth > pre.clientWidth),
        rowTop: node.getBoundingClientRect().top,
      };
    });
    const settle = () => page.waitForFunction(() => !document.getAnimations().some((animation) => animation.effect?.target?.matches?.('[data-markdown-content]')));

    const short = await look('short');
    assert.deepEqual([short.expanded, short.faded, short.clipped], [null, false, false], 'a short note shows whole');
    assert.ok(short.headings[0] < short.titleSize, 'a note heading is smaller than the row title');

    for (const id of ['table', 'code', 'sparse']) {
      const collapsed = await look(id);
      assert.ok(collapsed.height >= 80 && collapsed.height <= 115, `${id} is about five lines: ${collapsed.height}`);
      assert.deepEqual([collapsed.clipped, collapsed.faded, collapsed.toggleBelow, collapsed.expanded, collapsed.sideways], [true, true, true, 'false', false], id);
      assert.ok(collapsed.titleWeight >= 700 && collapsed.headings.every((size) => size < collapsed.titleSize), JSON.stringify(collapsed));

      const toggle = page.locator(`${list} [${row}="${id}"] [data-markdown-toggle]`);
      await toggle.press('Enter');
      await settle();
      const expanded = await look(id);
      assert.deepEqual([expanded.clipped, expanded.faded, expanded.toggleBelow, expanded.expanded], [false, false, true, 'true'], id);
      assert.ok(expanded.height > collapsed.height + 50 && expanded.headings.every((size) => size <= expanded.titleSize), JSON.stringify(expanded));
      if (id === 'code') assert.equal(expanded.sideways, true, 'long code lines scroll once expanded');

      // 捲到內容底部再收合，那一列要留在畫面內
      await page.setViewportSize({ width: 1200, height: 240 });
      await toggle.scrollIntoViewIfNeeded();
      await toggle.press('Enter');
      await settle();
      const again = await look(id);
      assert.equal(again.height, collapsed.height);
      assert.ok(again.rowTop >= -1 && again.rowTop < 240, `${id} row stays in view: ${again.rowTop}`);
      await page.setViewportSize({ width: 1200, height: 800 });
    }
    assert.deepEqual(errors, []);
    await context.close();
  });
}

test('entries: the toolbar button expands and collapses every long note and keeps its state', async () => {
  const storage = seed();
  storage.tasks = [{ id: 'task', title: 'Task', projectId: null, status: 'todo', priority: 'normal', notes: LONG_NOTES, openedAt: ago(60), createdAt: ago(60), sortOrder: 0 }];
  storage.entries = [entry('one', LONG_NOTES, 10), { ...entry('two', LONG_NOTES, 20), taskId: 'task' }, entry('short', 'One line', 30)];
  const { context, page, errors } = await open(storage);
  await page.locator('[data-tab="entries"]').click();
  const all = page.locator('#enExpandAll');
  const note = (id) => page.locator(`[data-entry-id="${id}"] .main > .markdown-preview`);
  const todoNote = page.locator('[data-entry-id="two"] .entry-todo-note');
  // 使用者看到的：整則內容有沒有露出來，按鈕寫什麼
  const look = (preview) => preview.evaluate((node) => {
    const content = node.querySelector('[data-markdown-content]');
    const toggle = node.querySelector('[data-markdown-toggle]');
    return [content.scrollHeight <= content.clientHeight + 1, toggle?.textContent ?? null, toggle?.getAttribute('aria-expanded') ?? null];
  });
  const settle = () => page.waitForFunction(() => !document.getAnimations().some((animation) => animation.effect?.target?.matches?.('[data-markdown-content]')));
  const OPEN = [true, '[-] 收合', 'true'];
  const CLOSED = [false, '[+] 展開', 'false'];
  const toolbar = async () => [await all.textContent(), await all.getAttribute('aria-expanded')];

  assert.deepEqual(await toolbar(), ['[+] 全部展開', 'false']);
  assert.deepEqual([await look(note('one')), await look(note('two'))], [CLOSED, CLOSED]);

  await all.click();
  assert.deepEqual(await toolbar(), ['[-] 全部收合', 'true']);
  assert.deepEqual([await look(note('one')), await look(note('two'))], [OPEN, OPEN]);
  assert.deepEqual(await look(note('short')), [true, null, null], 'a short note is unaffected');

  await todoNote.locator('summary').click();
  await todoNote.locator('[data-markdown-toggle]').waitFor();
  assert.deepEqual(await look(todoNote.locator('.markdown-preview')), OPEN, 'a note measured later follows the state');

  await note('one').locator('[data-markdown-toggle]').click();
  await settle();
  assert.deepEqual([await look(note('one')), await look(note('two'))], [CLOSED, OPEN], 'one note closes on its own');

  await page.locator('#enSearch').fill('two');
  await note('one').waitFor({ state: 'detached' });
  assert.deepEqual(await look(note('two')), OPEN);
  await page.locator('#enSearch').fill('');
  await note('one').waitFor();
  assert.deepEqual([await look(note('one')), await look(note('two'))], [OPEN, OPEN], 'rows drawn after a filter change follow the state');

  await page.locator('[data-tab="todos"]').click();
  await page.locator('[data-tab="entries"]').click();
  assert.deepEqual([await toolbar(), await look(note('one'))], [['[-] 全部收合', 'true'], OPEN], 'the state survives a tab switch');

  await todoNote.locator('summary').click();
  await todoNote.locator('[data-markdown-toggle]').waitFor();
  await all.click();
  assert.deepEqual(await toolbar(), ['[+] 全部展開', 'false']);
  assert.deepEqual([await look(note('one')), await look(note('two'))], [CLOSED, CLOSED]);
  assert.deepEqual(await look(todoNote.locator('.markdown-preview')), CLOSED, 'an opened todo note stays on screen and collapses too');

  await note('two').locator('[data-markdown-toggle]').click();
  await settle();
  assert.deepEqual([await look(note('one')), await look(note('two'))], [CLOSED, OPEN], 'one note opens on its own');
  assert.deepEqual(errors, []);
  await context.close();
});

test('entries: the toolbar button is hidden when no listed note is long', async () => {
  const { context, page, errors } = await open(seed());
  await page.locator('[data-tab="entries"]').click();
  const all = page.locator('#enExpandAll');
  assert.equal(await all.isVisible(), true);
  await page.locator('#enSearch').fill('Other notes');
  await page.locator('[data-entry-id="long"]').waitFor({ state: 'detached' });
  assert.equal(await all.isVisible(), false);
  await page.locator('#enSearch').fill('');
  await page.locator('[data-entry-id="long"]').waitFor();
  assert.equal(await all.isVisible(), true);
  assert.deepEqual(errors, []);
  await context.close();
});

test('entry actions stay visible with long notes in preview and edit mode', async () => {
  const storage = seed();
  const { context, page, errors } = await open(storage);
  await page.setViewportSize({ width: 1062, height: 600 });
  await page.locator('[data-tab="entries"]').click();
  await page.locator('[data-edit-e="long"]').click();
  const save = page.locator('#entrySave');
  const cancel = page.locator('#entryCancel');
  const assertActionsVisible = async () => {
    for (const action of [save, cancel]) {
      assert.equal(await action.evaluate((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      }), true, 'entry action should be clickable without scrolling to it');
    }
  };
  await assertActionsVisible();
  const notes = page.locator('#enNotes');
  const description = page.locator('#enDesc');
  const notesLabel = page.locator('label[for="enNotes"]');
  const desktopDescription = await description.boundingBox();
  const desktopNotes = await notesLabel.boundingBox();
  assert.ok(desktopNotes.x >= desktopDescription.x + desktopDescription.width);
  assert.ok(desktopNotes.y < desktopDescription.y + desktopDescription.height);
  await page.setViewportSize({ width: 640, height: 600 });
  assert.ok((await notesLabel.boundingBox()).y > (await description.boundingBox()).y);
  await assertActionsVisible();
  await page.setViewportSize({ width: 1062, height: 600 });
  await notes.click();
  await assertActionsVisible();
  await page.keyboard.press('Control+e');
  await page.locator('#entryDlg .markdown-text-preview').waitFor();
  await assertActionsVisible();
  await page.keyboard.press('Control+e');
  await notes.waitFor();
  await notes.evaluate((textarea) => textarea.setSelectionRange(textarea.value.length, textarea.value.length));
  await notes.press('Enter');
  await notes.press('Enter');
  await page.keyboard.type(' saved');
  const expectedNotes = `${LONG_NOTES}\n\n saved`;
  assert.equal(await notes.inputValue(), expectedNotes);
  await assertActionsVisible();
  await save.click();
  await page.locator('#entryDlg').waitFor({ state: 'hidden' });
  // The dialog closes before the save reaches storage.
  for (let attempt = 0; attempt < 100 && storedEntries(storage).find((item) => item.id === 'long').notes !== expectedNotes; attempt += 1) {
    await page.waitForTimeout(50);
  }
  assert.equal(storedEntries(storage).find((item) => item.id === 'long').notes, expectedNotes);

  await page.locator('[data-edit-e="other"]').click();
  await notes.waitFor();
  assert.equal(await notes.inputValue(), 'Other notes', 'a dialog loading other notes opens in edit mode');
  assert.deepEqual(errors, []);
  await context.close();
});

test('timer notes: click outside and Ctrl+E use the panel preview', async () => {
  const { context, page, errors } = await open(seed());
  await page.locator('[data-tab="timer"]').click();
  const notes = page.locator('#mgTimerNotes');
  const preview = page.locator('#mgTimerNotesPreview');

  await notes.fill('**timer** notes');
  await page.locator('#mgTimerDescription').click();
  await preview.waitFor();
  assert.equal(await preview.locator('strong').textContent(), 'timer');
  assert.equal(await page.locator('#mgTimerNotesPreviewToggle').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'mgTimerDescription');

  await preview.locator('strong').click();
  await notes.waitFor();
  await page.keyboard.press('Control+e');
  await preview.waitFor();
  await page.keyboard.press('Control+e');
  await notes.waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'mgTimerNotes');

  await page.locator('#mgTimerNotesPreviewToggle').click();
  await preview.waitFor();
  await page.keyboard.press('Control+e');
  await notes.waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'mgTimerNotes');

  await page.locator('#mgTimerNotesEditToggle').click();
  assert.equal(await notes.isVisible(), true, 'pressing Edit while editing stays in edit mode');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'mgTimerNotes');
  assert.deepEqual(errors, []);
  await context.close();
});

test('stopping a running timer saves the notes and leaves no empty preview', async () => {
  const storage = seed();
  storage.timer = {
    entryId: 'run', clientEntryId: 'run', projectId: null, taskId: null, description: 'Running work',
    notes: '**running** notes', tagIds: [], startedAt: ago(30), planId: null, idleSince: null,
  };
  const { context, page, errors } = await open(storage);
  await page.locator('[data-tab="timer"]').click();
  const notes = page.locator('#mgTimerNotes');
  const preview = page.locator('#mgTimerNotesPreview');

  await notes.click();
  await page.locator('#mgTimerToggle').click();
  await page.waitForFunction(() => document.getElementById('mgTimerNotes').value === '');
  await notes.waitFor();
  assert.equal(await preview.isVisible(), false);
  assert.ok(storedEntries(storage).some((item) => item.notes === '**running** notes'));
  assert.deepEqual(errors, []);
  await context.close();
});
