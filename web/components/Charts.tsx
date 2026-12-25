'use client';

/**
 * 純 SVG 圖表，沒有任何相依套件。
 * 視覺遵守 DESIGN.md：零陰影、hairline 格線、等寬字、圓角 0。
 */

import { fmtHM, fmtClock, type Timeline } from '@/lib/time';
import type { Entry } from '@/lib/types';

/* ---------------- 甜甜圈：專案時間分配 ---------------- */

export type Slice = { key: string; name: string; color: string; seconds: number };

export function DonutChart({ data, size = 220 }: { data: Slice[]; size?: number }) {
  const total = data.reduce((s, d) => s + d.seconds, 0);
  const R = 74;
  const SW = 26;
  const C = 2 * Math.PI * R;
  const gap = data.length > 1 ? 2 : 0;

  let acc = 0;
  const arcs = data.map((d) => {
    const raw = total ? (d.seconds / total) * C : 0;
    const len = Math.max(0, raw - gap);
    const el = (
      <circle
        key={d.key}
        cx={100} cy={100} r={R}
        fill="none"
        stroke={d.color}
        strokeWidth={SW}
        strokeDasharray={`${len} ${C - len}`}
        strokeDashoffset={-acc}
        transform="rotate(-90 100 100)"
      />
    );
    acc += raw;
    return el;
  });

  return (
    <svg viewBox="0 0 200 200" width={size} height={size} role="img" aria-label="專案時間分配">
      <circle cx={100} cy={100} r={R} fill="none" stroke="var(--surface-card)" strokeWidth={SW} />
      {arcs}
      <text x={100} y={97} textAnchor="middle"
        style={{ fontSize: 22, fontWeight: 700, fill: 'var(--text-ink)', fontVariantNumeric: 'tabular-nums' }}>
        {fmtHM(total)}
      </text>
      <text x={100} y={116} textAnchor="middle" style={{ fontSize: 11, fill: 'var(--text-mute)' }}>
        總時數
      </text>
    </svg>
  );
}

/* ---------------- 時間軸：像日曆週檢視 ---------------- */

export function TimelineChart({ tl, meta }: {
  tl: Timeline;
  meta: (e: Entry) => { color: string; label: string };
}) {
  const { days, minMin, maxMin } = tl;

  // 上下各留半小時，對齊到整點
  const from = Math.max(0, Math.floor((minMin - 30) / 60) * 60);
  const to = Math.min(1440, Math.ceil((maxMin + 30) / 60) * 60);
  const span = Math.max(60, to - from);

  const PL = 46, PR = 8, PT = 24, PB = 8;
  const colW = Math.max(48, Math.min(120, 640 / Math.max(1, days.length)));
  const W = PL + PR + colW * days.length;
  const hours = span / 60;
  const pxPerHour = hours <= 8 ? 46 : hours <= 14 ? 34 : 26;
  const ih = hours * pxPerHour;
  const H = PT + ih + PB;

  const y = (min: number) => PT + ((min - from) / span) * ih;

  const gridLines = [];
  for (let m = from; m <= to; m += 60) gridLines.push(m);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: 'block', maxWidth: W }}
      role="img" aria-label="每日時間軸">
      {gridLines.map((m) => (
        <g key={m}>
          <line x1={PL} x2={W - PR} y1={y(m)} y2={y(m)} stroke="var(--hairline)" strokeWidth={1} />
          <text x={PL - 8} y={y(m) + 4} textAnchor="end"
            style={{ fontSize: 11, fill: 'var(--text-mute)', fontVariantNumeric: 'tabular-nums' }}>
            {String(m / 60).padStart(2, '0')}:00
          </text>
        </g>
      ))}
      <line x1={W - PR} x2={W - PR} y1={PT} y2={PT + ih} stroke="var(--hairline)" strokeWidth={1} />

      {days.map((d, i) => {
        const x0 = PL + i * colW;
        return (
          <g key={d.date}>
            <line x1={x0} x2={x0} y1={PT} y2={PT + ih} stroke="var(--hairline)" strokeWidth={1} />
            <text x={x0 + colW / 2} y={PT - 8} textAnchor="middle"
              style={{ fontSize: 11, fill: 'var(--text-mute)', fontVariantNumeric: 'tabular-nums' }}>
              {d.date.slice(5)}
            </text>
            {d.blocks.map((b, k) => {
              const m = meta(b.entry);
              const laneW = (colW - 4) / b.lanes;
              const bx = x0 + 2 + b.lane * laneW;
              const by = y(b.s);
              const bh = Math.max(3, y(b.e) - y(b.s));
              const showText = bh >= 16 && laneW >= 40;
              return (
                <g key={`${b.entry.id}-${k}`}>
                  <rect x={bx} y={by} width={laneW - 2} height={bh}
                    fill={m.color} fillOpacity={0.16} stroke={m.color} strokeWidth={1} />
                  {showText && (
                    // 內層 svg 會裁掉超出色塊的字，中英文寬度不同也不會溢出
                    <svg x={bx} y={by} width={laneW - 4} height={bh}>
                      <text x={4} y={12} style={{ fontSize: 10, fill: 'var(--text-ink)' }}>{m.label}</text>
                    </svg>
                  )}
                  <title>{`${m.label}\n${fmtClock(b.entry.startedAt)}–${fmtClock(b.entry.endedAt!)}`}</title>
                </g>
              );
            })}
          </g>
        );
      })}
    </svg>
  );
}

/* ---------------- 長條圖：每日趨勢 ---------------- */

export type Point = { date: string; seconds: number };

/** 每天的工時是各自獨立的總數，所以畫成長條；連成線會看起來像兩天之間有漸變 */
export function DailyBarChart({ data }: { data: Point[] }) {
  const W = 720, H = 240, PL = 46, PR = 14, PT = 24, PB = 30;
  const iw = W - PL - PR;
  const ih = H - PT - PB;

  const peak = Math.max(...data.map((d) => d.seconds), 0);
  // 上限取間隔的倍數，格線才會落在整點
  const hours = Math.max(1, Math.ceil(peak / 3600));
  const step = Math.ceil(hours / 4);
  const ticks = Math.ceil(hours / step);
  const maxH = ticks * step;

  const band = iw / Math.max(1, data.length);
  const barW = Math.min(28, Math.max(1, band * 0.64));
  const center = (i: number) => PL + (i + 0.5) * band;
  const y = (s: number) => PT + (1 - s / (maxH * 3600)) * ih;

  // 天數多時標籤會擠在一起，總時數只標最高的那天
  const peakIndex = data.findIndex((d) => d.seconds === peak);
  const every = Math.max(1, Math.ceil(data.length / 8));

  return (
    <svg className="daily-bars" viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: 'block' }}
      role="img" aria-label="每日時數長條圖">
      {Array.from({ length: ticks + 1 }, (_, k) => (
        <g key={k}>
          <line x1={PL} x2={W - PR} y1={y(k * step * 3600)} y2={y(k * step * 3600)}
            stroke="var(--hairline)" strokeWidth={1} />
          <text x={PL - 8} y={y(k * step * 3600) + 4} textAnchor="end"
            style={{ fontSize: 11, fill: 'var(--text-mute)', fontVariantNumeric: 'tabular-nums' }}>
            {k * step}h
          </text>
        </g>
      ))}

      {data.map((d, i) => (
        <g key={d.date} className="daily-bar">
          {/* 整欄都能 hover，不必對準細長條 */}
          <rect className="daily-bar-zone" x={PL + i * band} y={PT} width={band} height={ih} />
          {d.seconds > 0 && (
            <rect x={center(i) - barW / 2} y={y(d.seconds)} width={barW}
              height={Math.max(1, PT + ih - y(d.seconds))} fill="var(--ink)" />
          )}
          {d.seconds > 0 && (data.length <= 10 || i === peakIndex) && (
            <text x={center(i)} y={y(d.seconds) - 7} textAnchor="middle"
              style={{ fontSize: 11, fontWeight: 700, fill: 'var(--text-ink)', fontVariantNumeric: 'tabular-nums',
                paintOrder: 'stroke', stroke: 'var(--canvas)', strokeWidth: 4 }}>
              {fmtHM(d.seconds)}
            </text>
          )}
          {i % every === 0 && (
            <text x={center(i)} y={H - 10} textAnchor="middle"
              style={{ fontSize: 11, fill: 'var(--text-mute)', fontVariantNumeric: 'tabular-nums' }}>
              {d.date.slice(5)}
            </text>
          )}
          <title>{`${d.date} · ${fmtHM(d.seconds)}`}</title>
        </g>
      ))}
    </svg>
  );
}
