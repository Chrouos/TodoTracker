/** 專案筆記的呈現順序：置頂的一組、其餘時間軸一組，兩組都新的在上；query 不分大小寫比對內文 */
export function orderProjectNotes(notes, query = '') {
  const needle = String(query ?? '').trim().toLocaleLowerCase();
  const sorted = [...(notes || [])].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  const matches = needle ? sorted.filter((note) => String(note.text || '').toLocaleLowerCase().includes(needle)) : sorted;
  return {
    pinned: matches.filter((note) => note.pinned),
    timeline: matches.filter((note) => !note.pinned),
    total: sorted.length,
    matched: matches.length,
  };
}

// 標題只是第一行的純文字：拿掉行首的標題／引用／清單／勾選記號和行內強調、程式碼、連結語法
function plainTitle(line) {
  return line
    .replace(/^(>\s*)+/, '')
    .replace(/^#{1,6}(\s+|$)/, '')
    .replace(/^([-*+]|\d+[.)])\s+/, '')
    .replace(/^\[[ xX]\]\s+/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|`/g, '')
    .replace(/(^|[^\w*])([*_])(\S(?:.*?\S)?)\2(?=[^\w*]|$)/g, '$1$3')
    .trim();
}

/** 第一個非空行當標題、其餘當內文；第一行是表格列或程式碼圍欄時不當標題，整篇都是內文 */
export function splitNoteTitle(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim());
  if (start < 0) return { title: '', body: '' };
  const first = lines[start].trim();
  if (/^(\||```|~~~)/.test(first)) return { title: '', body: lines.slice(start).join('\n') };
  const rest = lines.slice(start + 1);
  while (rest.length && !rest[0].trim()) rest.shift();
  return { title: plainTitle(first), body: rest.join('\n') };
}
