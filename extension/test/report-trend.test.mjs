import assert from 'node:assert/strict';
import {
  buildProjectTrendData,
  buildProjectDetailData,
} from '../src/lib/project-trend.js';
import { heatmapSVG, stackedBarsSVG } from '../src/lib/charts.js';

const projects = [
  { id: 'project-a', parentId: null, name: '專案 A', color: '#61b5dc' },
  { id: 'project-a-child', parentId: 'project-a', name: '子專案 A', color: '#ff9c9f' },
  { id: 'project-b', parentId: null, name: '專案 B', color: '#252323' },
];
const entries = [
  { id: 'a-direct', projectId: 'project-a', startedAt: '2026-08-10T09:00:00Z', seconds: 3600 },
  { id: 'a-child', projectId: 'project-a-child', startedAt: '2026-08-10T10:00:00Z', seconds: 7200 },
  { id: 'b', projectId: 'project-b', startedAt: '2026-08-11T09:00:00Z', seconds: 1800 },
  { id: 'unclassified', projectId: null, startedAt: '2026-08-10T13:00:00Z', seconds: 900 },
];
const tasks = [
  { id: 'task-child', projectId: 'project-a-child', title: '子專案工作', status: 'doing' },
  { id: 'task-done', projectId: 'project-a', title: '已完成工作', status: 'done' },
];

const data = buildProjectTrendData({
  entries,
  projects,
  dates: ['2026-08-10', '2026-08-11'],
  durationSec: (entry) => entry.seconds,
});

assert.deepEqual(data.dates, ['2026-08-10', '2026-08-11']);
assert.deepEqual(data.dailyTotals, [11700, 1800]);
assert.equal(data.series.find((series) => series.id === 'project-a').values[0], 10800);
assert.equal(data.series.find((series) => series.id === null).values[0], 900);
const detail = buildProjectDetailData({
  entries: [
    ...entries,
    { id: 'task-entry', projectId: null, taskId: 'task-child', startedAt: '2026-08-11T10:00:00Z', seconds: 1800 },
  ],
  projects,
  tasks,
  projectId: 'project-a',
  dates: ['2026-08-10', '2026-08-11'],
  durationSec: (entry) => entry.seconds,
});
assert.equal(detail.totalSeconds, 12600);
assert.equal(detail.totalEntries, 3);
assert.deepEqual(detail.dailyTotals, [10800, 1800]);
assert.equal(detail.tasksDone, 1);
assert.equal(detail.tasksTotal, 2);

const stacked = stackedBarsSVG(data);
const heatmap = heatmapSVG(data);
assert.match(stacked, /role="img"/);
assert.match(stacked, /data-trend-date="2026-08-10"/);
assert.match(stacked, /<title>/);
const bars = [...stacked.matchAll(/<rect class="trend-segment" data-project-id="([^"]*)" x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"/g)]
  .map(([, id, ...box]) => ({ id, box: box.map(Number) }));
assert.equal(bars.length, data.series.flatMap((series) => series.values).filter(Boolean).length, 'a project without time that day should not be drawn');
for (const x of new Set(bars.map((bar) => bar.box[0]))) {
  const stack = bars.filter((bar) => bar.box[0] === x).map((bar) => bar.box);
  assert.ok(Math.abs(stack[0][1] + stack[0][3] - 226) < 0.2, 'the first segment should sit on the baseline');
  for (let i = 1; i < stack.length; i += 1) {
    assert.ok(Math.abs(stack[i - 1][1] - (stack[i][1] + stack[i][3]) - 2) < 0.2, 'segments should be stacked with a thin gap');
  }
}
assert.equal([...stacked.matchAll(/class="trend-total"/g)].length, 2, 'each day should show its total');
assert.match(heatmap, /role="img"/);
assert.match(heatmap, /data-trend-date="2026-08-11"/);
assert.match(heatmap, /data-project-id="project-a"/);
assert.match(heatmap, /專案 A/);

const empty = buildProjectTrendData({
  entries: [], projects, dates: [], durationSec: () => 0,
});
assert.match(stackedBarsSVG(empty), /沒有可顯示的資料/);
assert.match(heatmapSVG(empty), /沒有可顯示的資料/);

console.log('report trend contract passed');
