/** Replace only the changed source range as one native undo transaction. */
export function replaceTextareaSource(textarea: HTMLTextAreaElement, nextValue: string): boolean {
  const previous = textarea.value;
  if (previous === nextValue) return true;
  if (textarea.hidden || typeof textarea.ownerDocument.execCommand !== 'function') return false;
  let start = 0;
  while (start < previous.length && start < nextValue.length && previous[start] === nextValue[start]) start += 1;
  let beforeEnd = previous.length;
  let afterEnd = nextValue.length;
  while (beforeEnd > start && afterEnd > start && previous[beforeEnd - 1] === nextValue[afterEnd - 1]) {
    beforeEnd -= 1;
    afterEnd -= 1;
  }
  textarea.focus();
  textarea.setSelectionRange(start, beforeEnd);
  try {
    // Chromium's native insert command preserves textarea undo history.
    return textarea.ownerDocument.execCommand('insertText', false, nextValue.slice(start, afterEnd))
      && textarea.value === nextValue;
  } catch {
    return false;
  }
}
