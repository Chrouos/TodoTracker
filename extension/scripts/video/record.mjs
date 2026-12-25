// 操作真的擴充，每一步拍一張 2x 畫面，排在片段的時間軸上（毫秒）。游標由 stage.html 補畫。
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, wait } from '../chrome.mjs';
import { NOW, seed } from '../demo-data.mjs';

export async function record(folder, locale) {
  mkdirSync(folder, { recursive: true });
  const clips = { ...await recordPart(folder, 'popup', locale), ...await recordPart(folder, 'page', locale) };
  writeFileSync(join(folder, 'clips.json'), JSON.stringify(clips, null, 1));
}

async function recordPart(folder, part, locale) {
  const browser = await launch({ now: NOW, locale });
  const { send, evaluate, openTab, closeTab, capture, store, read, extensionPage, errors } = browser;
  const { timer: running, ...data } = seed(locale);
  const task = data.tasks.find((item) => item.id === 't2');
  const ago = (minutes) => new Date(+NOW - minutes * 60e3).toISOString();
  const T = (zh, en) => (locale === 'zh-TW' ? zh : en);
  const clips = {};

  const film = async (name, session, view, from) => {
    const clip = clips[name] = { ...view, frames: [], cursor: [{ t: 0, ...from }], clicks: [], typed: [], length: 0 };
    let at = from, t = 0;
    const snap = async () => {
      const file = `${name}-${String(clip.frames.length).padStart(3, '0')}.png`;
      writeFileSync(join(folder, file), await capture(session));
      clip.frames.push({ t, file });
    };
    const api = {
      hold: (ms) => { t += ms; clip.length = t; },
      snap,
      do: async (code, settle = 350) => { await evaluate(session, code); await wait(settle); await snap(); },
      point: async (selector) => {
        const to = await evaluate(session, `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + Math.min(r.width / 2, 200), y: r.y + r.height / 2 }; })()`);
        clip.cursor.push({ t, ...at }, { t: t + 650, ...to });
        at = to; t += 650;
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...to }, session);
        await snap();
      },
      click: async (selector, after = '') => {
        await api.point(selector); t += 120; clip.clicks.push(t);
        if (after) await evaluate(session, after);
        else for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 }, session);
        await wait(400); t += 60; await snap(); clip.length = t;
      },
      type: async (text) => {
        for (const letter of text.match(/[\x20-\x7e]{1,3}|[^]/g)) {
          await send('Input.insertText', { text: letter }, session);
          clip.typed.push(t); t += 85; await snap();
        }
        clip.length = t;
      },
      // 捲動逐格拍，格距小才不會跳
      scroll: async (to, ms = 900) => {
        const start = await evaluate(session, 'scrollY'), steps = Math.round(ms / 33);
        for (let i = 1; i <= steps; i++) {
          const p = i / steps, eased = p < .5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2;
          await evaluate(session, `scrollTo(0, ${start + (to - start) * eased})`); t += ms / steps; await snap();
        }
        clip.length = t;
      },
    };
    await snap();
    return api;
  };
  const popupView = { width: 380, height: 600 }, pageView = { width: 1200, height: 750 };
  const popup = () => openTab(extensionPage('src/popup/popup.html'), { ...popupView, scale: 2 });
  const choose = (id, value) => `(() => { const el = document.getElementById('${id}'); el.value = '${value}'; el.dispatchEvent(new Event('change', { bubbles: true })); })()`;

  const recordPopup = async () => {
    // 1. 選 Todo、開始、邊做邊記
    let tab = await popup(), s = tab.session;
    let clip = await film('track', s, popupView, { x: 300, y: 520 });
    clip.hold(500);
    await clip.click('#desc'); await clip.type(T('修正手機版跑版', 'Fix the mobile layout'));
    await clip.click('#task', choose('task', task.id)); clip.hold(400);
    await clip.click('#toggle'); clip.hold(900);
    await clip.click('#stampBtn'); await clip.type(T('斷點改成 720px', 'Moved the breakpoint')); clip.hold(1300);
    await closeTab(tab);

    // 2. 離開回來：扣掉閒置
    await store({ timer: { ...running, startedAt: ago(80), idlePeriods: [{ since: ago(35), until: ago(10) }] } });
    tab = await popup(); s = tab.session;
    clip = await film('idle', s, popupView, { x: 200, y: 420 });
    clip.hold(1300);
    await clip.click('#idleDrop'); clip.hold(1700);
    await closeTab(tab);
    if ((await read('timer'))?.startedAt === ago(80)) throw new Error('影片：扣掉閒置沒有生效');

  };

  const recordPage = async () => {
    // 3. 完整資料下的管理頁
    const tab = await openTab(extensionPage('src/options/options.html'), { ...pageView, scale: 1.5 }), s = tab.session;
    const top = (selector, gap) => evaluate(s, `Math.max(0, document.querySelector('${selector}').getBoundingClientRect().top + scrollY - ${gap})`);
    await evaluate(s, `document.querySelector('[data-range="week"]').click()`); await wait(400);
    let clip = await film('report', s, pageView, { x: 900, y: 600 });
    clip.hold(1900); await clip.scroll(await top('#projectShare', 90)); clip.hold(1900);

    await evaluate(s, `document.querySelector('[data-tab=calendar]').click()`); await wait(700);
    await evaluate(s, `document.querySelector('.cal-time-scroll').scrollTop = 8.5 * 64; scrollTo(0, ${await top('#tabs', 12)})`); await wait(400);
    clip = await film('calendar', s, pageView, { x: 900, y: 600 });
    clip.hold(3400);

    await evaluate(s, `document.querySelector('[data-tab=todos]').click(); scrollTo(0, 0)`); await wait(400);
    clip = await film('todos', s, pageView, { x: 700, y: 640 });
    clip.hold(1100); await clip.click('#todoList [data-check]'); clip.hold(1700);

    await evaluate(s, `document.querySelector('[data-tab=report]').click(); scrollTo(0, 0)`);
    // 無頭 Chrome 沒有真的剪貼簿，把複製的內容接住，下一幕要用
    await evaluate(s, `navigator.clipboard.writeText = async (text) => { window.copied = text; }`); await wait(400);
    clip = await film('copy', s, pageView, { x: 800, y: 560 });
    clip.hold(400); await clip.click('.export-menu[data-export-scope=report] > summary'); clip.hold(300);
    await clip.click('.export-menu[data-export-scope=report] [data-export=today]'); clip.hold(700);
    clips.summary = await evaluate(s, 'window.copied');
    if (!clips.summary) throw new Error('影片：沒有複製到總結');
  };

  try {
    await store(data);
    await (part === 'popup' ? recordPopup() : recordPage());
    if (errors.length) throw new Error(errors.join('\n'));
    return clips;
  } finally { await browser.close(); }
}
