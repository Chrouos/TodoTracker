import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readOptionsSource } from './options-source.mjs';

const html = await readFile(new URL('../src/options/options.html', import.meta.url), 'utf8');
const options = await readOptionsSource();

assert.match(html, /id="tdParent"/, 'Todo 表單應提供上層任務選擇');
assert.match(options, /parentId:/, '儲存 Todo 時應保留上層任務');
assert.match(options, /flattenTodoTree/, 'Todo 清單應使用任務樹排序');

console.log('task hierarchy contract passed');
