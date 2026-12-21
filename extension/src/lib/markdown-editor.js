import { renderMarkdown } from './markdown.js';
import { replaceTextareaSource } from './markdown-dom.js';
import {
  activeToolbarState,
  formatSourceSelection,
  toggleTaskSource,
} from './markdown-live-preview.js';
import { autoGrow } from './autogrow.js';

const DEFAULT_MODE = 'toolbar';

export function normalizeMarkdownEditorMode(mode) {
  return mode === 'source' ? 'source' : DEFAULT_MODE;
}

export function serializeTaskCheckboxToggle(markdown, pathLabel) {
  if (!/^\d+(?:\.\d+)+$/.test(String(pathLabel ?? ''))) return String(markdown ?? '');
  return toggleTaskSource(markdown, String(pathLabel).split('.').map(Number));
}

export function restoreTextareaFromEditor(marker, wrapper, textarea) {
  wrapper.replaceWith(textarea);
  marker.remove();
}

function bindDoubleEnterSubmit(textarea, onEmptyParagraphEnter) {
  if (!onEmptyParagraphEnter) return () => {};
  let expectedCaretOffset = null;
  const disarm = () => { expectedCaretOffset = null; };
  const onKeyDown = (event) => {
    const plainEnter = event.key === 'Enter'
      && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey
      && !event.repeat && !event.isComposing && event.keyCode !== 229;
    const collapsed = textarea.selectionStart === textarea.selectionEnd;
    if (!plainEnter || !collapsed) { disarm(); return; }
    const caret = textarea.selectionStart;
    const fences = textarea.value.slice(0, caret).match(/^```[^`\n]*$/gm)?.length ?? 0;
    if (fences % 2 === 1) { disarm(); return; }
    const atEmptyLine = caret > 0
      && textarea.value[caret - 1] === '\n'
      && (caret === textarea.value.length || textarea.value[caret] === '\n');
    if (expectedCaretOffset === caret && atEmptyLine) {
      event.preventDefault();
      disarm();
      onEmptyParagraphEnter();
      return;
    }
    expectedCaretOffset = caret + 1;
  };
  const onInput = (event) => {
    const insertedEnter = ['insertLineBreak', 'insertParagraph'].includes(event.inputType)
      && textarea.selectionStart === expectedCaretOffset
      && textarea.selectionStart === textarea.selectionEnd;
    if (!insertedEnter) disarm();
  };
  textarea.addEventListener('keydown', onKeyDown);
  textarea.addEventListener('input', onInput);
  textarea.addEventListener('select', disarm);
  textarea.addEventListener('pointerdown', disarm);
  textarea.addEventListener('mousedown', disarm);
  textarea.addEventListener('compositionstart', disarm);
  return () => {
    textarea.removeEventListener('keydown', onKeyDown);
    textarea.removeEventListener('input', onInput);
    textarea.removeEventListener('select', disarm);
    textarea.removeEventListener('pointerdown', disarm);
    textarea.removeEventListener('mousedown', disarm);
    textarea.removeEventListener('compositionstart', disarm);
  };
}

function mountSimpleMarkdownEditor(textarea, onChange, onEmptyParagraphEnter, options = {}) {
  const parent = textarea.parentNode;
  const marker = document.createComment('markdown-editor');
  const wrapper = document.createElement('div');
  wrapper.className = `markdown-editor is-simple${options.mode === 'source' ? ' is-source' : ''}`;
  wrapper.dataset.editorMode = options.mode === 'source' ? 'source' : 'toolbar';
  parent.insertBefore(marker, textarea);
  parent.insertBefore(wrapper, textarea);
  wrapper.appendChild(textarea);
  textarea.hidden = false;
  textarea.classList.toggle('markdown-text-source', true);
  textarea.wrap = 'soft';

  const toolbar = document.createElement('div');
  toolbar.className = 'markdown-editor-toolbar';
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', 'Markdown');
  const commands = [
    ['bold', '粗體'],
    ['heading', '標題'],
    ['unordered-list', '清單'],
    ['link', '連結'],
    ['italic', '斜體'],
    ['ordered-list', '編號清單'],
    ['todo', '待辦清單'],
    ['quote', '引用'],
    ['code', '程式碼區塊'],
    ['table', '表格'],
    ['rule', '分隔線'],
  ];
  const insertCommands = new Set(['code', 'table', 'rule']);
  const more = document.createElement('details');
  more.className = 'markdown-editor-more';
  const summary = document.createElement('summary');
  summary.textContent = options.translate?.('more') ?? '更多';
  const menu = document.createElement('div');
  menu.className = 'markdown-editor-more-menu';
  more.append(summary, menu);
  for (const [index, [command, label]] of commands.entries()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.markdownCommand = command;
    button.textContent = options.translate?.(command) ?? label;
    button.title = button.textContent;
    button.setAttribute('aria-label', button.textContent);
    if (!insertCommands.has(command)) button.setAttribute('aria-pressed', 'false');
    (index < 4 ? toolbar : menu).appendChild(button);
  }
  toolbar.appendChild(more);
  const wrapButton = document.createElement('button');
  wrapButton.type = 'button';
  wrapButton.dataset.markdownWrap = 'true';
  wrapButton.textContent = options.translate?.('wrap') ?? '自動換行';
  wrapButton.title = options.translate?.('wrapHint') ?? '關閉後可橫向捲動，方便閱讀寬表格';
  wrapButton.setAttribute('aria-pressed', 'true');
  toolbar.appendChild(wrapButton);
  const previewButton = document.createElement('button');
  previewButton.type = 'button';
  previewButton.className = 'markdown-editor-preview-toggle';
  previewButton.dataset.markdownPreviewToggle = 'true';
  previewButton.textContent = options.translate?.('preview') ?? '預覽';
  previewButton.title = 'Ctrl/⌘+E';
  previewButton.setAttribute('aria-pressed', 'false');
  previewButton.hidden = options.preview === false;
  toolbar.appendChild(previewButton);
  wrapper.insertBefore(toolbar, textarea);
  const preview = document.createElement('div');
  preview.className = 'markdown-text-preview markdown-preview';
  preview.hidden = true;
  preview.tabIndex = -1;
  wrapper.appendChild(preview);
  let previewSource = '';
  const renderPreview = () => {
    previewSource = textarea.value;
    preview.innerHTML = renderMarkdown(previewSource, { interactiveTasks: true });
  };
  const setPreview = (open, { focus = true } = {}) => {
    const hadFocus = wrapper.contains(document.activeElement);
    preview.hidden = !open;
    textarea.hidden = open;
    wrapper.dataset.preview = String(open);
    previewButton.textContent = open ? options.translate?.('edit') ?? '繼續編輯' : options.translate?.('preview') ?? '預覽';
    previewButton.setAttribute('aria-pressed', String(open));
    if (open) {
      preview.dataset.wrap = textarea.wrap;
      renderPreview();
      // 工具列或快捷鍵切換時把焦點留在預覽，才能再按快捷鍵切回；點擊外部則不搶焦點
      if (hadFocus) preview.focus({ preventScroll: true });
    } else {
      fit();
      if (focus) textarea.focus();
    }
    more.open = false;
  };
  const requestPreview = () => {
    if (options.onPreviewRequest) options.onPreviewRequest();
    else if (options.preview !== false) setPreview(true);
  };

  let savedStart = null;
  let savedEnd = null;
  let composing = false;
  const fit = autoGrow(textarea, { min: options.min ?? 160, max: Infinity });
  const updateToolbar = () => {
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const lineStart = start === 0 ? 0 : textarea.value.lastIndexOf('\n', start - 1) + 1;
    const lineEnd = textarea.value.indexOf('\n', end);
    const state = activeToolbarState(textarea.value, start, end);
    const blockState = activeToolbarState(textarea.value.slice(lineStart, lineEnd < 0 ? undefined : lineEnd), 0, 0);
    const stateKeys = { heading: 'heading', 'unordered-list': 'unorderedList', 'ordered-list': 'orderedList', todo: 'task', quote: 'quote' };
    commands.forEach(([command]) => {
      if (insertCommands.has(command)) return;
      const pressed = stateKeys[command] ? blockState[stateKeys[command]] : state[command];
      toolbar.querySelector(`[data-markdown-command="${command}"]`)?.setAttribute('aria-pressed', String(Boolean(pressed)));
    });
  };
  const onInput = () => {
    updateToolbar();
    if (!preview.hidden) renderPreview();
    onChange?.(textarea.value);
  };
  const commit = (value, selectionStart, selectionEnd) => {
    if (!replaceTextareaSource(textarea, value)) {
      textarea.value = value;
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }
    textarea.focus();
    textarea.setSelectionRange(selectionStart, selectionEnd);
    more.open = false;
    updateToolbar();
  };
  const applyCommand = (command, start = textarea.selectionStart, end = textarea.selectionEnd) => {
    if (options.mode === 'simple' && command === 'bold' && start === end) {
      commit(`${textarea.value.slice(0, start)}** **${textarea.value.slice(end)}`, start + 2, start + 3);
      return;
    }
    const mapped = { todo: 'task', code: 'code-block' }[command] ?? command;
    const result = formatSourceSelection(textarea.value, start, end, mapped);
    commit(result.source, result.selectionStart, result.selectionEnd);
  };
  const onMouseDown = (event) => {
    const button = event.target.closest?.('button');
    if (!button) return;
    savedStart = textarea.selectionStart;
    savedEnd = textarea.selectionEnd;
    event.preventDefault();
  };
  const onClick = (event) => {
    if (event.target.closest?.('[data-markdown-preview-toggle]')) {
      setPreview(preview.hidden);
      savedStart = null;
      savedEnd = null;
      return;
    }
    if (event.target.closest?.('[data-markdown-wrap]')) {
      textarea.wrap = textarea.wrap === 'off' ? 'soft' : 'off';
      wrapButton.setAttribute('aria-pressed', String(textarea.wrap !== 'off'));
      fit();
      textarea.focus();
      savedStart = null;
      savedEnd = null;
      return;
    }
    const button = event.target.closest?.('[data-markdown-command]');
    if (!button) return;
    event.preventDefault();
    const start = savedStart ?? textarea.selectionStart;
    const end = savedEnd ?? textarea.selectionEnd;
    applyCommand(button.dataset.markdownCommand, start, end);
    savedStart = null;
    savedEnd = null;
  };
  const onPreviewClick = (event) => {
    if (event.target.closest?.('a') || event.target.closest?.('input')) return;
    setPreview(false);
  };
  const onPreviewChange = (event) => {
    const path = event.target.dataset?.markdownTaskPath;
    if (!/^\d+(?:\.\d+)+$/.test(path ?? '')) return;
    textarea.value = toggleTaskSource(textarea.value, path.split('.').map(Number));
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  };
  // 吃掉這次 Esc，外層（例如筆記編輯框）看到 defaultPrevented 就不會跟著關
  const closeMoreOnEscape = (event) => {
    if (event.key !== 'Escape' || !more.open) return false;
    event.preventDefault();
    more.open = false;
    return true;
  };
  const onToolbarKeyDown = (event) => {
    if (closeMoreOnEscape(event)) textarea.focus();
  };
  const onKeyDown = (event) => {
    if (composing || event.isComposing || event.keyCode === 229) return;
    if (closeMoreOnEscape(event)) return;
    if (isPreviewShortcut(event)) {
      event.preventDefault();
      requestPreview();
      return;
    }
    const command = { b: 'bold', i: 'italic', k: 'link' }[event.key?.toLowerCase()];
    if (!command || !(event.ctrlKey || event.metaKey) || event.altKey) return;
    event.preventDefault();
    applyCommand(command);
  };
  const onPreviewKeyDown = (event) => {
    if (!isPreviewShortcut(event)) return;
    event.preventDefault();
    setPreview(false);
  };
  // 版面會在預覽後改變高度，等 click 才切換，避免按鈕在放開滑鼠前被推走；
  // 用 pointerdown 記下起點，從編輯區拖曳選字到外面放開時不會誤觸
  let outsidePress = false;
  const onDocumentPointerDown = (event) => {
    outsidePress = wrapper.contains(document.activeElement) && !wrapper.contains(event.target);
  };
  const onDocumentClick = (event) => {
    const pressedOutside = outsidePress;
    outsidePress = false;
    if (wrapper.isConnected === false) { removeDocumentListeners(); return; }
    // 外部按鈕若攔下 mousedown 保留焦點（例如插入內容），代表仍在編輯
    if (!pressedOutside || wrapper.contains(event.target) || wrapper.contains(document.activeElement) || !preview.hidden) return;
    if (textarea.value.trim()) requestPreview();
  };
  const removeDocumentListeners = () => {
    document.removeEventListener('pointerdown', onDocumentPointerDown, true);
    document.removeEventListener('click', onDocumentClick, true);
  };
  const onComposition = (event) => { composing = event.type === 'compositionstart'; };
  document.addEventListener('pointerdown', onDocumentPointerDown, true);
  document.addEventListener('click', onDocumentClick, true);
  preview.addEventListener('keydown', onPreviewKeyDown);
  toolbar.addEventListener('mousedown', onMouseDown);
  toolbar.addEventListener('click', onClick);
  toolbar.addEventListener('keydown', onToolbarKeyDown);
  preview.addEventListener('click', onPreviewClick);
  preview.addEventListener('change', onPreviewChange);
  textarea.addEventListener('input', onInput);
  textarea.addEventListener('keydown', onKeyDown);
  textarea.addEventListener('select', updateToolbar);
  textarea.addEventListener('keyup', updateToolbar);
  textarea.addEventListener('mouseup', updateToolbar);
  textarea.addEventListener('compositionstart', onComposition);
  textarea.addEventListener('compositionend', onComposition);
  const removeDoubleEnterSubmit = bindDoubleEnterSubmit(textarea, onEmptyParagraphEnter);
  updateToolbar();

  return {
    destroy() {
      removeDocumentListeners();
      preview.removeEventListener('keydown', onPreviewKeyDown);
      toolbar.removeEventListener('mousedown', onMouseDown);
      toolbar.removeEventListener('click', onClick);
      toolbar.removeEventListener('keydown', onToolbarKeyDown);
      preview.removeEventListener('click', onPreviewClick);
      preview.removeEventListener('change', onPreviewChange);
      fit.destroy();
      textarea.removeEventListener('input', onInput);
      textarea.removeEventListener('keydown', onKeyDown);
      textarea.removeEventListener('select', updateToolbar);
      textarea.removeEventListener('keyup', updateToolbar);
      textarea.removeEventListener('mouseup', updateToolbar);
      textarea.removeEventListener('compositionstart', onComposition);
      textarea.removeEventListener('compositionend', onComposition);
      textarea.classList.toggle('markdown-text-source', false);
      textarea.hidden = false;
      removeDoubleEnterSubmit();
      restoreTextareaFromEditor(marker, wrapper, textarea);
    },
    focus() { if (preview.hidden) textarea.focus(); else setPreview(false); },
    sync() {
      fit();
      updateToolbar();
      // 表單載入別筆內容或清空時回到編輯，不留下舊內容或空白預覽
      if (!preview.hidden && (!textarea.value.trim() || textarea.value !== previewSource)) setPreview(false, { focus: false });
    },
    insertText(text) {
      if (!text) return;
      if (!preview.hidden) setPreview(false);
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      commit(`${textarea.value.slice(0, start)}${text}${textarea.value.slice(end)}`, start + text.length, start + text.length);
    },
    getValue() { return textarea.value; },
    getSelectionContext() { return { value: textarea.value, offset: textarea.selectionStart }; },
  };
}

export function isPreviewShortcut(event) {
  return Boolean(event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key?.toLowerCase() === 'e';
}

/**
 * Edit the original textarea directly so forms and external callers always
 * receive the unmodified source.
 */
export function mountMarkdownEditor(textarea, options = {}) {
  if (!textarea?.parentNode) throw new TypeError('mountMarkdownEditor requires a connected textarea');
  return mountSimpleMarkdownEditor(textarea, options.onChange, options.onEmptyParagraphEnter, options);
}
