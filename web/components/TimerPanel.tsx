'use client';

import { projectIdForTask } from '@/lib/entryRelations';
import { useEffect, useRef, useState } from 'react';
import { useStore } from '@/lib/store';
import { useLiveField } from '@/lib/useLiveField';
import { fmtHMS, fmtClock, toLocalInput, fromLocalInput } from '@/lib/time';
import { flattenTree, indentLabel } from '@/lib/tree';
import MarkdownBlockEditor, { type MarkdownEditorHandle } from '@/components/MarkdownBlockEditor';
import { timestampInsertionText } from '@/lib/markdown-editor';

type Draft = { projectId: string; taskId: string; description: string };

export default function TimerPanel() {
  const { data, act, actOrThrow, notify } = useStore();
  const { timer, projects, tasks } = data;
  const sourcePlan = data.calendarPlans.find((plan) => plan.id === timer?.planId);
  const [draft, setDraft] = useState<Draft>({ projectId: '', taskId: '', description: '' });
  const [elapsed, setElapsed] = useState(0);
  // 描述先留在本地再寫回，否則每個字都要等擴充回應，注音會被打斷
  const description = useLiveField(timer?.description ?? '', timer?.entryId, (value) =>
    actOrThrow('patchTimer', { description: value, expectedEntryId: timer?.entryId }).then(() => true, () => false));

  // 計時中的即時紀錄：本地先收，500ms 後才寫回擴充
  const [notes, setNotes] = useState('');
  const [savedFlag, setSavedFlag] = useState('');
  const notesRef = useRef<MarkdownEditorHandle | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirty = useRef(false);
  const notesOwner = useRef<string | null>(null);
  const pendingNotes = useRef<{ entryId: string; notes: string } | null>(null);
  const notesWrite = useRef<Promise<unknown>>(Promise.resolve());
  const persistNotes = (value: { entryId: string; notes: string }) => {
    const write = notesWrite.current.catch(() => {}).then(() => act('patchTimer', {
      notes: value.notes, expectedEntryId: value.entryId, noteOwnerEntryId: value.entryId,
    }));
    notesWrite.current = write;
    return write;
  };

  // 換一筆計時（或從別的介面改動）時才吃遠端的值，避免打字被蓋掉
  useEffect(() => {
    const entryId = timer?.entryId || null;
    if (notesOwner.current !== entryId) {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      const previousDraft = pendingNotes.current;
      pendingNotes.current = null;
      dirty.current = false;
      notesOwner.current = entryId;
      if (previousDraft) void persistNotes(previousDraft);
      setNotes(timer?.notes ?? '');
    } else if (!dirty.current) setNotes(timer?.notes ?? '');
  }, [timer?.entryId, timer?.notes]);

  const writeNotes = (v: string) => {
    const entryId = notesOwner.current;
    if (!entryId) return;
    const pending = { entryId, notes: v };
    pendingNotes.current = pending;
    setNotes(v);
    dirty.current = true;
    setSavedFlag('…');
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(async () => {
      const saved = await persistNotes(pending);
      if (pendingNotes.current === pending && saved !== null) {
        pendingNotes.current = null;
        dirty.current = false;
        setSavedFlag('已存');
      }
      setTimeout(() => setSavedFlag(''), 1200);
    }, 500);
  };

  const stamp = () => {
    const editor = notesRef.current;
    if (!editor) return;
    const selection = editor.getSelectionContext();
    editor.insertText(timestampInsertionText(
      selection.value,
      selection.offset,
      `${fmtClock(new Date().toISOString())} `,
    ));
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
    if (timer) act('patchTimer', { ...p, ...(p.projectId !== undefined && p.taskId === undefined ? { taskId: null } : {}) });
    else setDraft((d) => ({ ...d, ...p, ...(p.projectId !== undefined && p.taskId === undefined ? { taskId: '' } : {}) }));
  };

  const toggle = async () => {
    if (timer) {
      // 還沒送出去的字先落地，再停止
      if (saveTimer.current) clearTimeout(saveTimer.current);
      const pending = pendingNotes.current;
      if (pending) await persistNotes(pending);
      await notesWrite.current;
      pendingNotes.current = null;
      dirty.current = false;
      if (!await description.flush()) return;
      await act('stopTimer');
      setNotes('');
    } else {
      await act('startTimer', {
        projectId: draft.projectId || null,
        taskId: draft.taskId || null,
        description: draft.description,
        notes: '',
        tagIds: [],
      });
    }
  };

  // 補救忘記按開始；擴充會拒絕晚於現在的時間（回傳 null）
  const changeStart = async (value: string) => {
    if (!timer || !value) return;
    const startedAt = fromLocalInput(value);
    if (+new Date(startedAt) >= Date.now()) { notify('開始時間必須早於現在'); return; }
    const saved = await act('setTimerStart', { startedAt });
    if (saved === null) notify('開始時間必須早於現在');
  };

  const openTasks = tasks.filter(
    (t) => t.status !== 'done' && t.status !== 'archived' &&
      (!live.projectId || t.projectId === live.projectId),
  );

  return (
    <section className="timer-panel">
      <div className="clock">{fmtHMS(elapsed)}</div>
      {sourcePlan && <div className="cap">來源安排 · {sourcePlan.title} <button className="btn-sm" onClick={() => act('patchTimer', { planId: null, expectedEntryId: timer?.entryId })}>解除連結</button></div>}

      <div className="fields">
        <input
          value={live.description}
          placeholder="在做什麼？"
          onChange={(e) => (timer ? description.set(e.target.value) : patch({ description: e.target.value }))}
        />
        <div className="grid2">
          <select aria-label="專案" value={live.projectId} onChange={(e) => patch({ projectId: e.target.value })}>
            <option value="">— 未分類 —</option>
            {flattenTree(projects, { includeArchived: false }).map((p) => (
              <option key={p.id} value={p.id}>{indentLabel(p.name, p.depth)}</option>
            ))}
          </select>
          <select aria-label="Todo" value={live.taskId} onChange={(e) => patch({ taskId: e.target.value, projectId: projectIdForTask(e.target.value, data.tasks, live.projectId) })}>
            <option value="">— 不綁 todo —</option>
            {openTasks.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
          </select>
        </div>

        {timer && (
          <label className="field">
            <span>開始時間</span>
            <input type="datetime-local" value={toLocalInput(timer.startedAt)}
              max={toLocalInput(new Date().toISOString())}
              onChange={(e) => changeStart(e.target.value)} />
          </label>
        )}

        {timer && (
          <div className="livelog">
            <div className="livelog-head">
              工作紀錄
              <button className="btn-sm" onMouseDown={(event) => event.preventDefault()} onClick={stamp} title="插入現在時間">[時間]</button>
              <span className="flag">{savedFlag}</span>
            </div>
            <MarkdownBlockEditor
              ref={notesRef}
              value={notes}
              min={300}
              placeholder="隨時寫，停止計時時一起存進這筆"
              onChange={writeNotes}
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
