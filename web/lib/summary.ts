import { fmtHM, fmtClock, fmtDate, durationSec } from './time';
import { clipEntryToRange } from './report';
import { pathOf } from './tree';
import { entriesByTask, taskMetrics, leadLabel } from './tasks';
import type { Entry, Project, Task } from './types';

/**
 * 把時間紀錄與工作紀錄整理成 Markdown。
 * 跟 extension/src/lib/summary.js 是同一套邏輯與格式。
 */
export function buildSummary({
  dates, entries, projects, tasks = [], includeTodos = true,
}: {
  dates: string[];
  entries: Entry[];
  projects: Project[];
  tasks?: Task[];
  includeTodos?: boolean;
}): string {
  // 跨午夜的紀錄只取落在每一天的片段，跟報表與 extension 一致。
  // 每筆只走自己涵蓋、又在輸出範圍內的那幾天，不必逐天掃全部紀錄
  const sorted = [...dates].sort();
  const from = dayStart(sorted[0]).getTime();
  const to = dayStart(sorted.at(-1), 1).getTime();
  const rowsByDate = new Map(dates.map((date) => [date, [] as Entry[]]));
  for (const e of entries) {
    if (!e.endedAt || e.deletedAt) continue;
    const start = Date.parse(e.startedAt);
    const end = Date.parse(e.endedAt);
    if (!(end > start) || end <= from || start >= to) continue;
    const first = new Date(start < from ? from : start);
    for (let i = 0; ; i++) {
      const day = new Date(first.getFullYear(), first.getMonth(), first.getDate() + i);
      if (day.getTime() >= end || day.getTime() >= to) break;
      const rows = rowsByDate.get(fmtDate(day));
      const part = rows && clipEntryToRange(e, day, new Date(first.getFullYear(), first.getMonth(), first.getDate() + i + 1));
      if (part) rows.push(part);
    }
  }
  // 完成日看 completedAt；完成後再改備註會動到 updatedAt。舊資料沒有 completedAt 才退回
  const todosByDate = new Map<string, Task[]>();
  for (const t of includeTodos ? tasks : []) {
    if (t.status !== 'done') continue;
    const date = fmtDate(t.completedAt || t.updatedAt || '');
    const list = todosByDate.get(date);
    if (list) list.push(t);
    else todosByDate.set(date, [t]);
  }
  const taskById = new Map(tasks.map((t) => [t.id, t]));
  const byTask = entriesByTask(entries);
  const pathNames = new Map<string, string>();
  const projectPath = (id: string) => {
    if (!pathNames.has(id)) pathNames.set(id, pathOf(projects, id).join(' / '));
    return pathNames.get(id)!;
  };
  const out: string[] = [];

  for (const date of dates) {
    const rows = [...rowsByDate.get(date)!].sort((a, b) => (a.startedAt < b.startedAt ? -1 : 1));
    const finishedTodos = todosByDate.get(date) ?? [];

    if (!rows.length && !finishedTodos.length) continue;

    const total = rows.reduce((s, e) => s + durationSec(e), 0);
    out.push(`## ${date} 工作總結`, '', `總時數 **${fmtHM(total)}** · ${rows.length} 筆`, '');

    const groups = new Map<string, Entry[]>();
    for (const e of rows) {
      const key = e.projectId ?? '__none__';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(e);
    }

    const ordered = [...groups.entries()]
      .map(([key, list]) => ({
        list,
        seconds: list.reduce((s, e) => s + durationSec(e), 0),
        name: key === '__none__' ? '未分類' : projectPath(key) || '未分類',
      }))
      .sort((a, b) => b.seconds - a.seconds);

    for (const g of ordered) {
      out.push(`### ${g.name} — ${fmtHM(g.seconds)}`, '');
      for (const e of g.list) {
        const task = e.taskId ? taskById.get(e.taskId) : undefined;
        const title = e.description || task?.title || '（無描述）';
        out.push(`- **${fmtClock(e.startedAt)}–${fmtClock(e.endedAt!)}** ${title} · ${fmtHM(durationSec(e))}`);
        for (const line of String(e.notes ?? '').split('\n')) {
          const t = line.trim();
          if (t) out.push(`  - ${t}`);
        }
      }
      out.push('');
    }

    if (finishedTodos.length) {
      out.push('### 完成的 Todo', '');
      for (const t of finishedTodos) {
        const p = t.projectId ? projectPath(t.projectId) : null;
        const m = taskMetrics(t, byTask.get(t.id) ?? []);
        const bits: string[] = [];
        if (t.openedAt) bits.push(`開單 ${fmtDate(t.openedAt)}`);
        if (t.dueDate) bits.push(`截止 ${t.dueDate}`);
        if (m.leadMs !== null) bits.push(`歷時 ${leadLabel(m.leadMs)}`);
        if (m.worked) bits.push(`工時 ${fmtHM(m.worked)}`);
        out.push(`- [x] ${t.title}${p ? ` _(${p})_` : ''}${bits.length ? ` — ${bits.join(' · ')}` : ''}`);
      }
      out.push('');
    }
  }

  return out.length ? `${out.join('\n').trimEnd()}\n` : '';
}

/** YYYY-MM-DD 那天（往後 offset 天）的本機 00:00；不是日期就回 Invalid Date，比較時一律不成立 */
function dayStart(date = '', offset = 0): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d + offset);
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}
