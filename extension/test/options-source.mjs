// 管理頁的程式拆在 options.js 和各分頁模組（schedules.js、todos.js…），
// 用原始碼檢查行為的測試要把它們當成一份來看。
import { readFile, readdir } from 'node:fs/promises';

const dir = new URL('../src/options/', import.meta.url);

export async function readOptionsSource() {
  const names = (await readdir(dir)).filter((name) => name.endsWith('.js')).sort((a, b) => (a === 'options.js' ? -1 : b === 'options.js' ? 1 : a.localeCompare(b)));
  return (await Promise.all(names.map((name) => readFile(new URL(name, dir), 'utf8')))).join('\n');
}
