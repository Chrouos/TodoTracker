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
