/**
 * charts.js — 純 SVG 圖表，回傳字串直接塞 innerHTML。
 * 沒有任何相依套件。視覺遵守 DESIGN.md：零陰影、hairline 格線、圓角 0。
 */

import { fmtHM } from './time.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function trendEmpty() {
  return '<div class="empty">沒有可顯示的資料</div>';
}

function trendY(seconds, maxSeconds, top, height) {
  return top + (1 - (maxSeconds ? seconds / maxSeconds : 0)) * height;
}

function trendColor(level) {
  return ['#fafafa', '#dfeef5', '#9ccde5', '#5fb5dc', '#2d8fbe'][level];
}

/** 每天的工時是各自獨立的總數，所以畫成長條；連成線或面積會看起來像兩天之間有漸變 */
export function stackedBarsSVG(data) {
  if (!data?.dates?.length || !data.series?.length) return trendEmpty();

  const W = 760, H = 260, PL = 48, PR = 18, PT = 24, PB = 34, GAP = 2;
  const iw = W - PL - PR, ih = H - PT - PB;
  const count = data.dates.length;
  const peak = Math.max(...data.dailyTotals, 0);
  const hours = Math.max(1, Math.ceil(peak / 3600));
  const gridStep = Math.ceil(hours / 4);
  const maxHours = Math.ceil(hours / gridStep) * gridStep;
  const y = (seconds) => trendY(seconds, maxHours * 3600, PT, ih);
  const band = iw / count;
  const barWidth = Math.min(28, Math.max(1, band * 0.64));
  const center = (index) => PL + (index + 0.5) * band;

  let grid = '';
  for (let h = 0; h <= maxHours; h += gridStep) {
    grid += `<line x1="${PL}" x2="${W - PR}" y1="${y(h * 3600)}" y2="${y(h * 3600)}" stroke="var(--hairline)" stroke-width="1"></line>
      <text x="${PL - 8}" y="${y(h * 3600) + 4}" text-anchor="end" class="axis-label">${h}h</text>`;
  }

  const tops = data.dates.map(() => 0);
  const bars = data.series.map((series) => series.values.map((value, index) => {
    if (!value) return '';
    const bottom = y(tops[index]);
    // 每段之間留一條底色細縫，相近的專案顏色才分得開
    const gap = tops[index] ? GAP : 0;
    tops[index] += value;
    const top = y(tops[index]);
    const height = Math.max(1, bottom - top - gap);
    return `<rect class="trend-segment" data-project-id="${esc(series.id)}" x="${(center(index) - barWidth / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${height.toFixed(1)}" fill="${esc(series.color)}"></rect>`;
  }).join('')).join('');

  // 天數少時每天都標總時數；天數多會擠在一起，只標最高的那天
  const peakIndex = data.dailyTotals.indexOf(peak);
  const totals = data.dailyTotals.map((total, index) =>
    (total && (count <= 10 || index === peakIndex)
      ? `<text x="${center(index).toFixed(1)}" y="${(y(total) - 7).toFixed(1)}" text-anchor="middle" class="trend-total">${esc(fmtHM(total))}</text>`
      : '')).join('');

  const every = Math.max(1, Math.ceil(count / 8));
  const labels = data.dates.map((date, index) =>
    (index % every === 0
      ? `<text x="${center(index).toFixed(1)}" y="${H - 10}" text-anchor="middle" class="axis-label">${esc(date.slice(5))}</text>`
      : '')).join('');
  const zones = data.dates.map((date, index) => {
    const details = data.detailsByDate[index] || [];
    const detailText = details.map((item) => `${item.name} ${fmtHM(item.seconds)}`).join(' · ');
    return `<rect class="trend-hover-zone" data-trend-date="${esc(date)}" x="${(PL + index * band).toFixed(1)}" y="${PT}" width="${band.toFixed(1)}" height="${ih}" fill="transparent" tabindex="0"><title>${esc(date)} · ${fmtHM(data.dailyTotals[index])}${detailText ? ` · ${esc(detailText)}` : ''}</title></rect>`;
  }).join('');

  return `<svg class="project-trend-svg" viewBox="0 0 ${W} ${H}" width="100%" style="display:block" role="img" aria-label="每日專案工時堆疊長條圖">
    ${grid}${bars}${totals}${zones}${labels}
  </svg>`;
}

export function heatmapSVG(data) {
  if (!data?.dates?.length || !data.series?.length) return trendEmpty();

  const labelW = 150, colW = Math.max(72, Math.min(132, 610 / data.dates.length));
  const W = labelW + colW * data.dates.length + 16;
  const rowH = 34, headerH = 24, H = headerH + rowH * data.series.length + 8;
  const maxCell = Math.max(1, data.maxCellSeconds || 0);
  const x = (index) => labelW + index * colW;
  const cells = data.series.map((series, row) => {
    const y = headerH + row * rowH;
    const label = `<text x="8" y="${y + 21}" class="heatmap-label">${esc(series.name)}</text>`;
    const columns = data.dates.map((date, index) => {
      const value = series.values[index] || 0;
      const level = value === 0 ? 0 : Math.min(4, Math.max(1, Math.ceil((value / maxCell) * 4)));
      const total = data.dailyTotals[index] || 0;
      const pct = total ? Math.round((value / total) * 100) : 0;
      return `<g class="heatmap-cell" data-project-id="${esc(series.id)}" data-trend-date="${esc(date)}" tabindex="0">
        <rect x="${x(index) + 2}" y="${y + 2}" width="${colW - 4}" height="${rowH - 4}" rx="2" fill="${trendColor(level)}"></rect>
        <text x="${x(index) + colW / 2}" y="${y + 21}" text-anchor="middle" class="heatmap-cell-text${value ? ' has-value' : ''}">${value ? esc(fmtHM(value)) : '—'}</text>
        <title>${esc(date)} · ${esc(series.name)} · ${esc(fmtHM(value))} · ${pct}%</title>
      </g>`;
    }).join('');
    return label + columns;
  }).join('');
  const headers = data.dates.map((date, index) =>
    `<text x="${x(index) + colW / 2}" y="16" text-anchor="middle" class="axis-label">${esc(date.slice(5))}</text>`).join('');

  return `<svg class="project-heatmap-svg" viewBox="0 0 ${W} ${H}" width="100%" style="display:block;min-width:${W}px" role="img" aria-label="專案每日工時 Heatmap">
    ${headers}${cells}
  </svg>`;
}
