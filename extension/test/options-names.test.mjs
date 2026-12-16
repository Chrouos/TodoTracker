// 管理頁拆成好幾個模組後，最容易出錯的是漏帶名稱（某個 helper 留在 options.js 沒注入）
// 或在宣告前就用到 const（TDZ）。這兩種只有走到那條路徑才會爆，所以用 tsc 靜態找。
// 需要 web/ 裝好的 typescript；沒有就跳過（CI 的 web job 會跑）。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const tsc = `${root}web/node_modules/.bin/tsc`;
const dir = `${root}extension/src/options/`;

test('options modules reference no undefined names', { skip: !existsSync(tsc) && 'typescript is not installed in web/' }, () => {
  const files = readdirSync(dir).filter((name) => name.endsWith('.js')).map((name) => dir + name);
  let output = '';
  try {
    execFileSync(tsc, ['--allowJs', '--checkJs', '--noEmit', '--skipLibCheck', '--target', 'es2022', '--module', 'es2022',
      '--moduleResolution', 'bundler', '--lib', 'es2023,dom,dom.iterable', '--typeRoots', `${root}web/node_modules/@types`, '--types', 'chrome', ...files],
    { cwd: root, encoding: 'utf8', stdio: 'pipe' });
  } catch (error) {
    output = `${error.stdout}${error.stderr}`;
  }
  // 2304/2552：找不到名稱；2448/2454：宣告前使用。其他型別警告不在這個測試的範圍
  const problems = output.split('\n').filter((line) => /error TS(2304|2552|2448|2454)/.test(line) && !line.includes('katex.mjs'));
  assert.deepEqual(problems, []);
});
