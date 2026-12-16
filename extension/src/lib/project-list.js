/**
 * 專案清單要畫哪些列。tree 是 flattenTree 的結果（深度優先、帶 depth）。
 * 沒有搜尋時，收合的專案底下整棵不列；搜尋時不管收合，列出符合的專案，連同祖先（看得出位置）和後代。
 */
export function projectListRows(tree, { collapsed = new Set(), query = '' } = {}) {
  const needle = String(query ?? '').trim().toLocaleLowerCase();
  const rows = tree.map((project, index) => {
    const hasChildren = (tree[index + 1]?.depth ?? 0) > project.depth;
    return { ...project, hasChildren, open: hasChildren && (Boolean(needle) || !collapsed.has(project.id)) };
  });

  if (!needle) {
    let hiddenBelow = Infinity;
    return rows.filter((row) => {
      if (row.depth > hiddenBelow) return false;
      hiddenBelow = row.hasChildren && !row.open ? row.depth : Infinity;
      return true;
    });
  }

  const keep = new Set();
  const ancestors = [];
  let matchedDepth = Infinity;
  for (const row of rows) {
    ancestors.length = row.depth;
    if (row.depth <= matchedDepth) matchedDepth = Infinity;
    if (row.name.toLocaleLowerCase().includes(needle)) {
      ancestors.forEach((ancestor) => keep.add(ancestor.id));
      matchedDepth = Math.min(matchedDepth, row.depth);
    }
    if (matchedDepth !== Infinity) keep.add(row.id);
    ancestors.push(row);
  }
  return rows.filter((row) => keep.has(row.id));
}
