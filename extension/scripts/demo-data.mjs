// 商店截圖與影片共用的示範資料。

export const NOW = new Date(2026, 11, 10, 16, 20);
export const day = (offset, h, m = 0) => new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + offset, h, m).toISOString();
const ymd = (offset) => { const d = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + offset); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** 示範資料：時間固定，重拍結果一致。locale 是 zh-TW 或 en */
export function seed(locale) {
  const T = (zh, en) => (locale === 'zh-TW' ? zh : en);
  const projects = [
    { id: 'web', name: T('網站改版', 'Website redesign'), color: '#427bba', notes: [], createdAt: day(-40, 9) },
    { id: 'fe', parentId: 'web', name: T('前端', 'Frontend'), color: '#5b8fd0', notes: [], createdAt: day(-40, 9) },
    { id: 'research', name: T('研究整理', 'Research'), color: '#6f8a4e', notes: [], createdAt: day(-40, 9) },
    { id: 'ops', name: T('團隊營運', 'Team ops'), color: '#c2773c', notes: [], createdAt: day(-40, 9) },
  ];
  const tags = [
    { id: 'dev', name: T('開發', 'Dev'), color: '#3c8a5c' },
    { id: 'meet', name: T('會議', 'Meeting'), color: '#8a5cc2' },
    { id: 'doc', name: T('文件', 'Docs'), color: '#c25b3c' },
  ];
  const task = (id, title, projectId, extra = {}) => ({ id, title, projectId, status: 'todo', priority: 'normal', notes: '', openedAt: day(-12, 9), createdAt: day(-12, 9), ...extra });
  const tasks = [
    task('t1', T('整理產品需求', 'Consolidate product requirements'), 'web', { status: 'doing', priority: 'urgent', dueDate: ymd(-2), estimateMinutes: 240 }),
    task('t2', T('RWD 響應式問題修正', 'Fix responsive layout issues'), 'fe', { status: 'doing', priority: 'high', dueDate: ymd(0), dueTime: '18:00', estimateMinutes: 900 }),
    task('t3', T('準備 beta 測試', 'Prepare beta testing'), 'fe', { dueDate: ymd(1), estimateMinutes: 360 }),
    task('t4', T('首頁動畫效能調校', 'Tune homepage animation'), 'fe', { parentId: 't2', priority: 'low' }),
    task('t5', T('文獻閱讀與重點整理', 'Literature review notes'), 'research', { status: 'doing' }),
    task('t6', T('撰寫實驗設計', 'Draft experiment design'), 'research', { dueDate: ymd(4) }),
    task('t7', T('週會議程', 'Weekly meeting agenda'), 'ops', { status: 'done', doneAt: day(-1, 10) }),
    task('t8', T('新人導覽文件', 'Onboarding guide'), 'ops', { priority: 'high', dueDate: ymd(6) }),
    task('t9', T('設計系統元件盤點', 'Audit design system components'), 'web', { status: 'done', doneAt: day(-3, 17) }),
  ];
  const plan = [
    // [dayOffset, startH, startM, endH, endM, project, task, desc, tags]
    [-10, 9, 0, 11, 30, 'fe', 't2', T('切版調整', 'Layout fixes'), ['dev']],
    [-10, 13, 30, 15, 0, 'research', 't5', T('閱讀論文', 'Read papers'), ['doc']],
    [-9, 10, 0, 12, 0, 'web', 't1', T('需求訪談整理', 'Interview notes'), ['meet']],
    [-8, 9, 30, 12, 30, 'fe', 't2', T('修正 RWD', 'Responsive fixes'), ['dev']],
    [-7, 14, 0, 17, 0, 'research', 't6', T('實驗設計草稿', 'Experiment draft'), ['doc']],
    [-3, 9, 0, 10, 0, 'ops', 't7', T('週會', 'Weekly meeting'), ['meet']],
    [-3, 10, 15, 12, 30, 'fe', 't2', T('修正導覽列斷點', 'Fix nav breakpoints'), ['dev']],
    [-3, 13, 30, 16, 0, 'web', 't9', T('元件盤點', 'Component audit'), ['doc']],
    [-2, 9, 30, 11, 45, 'research', 't5', T('文獻閱讀', 'Literature review'), ['doc']],
    [-2, 13, 0, 14, 0, 'ops', null, T('一對一', '1:1'), ['meet']],
    [-2, 14, 15, 17, 30, 'fe', 't3', T('beta 測試清單', 'Beta checklist'), ['dev']],
    [-1, 9, 0, 9, 30, 'ops', 't7', T('準備週會議程', 'Meeting agenda'), ['meet']],
    [-1, 9, 45, 12, 15, 'web', 't1', T('整理產品需求', 'Requirements'), ['doc']],
    [-1, 13, 30, 15, 30, 'fe', 't2', T('表格捲動修正', 'Table scrolling fix'), ['dev']],
    [-1, 15, 45, 17, 45, 'research', 't6', T('實驗設計', 'Experiment design'), ['doc']],
    [0, 9, 0, 10, 40, 'fe', 't2', T('手機版選單', 'Mobile menu'), ['dev']],
    [0, 10, 50, 11, 20, 'ops', null, T('站立會議', 'Stand-up'), ['meet']],
    [0, 13, 0, 14, 30, 'research', 't5', T('整理重點', 'Summarise findings'), ['doc']],
  ];
  const entries = plan.map(([offset, sh, sm, eh, em, projectId, taskId, description, tagIds], i) => ({
    id: `e${i}`, clientEntryId: `e${i}`, projectId, taskId, description, tagIds,
    notes: i === plan.length - 3 ? T('- 修好漢堡選單\n- **待確認**：iOS Safari 捲動', '- Fixed burger menu\n- **Check**: iOS Safari scroll') : '',
    startedAt: day(offset, sh, sm), endedAt: day(offset, eh, em), createdAt: day(offset, eh, em), deletedAt: null,
  }));
  const calendarPlans = [
    { id: 'p1', title: T('beta 測試準備', 'Beta prep'), projectId: 'fe', taskId: 't3', notes: '', allDay: false, startedAt: day(1, 9, 30), endedAt: day(1, 12, 0), createdAt: day(-1, 9), updatedAt: day(-1, 9) },
    { id: 'p2', title: T('實驗設計審閱', 'Design review'), projectId: 'research', taskId: 't6', notes: '', allDay: false, startedAt: day(1, 14, 0), endedAt: day(1, 16, 0), createdAt: day(-1, 9), updatedAt: day(-1, 9) },
    { id: 'p3', title: T('新人導覽', 'Onboarding'), projectId: 'ops', taskId: 't8', notes: '', allDay: false, startedAt: day(0, 15, 0), endedAt: day(0, 17, 30), createdAt: day(-1, 9), updatedAt: day(-1, 9) },
  ];
  return {
    settings: { language: locale, weekStartsOn: 1, notesEditor: 'toolbar', dailyGoalHours: 8, idleThresholdMin: 15, roundToMin: 0, theme: 'light' },
    projects, tags, tasks, entries, schedules: [], calendarPlans,
    backupState: { lastBackupAt: day(-1, 18) },
    timer: { entryId: 'run', clientEntryId: 'run', projectId: 'fe', taskId: 't2', description: T('RWD 響應式問題修正', 'Fix responsive layout issues'), notes: T('15:12 重現手機版跑版\n15:40 斷點改成 720px\n16:05 iOS Safari 確認正常', '15:12 Reproduced the mobile bug\n15:40 Moved the breakpoint to 720px\n16:05 Checked on iOS Safari'), tagIds: ['dev'], startedAt: day(0, 15, 10), planId: null, idleSince: null },
  };
}
