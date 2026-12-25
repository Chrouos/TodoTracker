/**
 * autogrow.js — textarea 隨內容長高，卡在 min / max 之間。
 * 超過 max 才出現捲軸。
 */

export function autoGrow(el, { min = 72, max = 280 } = {}) {
  if (!el) return () => {};
  el.style.resize = 'none';
  el.style.minHeight = `${min}px`;

  const fit = () => {
    if (!el.offsetParent) return; // 藏著時量到的高度是 0，等出現再量
    el.style.height = 'auto';                    // 先收掉才量得到真實 scrollHeight
    const want = Math.max(min, el.scrollHeight + 2);
    el.style.height = `${Math.min(max, want)}px`;
    el.style.overflowY = want > max ? 'auto' : 'hidden';
  };

  el.addEventListener('input', fit);
  // 從隱藏變成看得到，或寬度變了，都要重量；只看寬度，免得自己改高度又觸發自己
  let width = 0;
  new ResizeObserver(() => {
    if (el.offsetWidth !== width) { width = el.offsetWidth; fit(); }
  }).observe(el);
  fit();
  return fit; // 程式改 value 之後要自己叫一次
}
