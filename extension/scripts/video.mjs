// 用真的擴充做介紹影片（1920×1080、30 fps）。需要 Google Chrome 與 ffmpeg。
// 用法：node extension/scripts/video.mjs [zh|en] [輸出資料夾] [--frames=已錄好的資料夾] [--stills=1000,5000]
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { launch, root } from './chrome.mjs';
import { record } from './video/record.mjs';
import { soundtrack } from './video/soundtrack.mjs';

const FPS = 30, WORKERS = 3;
const args = process.argv.slice(2), option = (name) => args.find((arg) => arg.startsWith(`--${name}=`))?.split('=')[1];
const [lang = 'zh', folder = join(root, 'extension/store-assets/video')] = args.filter((arg) => !arg.startsWith('--'));
if (!['zh', 'en'].includes(lang)) { console.error('用法：node extension/scripts/video.mjs [zh|en] [輸出資料夾]'); process.exit(1); }
if (spawnSync('ffmpeg', ['-version']).status !== 0) { console.error('找不到 ffmpeg'); process.exit(1); }
const output = resolve(folder), work = mkdtempSync(join(tmpdir(), 'todotracker-video-'));
mkdirSync(output, { recursive: true });

let browser;
try {
  const frames = option('frames') ? resolve(option('frames')) : join(work, 'frames');
  if (!existsSync(join(frames, 'clips.json'))) { console.log('錄製擴充畫面'); await record(frames, lang === 'zh' ? 'zh-TW' : 'en'); }

  browser = await launch({ extension: false, serve: ({ url }, response) => {
    const path = new URL(url, 'http://stage.example').pathname;
    const file = path === '/' ? join(root, 'extension/scripts/video/stage.html') : path.startsWith('/frames/') ? join(frames, basename(path)) : path === '/icon.png' ? join(root, 'extension/icons/icon128.png') : null;
    if (!file || !existsSync(file)) { response.statusCode = 404; return response.end(); }
    if (path === '/') response.setHeader('content-type', 'text/html; charset=utf-8');
    else response.setHeader('cache-control', 'max-age=3600');
    response.end(readFileSync(file));
  } });
  const openStage = async () => {
    const { session } = await browser.openTab(`http://stage.example/?lang=${lang}`, { width: 1920, height: 1080, settle: 800 });
    return { session, cues: await browser.evaluate(session, 'stage.setup()') };
  };
  // 每一格只由時間決定，重畫結果一樣；機器太忙而逾時就再試
  const draw = async (session, t, file, tries = 5) => {
    try { await drawOnce(session, t, file); } catch (error) {
      if (tries <= 1 || !/no answer/.test(error.message)) throw error;
      await draw(session, t, file, tries - 1);
    }
  };
  const drawOnce = async (session, t, file) => { await browser.evaluate(session, `stage.render(${t})`); writeFileSync(file, await browser.capture(session, { format: 'jpeg', quality: 95, optimizeForSpeed: true })); };
  const first = await openStage(), stills = option('stills');
  if (stills) {
    for (const t of stills.split(',')) await draw(first.session, Number(t), join(output, `${lang}-${t.padStart(6, '0')}.jpg`));
    console.log(JSON.stringify(first.cues));
  } else {
    const count = Math.round(first.cues.total / 1000 * FPS), share = Math.ceil(count / WORKERS);
    const tabs = [first]; while (tabs.length < WORKERS) tabs.push(await openStage());
    console.log(`${lang}：畫 ${count} 格`);
    await Promise.all(tabs.map(async ({ session }, worker) => {
      for (let i = worker * share; i < Math.min(count, (worker + 1) * share); i++) await draw(session, i * 1000 / FPS, join(work, `${String(i).padStart(5, '0')}.jpg`));
    }));
    writeFileSync(join(work, 'sound.wav'), soundtrack(first.cues));
    const target = join(output, `todotracker-${lang}.mp4`);
    const encoded = spawnSync('ffmpeg', ['-v', 'error', '-y', '-framerate', String(FPS), '-i', join(work, '%05d.jpg'), '-i', join(work, 'sound.wav'),
      '-vf', 'format=gbrp,scale=out_range=tv:out_color_matrix=bt709,format=yuv420p', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
      '-af', 'loudnorm=I=-16:TP=-1.5', '-ar', '48000', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-shortest', target], { encoding: 'utf8' });
    if (encoded.status !== 0) throw new Error(encoded.stderr);
    console.log(target);
  }
  if (browser.errors.length) throw new Error(browser.errors.join('\n'));
} catch (error) { console.error(error.message); process.exitCode = 1; }
finally { await browser?.close(); rmSync(work, { recursive: true, force: true }); }
process.exit();
