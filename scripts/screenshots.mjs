// 拍商店與 README 用的截圖（1280×800），以及商店的宣傳圖塊。用法：node scripts/screenshots.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, root, wait } from './demo/chrome.mjs';
import { demo, NOW } from './demo/content.mjs';

const COPY = {
  zh: {
    timer: ['按一下，\n開始計時', '選專案與 Todo，邊做邊記。\n停下來，紀錄就存好了。'],
    report: ['這週的時間，花在哪裡', '每天、每個專案各花多少時間，一頁看完'],
    calendar: ['一週做了什麼，像行事曆一樣看', '每筆紀錄都畫在實際發生的時段'],
    todos: ['每件事花了多久，看得到', '優先級、截止日、累積工時和工作紀錄放在一起'],
    entries: ['寫過的紀錄，變成日報', '搜尋、篩選，再一鍵複製成 Markdown'],
  },
  en: {
    timer: ['One click\nstarts the timer', 'Pick a project and a to-do.\nJot notes as you work.\nStop, and it is all saved.'],
    report: ['See where the week went', 'Time per day and per project, on one page'],
    calendar: ['Your week, laid out like a calendar', 'Every entry sits at the time it really happened'],
    todos: ['Know how long each task takes', 'Priority, due date, time spent and work notes together'],
    entries: ['Turn your notes into a daily report', 'Search, filter, then copy the summary as Markdown'],
  },
};

const browser = await launch({ now: NOW, serve: ({ url }, response) => {
  if (url === '/icon.png') return response.end(readFileSync(join(root, 'extension/icons/icon128.png')));
  response.setHeader('content-type', 'text/html; charset=utf-8');
  response.end(readFileSync(join(root, 'scripts/screenshots/stage.html')));
} });
try {
  const { evaluate, capture, openTab, extensionPage } = browser;
  const { data, timer } = demo();
  await browser.store(data);
  const shots = {};

  const { session } = await openTab(extensionPage('src/options/options.html'), { width: 1152, height: 642, scale: 2 });
  const shoot = async (name, code) => { await evaluate(session, code); await wait(300); shots[name] = await capture(session); };
  const scrollTo = (selector, gap) => `scrollTo(0, document.querySelector('${selector}').getBoundingClientRect().top + scrollY - ${gap});`;
  await shoot('report', `document.querySelector('[data-tab=report]').click(); ${scrollTo('.report-panel-donut', 12)}`);
  await shoot('calendar', `document.querySelector('[data-review-mode=calendar]').click(); ${scrollTo('.report-panel-review', 12)}`);
  await shoot('todos', `document.querySelector('[data-tab=todos]').click(); ${scrollTo('#tdFilter', 14)}`);
  await shoot('entries', `document.querySelector('[data-tab=entries]').click(); ${scrollTo('.tabs', 20)}`);

  await browser.store({ timer: timer(83.75) });
  const popup = await openTab(extensionPage('src/popup/popup.html'), { width: 380, height: 584, scale: 2.4 });
  shots.timer = await capture(popup.session);

  const stage = await openTab('http://stage.example/');
  for (const [lang, copy] of Object.entries(COPY)) {
    mkdirSync(join(root, 'docs/images', lang), { recursive: true });
    for (const [name, [title, text]] of Object.entries(copy)) {
      const src = `data:image/png;base64,${shots[name].toString('base64')}`;
      await evaluate(stage.session, `show(${JSON.stringify({ kind: name === 'timer' ? 'popup' : 'wide', title, text, src })})`);
      const file = join(root, 'docs/images', lang, `${name}.png`);
      writeFileSync(file, await capture(stage.session));
      console.log(file);
    }
  }
  mkdirSync(join(root, 'docs/images/promo'), { recursive: true });
  const popupShot = `data:image/png;base64,${shots.timer.toString('base64')}`;
  for (const [size, width, height] of [['small', 440, 280], ['marquee', 1400, 560]]) {
    const { session: tile } = await openTab('http://stage.example/', { width, height });
    await evaluate(tile, `promo(${JSON.stringify({ size, src: popupShot })})`);
    const file = join(root, 'docs/images/promo', `${size}-${width}x${height}.png`);
    writeFileSync(file, await capture(tile));
    console.log(file);
  }
  if (browser.errors.length) throw new Error(browser.errors.join('\n'));
} catch (error) { console.error(error.message); process.exitCode = 1; }
finally { await browser.close(); }
process.exit();
