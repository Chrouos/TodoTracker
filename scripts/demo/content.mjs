// 截圖與影片共用的示範資料：用擴充內建的展示資料，時間固定，重拍結果一致。
import { buildDemoData } from '../../extension/src/lib/demo-data.js';

export const NOW = new Date(2026, 7, 21, 20, 30); // 週五晚上，一週的資料都在畫面上
const ago = (min) => new Date(+NOW - min * 60e3).toISOString();

export function demo() {
  const { version, exportedAt, ...data } = buildDemoData({ now: NOW });
  const task = data.tasks.find((t) => t.status === 'doing');
  return {
    data, task,
    timer: (minutes, extra = {}) => ({
      entryId: 'demo-running', clientEntryId: 'demo-running', startedAt: ago(minutes),
      projectId: task.projectId, taskId: task.id, description: '整理快速操作流程',
      notes: '19:12 先畫出三個關鍵節點\n19:40 開始計時移到第一層\n20:05 補上空白狀態的文案', tagIds: [data.tags[0].id], idlePeriods: [], ...extra,
    }),
    ago,
  };
}
