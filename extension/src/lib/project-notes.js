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

// 連結先換成這兩個私用區字元包住的文字，行內記號清完後再切開，網址才不會被清掉或改壞
const LINK_OPEN = '\uE000';
const LINK_CLOSE = '\uE001';

// 標題是第一行的純文字加連結：拿掉行首的標題／引用／清單／勾選記號和行內強調、程式碼語法，只留可以點的 http(s) 連結
function titleParts(line) {
  const urls = [];
  const plain = line
    .replace(/[\uE000\uE001]/g, '')
    .replace(/^(>\s*)+/, '')
    .replace(/^#{1,6}(\s+|$)/, '')
    .replace(/^([-*+]|\d+[.)])\s+/, '')
    .replace(/^\[[ xX]\]\s+/, '')
    .replace(/(!?)\[([^\]]*)\]\(([^)]*)\)/g, (_, image, label, url) => {
      if (image || !label.trim() || !/^https?:\/\/\S+$/i.test(url)) return label;
      urls.push(url);
      return `${LINK_OPEN}${label}${LINK_CLOSE}`;
    })
    .replace(/\*\*|__|`/g, '')
    .replace(/(^|[^\w*])([*_])(\S(?:.*?\S)?)\2(?=[^\w*]|$)/g, '$1$3')
    .trim();
  // 用有括號的 regex 切，奇數位就是連結文字，順序和 urls 一致
  return plain.split(/\uE000([^\uE001]*)\uE001/)
    .map((text, index) => (index % 2 ? { text, url: urls[(index - 1) / 2] } : { text }))
    .filter((part) => part.text);
}

/** 第一個非空行當標題、其餘當內文；第一行是表格列或程式碼圍欄時不當標題，整篇都是內文。parts 是標題切成的純文字與連結 */
export function splitNoteTitle(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim());
  if (start < 0) return { title: '', parts: [], body: '' };
  const first = lines[start].trim();
  if (/^(\||```|~~~)/.test(first)) return { title: '', parts: [], body: lines.slice(start).join('\n') };
  const rest = lines.slice(start + 1);
  while (rest.length && !rest[0].trim()) rest.shift();
  const parts = titleParts(first);
  return { title: parts.map((part) => part.text).join(''), parts, body: rest.join('\n') };
}

/** 整篇只有一個連結的筆記，回傳網域給卡片顯示；其他筆記回傳空字串 */
export function linkNoteHost({ parts, body }) {
  if (body || parts.length !== 1 || !parts[0].url) return '';
  try { return new URL(parts[0].url).host; } catch { return ''; }
}
