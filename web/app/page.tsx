'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { useStore } from '@/lib/store';
import TimerPanel from '@/components/TimerPanel';
import Disconnected from '@/components/Disconnected';
import Loading from '@/components/Loading';
import Section from '@/components/Section';
import { durationSec, groupByProject, fmtHM, fmtClock, fmtDate, UNCLASSIFIED_COLOR } from '@/lib/time';
import { buildDashboard } from '@/lib/dashboard';
import { dueLabel, estimateProgress, taskMetrics } from '@/lib/tasks';
import { pathOf } from '@/lib/tree';
import type { Task } from '@/lib/types';

const DAYS = ['日', '一', '二', '三', '四', '五', '六'];
const LIST_MAX = 8;
const SIDE_MAX = 6;

/** YYYY-MM-DD 當成本機日期讀 */
const weekday = (date: string) => DAYS[new Date(`${date}T00:00`).getDay()];

export default function Home() {
  const { status, data, act, actOrThrow, notify } = useStore();
  const { entries, projects } = data;
  const board = useMemo(() => buildDashboard(data), [data]);

  if (status === 'disconnected') return <Disconnected />;
  // 還沒拿到資料前不顯示數字，免得先閃一下「今天沒有待辦」
  if (status === 'loading') return <><TimerPanel /><Loading /></>;

  const now = new Date();
  const recent = entries.filter((e) => e.endedAt).slice(0, 12);
  const groups = groupByProject(board.weekEntries, projects);
  const max = Math.max(1, ...groups.map((g) => g.seconds));
  const completedTotal = board.completed.reduce((s, d) => s + d.count, 0);
  const completedMax = Math.max(1, ...board.completed.map((d) => d.count));

  const complete = async (task: Task) => {
    try { await actOrThrow('upsertTask', { ...task, status: 'done' }); } catch { return; }
    notify(`已完成「${task.title}」`);
  };

  const taskRow = (task: Task) => {
    const project = projects.find((p) => p.id === task.projectId);
    const metrics = taskMetrics(task, []);
    const due = dueLabel(metrics, false);
    const worked = board.workedByTask.get(task.id) ?? 0;
    const estimate = estimateProgress(task.estimateMinutes, worked);
    return (
      <div className="item" key={task.id}>
        <button className="btn-ghost btn-sm" style={{ width: 32 }} title="標記完成"
          aria-label={`標記完成：${task.title}`} onClick={() => complete(task)}>[ ]</button>
        <span className="swatch" style={{ background: project ? project.color : UNCLASSIFIED_COLOR }} />
        <div className="grow">
          <div className="ellipsis" title={task.title}>{task.title}</div>
          <div className="sub ellipsis">{project ? pathOf(projects, project.id).join(' / ') : '未分類'}</div>
          <div className="dash-badges">
            {due && <span className={`badge${metrics.isLate ? ' overdue' : ''}`}>{due}</span>}
            {task.priority === 'urgent' && <span className="badge">緊急</span>}
            {task.priority === 'high' && <span className="badge">高</span>}
            {task.status === 'doing' && <span className="badge">進行中</span>}
            {estimate?.over && <span className="badge overdue">超出預估 {fmtHM(estimate.overSeconds)}</span>}
            {task.reopenCount > 0 && <span className="badge">重開 {task.reopenCount} 次</span>}
          </div>
        </div>
        <span className="num ash">{worked ? fmtHM(worked) : ''}</span>
        <button className="btn-sm" title="對這個 todo 計時" aria-label={`開始計時：${task.title}`}
          onClick={() => act('startTimer', {
            projectId: task.projectId, taskId: task.id, description: task.title, notes: '', tagIds: [],
          })}>[&gt;]</button>
      </div>
    );
  };
  const more = (total: number, shown: number, href = '/todos') => total > shown && (
    <Link href={href} className="dash-more">還有 {total - shown} 項 →</Link>
  );

  return (
    <>
      <TimerPanel />

      <header className="dash-head">
        <p className="cap">{now.getMonth() + 1} 月 {now.getDate()} 日 · 星期{DAYS[now.getDay()]}</p>
        <h1>{board.focus.length ? `今天有 ${board.focus.length} 項待辦` : '今天沒有待辦'}</h1>
        <p className="cap num">今日已記錄 {fmtHM(board.todaySeconds)} · 本週 {fmtHM(board.weekSeconds)}</p>
      </header>

      <div className="kpis">
        <Link className="kpi" href="/todos?due=today"><span className="cap">今日到期</span><span className="num">{board.counts.today}</span></Link>
        <Link className="kpi" href="/todos?due=week"><span className="cap">本週到期</span><span className="num">{board.counts.week}</span></Link>
        <Link className="kpi" href="/todos?due=overdue"><span className="cap">逾期</span><span className={`num${board.counts.overdue ? ' is-late' : ''}`}>{board.counts.overdue}</span></Link>
        <Link className="kpi" href="/projects"><span className="cap">進行中專案</span><span className="num">{board.projects.length}</span></Link>
      </div>

      <div className="dash-grid">
        <div>
          <Section id="home-focus" title="今日焦點" extra={<span className="cap">逾期、今天到期、進行中</span>}>
            {board.focus.slice(0, LIST_MAX).map(taskRow)}
            {more(board.focus.length, LIST_MAX)}
            {!board.focus.length && <div className="empty">沒有逾期、今天到期或進行中的 Todo</div>}
          </Section>

          <Section id="home-active-projects" title="進行中的專案" extra={<span className="cap">含子專案</span>}>
            {board.projects.map((row) => (
              <div className="dash-project" key={row.project.id}>
                <div className="row">
                  <span className="swatch" style={{ background: row.project.color }} />
                  <div className="grow ellipsis">
                    <Link href={`/projects/${row.project.id}`} className="proj-link">{row.project.name}</Link>
                  </div>
                  {row.overdue > 0 && <span className="badge overdue">逾期 {row.overdue}</span>}
                  <span className="num">{row.percent === null ? '—' : `${row.percent}%`}</span>
                </div>
                <div className="bar-track" style={{ height: 6 }}>
                  <div className="bar-fill" style={{ width: `${row.percent ?? 0}%`, background: row.project.color }} />
                </div>
                <div className="sub num">
                  {row.percent === null ? '沒有 Todo' : `完成 ${row.done}/${row.done + row.open}`} · 本週 {fmtHM(row.weekSeconds)}
                  {row.estimate && (
                    <> · <span className={row.estimate.workedSeconds > row.estimate.estimateSeconds ? 'is-late' : undefined}
                      title="只計算有填預估工時的 Todo">
                      實際 {fmtHM(row.estimate.workedSeconds)}／預估 {fmtHM(row.estimate.estimateSeconds)}
                    </span></>
                  )}
                </div>
              </div>
            ))}
            {!board.projects.length && (
              <div className="empty">
                沒有進行中的專案。到 <Link href="/projects" style={{ textDecoration: 'underline' }}>專案</Link> 建一個，或替現有專案加上 Todo。
              </div>
            )}
          </Section>
        </div>

        <div>
          <Section id="home-rhythm" title="完成節奏" extra={<span className="cap">近 7 天共 {completedTotal} 項</span>}>
            <div className="dash-rhythm">
              {board.completed.map((day, i) => (
                <div key={day.date} title={`${day.date} 完成 ${day.count} 項`}>
                  <span className="num">{day.count || ''}</span>
                  <i style={{ height: `${(day.count / completedMax) * 72}px` }} />
                  <span className={i === 6 ? 'is-today' : undefined}>{weekday(day.date)}</span>
                </div>
              ))}
            </div>
          </Section>

          <Section id="home-upcoming" title="即將到期" extra={<span className="cap">未來 7 天</span>}>
            {board.upcoming.slice(0, SIDE_MAX).map((task) => (
              <div className="item" key={task.id}>
                <div className="grow ellipsis" title={task.title}>{task.title}</div>
                <span className="num ash" title={`${task.dueDate} 星期${weekday(task.dueDate!)}`}>
                  {task.dueDelta === 1 ? '明天' : `${task.dueDelta} 天後`}
                </span>
              </div>
            ))}
            {more(board.upcoming.length, SIDE_MAX)}
            {!board.upcoming.length && <div className="empty">未來 7 天沒有 Todo 到期</div>}
          </Section>

          <Section id="home-attention" title="應注意" extra={<span className="cap">未完成</span>}>
            {board.attention.slice(0, SIDE_MAX).map(({ task, progress }) => (
              <div className="item" key={task.id}>
                <div className="grow">
                  <div className="ellipsis" title={task.title}>{task.title}</div>
                  <div className="sub num">
                    {[
                      progress?.over && `超出預估 ${fmtHM(progress.overSeconds)}`,
                      task.reopenCount > 0 && `重開 ${task.reopenCount} 次`,
                    ].filter(Boolean).join(' · ')}
                  </div>
                </div>
              </div>
            ))}
            {more(board.attention.length, SIDE_MAX)}
            {!board.attention.length && <div className="empty">沒有超出預估或被重新打開的 Todo</div>}
          </Section>
        </div>
      </div>

      <Section id="home-projects" title="本週依專案" extra={<span className="cap">{board.weekEntries.length} 筆</span>}>
      {groups.length ? groups.map((g) => (
        <div className="bar-wrap" key={g.projectId ?? 'none'}>
          <div className="bar-label">
            <span className="swatch" style={{ background: g.color }} />
            <span className="ellipsis">{g.name}</span>
          </div>
          <div className="bar-track">
            <div className="bar-fill" style={{ width: `${(g.seconds / max) * 100}%`, background: g.color }} />
          </div>
          <div className="bar-val">
            {fmtHM(g.seconds)}{board.weekSeconds ? ` · ${Math.round((g.seconds / board.weekSeconds) * 100)}%` : ''}
          </div>
        </div>
      )) : (
        <div className="empty">
          本週還沒有紀錄。先到 <Link href="/projects" style={{ textDecoration: 'underline' }}>專案</Link> 建一個，再按上面的開始計時。
        </div>
      )}
      </Section>

      <Section id="home-recent" title="最近紀錄">
      {recent.map((e) => {
        const p = projects.find((x) => x.id === e.projectId);
        return (
          <div className="item" key={e.id}>
            <span className="swatch" style={{ background: p ? p.color : UNCLASSIFIED_COLOR }} />
            <div className="grow">
              <div className="ellipsis">{e.description || '（無描述）'}</div>
              <div className="sub">
                {p ? p.name : '未分類'} · {fmtDate(e.startedAt)} {fmtClock(e.startedAt)}–{fmtClock(e.endedAt!)}
                {e.notes?.trim() ? ' · 有紀錄' : ''}
              </div>
            </div>
            <span className="num">{fmtHM(durationSec(e))}</span>
            <div className="act">
              <button
                className="btn-sm"
                title="用同樣設定再開始"
                onClick={() => act('startTimer', {
                  projectId: e.projectId, taskId: e.taskId,
                  description: e.description, tagIds: e.tagIds,
                })}
              >[&gt;]</button>
            </div>
          </div>
        );
      })}
      {!recent.length && <div className="empty">還沒有任何紀錄</div>}
      </Section>
    </>
  );
}
