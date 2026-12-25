import test from 'node:test';
import assert from 'node:assert/strict';
import { markdownToHTML, shouldShowMarkdownToggle } from './markdown.js';

test('renders headings as h1 elements', () => {
  assert.equal(markdownToHTML('# Heading'), '<h1>Heading</h1>');
});

test('renders consecutive unordered items in one ul', () => {
  assert.equal(
    markdownToHTML('- First\n- Second'),
    '<ul><li>First</li><li>Second</li></ul>',
  );
});

test('renders consecutive ordered items in one ol', () => {
  assert.equal(
    markdownToHTML('1. First\n2. Second'),
    '<ol><li>First</li><li>Second</li></ol>',
  );
});

test('renders blockquotes as blockquote elements', () => {
  assert.equal(markdownToHTML('> Quoted text'), '<blockquote>Quoted text</blockquote>');
});

test('renders fenced code and escapes code content', () => {
  assert.equal(
    markdownToHTML('```js\nconst value = <tag>;\n```'),
    '<pre><code>const value = &lt;tag&gt;;</code></pre>',
  );
});

test('escapes raw HTML in normal content and inline code', () => {
  assert.equal(
    markdownToHTML('<script>alert(1)</script> and `<tag>`'),
    '<p>&lt;script&gt;alert(1)&lt;/script&gt; and <code>&lt;tag&gt;</code></p>',
  );
});

test('keeps Markdown syntax literal inside inline code', () => {
  assert.equal(
    markdownToHTML('`**literal**`'),
    '<p><code>**literal**</code></p>',
  );
});

test('renders a fenced code block after up to three leading spaces', () => {
  assert.equal(
    markdownToHTML('   ```\n<literal>\n   ```'),
    '<pre><code>&lt;literal&gt;</code></pre>',
  );
});

test('renders markdown tables with aligned cells and inline markdown', () => {
  assert.equal(
    markdownToHTML('| Name | Hours | Note |\n| :--- | ---: | :---: |\n| **API** | 2h | `fast` |'),
    '<table><thead><tr><th style="text-align:left">Name</th><th style="text-align:right">Hours</th><th style="text-align:center">Note</th></tr></thead><tbody><tr><td style="text-align:left"><strong>API</strong></td><td style="text-align:right">2h</td><td style="text-align:center"><code>fast</code></td></tr></tbody></table>',
  );
});

test('escapes table cells and pads short rows', () => {
  assert.equal(
    markdownToHTML('| A | B |\n| --- | --- |\n| <x> |'),
    '<table><thead><tr><th style="text-align:left">A</th><th style="text-align:left">B</th></tr></thead><tbody><tr><td style="text-align:left">&lt;x&gt;</td><td style="text-align:left"></td></tr></tbody></table>',
  );
});

test('only shows the toggle when the note is textually and visually long', () => {
  assert.equal(shouldShowMarkdownToggle('15:34 等待中', 240, 180), false);
  assert.equal(shouldShowMarkdownToggle('x'.repeat(121), 240, 180), true);
  assert.equal(shouldShowMarkdownToggle('x'.repeat(121), 200, 180), false);
});

// 網址與程式碼裡的底線、星號不能被當成粗體
assert.ok(markdownToHTML('[a](https://x.com/foo__bar__baz)').includes('href="https://x.com/foo__bar__baz"'));
assert.ok(markdownToHTML('`__init__` 與 **粗 `a*b*` 體**').includes('<code>__init__</code> 與 <strong>粗 <code>a*b*</code> 體</strong>'));
assert.ok(markdownToHTML('[**粗**](https://x.com/)').includes('><strong>粗</strong></a>'));
