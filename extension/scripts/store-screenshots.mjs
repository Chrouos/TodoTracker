// Renders the Chrome Web Store images from the real extension with demo data:
// five captioned screenshots (1280x800) per language, and the two promo tiles.
// Usage: node extension/scripts/store-screenshots.mjs   (requires Google Chrome)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, root, wait } from './chrome.mjs';
import { NOW, seed } from './demo-data.mjs';

const OUT = join(root, 'extension/store-assets');
const COPY = {
  'zh-TW': {
    '1-popup': ['按一下，\n開始計時', '選專案與 Todo，邊做邊記。\n停下來，紀錄就存好了。'],
    '2-report': ['這週的時間，花在哪裡', '每天、每個專案各花多少時間，一頁看完'],
    '3-share': ['時間分給了哪些專案', '依專案與標籤拆開，點一下就能篩選'],
    '4-todos': ['該先做什麼，打開就看得到', '逾期和今天到期的排在最前面，已花的時間也一起列出'],
    '5-calendar': ['計畫和實際，放在同一張週曆', '拖曳就能調整計畫，計時紀錄會自動出現'],
  },
  en: {
    '1-popup': ['One click\nstarts the timer', 'Pick a project and a Todo.\nTake notes as you work.\nStop, and it is all saved.'],
    '2-report': ['See where the week went', 'Time per day and per project, on one page'],
    '3-share': ['Which projects got your time', 'Split by project and tag. Click one to filter'],
    '4-todos': ['Know what to do first', 'Overdue and due-today Todos come first, with the time already spent'],
    '5-calendar': ['Plans and tracked time, side by side', 'Drag to adjust a plan. Tracked work appears on its own'],
  },
};

async function render(locale) {
  const browser = await launch({ now: NOW, locale, serve: ({ url }, response) => {
    const icon = url === '/icon.png';
    if (!icon) response.setHeader('content-type', 'text/html; charset=utf-8');
    response.end(readFileSync(join(root, icon ? 'extension/icons/icon128.png' : 'extension/scripts/store-stage.html')));
  } });
  try {
    const { evaluate, capture, openTab, extensionPage } = browser;
    await browser.store(seed(locale));
    const shots = {};
    const { session } = await openTab(extensionPage('src/options/options.html'), { width: 1152, height: 642, scale: 2, settle: 1200 });
    const shoot = async (name, code) => { await evaluate(session, code); await wait(600); shots[name] = await capture(session); };
    const scrollTo = (selector, gap) => `scrollTo(0, document.querySelector('${selector}').getBoundingClientRect().top + scrollY - ${gap});`;
    await shoot('2-report', `document.querySelector('[data-range="week"]').click(); ${scrollTo('#tabs', 14)}`);
    await shoot('3-share', `document.querySelectorAll('[data-collapse="rep-tags"], [data-collapse="rep-tracker"]').forEach((heading) => heading.click())`);
    await shoot('3-share', scrollTo('#projectShare', 24));
    await shoot('4-todos', `document.querySelector('[data-tab="todos"]').click(); ${scrollTo('#tabs', 14)}`);
    await evaluate(session, `document.querySelector('[data-tab="calendar"]').click()`); await wait(600);
    await shoot('5-calendar', `document.querySelector('.cal-time-scroll').scrollTop = 8.5 * 64; ${scrollTo('#tabs', 10)}`);
    const popup = await openTab(extensionPage('src/popup/popup.html'), { width: 380, height: 600, scale: 2.4, settle: 1000 });
    shots['1-popup'] = await capture(popup.session);

    const uri = (name) => `data:image/png;base64,${shots[name].toString('base64')}`;
    const save = async (folder, file, tab) => {
      mkdirSync(join(OUT, folder), { recursive: true });
      writeFileSync(join(OUT, folder, file), await capture(tab));
      console.log(join(OUT, folder, file));
    };
    const stage = await openTab('http://stage.example/');
    for (const [name, [title, text]] of Object.entries(COPY[locale])) {
      await evaluate(stage.session, `show(${JSON.stringify({ kind: name === '1-popup' ? 'popup' : 'wide', title, text, src: uri(name) })})`);
      await save('screenshots', `${name}-${locale.toLowerCase()}.png`, stage.session);
    }
    // 宣傳圖塊不分語言，用商店預設的英文介面
    if (locale === 'en') {
      for (const [size, width, height] of [['small', 440, 280], ['marquee', 1400, 560]]) {
        const tile = await openTab('http://stage.example/', { width, height });
        await evaluate(tile.session, `promo(${JSON.stringify({ size, src: uri('1-popup') })})`);
        await save('promo', `${size}-${width}x${height}.png`, tile.session);
      }
    }
    if (browser.errors.length) throw new Error(browser.errors.join('\n'));
  } finally { await browser.close(); }
}

const results = await Promise.allSettled(Object.keys(COPY).map(render));
for (const { reason } of results) if (reason) { console.error(reason.message); process.exitCode = 1; }
process.exit();
