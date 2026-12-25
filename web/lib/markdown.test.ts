import assert from 'node:assert/strict';
import { markdownToHtml } from './markdown.ts';

const html = markdownToHtml('# 標題\n\n**完成**\n\n- 一\n- 二\n\n`code`');
assert.match(html, /<h1>標題<\/h1>/);
assert.match(html, /<strong>完成<\/strong>/);
assert.match(html, /<ul>[\s\S]*<li>一<\/li>[\s\S]*<\/ul>/);
assert.match(html, /<code>code<\/code>/);
assert.ok(!markdownToHtml('<script>alert(1)</script>').includes('<script>'));

// 網址與程式碼裡的底線、星號不能被當成粗體
assert.ok(markdownToHtml('[a](https://x.com/foo__bar__baz)').includes('href="https://x.com/foo__bar__baz"'));
assert.ok(markdownToHtml('`__init__` 與 **粗 `a*b*` 體**').includes('<code>__init__</code> 與 <strong>粗 <code>a*b*</code> 體</strong>'));
assert.ok(markdownToHtml('[**粗**](https://x.com/)').includes('><strong>粗</strong></a>'));
