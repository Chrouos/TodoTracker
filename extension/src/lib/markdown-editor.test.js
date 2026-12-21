import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mountMarkdownEditor,
  normalizeMarkdownEditorMode,
  serializeTaskCheckboxToggle,
  isPreviewShortcut,
  restoreTextareaFromEditor,
} from './markdown-editor.js';

test('normalizes unknown editor settings to the toolbar editor', () => {
  assert.equal(normalizeMarkdownEditorMode('source'), 'source');
  assert.equal(normalizeMarkdownEditorMode('anything-else'), 'toolbar');
});

test('serializes an editor task checkbox change back to Markdown', () => {
  assert.equal(
    serializeTaskCheckboxToggle('- [ ] Open\n- [x] Done', '0.0'),
    '- [x] Open\n- [x] Done',
  );
});

test('toggles a nested task after a sibling normal list without path collisions', () => {
  const markdown = '- Parent\n  - Plain child\n  - [ ] Nested task\n- [ ] Sibling task';
  assert.equal(
    serializeTaskCheckboxToggle(markdown, '0.0.1.0'),
    '- Parent\n  - Plain child\n  - [x] Nested task\n- [ ] Sibling task',
  );
});

test('toggles a quote-list-task item at the canonical editor path', () => {
  const markdown = '> - Parent\n>   - [ ] Nested task';
  assert.equal(
    serializeTaskCheckboxToggle(markdown, '0.0.0.0.0'),
    '> - Parent\n>   - [x] Nested task',
  );
});

test('restores the textarea by replacing the editor wrapper and removing its marker', () => {
  const calls = [];
  const textarea = { id: 'notes' };
  const wrapper = { replaceWith(value) { calls.push(['replaceWith', value]); } };
  const marker = { remove() { calls.push(['remove']); } };
  restoreTextareaFromEditor(marker, wrapper, textarea);
  assert.deepEqual(calls, [['replaceWith', textarea], ['remove']]);
});

class EditorFixtureNode {
  constructor(nodeType, ownerDocument) {
    this.nodeType = nodeType;
    this.ownerDocument = ownerDocument;
    this.parentElement = null;
    this.parentNode = null;
    this.listeners = new Map();
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type, listener) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((entry) => entry !== listener));
  }

  dispatchEvent(event) {
    if (!event.target) event.target = this;
    event.currentTarget = this;
    for (const listener of this.listeners.get(event.type) ?? []) listener.call(this, event);
    if (event.bubbles && !event.propagationStopped) this.parentNode?.dispatchEvent(event);
    return !event.defaultPrevented;
  }

  remove() {
    this.parentNode?.removeChild(this);
  }

  replaceWith(node) {
    const parent = this.parentNode;
    if (!parent) return;
    const index = parent.childNodes.indexOf(this);
    parent.removeChild(this);
    parent.insertBefore(node, parent.childNodes[index] ?? null);
  }
}

class EditorFixtureText extends EditorFixtureNode {
  constructor(value, ownerDocument) {
    super(3, ownerDocument);
    this.nodeValue = String(value);
  }

  get textContent() {
    return this.nodeValue;
  }

  set textContent(value) {
    this.nodeValue = String(value);
  }
}

class EditorFixtureComment extends EditorFixtureNode {
  constructor(value, ownerDocument) {
    super(8, ownerDocument);
    this.nodeValue = value;
  }

  get textContent() {
    return '';
  }
}

class EditorFixtureClassList {
  constructor(element) {
    this.element = element;
  }

  toggle(name, force) {
    const names = new Set(this.element.className.split(/\s+/).filter(Boolean));
    const enabled = force === undefined ? !names.has(name) : force;
    if (enabled) names.add(name);
    else names.delete(name);
    this.element.className = [...names].join(' ');
    return enabled;
  }

  contains(name) {
    return this.element.className.split(/\s+/).includes(name);
  }
}

class EditorFixtureElement extends EditorFixtureNode {
  constructor(tagName, ownerDocument) {
    super(1, ownerDocument);
    this.tagName = tagName.toUpperCase();
    this.childNodes = [];
    this.children = [];
    this.dataset = {};
    this.className = '';
    this.classList = new EditorFixtureClassList(this);
    this.contentEditable = 'inherit';
    this.hidden = false;
    this.value = '';
    this.selectionStart = 0;
    this.selectionEnd = 0;
    this.style = {};
    this.scrollHeight = 140;
  }

  append(...nodes) {
    nodes.forEach((node) => this.insertBefore(
      typeof node === 'string' ? new EditorFixtureText(node, this.ownerDocument) : node,
      null,
    ));
  }

  appendChild(node) {
    this.append(node);
    return node;
  }

  insertBefore(node, reference) {
    node.parentNode?.removeChild(node);
    const index = reference ? this.childNodes.indexOf(reference) : this.childNodes.length;
    const safeIndex = index < 0 ? this.childNodes.length : index;
    node.parentNode = this;
    node.parentElement = this;
    this.childNodes.splice(safeIndex, 0, node);
    this.children = this.childNodes.filter((child) => child.nodeType === 1);
    return node;
  }

  removeChild(node) {
    const index = this.childNodes.indexOf(node);
    if (index < 0) return node;
    this.childNodes.splice(index, 1);
    this.children = this.childNodes.filter((child) => child.nodeType === 1);
    node.parentNode = null;
    node.parentElement = null;
    return node;
  }

  replaceChildren(...nodes) {
    for (const child of [...this.childNodes]) this.removeChild(child);
    this.append(...nodes);
  }

  contains(node) {
    let current = node;
    while (current) {
      if (current === this) return true;
      current = current.parentNode;
    }
    return false;
  }

  get firstChild() {
    return this.childNodes[0] ?? null;
  }

  get textContent() {
    return this.childNodes.map((node) => node.textContent ?? '').join('');
  }

  set textContent(value) {
    this.replaceChildren(...(value ? [new EditorFixtureText(value, this.ownerDocument)] : []));
  }

  setAttribute(name, value) {
    this[name === 'aria-label' ? 'ariaLabel' : name] = String(value);
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector) {
    const matches = [];
    const visit = (node) => {
      for (const child of node.childNodes ?? []) {
        if (child.nodeType === 1 && editorFixtureMatches(child, selector)) matches.push(child);
        visit(child);
      }
    };
    visit(this);
    return matches;
  }

  closest(selector) {
    let current = this;
    while (current) {
      if (current.nodeType === 1 && editorFixtureMatches(current, selector)) return current;
      current = current.parentElement;
    }
    return null;
  }

  focus() {
    this.ownerDocument.activeElement = this;
  }

  setSelectionRange(start, end) {
    this.selectionStart = start;
    this.selectionEnd = end;
  }
}

class EditorFixtureDocument {
  constructor() {
    this.activeElement = null;
    this.listeners = new Map();
  }

  addEventListener(type, listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  removeEventListener(type, listener) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((entry) => entry !== listener));
  }

  dispatch(type, target) {
    for (const listener of this.listeners.get(type) ?? []) listener({ type, target });
  }

  createElement(tagName) {
    return new EditorFixtureElement(tagName, this);
  }

  createTextNode(value) {
    return new EditorFixtureText(value, this);
  }

  createComment(value) {
    return new EditorFixtureComment(value, this);
  }
}

class EditorFixtureEvent {
  constructor(type, options = {}) {
    this.type = type;
    this.bubbles = Boolean(options.bubbles);
    Object.assign(this, options);
  }

  preventDefault() {
    this.defaultPrevented = true;
  }

  stopPropagation() {
    this.propagationStopped = true;
  }
}

function editorFixtureMatches(element, selector) {
  const classMatch = selector.match(/^\.([\w-]+)$/);
  if (classMatch) return element.classList.contains(classMatch[1]);
  const dataMatch = selector.match(/^\[data-([\w-]+)(?:="([^"]+)")?\]$/);
  if (dataMatch) {
    const key = dataMatch[1].replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    return dataMatch[2] === undefined ? key in element.dataset : element.dataset[key] === dataMatch[2];
  }
  return element.tagName === selector.toUpperCase();
}

function editorFixture(markdown = 'First\n\nSecond') {
  const document = new EditorFixtureDocument();
  const host = document.createElement('section');
  const textarea = document.createElement('textarea');
  textarea.value = markdown;
  host.append(textarea);
  const previous = {
    document: globalThis.document,
    Event: globalThis.Event,
    requestAnimationFrame: globalThis.requestAnimationFrame,
  };
  globalThis.document = document;
  globalThis.Event = EditorFixtureEvent;
  globalThis.requestAnimationFrame = (callback) => callback();
  return {
    document,
    host,
    textarea,
    restore() {
      globalThis.document = previous.document;
      globalThis.Event = previous.Event;
      globalThis.requestAnimationFrame = previous.requestAnimationFrame;
    },
  };
}

test('preserves source focus and restores the original textarea on destroy', () => {
  const fixture = editorFixture('Source');
  try {
    const editor = mountMarkdownEditor(fixture.textarea, { mode: 'source' });
    editor.focus();
    assert.equal(fixture.document.activeElement, fixture.textarea);
    assert.equal(fixture.host.querySelector('[data-markdown-editor-root="true"]'), null);

    editor.destroy();
    assert.deepEqual(fixture.host.children, [fixture.textarea]);
    assert.equal(fixture.textarea.parentElement, fixture.host);
  } finally {
    fixture.restore();
  }
});

test('uses source mode for whole-editor and cross-block replacements', () => {
  const whole = editorFixture('First\n\nSecond');
  try {
    const editor = mountMarkdownEditor(whole.textarea, { mode: 'source' });
    whole.textarea.setSelectionRange(0, whole.textarea.value.length);
    editor.insertText('Replacement');
    assert.equal(whole.textarea.value, 'Replacement');
    editor.destroy();
  } finally {
    whole.restore();
  }

  const crossBlock = editorFixture('First\n\nSecond');
  try {
    const editor = mountMarkdownEditor(crossBlock.textarea, { mode: 'source' });
    crossBlock.textarea.setSelectionRange(2, 10);
    editor.insertText('X');
    assert.equal(crossBlock.textarea.value, 'FiXond');
    editor.destroy();
  } finally {
    crossBlock.restore();
  }
});

test('submits on the second consecutive Enter in textarea editor modes', () => {
  for (const mode of ['simple', 'source']) {
    const fixture = editorFixture('Finished work');
    let submits = 0;
    try {
      const editor = mountMarkdownEditor(fixture.textarea, {
        mode,
        onEmptyParagraphEnter: () => { submits += 1; },
      });
      fixture.textarea.setSelectionRange(fixture.textarea.value.length, fixture.textarea.value.length);
      fixture.textarea.dispatchEvent(new EditorFixtureEvent('keydown', { bubbles: true, key: 'Enter' }));
      fixture.textarea.value += '\n';
      fixture.textarea.setSelectionRange(fixture.textarea.value.length, fixture.textarea.value.length);
      fixture.textarea.dispatchEvent(new EditorFixtureEvent('input', { bubbles: true, inputType: 'insertLineBreak' }));
      const secondEnter = new EditorFixtureEvent('keydown', { bubbles: true, key: 'Enter' });
      fixture.textarea.dispatchEvent(secondEnter);

      assert.equal(secondEnter.defaultPrevented, true, `${mode} should prevent a second newline`);
      assert.equal(submits, 1, `${mode} should submit once`);
      editor.destroy();
    } finally {
      fixture.restore();
    }
  }
});

test('does not submit textarea modes after cursor movement, IME, or a newline inside text', () => {
  for (const mode of ['simple', 'source']) {
    const fixture = editorFixture('LeftRight');
    let submits = 0;
    try {
      const editor = mountMarkdownEditor(fixture.textarea, {
        mode,
        onEmptyParagraphEnter: () => { submits += 1; },
      });
      fixture.textarea.setSelectionRange(4, 4);
      fixture.textarea.dispatchEvent(new EditorFixtureEvent('keydown', { bubbles: true, key: 'Enter' }));
      fixture.textarea.value = 'Left\nRight';
      fixture.textarea.setSelectionRange(5, 5);
      fixture.textarea.dispatchEvent(new EditorFixtureEvent('input', { bubbles: true, inputType: 'insertLineBreak' }));
      const middleEnter = new EditorFixtureEvent('keydown', { bubbles: true, key: 'Enter' });
      fixture.textarea.dispatchEvent(middleEnter);
      assert.equal(middleEnter.defaultPrevented, undefined, `${mode} should keep a non-empty line editable`);

      fixture.textarea.dispatchEvent(new EditorFixtureEvent('compositionstart', { bubbles: true }));
      const imeEnter = new EditorFixtureEvent('keydown', { bubbles: true, key: 'Enter', isComposing: true, keyCode: 229 });
      fixture.textarea.dispatchEvent(imeEnter);
      assert.equal(imeEnter.defaultPrevented, undefined, `${mode} should not submit during IME composition`);

      fixture.textarea.dispatchEvent(new EditorFixtureEvent('select', { bubbles: true }));
      fixture.textarea.setSelectionRange(fixture.textarea.value.length, fixture.textarea.value.length);
      const movedEnter = new EditorFixtureEvent('keydown', { bubbles: true, key: 'Enter' });
      fixture.textarea.dispatchEvent(movedEnter);
      assert.equal(movedEnter.defaultPrevented, undefined, `${mode} should re-arm after selection changes`);
      assert.equal(submits, 0);
      editor.destroy();
    } finally {
      fixture.restore();
    }
  }
});

test('does not intercept consecutive Enter when no submit callback is configured', () => {
  const fixture = editorFixture('Regular note');
  try {
    const editor = mountMarkdownEditor(fixture.textarea, { mode: 'simple' });
    fixture.textarea.setSelectionRange(fixture.textarea.value.length, fixture.textarea.value.length);
    fixture.textarea.dispatchEvent(new EditorFixtureEvent('keydown', { bubbles: true, key: 'Enter' }));
    fixture.textarea.value += '\n';
    fixture.textarea.setSelectionRange(fixture.textarea.value.length, fixture.textarea.value.length);
    const secondEnter = new EditorFixtureEvent('keydown', { bubbles: true, key: 'Enter' });
    fixture.textarea.dispatchEvent(secondEnter);

    assert.equal(secondEnter.defaultPrevented, undefined);
    editor.destroy();
  } finally {
    fixture.restore();
  }
});

test('simple mode keeps the textarea and wraps selected Markdown directly', () => {
  const fixture = editorFixture('Text');
  try {
    const editor = mountMarkdownEditor(fixture.textarea, { mode: 'simple' });
    const toolbarButton = fixture.host.querySelector('[data-markdown-command="bold"]');

    fixture.textarea.focus();
    fixture.textarea.setSelectionRange(0, 4);
    toolbarButton.dispatchEvent(new EditorFixtureEvent('mousedown', { bubbles: true }));
    toolbarButton.dispatchEvent(new EditorFixtureEvent('click', { bubbles: true }));

    assert.equal(fixture.textarea.value, '**Text**');
    assert.equal(fixture.textarea.selectionStart, 2);
    assert.equal(fixture.textarea.selectionEnd, 6);
    assert.equal(fixture.host.querySelector('[data-markdown-editor-root="true"]'), null);
    editor.destroy();
  } finally {
    fixture.restore();
  }
});

test('simple mode inserts empty bold markers at the textarea caret', () => {
  const fixture = editorFixture('Text');
  try {
    const editor = mountMarkdownEditor(fixture.textarea, { mode: 'simple' });
    const toolbarButton = fixture.host.querySelector('[data-markdown-command="bold"]');

    fixture.textarea.focus();
    fixture.textarea.setSelectionRange(4, 4);
    toolbarButton.dispatchEvent(new EditorFixtureEvent('mousedown', { bubbles: true }));
    toolbarButton.dispatchEvent(new EditorFixtureEvent('click', { bubbles: true }));

    assert.equal(fixture.textarea.value, 'Text** **');
    assert.equal(fixture.textarea.selectionStart, 6);
    assert.equal(fixture.textarea.selectionEnd, 7);
    editor.destroy();
  } finally {
    fixture.restore();
  }
});

test('toolbar editor edits the whole document without normalizing whitespace on blur', () => {
  const original = '同時請求數    每分鐘處理量\n12            264\n16            305\n\n\n最後一段  \n';
  const fixture = editorFixture(original);
  try {
    const emitted = [];
    const editor = mountMarkdownEditor(fixture.textarea, { mode: 'toolbar', onChange: (value) => emitted.push(value) });
    assert.equal(fixture.textarea.hidden, false, 'the original full-document textarea should be editable');
    editor.focus();
    fixture.textarea.value = `${original}新增一行`;
    fixture.textarea.dispatchEvent(new EditorFixtureEvent('input', { bubbles: true }));
    fixture.textarea.dispatchEvent(new EditorFixtureEvent('focusout', { bubbles: true }));
    assert.equal(editor.getValue(), `${original}新增一行`);
    assert.deepEqual(emitted, [`${original}新增一行`]);
    assert.equal(fixture.host.querySelector('.markdown-editor-active-source'), null);
    editor.destroy();
  } finally { fixture.restore(); }
});

test('toolbar formatting changes only selected text across paragraphs and toggles back', () => {
  const fixture = editorFixture('Before  \n\n\nText\n\nAfter  ');
  try {
    const editor = mountMarkdownEditor(fixture.textarea, { mode: 'toolbar' });
    editor.focus();
    fixture.textarea.setSelectionRange(11, 15);
    const button = fixture.host.querySelector('[data-markdown-command="bold"]');
    button.dispatchEvent(new EditorFixtureEvent('mousedown', { bubbles: true }));
    button.dispatchEvent(new EditorFixtureEvent('click', { bubbles: true }));
    assert.equal(editor.getValue(), 'Before  \n\n\n**Text**\n\nAfter  ');
    button.dispatchEvent(new EditorFixtureEvent('mousedown', { bubbles: true }));
    button.dispatchEvent(new EditorFixtureEvent('click', { bubbles: true }));
    assert.equal(editor.getValue(), 'Before  \n\n\nText\n\nAfter  ');
    editor.destroy();
  } finally { fixture.restore(); }
});

test('toolbar insert actions carry no pressed state while toggles still do', () => {
  for (const markdown of ['| a | b |\n| --- | --- |\n| 1 | 2 |', '---', '```\ncode\n```']) {
    const fixture = editorFixture(markdown);
    try {
      const editor = mountMarkdownEditor(fixture.textarea, { mode: 'toolbar' });
      fixture.textarea.setSelectionRange(0, 0);
      fixture.textarea.dispatchEvent(new EditorFixtureEvent('select', { bubbles: true }));
      for (const command of ['code', 'table', 'rule']) {
        assert.equal(fixture.host.querySelector(`[data-markdown-command="${command}"]`)['aria-pressed'], undefined, `${command} on ${markdown}`);
      }
      assert.equal(fixture.host.querySelector('[data-markdown-command="bold"]')['aria-pressed'], 'false');
      editor.destroy();
    } finally { fixture.restore(); }
  }
});

test('toolbar editor grows with pasted or externally synchronized long notes', () => {
  const fixture = editorFixture('Short');
  try {
    const editor = mountMarkdownEditor(fixture.textarea, { mode: 'toolbar' });
    fixture.textarea.scrollHeight = 900;
    fixture.textarea.value = 'row\n'.repeat(40);
    fixture.textarea.dispatchEvent(new EditorFixtureEvent('input', { bubbles: true }));
    assert.ok(Number.parseFloat(fixture.textarea.style.height) >= 900);
    assert.equal(fixture.textarea.style.overflowY, 'hidden');
    fixture.textarea.scrollHeight = 1200;
    fixture.textarea.value += 'more\n'.repeat(20);
    editor.sync();
    assert.ok(Number.parseFloat(fixture.textarea.style.height) >= 1200);
    editor.destroy();
  } finally { fixture.restore(); }
});

test('toolbar shortcuts format text but leave Enter and IME to native textarea input', () => {
  const fixture = editorFixture('Text');
  try {
    const editor = mountMarkdownEditor(fixture.textarea, { mode: 'toolbar' });
    editor.focus();
    fixture.textarea.setSelectionRange(0, 4);
    const bold = new EditorFixtureEvent('keydown', { bubbles: true, key: 'b', ctrlKey: true });
    fixture.textarea.dispatchEvent(bold);
    assert.equal(editor.getValue(), '**Text**');
    assert.equal(bold.defaultPrevented, true);
    const enter = new EditorFixtureEvent('keydown', { bubbles: true, key: 'Enter' });
    fixture.textarea.dispatchEvent(enter);
    assert.equal(enter.defaultPrevented, undefined);
    const composing = new EditorFixtureEvent('keydown', { bubbles: true, key: 'b', ctrlKey: true, isComposing: true });
    fixture.textarea.dispatchEvent(composing);
    assert.equal(composing.defaultPrevented, undefined);
    assert.equal(editor.getValue(), '**Text**');
    editor.destroy();
  } finally { fixture.restore(); }
});

test('consecutive Enter inside fenced source never submits the note form', () => {
  const fixture = editorFixture('```js\nconst value = 1;');
  let submits = 0;
  try {
    const editor = mountMarkdownEditor(fixture.textarea, { mode: 'toolbar', onEmptyParagraphEnter: () => { submits += 1; } });
    fixture.textarea.setSelectionRange(fixture.textarea.value.length, fixture.textarea.value.length);
    fixture.textarea.dispatchEvent(new EditorFixtureEvent('keydown', { bubbles: true, key: 'Enter' }));
    fixture.textarea.value += '\n';
    fixture.textarea.setSelectionRange(fixture.textarea.value.length, fixture.textarea.value.length);
    fixture.textarea.dispatchEvent(new EditorFixtureEvent('input', { bubbles: true, inputType: 'insertLineBreak' }));
    const secondEnter = new EditorFixtureEvent('keydown', { bubbles: true, key: 'Enter' });
    fixture.textarea.dispatchEvent(secondEnter);
    assert.equal(submits, 0);
    assert.equal(secondEnter.defaultPrevented, undefined);
    editor.destroy();
  } finally { fixture.restore(); }
});

test('keyboard formatting after preview uses the new textarea selection', () => {
  const fixture = editorFixture('One Two');
  try {
    const editor = mountMarkdownEditor(fixture.textarea, { mode: 'toolbar' });
    const preview = fixture.host.querySelector('[data-markdown-preview-toggle]');
    fixture.textarea.setSelectionRange(0, 3);
    preview.dispatchEvent(new EditorFixtureEvent('mousedown', { bubbles: true }));
    preview.dispatchEvent(new EditorFixtureEvent('click', { bubbles: true }));
    preview.dispatchEvent(new EditorFixtureEvent('click', { bubbles: true }));
    fixture.textarea.setSelectionRange(4, 7);
    fixture.host.querySelector('[data-markdown-command="bold"]').dispatchEvent(new EditorFixtureEvent('click', { bubbles: true }));
    assert.equal(editor.getValue(), 'One **Two**');
    editor.destroy();
  } finally { fixture.restore(); }
});

function clickOutside(fixture, target) {
  fixture.document.dispatch('pointerdown', target);
  fixture.document.activeElement = target;
  fixture.document.dispatch('click', target);
}

test('clicking outside a focused editor opens the preview and clicking the preview edits again', () => {
  const fixture = editorFixture('**Note**');
  try {
    const outside = fixture.document.createElement('button');
    const editor = mountMarkdownEditor(fixture.textarea, { mode: 'toolbar' });
    const wrapper = fixture.host.querySelector('.markdown-editor');
    const preview = fixture.host.querySelector('.markdown-text-preview');
    clickOutside(fixture, outside);
    assert.equal(preview.hidden, true, 'an editor the user is not in stays as it is');
    fixture.textarea.focus();
    clickOutside(fixture, fixture.textarea);
    assert.equal(preview.hidden, true, 'clicks inside the editor keep editing');
    clickOutside(fixture, outside);
    assert.equal(preview.hidden, false);
    assert.equal(wrapper.dataset.preview, 'true');
    preview.dispatchEvent(new EditorFixtureEvent('click', { bubbles: true, target: preview }));
    assert.equal(preview.hidden, true);
    assert.equal(fixture.document.activeElement, fixture.textarea);
    editor.destroy();
  } finally { fixture.restore(); }
});

test('click-outside preview skips empty notes, selection drags and destroyed editors', () => {
  const fixture = editorFixture('   ');
  try {
    const outside = fixture.document.createElement('button');
    const editor = mountMarkdownEditor(fixture.textarea, { mode: 'toolbar' });
    const preview = fixture.host.querySelector('.markdown-text-preview');
    fixture.textarea.focus();
    clickOutside(fixture, outside);
    assert.equal(preview.hidden, true, 'an empty note keeps its placeholder visible');
    fixture.textarea.value = 'Text';
    fixture.textarea.focus();
    fixture.document.dispatch('pointerdown', fixture.textarea);
    fixture.document.dispatch('click', outside);
    assert.equal(preview.hidden, true, 'dragging a selection out of the textarea is not an outside click');
    fixture.document.dispatch('pointerdown', outside);
    fixture.document.dispatch('click', outside);
    assert.equal(preview.hidden, true, 'a button that keeps focus in the textarea is still editing');
    editor.destroy();
    assert.deepEqual(fixture.document.listeners.get('click'), []);
    assert.deepEqual(fixture.document.listeners.get('pointerdown'), []);
  } finally { fixture.restore(); }
});

test('Ctrl+E and Cmd+E toggle the preview without triggering on other keys', () => {
  assert.equal(isPreviewShortcut({ key: 'e', ctrlKey: true }), true);
  assert.equal(isPreviewShortcut({ key: 'E', metaKey: true }), true);
  assert.equal(isPreviewShortcut({ key: 'e' }), false);
  assert.equal(isPreviewShortcut({ key: 'e', ctrlKey: true, shiftKey: true }), false);
  const fixture = editorFixture('Note');
  try {
    const editor = mountMarkdownEditor(fixture.textarea, { mode: 'toolbar' });
    const preview = fixture.host.querySelector('.markdown-text-preview');
    fixture.textarea.focus();
    const open = new EditorFixtureEvent('keydown', { key: 'e', ctrlKey: true });
    fixture.textarea.dispatchEvent(open);
    assert.equal(open.defaultPrevented, true);
    assert.equal(preview.hidden, false);
    assert.equal(fixture.document.activeElement, preview);
    preview.dispatchEvent(new EditorFixtureEvent('keydown', { key: 'e', ctrlKey: true }));
    assert.equal(preview.hidden, true);
    assert.equal(fixture.document.activeElement, fixture.textarea);
    editor.destroy();
  } finally { fixture.restore(); }
});

test('an editor with an external preview hands click-outside and shortcut requests to its owner', () => {
  const fixture = editorFixture('Note');
  try {
    let requests = 0;
    const outside = fixture.document.createElement('button');
    const editor = mountMarkdownEditor(fixture.textarea, { mode: 'toolbar', preview: false, onPreviewRequest: () => { requests += 1; } });
    fixture.textarea.focus();
    clickOutside(fixture, outside);
    fixture.textarea.dispatchEvent(new EditorFixtureEvent('keydown', { key: 'e', ctrlKey: true }));
    assert.equal(requests, 2);
    assert.equal(fixture.host.querySelector('.markdown-text-preview').hidden, true);
    editor.destroy();
  } finally { fixture.restore(); }
});

test('sync returns to editing without stealing focus when a form loads other or empty notes', () => {
  const fixture = editorFixture('Saved note');
  try {
    const outside = fixture.document.createElement('button');
    const editor = mountMarkdownEditor(fixture.textarea, { mode: 'toolbar' });
    const preview = fixture.host.querySelector('.markdown-text-preview');
    fixture.textarea.focus();
    clickOutside(fixture, outside);
    outside.focus();
    editor.sync();
    assert.equal(preview.hidden, false, 'the same notes stay in preview');
    fixture.textarea.value = '';
    editor.sync();
    assert.equal(preview.hidden, true);
    assert.equal(fixture.document.activeElement, outside);
    editor.destroy();
  } finally { fixture.restore(); }
});
