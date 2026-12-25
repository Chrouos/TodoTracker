'use client';

import { Suspense, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useStore } from '@/lib/store';
import Disconnected from '@/components/Disconnected';
import Loading from '@/components/Loading';
import Section from '@/components/Section';
import MarkdownBlockEditor from '@/components/MarkdownBlockEditor';
import { fmtHM, UNCLASSIFIED_COLOR } from '@/lib/time';
import { entriesByTask, isDueIn, type DueScope, taskMetrics, dueLabel, leadLabel, stampLabel, estimateHoursInput, estimateMinutesFromHours, estimateProgress } from '@/lib/tasks';
import { flattenTree, indentLabel, descendantIds, pathOf } from '@/lib/tree';
import type { Task, TaskStatus } from '@/lib/types';
import AttachmentPicker from '@/components/AttachmentPicker';
import ShareControls from '@/components/ShareControls';
import { FEATURES } from '@/lib/features';
import MarkdownPreview from '@/components/MarkdownPreview';

const blank = () => ({
  id: '', title: '', projectId: '', status: 'todo' as TaskStatus,
  dueDate: '', estimate: '', notes: '',
});

const DUE_LABELS: Record<DueScope, string> = { today: '今日到期', week: '本週到期', overdue: '逾期' };
const toDueScope = (value: string | null): DueScope | '' =>
  (value && Object.hasOwn(DUE_LABELS, value) ? value as DueScope : '');

// useSearchParams 在靜態頁面要包在 Suspense 裡，不然 next build 會失敗
export default function TodosPage() {
  return <Suspense><Todos /></Suspense>;
}

function Todos() {
  const { status, data, act, actOrThrow } = useStore();
  const { tasks, projects, entries, settings } = data;
  const [form, setForm] = useState(blank);
  const openedStatus = useRef<Task['status'] | null>(null);   // 開始編輯時的狀態
  const [filter, setFilter] = useState('');
  const [showDone, setShowDone] = useState(false);
  // 總覽的數字點進來會帶 ?due=
  const params = useSearchParams();
  const [due, setDue] = useState(() => toDueScope(params.get('due')));
  const byTask = useMemo(() => entriesByTask(entries), [entries]);

  if (status === 'disconnected') return <Disconnected />;
  if (status === 'loading') return <Loading />;

  const tree = flattenTree(projects);

  // 選了父專案時，子專案的 todo 也一起列出來
  const scope = filter ? new Set([filter, ...descendantIds(projects, filter)]) : null;

  const list = tasks
    .filter((t) => t.status !== 'archived')
    .filter((t) => (showDone ? true : t.status !== 'done'))
    .filter((t) => (scope ? (t.projectId ? scope.has(t.projectId) : false) : true))
    .filter((t) => !due || isDueIn(t, due, new Date(), settings.weekStartsOn))
    .sort((a, b) =>
      Number(a.status === 'done') - Number(b.status === 'done')
      || (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999')
      || a.sortOrder - b.sortOrder);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title.trim()) return;
    const old = tasks.find((t) => t.id === form.id);
    try {
      await actOrThrow('upsertTask', {
      ...(old ?? {}),
      id: form.id || undefined,
      title: form.title,
      projectId: form.projectId || null,
      // 沒動過狀態就用最新的，編輯期間在別處結案的 Todo 才不會被重新打開
      status: old && form.status === openedStatus.current ? old.status : form.status,
      dueDate: form.dueDate || null,   // 開單／結案時間由 db.js 自己維護
      estimateMinutes: estimateMinutesFromHours(form.estimate),
      notes: form.notes,
      });
    } catch {
      return;   // 失敗時保留表單內容
    }
    setForm(blank());
  };

  const edit = (t: Task) => { openedStatus.current = t.status; setForm({
    id: t.id, title: t.title, projectId: t.projectId ?? '', status: t.status,
    dueDate: t.dueDate ?? '', estimate: estimateHoursInput(t.estimateMinutes), notes: t.notes ?? '',
  }); };

  const editing = form.id ? tasks.find((t) => t.id === form.id) : undefined;
  const editingMetrics = editing ? taskMetrics(editing, byTask.get(editing.id) ?? []) : null;

  return (
    <>
      <h1>Todo</h1>
      <p className="cap">開單日到結案日看得出一件事掛了多久，累積工時看得出實際投入多少。</p>

      <form className="card" onSubmit={submit} style={{ marginTop: 24 }}>
        <div className="grid4">
          <label className="field" style={{ gridColumn: 'span 2' }}>
            <span>項目</span>
            <input value={form.title} placeholder="要做什麼？" required
              onChange={(e) => setForm({ ...form, title: e.target.value })} />
          </label>
          <label className="field"><span>專案</span>
            <select value={form.projectId} onChange={(e) => setForm({ ...form, projectId: e.target.value })}>
              <option value="">— 未分類 —</option>
              {tree.map((p) => <option key={p.id} value={p.id}>{indentLabel(p.name, p.depth)}</option>)}
            </select>
          </label>
          <label className="field"><span>狀態</span>
            <select value={form.status}
              onChange={(e) => setForm({ ...form, status: e.target.value as TaskStatus })}>
              <option value="todo">待辦</option>
              <option value="doing">進行中</option>
              <option value="done">已完成</option>
            </select>
          </label>
        </div>

        <div className="todo-form-meta" style={{ marginTop: 12 }}>
          <label className="field"><span>截止日</span>
            <input type="date" value={form.dueDate}
              onChange={(e) => setForm({ ...form, dueDate: e.target.value })} />
            <span className="hint">唯一可以改的日期。</span>
          </label>
          <label className="field"><span>預估工時（小時）</span>
            <input type="number" min="0" max="1000" step="0.25" inputMode="decimal" value={form.estimate}
              onChange={(e) => setForm({ ...form, estimate: e.target.value })} />
            <span className="hint">留空就不設定；會和實際投入的時間比較。</span>
          </label>
          <label className="field"><span>開單時間</span>
            <input disabled value={editing ? stampLabel(editing.openedAt) : '建立後自動記錄'} />
            <span className="hint">建立當下自動記錄，不可修改。</span>
          </label>
          <label className="field"><span>結案時間</span>
            <input disabled value={editing ? stampLabel(editing.completedAt) : '—'} />
            <span className="hint">按下完成的當下自動記錄；重新打開就清掉。</span>
          </label>
          <label className="field"><span>累積工時</span>
            <input disabled value={editingMetrics?.worked ? fmtHM(editingMetrics.worked) : '—'} />
            <span className="hint">由綁在這個 todo 上的計時紀錄累加。</span>
          </label>
        </div>

        <div className="field" style={{ marginTop: 12 }}><label htmlFor="todo-notes">備註</label>
          <MarkdownBlockEditor id="todo-notes" value={form.notes} min={80}
            placeholder="細節、連結、驗收條件…"
            onChange={(v) => setForm({ ...form, notes: v })} /></div>

        <div className="actions">
          <button type="submit" className="btn-primary">{form.id ? '儲存變更' : '新增 Todo'}</button>
          {form.id && <button type="button" onClick={() => setForm(blank())}>取消編輯</button>}
        </div>
        {FEATURES.workNoteImagesAndSharing && form.id && <>
          <AttachmentPicker target={{ kind: 'task', id: form.id }} attachments={[]} />
          <ShareControls target={{ kind: 'task', id: form.id }} share={null} />
        </>}
      </form>

      <div className="row" style={{ marginTop: 24 }}>
        <select aria-label="依專案篩選" value={filter} onChange={(e) => setFilter(e.target.value)} style={{ width: 260 }}>
          <option value="">— 全部專案 —</option>
          {tree.map((p) => <option key={p.id} value={p.id}>{indentLabel(p.name, p.depth)}</option>)}
        </select>
        <select aria-label="依到期日篩選" value={due} onChange={(e) => setDue(toDueScope(e.target.value))} style={{ width: 160 }}>
          <option value="">— 全部期限 —</option>
          {Object.entries(DUE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        {/* 到期範圍只有未完成的 Todo */}
        <button onClick={() => setShowDone((v) => !v)} disabled={Boolean(due)}>
          {showDone ? '[x] 顯示已完成' : '[ ] 顯示已完成'}
        </button>
        <div className="grow" />
        <span className="cap">
          {list.filter((t) => t.status !== 'done').length} 個未完成 / 共 {list.length}
        </span>
      </div>

      <Section id="todo-list" title="清單">
        {list.length ? list.map((t) => {
          const p = projects.find((x) => x.id === t.projectId);
          const done = t.status === 'done';
          const m = taskMetrics(t, byTask.get(t.id) ?? []);
          const dl = dueLabel(m, done);
          const est = estimateProgress(t.estimateMinutes, m.worked);
          return (
            <div className="item" key={t.id}>
              <button className="btn-ghost btn-sm" style={{ width: 32 }}
                title={done ? '重新打開' : '標記完成'}
                aria-label={`${done ? '重新打開' : '標記完成'}：${t.title}`}
                onClick={() => act('upsertTask', { ...t, status: done ? 'todo' : 'done' })}>
                {done ? '[x]' : '[ ]'}
              </button>
              <span className="swatch" style={{ background: p ? p.color : UNCLASSIFIED_COLOR }} />
              <div className="grow">
                <div className="ellipsis" style={{
                  color: done ? 'var(--text-ash)' : undefined,
                  textDecoration: done ? 'line-through' : undefined,
                }}>
                  {t.title}{' '}
                  {t.scheduleId && <span className="badge" title="由排程自動產生">排程</span>}{' '}
                  {t.status === 'doing' && <span className="badge">進行中</span>}{' '}
                  {dl && <span className={`badge${m.isLate ? ' overdue' : ''}`}>{dl}</span>}{' '}
                  {m.leadMs !== null && <span className="badge">歷時 {leadLabel(m.leadMs)}</span>}{' '}
                  {t.reopenCount > 0 && <span className="badge">重開 {t.reopenCount} 次</span>}
                </div>
                <div className="sub">{p ? pathOf(projects, p.id).join(' / ') : '未分類'}</div>
                <div className="sub num">
                  開單 {stampLabel(t.openedAt)} · 截止 {t.dueDate ? `${t.dueDate}${t.dueTime ? ` ${t.dueTime}` : ''}` : '—'} · 結案 {stampLabel(t.completedAt)}
                </div>
                {t.notes && <MarkdownPreview value={t.notes} />}
              </div>
              <span className="num" style={{ textAlign: 'right' }}
                title={est ? `累積 ${fmtHM(est.workedSeconds)}／預估 ${fmtHM(est.estimateSeconds)}（${est.percent}%）` : '累積工時'}>
                {m.worked ? fmtHM(m.worked) : '—'}
                {est && (
                  <span className="sub" style={{ display: 'block', color: est.over ? 'var(--danger)' : undefined }}>
                    {est.over ? `超出預估 ${fmtHM(est.overSeconds)}` : `預估 ${fmtHM(est.estimateSeconds)}`}
                  </span>
                )}
              </span>
              <div className="act">
                {!done && (
                  <button className="btn-sm" title="對這個 todo 計時"
                    onClick={() => act('startTimer', {
                      projectId: t.projectId, taskId: t.id, description: t.title, notes: '', tagIds: [],
                    })}>[&gt;]</button>
                )}
                <button className="btn-sm" onClick={() => edit(t)}>[編輯]</button>
                <button className="btn-sm btn-danger" onClick={() => {
                  if (confirm('刪除這個 todo？綁在它上面的時間紀錄會保留，只是解除關聯。')) {
                    act('deleteTask', { id: t.id });
                  }
                }}>[x]</button>
              </div>
            </div>
          );
        }) : <div className="empty">沒有符合的 todo</div>}
      </Section>
    </>
  );
}
