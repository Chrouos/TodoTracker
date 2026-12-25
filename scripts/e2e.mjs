// 在真的 Chrome 裡把主要流程走一遍。用法：node scripts/e2e.mjs（需要 Google Chrome）
import assert from 'node:assert/strict';
import { launch, wait } from './demo/chrome.mjs';

const browser = await launch();
const { evaluate: run, read, extensionPage: page } = browser;
let failed = 0;
const step = async (name, fn) => {
  try { await fn(); console.log(`✔ ${name}`); }
  catch (error) { failed++; console.error(`✖ ${name}\n  ${error.message.split('\n').slice(0, 6).join('\n  ')}`); }
};
// 等條件成立，不用固定秒數猜
const until = async (check, what, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(60)) if (await check()) return;
  throw new Error(`等不到：${what}`);
};
const on = (session) => ({
  js: (code) => run(session, code),
  click: (selector) => run(session, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('找不到 ' + ${JSON.stringify(selector)}); el.click(); })()`),
  fill: (id, value) => run(session, `(() => { const el = document.getElementById(${JSON.stringify(id)}); el.focus(); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); })()`),
  text: (selector) => run(session, `document.querySelector(${JSON.stringify(selector)})?.innerText ?? ''`),
  hidden: (id) => run(session, `document.getElementById(${JSON.stringify(id)}).hidden`),
});

try {
  const optionsTab = await browser.openTab(page('src/options/options.html'));
  const o = on(optionsTab.session);
  // alert／confirm 會卡住頁面，改成記下訊息並同意
  await o.js(`window.said = []; window.alert = (m) => { said.push(m); }; window.confirm = (m) => { said.push(m); return true; }`);

  let project, child, task;
  await step('建立專案與子專案', async () => {
    await o.click('[data-tab=projects]');
    await o.fill('pjName', '甲專案'); await o.click('#projForm [type=submit]');
    await until(async () => (await read('projects'))?.length === 1, '專案存檔');
    [project] = await read('projects');
    await until(() => o.js(`[...pjParent.options].some((x) => x.value === '${project.id}')`), '上層選單更新');
    await o.fill('pjName', '<b>子</b>'); await o.fill('pjParent', project.id); await o.click('#projForm [type=submit]');
    await until(async () => (await read('projects')).length === 2, '子專案存檔');
    child = (await read('projects')).find((p) => p.parentId);
    assert.equal(child.parentId, project.id);
    await until(async () => (await o.text('#projList')).includes('<b>子</b>'), '名稱以純文字顯示');
  });

  await step('工作區打開後看得到，也能加筆記', async () => {
    await o.click(`[data-workspace-p="${project.id}"] [data-open-workspace], [data-open-workspace="${project.id}"]`);
    await until(async () => !(await o.hidden('projectWorkspace')), '工作區打開');
    await o.fill('pjNoteDraft', '目標一'); await o.click('#pjNoteAdd');
    await until(async () => (await read('projects')).find((p) => p.id === project.id).notes?.length === 1, '筆記存檔');
    assert.equal(await o.hidden('projectWorkspace'), false);
  });

  await step('新增 Todo（掛在子專案）', async () => {
    await o.click('[data-tab=todos]');
    await o.fill('tdTitle', '寫文件'); await o.fill('tdProject', child.id); await o.click('#todoForm [type=submit]');
    await until(async () => (await read('tasks'))?.length === 1, 'Todo 存檔');
    [task] = await read('tasks');
    assert.equal(task.projectId, child.id);
  });

  const popupTab = await browser.openTab(page('src/popup/popup.html'), { width: 380, height: 640 });
  const p = on(popupTab.session);

  await step('popup 選 Todo 會帶入專案，開始計時', async () => {
    await p.fill('task', task.id);
    await until(async () => (await read('draft'))?.projectId === child.id, '專案帶入');
    await p.click('#toggle');
    await until(async () => (await read('timer'))?.taskId === task.id, '計時開始');
    assert.equal((await read('draft')).taskId, null, '草稿要清空');
  });

  await step('剛打完的工作紀錄馬上按停止也不會掉', async () => {
    await until(async () => !(await p.hidden('liveLog')), '工作紀錄出現');
    await p.fill('liveText', '最後一句'); await p.click('#toggle');
    await until(async () => (await read('entries'))?.length === 1, '紀錄存檔');
    assert.equal((await read('entries'))[0].notes, '最後一句');
    assert.ok(!(await read('timer')));
  });

  await step('停止後補寫的紀錄，點別的地方也不會掉', async () => {
    await p.fill('logText', '補一句'); await p.click('#tabs [data-tab=track]');
    await p.js(`document.dispatchEvent(new Event('visibilitychange'))`);
    await until(async () => (await read('entries'))[0].notes === '補一句', '自動存檔');
  });

  await step('打完紀錄馬上換 Todo，字還在', async () => {
    await p.click('#toggle');
    await until(async () => !(await p.hidden('liveLog')), '工作紀錄出現');
    await p.fill('liveText', '剛打的'); await p.fill('task', task.id);
    await until(async () => (await read('timer'))?.taskId === task.id, '換 Todo');
    assert.equal((await read('timer')).notes, '剛打的');
    assert.equal(await p.js('liveText.value'), '剛打的');
  });

  await step('長的工作紀錄，切到別的分頁再回來不會縮起來', async () => {
    await p.fill('liveText', Array.from({ length: 12 }, (_, i) => `第 ${i} 行`).join('\n'));
    const tall = await p.js('liveText.offsetHeight');
    await p.click('#tabs [data-tab=todo]'); await p.js('document.querySelector("#newTodo").focus()');
    await browser.store({ projects: await read('projects') }); await wait(400);
    await p.click('#tabs [data-tab=track]');
    await until(async () => (await p.js('liveText.offsetHeight')) === tall && tall > 200, `高度 ${tall}`);
  });

  await step('管理頁游標停在紀錄裡，也會接上 popup 寫的字', async () => {
    await o.click('[data-tab=timer]'); await o.js('mgTimerNotes.focus()');
    await p.fill('liveText', 'popup 寫的');
    await until(() => o.js(`mgTimerNotes.value === 'popup 寫的'`), '管理頁更新');
  });

  await step('有焦點的管理頁也會問閒置', async () => {
    const t = await read('timer');
    await browser.store({ timer: { ...t, startedAt: new Date(Date.now() - 60 * 60e3).toISOString(), idlePeriods: [{ since: new Date(Date.now() - 20 * 60e3).toISOString(), until: new Date().toISOString() }] } });
    await until(async () => !(await o.hidden('mgIdleBar')), '閒置列');
  });

  await step('注音選字的 Enter 不會送出；空白鍵按著不會連續觸發', async () => {
    const before = (await read('tasks')).length;
    await p.js(`newTodo.value = 'ㄅㄚ'; newTodo.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })); newTodo.value = ''`);
    await p.js(`document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', repeat: true, bubbles: true }))`);
    await wait(250);
    assert.equal((await read('tasks')).length, before);
    assert.ok(await read('timer'));
    await browser.store({ timer: null, entries: (await read('entries')).slice(0, 1) });
  });

  await step('閒置 20 分鐘：扣掉後計時接著跑', async () => {
    const ago = (min) => new Date(Date.now() - min * 60e3).toISOString();
    await browser.store({ timer: { entryId: 'e-idle', startedAt: ago(60), projectId: child.id, taskId: null, description: '長工作', notes: '', tagIds: [], idlePeriods: [{ since: ago(30), until: ago(10) }] } });
    await popupReload();
    await until(async () => !(await p.hidden('idleBar')), '閒置列出現');
    assert.match(await p.text('#idleText'), /20m/);
    await p.click('#idleDrop');
    await until(async () => (await read('entries')).length === 2, '離開前的工作存檔');
    const saved = (await read('entries')).find((e) => e.description === '長工作');
    assert.equal(Math.round((new Date(saved.endedAt) - new Date(saved.startedAt)) / 60e3), 30);
    assert.equal(Math.round((Date.now() - new Date((await read('timer')).startedAt)) / 60e3), 10);
  });
  async function popupReload() { await run(popupTab.session, 'location.reload()').catch(() => {}); await wait(200); await browser.loaded(popupTab.session); await wait(300); }

  await step('popup 刪除 Todo 要按兩次', async () => {
    await p.click('[data-tab=todo]');
    await p.fill('newTodo', '待刪');
    await p.js(`newTodo.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
    await until(async () => (await read('tasks')).length === 2, '快速新增');
    const extra = (await read('tasks')).find((t) => t.title === '待刪');
    await until(() => p.js(`!!document.querySelector('[data-del-task="${extra.id}"]')`), '清單更新');
    await p.click(`[data-del-task="${extra.id}"]`); await wait(200);
    assert.equal((await read('tasks')).length, 2);
    await p.click(`[data-del-task="${extra.id}"]`);
    await until(async () => (await read('tasks')).length === 1, '第二次才刪除');
  });

  await step('管理頁計時：停止並存檔', async () => {
    await o.js('location.reload()').catch(() => {}); await wait(200); await browser.loaded(optionsTab.session); await wait(300);
    await o.js(`window.said = []; window.alert = (m) => { said.push(m); }; window.confirm = (m) => { said.push(m); return true; }`);
    await o.click('[data-tab=timer]');
    await o.fill('mgTimerNotes', '管理頁寫的'); await o.click('#mgTimerToggle');
    await until(async () => (await read('entries')).length === 3, '紀錄存檔');
    assert.ok((await read('entries')).some((e) => e.notes === '管理頁寫的'));
  });

  await step('補登紀錄：時間錯了不會關掉視窗，改對就存檔', async () => {
    await o.click('[data-tab=entries]'); await o.click('#addEntry');
    await o.fill('enDesc', '補登'); await o.fill('enStart', '2026-08-18T10:00'); await o.fill('enEnd', '2026-08-18T09:00');
    await o.click('#entryForm [value=save]');
    assert.equal(await o.js('entryDlg.open'), true);
    assert.match(await o.js('said.at(-1)'), /晚於/);
    await o.fill('enEnd', '2026-08-18T11:00'); await o.click('#entryForm [value=save]');
    await until(async () => (await read('entries')).length === 4, '補登存檔');
    assert.equal(await o.js('entryDlg.open'), false);
  });

  await step('不到一分鐘的紀錄也能改描述，時間不變', async () => {
    const short = { id: 'short', description: '短', notes: '', projectId: null, taskId: null, tagIds: [], startedAt: '2026-08-10T01:01:05.000Z', endedAt: '2026-08-10T01:01:50.000Z' };
    const all = await read('entries');
    await browser.store({ entries: [...all, short] });
    await until(() => o.js(`!!document.querySelector('[data-edit-e=short]')`), '清單更新');
    await o.click('[data-edit-e=short]'); await o.fill('enDesc', '短的'); await o.click('#entryForm [value=save]');
    await until(async () => (await read('entries')).find((e) => e.id === 'short').description === '短的', '存檔');
    const saved = (await read('entries')).find((e) => e.id === 'short');
    assert.deepEqual([saved.startedAt, saved.endedAt], [short.startedAt, short.endedAt]);
    await browser.store({ entries: (await read('entries')).filter((e) => e.id !== 'short') });
  });

  await step('沒在編輯時看不到「取消編輯」，點「重複於」不會改到星期一', async () => {
    for (const [tab, id] of [['projects', 'pjCancel'], ['todos', 'tdCancel'], ['schedules', 'scCancel']]) {
      await o.click(`[data-tab=${tab}]`);
      assert.equal(await o.js(`getComputedStyle(${id}).display`), 'none', id);
    }
    await o.js(`[...document.querySelectorAll('#schForm span')].find((x) => x.textContent === '重複於').click()`);
    assert.equal(await o.js(`document.querySelector('[data-dow="1"]').getAttribute('aria-pressed')`), 'true');
    await o.click('[data-tab=entries]');
  });

  await step('刪除紀錄會先確認', async () => {
    const { id } = (await read('entries')).find((e) => e.description === '補登');
    await o.click(`[data-del-e="${id}"]`);
    await until(async () => (await read('entries')).find((e) => e.id === id).deletedAt, '刪除');
    assert.match(await o.js('said.at(-1)'), /刪除這筆紀錄/);
  });

  await step('排程：立刻檢查會開出 Todo', async () => {
    await o.click('[data-tab=schedules]');
    await o.fill('scTitle', '日誌'); await o.click('#scEveryday'); await o.fill('scCreate', '00:00');
    await o.click('#schForm [type=submit]');
    await until(async () => (await read('schedules'))?.length === 1, '排程存檔');
    await o.click('#scRunNow');
    await until(async () => (await read('tasks')).some((t) => t.title.startsWith('日誌 · ')), '開出 Todo');
  });

  await step('編輯 Todo 的途中在清單結案，存檔後仍然是完成', async () => {
    const row = { ...(await read('tasks'))[0], id: 'mid-edit', title: '改到一半', status: 'todo', completedAt: null };
    await browser.store({ tasks: [...await read('tasks'), row] });
    await o.click('[data-tab=todos]');
    await until(() => o.js(`!!document.querySelector('[data-edit-t=mid-edit]')`), '清單更新');
    await o.click('[data-edit-t=mid-edit]');
    await browser.store({ tasks: (await read('tasks')).map((t) => (t.id === row.id ? { ...t, status: 'done', completedAt: new Date().toISOString() } : t)) });
    await wait(1500);
    await o.fill('tdTitle', '改完了'); await o.js('todoForm.requestSubmit()');
    await until(async () => (await read('tasks')).find((t) => t.id === row.id).title === '改完了', '存檔');
    const saved = (await read('tasks')).find((t) => t.id === row.id);
    assert.equal(saved.status, 'done'); assert.ok(saved.completedAt);
    await browser.store({ tasks: (await read('tasks')).filter((t) => t.id !== row.id) }); await wait(1300);
  });

  await step('完成 Todo 會記下結案時間', async () => {
    await o.click('[data-tab=todos]');
    await o.click(`#todoList [data-check="${task.id}"], #todoList [data-toggle="${task.id}"], #todoList [data-done="${task.id}"], #todoList .check`);
    await until(async () => (await read('tasks')).some((t) => t.status === 'done' && t.completedAt), '結案');
  });

  await step('通知會打開 Todo 分頁', async () => {
    await o.click('[data-tab=tags]'); await browser.store({ openTab: 'todos' });
    await until(async () => !(await o.hidden('p-todos')), 'Todo 分頁');
  });

  await step('打完字馬上關掉 popup，字還在', async () => {
    const extra = await browser.openTab(browser.extensionPage('src/popup/popup.html'), { width: 380, height: 600 });
    const js = (code) => browser.evaluate(extra.session, code);
    await js(`toggle.click()`);
    await until(async () => (await read('timer')) && !(await js('liveLog.hidden')), '開始計時');
    await js(`liveText.value = '關掉前打的'; liveText.dispatchEvent(new Event('input', { bubbles: true })); setTimeout(() => window.close(), 50); 1`);
    await until(async () => (await read('timer')).notes === '關掉前打的', '背景代存');
    await browser.store({ timer: null });
  });

  await step('刪除上層專案：子專案往上接，工作區關閉', async () => {
    await o.click('[data-tab=projects]');
    await o.click(`[data-del-p="${project.id}"]`);
    await until(async () => (await read('projects')).length === 1, '刪除專案');
    assert.equal((await read('projects'))[0].parentId, null);
  });

  await step('載入展示資料後，每個分頁都能開', async () => {
    await o.click('[data-tab=settings]'); await o.click('#seedDemo');
    await until(async () => (await read('projects')).length === 3, '展示資料');
    await until(async () => !(await o.hidden('p-report')), '跳到報表');
    for (const tab of ['timer', 'projects', 'todos', 'entries', 'schedules', 'tags', 'settings', 'report']) {
      await o.click(`[data-tab=${tab}]`);
      assert.equal(await o.hidden(`p-${tab}`), false, tab);
    }
    assert.notEqual(await o.text('#kTime'), '0m');
  });

  await step('頁面沒有橫向捲動，名稱裡沒有 undefined／NaN', async () => {
    for (const [width, height] of [[1280, 800], [768, 900], [390, 800]]) {
      await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, optionsTab.session);
      for (const tab of ['report', 'timer', 'projects', 'todos', 'entries', 'schedules', 'tags', 'settings']) {
        await o.click(`[data-tab=${tab}]`);
        const over = await o.js('document.documentElement.scrollWidth - innerWidth');
        assert.ok(over <= 0, `${tab} 在 ${width}px 超出 ${over}px`);
        assert.doesNotMatch(await o.text(`#p-${tab}`), /undefined|NaN|\[object/, tab);
      }
    }
  });

  await step('沒有未處理的錯誤', () => assert.deepEqual(browser.errors, []));
} finally { await browser.close(); }
console.log(failed ? `\n${failed} 項失敗` : '\n全部通過');
process.exit(failed ? 1 : 0);
