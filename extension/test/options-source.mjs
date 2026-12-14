// 管理頁的程式拆在 options.js 和各分頁模組（schedules.js、todos.js…），
// 用原始碼檢查行為的測試要把它們當成一份來看。
// 模組透過 getter 讀 options.js 的狀態（getState() 就是 S），這裡換回原名，測試照原本的寫法比對。
import { readFile, readdir } from 'node:fs/promises';

const dir = new URL('../src/options/', import.meta.url);
const GETTERS = {
  'getState()': 'S', 'getLocale()': 'currentLocale', 'getRange()': 'range', 'getRangeOffset()': 'rangeOffset',
  'getReportFilter()': 'reportFilter', 'getTodoFocusId()': 'todoFocusId',
};

export async function readOptionsSource() {
  const names = (await readdir(dir)).filter((name) => name.endsWith('.js')).sort((a, b) => (a === 'options.js' ? -1 : b === 'options.js' ? 1 : a.localeCompare(b)));
  let source = (await Promise.all(names.map((name) => readFile(new URL(name, dir), 'utf8')))).join('\n');
  for (const [getter, name] of Object.entries(GETTERS)) source = source.split(getter).join(name);
  return source;
}
