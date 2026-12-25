// 操作真的擴充，每一步拍一張 2x 畫面，排在片段的時間軸上（毫秒）。游標由 stage.html 補畫。
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, wait } from '../demo/chrome.mjs';
import { demo, NOW } from '../demo/content.mjs';

export async function record(folder) {
  mkdirSync(folder, { recursive: true });
  const clips = { ...await recordPart(folder, 'popup'), ...await recordPart(folder, 'page') };
  writeFileSync(join(folder, 'clips.json'), JSON.stringify(clips, null, 1));
}

async function recordPart(folder, part) {
  const browser = await launch({ now: NOW });
  const { send, evaluate, openTab, closeTab, capture, store, read, extensionPage, errors } = browser;
  const { data, task, timer, ago } = demo();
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
  const popupView = { width: 380, height: 580 }, pageView = { width: 1200, height: 750 };
  const popup = () => openTab(extensionPage('src/popup/popup.html'), { ...popupView, scale: 2 });
  const choose = (id, value) => `(() => { const el = document.getElementById('${id}'); el.value = '${value}'; el.dispatchEvent(new Event('change', { bubbles: true })); })()`;

  const recordPopup = async () => {
    // 1. 選 Todo、開始、邊做邊記
    let tab = await popup(), s = tab.session;
    let clip = await film('track', s, popupView, { x: 300, y: 520 });
    clip.hold(500);
    await clip.click('#desc'); await clip.type('整理快速操作流程');
    await clip.click('#task', choose('task', task.id)); clip.hold(400);
    await clip.click('#toggle'); clip.hold(900);
    await clip.click('#stampBtn'); await clip.type('開始計時移到第一層'); clip.hold(1300);
    await closeTab(tab);

    // 2. 離開回來：扣掉閒置
    await store({ timer: timer(80, { idlePeriods: [{ since: ago(35), until: ago(10) }] }) });
    tab = await popup(); s = tab.session;
    clip = await film('idle', s, popupView, { x: 200, y: 420 });
    clip.hold(1300);
    await clip.click('#idleDrop'); clip.hold(1700);
    await closeTab(tab);
    if ((await read('timer'))?.startedAt === timer(80).startedAt) throw new Error('影片：扣掉閒置沒有生效');

  };

  const recordPage = async () => {
    // 3. 完整資料下的管理頁
    const tab = await openTab(extensionPage('src/options/options.html'), { ...pageView, scale: 1.5 }), s = tab.session;
    const top = (selector, gap) => evaluate(s, `Math.max(0, document.querySelector('${selector}').getBoundingClientRect().top + scrollY - ${gap})`);
    let clip = await film('report', s, pageView, { x: 900, y: 600 });
    clip.hold(1300); await clip.scroll(await top('.report-panel-donut', 10)); clip.hold(2200);
    await evaluate(s, `document.querySelector('[data-review-mode=calendar]').click()`); await wait(300);
    clip = await film('calendar', s, pageView, { x: 900, y: 600 });
    await clip.scroll(await top('.report-panel-review', 10)); clip.hold(2100);

    await evaluate(s, `document.querySelector('[data-tab=todos]').click(); scrollTo(0, 0)`); await evaluate(s, `scrollTo(0, ${await top('#tdFilter', 14)})`); await wait(300);
    clip = await film('todos', s, pageView, { x: 700, y: 600 });
    clip.hold(1000); await clip.click('#todoList [data-check]'); clip.hold(1700);

    await evaluate(s, `document.querySelector('[data-tab=entries]').click(); scrollTo(0, 0)`); await evaluate(s, `scrollTo(0, ${await top('.tabs', 20)})`);
    // 無頭 Chrome 沒有真的剪貼簿，把複製的內容接住，下一幕要用
    await evaluate(s, `navigator.clipboard.writeText = async (text) => { window.copied = text; }`); await wait(300);
    clip = await film('copy', s, pageView, { x: 800, y: 560 });
    clip.hold(500); await clip.click('#copyToday'); clip.hold(700);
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
