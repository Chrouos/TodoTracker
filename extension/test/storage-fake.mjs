/**
 * 假 chrome.storage.local 共用的小工具：跟真的一樣接受單一 key、key 陣列或 null。
 * 時間紀錄按月存在 entries:YYYY-MM，測試要看存了什麼就用 storedEntries()。
 */
export function pick(storage, key) {
  if (key == null) return { ...storage };
  const keys = Array.isArray(key) ? key : [key];
  return Object.fromEntries(keys.filter((k) => k in storage).map((k) => [k, storage[k]]));
}

export function drop(storage, key) {
  for (const k of [].concat(key)) delete storage[k];
}

/** 存在 storage 裡的全部紀錄（按月或舊版單一 key 都看得懂），依月份排序 */
export function storedEntries(storage) {
  if (!Array.isArray(storage.entryMonths)) return storage.entries || [];
  return storage.entryMonths.flatMap((month) => storage[`entries:${month}`] || []);
}

/** 直接放一批紀錄進去（用舊版單一 key 的格式，順便驗證讀得到舊資料） */
export function seedEntries(storage, entries) {
  for (const key of Object.keys(storage)) if (key === 'entryMonths' || key.startsWith('entries:')) delete storage[key];
  storage.entries = entries;
}
