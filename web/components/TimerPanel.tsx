'use client';

import { useEffect, useRef, useState } from 'react';
import { useStore } from '@/lib/store';
import { fmtHMS, fmtClock } from '@/lib/time';
import { flattenTree, indentLabel } from '@/lib/tree';
import { projectIdForTask } from '@/lib/entryRelations';
import { useLiveField } from '@/lib/useLiveField';
import AutoTextarea from '@/components/AutoTextarea';

type Draft = { projectId: string; taskId: string; description: string };

export default function TimerPanel() {
  const { data, act } = useStore();
  const { timer, projects, tasks } = data;
  const [draft, setDraft] = useState<Draft>({ projectId: '', taskId: '', description: '' });
  const [elapsed, setElapsed] = useState(0);

  // 計時中的描述與工作紀錄：本地先收，停 500ms 才寫回擴充
  const description = useLiveField(timer?.description ?? '', timer?.entryId,
    (v) => act('patchTimer', { description: v }, { quiet: true }));
  const notes = useLiveField(timer?.notes ?? '', timer?.entryId,
    (v) => act('patchTimer', { notes: v }, { quiet: true }));
  const notesRef = useRef<HTMLTextAreaElement | null>(null);

  const stamp = () => {
    const ta = notesRef.current;
    if (!ta) return;
    const at = ta.selectionStart;
    const before = notes.value.slice(0, at);
    const prefix = before === '' || before.endsWith('\n') ? '' : '\n';
    const ins = `${prefix}${fmtClock(new Date().toISOString())} `;
    notes.set(before + ins + notes.value.slice(at));
    requestAnimationFrame(() => {
      const el = notesRef.current;
      if (!el) return;
      el.focus();
      el.selectionStart = el.selectionEnd = at + ins.length;
    });
  };

  // 只有本地跳秒，不打擴充 —— 經過時間從 startedAt 現算
  useEffect(() => {
    if (!timer) { setElapsed(0); return; }
    const tick = () => setElapsed((Date.now() - +new Date(timer.startedAt)) / 1000);
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [timer]);

  const live = timer
    ? { projectId: timer.projectId ?? '', taskId: timer.taskId ?? '', description: description.value }
    : draft;

  const patch = (p: Partial<Draft>) => {
    if (timer) act('patchTimer', { ...p, ...(p.projectId !== undefined ? { projectId: p.projectId || null, taskId: null } : {}) });
    else setDraft((d) => ({ ...d, ...p, ...(p.projectId !== undefined ? { taskId: '' } : {}) }));
  };

  // 選了 Todo 就跟著它的專案走
  const patchTask = (taskId: string) => {
    const projectId = projectIdForTask(taskId, tasks, live.projectId);
    if (timer) act('patchTimer', { taskId: taskId || null, projectId: projectId || null });
    else setDraft((d) => ({ ...d, taskId, projectId }));
  };

  const toggle = async () => {
    if (timer) {
      // 還沒送出去的字先落地，再停止；沒存到就先不停
      if (!(await description.flush()) || !(await notes.flush())) {
        alert('最後打的字還沒存到，先不停止。請確認擴充已啟用後再按一次。');
        return;
      }
      await act('stopTimer');
    } else {
      const ok = await act('startTimer', {
        projectId: draft.projectId || null,
        taskId: draft.taskId || null,
        description: draft.description,
        notes: '',
        tagIds: [],
      });
      if (ok) setDraft({ projectId: '', taskId: '', description: '' });
    }
  };

  const openTasks = tasks.filter(
    (t) => t.status !== 'done' && t.status !== 'archived' &&
      (!live.projectId || t.projectId === live.projectId),
  );

  // 正掛著的 Todo 就算已完成也要列出來，否則會顯示成「不綁」
  const linked = tasks.find((t) => t.id === live.taskId);
  if (linked && !openTasks.includes(linked)) openTasks.unshift(linked);
  const shownProjects = flattenTree(projects, { includeArchived: false });
  const archived = projects.find((p) => p.id === live.projectId && !shownProjects.some((x) => x.id === p.id));

  // 離開輸入框就先存：接著可能會按「續計時」換成另一筆
  return (
    <section className="timer-panel">
      <div className="clock">{fmtHMS(elapsed)}</div>

      <div className="fields">
        <input
          value={live.description}
          placeholder="在做什麼？"
          onChange={(e) => (timer ? description.set(e.target.value) : patch({ description: e.target.value }))}
          onBlur={description.flush}
        />
        {timer && description.flag.startsWith('還沒') && <span className="flag">{description.flag}</span>}
        <div className="grid2">
          <select value={live.projectId} onChange={(e) => patch({ projectId: e.target.value })}>
            <option value="">— 未分類 —</option>
            {archived && <option value={archived.id}>{archived.name}（已封存）</option>}
            {shownProjects.map((p) => (
              <option key={p.id} value={p.id}>{indentLabel(p.name, p.depth)}</option>
            ))}
          </select>
          <select value={live.taskId} onChange={(e) => patchTask(e.target.value)}>
            <option value="">— 不綁 todo —</option>
            {openTasks.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
          </select>
        </div>

        {timer && (
          <div className="livelog" onBlur={notes.flush}>
            <div className="livelog-head">
              工作紀錄
              <button className="btn-sm" onClick={stamp} title="插入現在時間">[時間]</button>
              <span className="flag">{notes.flag}</span>
            </div>
            <AutoTextarea
              innerRef={notesRef}
              value={notes.value}
              min={96}
              max={360}
              placeholder="隨時寫，停止計時時一起存進這筆"
              onChange={notes.set}
            />
          </div>
        )}
      </div>

      <button className={`btn-primary${timer ? ' running' : ''}`} onClick={toggle}>
        {timer ? '[x] 停止' : '[>] 開始計時'}
      </button>
    </section>
  );
}
