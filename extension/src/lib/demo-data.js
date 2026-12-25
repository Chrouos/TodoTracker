const pad = (value) => String(value).padStart(2, '0');

function localDateKey(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function dateAt(base, daysAgo, hour, minute) {
  const date = new Date(base);
  date.setDate(date.getDate() - daysAgo);
  date.setHours(hour, minute, 0, 0);
  return date;
}

function createdAt(base, daysAgo, hour = 9, minute = 0) {
  return dateAt(base, daysAgo, hour, minute).toISOString();
}

function makeProject(id, name, color, base, daysAgo, note) {
  const created = createdAt(base, daysAgo, 8, 30);
  return {
    id,
    parentId: null,
    name,
    notes: [{
      id: `${id}-note`,
      text: note,
      createdAt: created,
      updatedAt: null,
    }],
    color,
    archivedAt: null,
    createdAt: created,
  };
}

function makeTask(id, projectId, title, status, base, daysAgo, dueDays, priority, notes) {
  const openedAt = createdAt(base, daysAgo, 8, 45);
  const dueDate = localDateKey(dateAt(base, dueDays, 12, 0));
  // 今天才結案的，不能結在未來
  const completedAt = status === 'done'
    ? new Date(Math.min(dateAt(base, Math.max(0, dueDays), 17, 20), base)).toISOString()
    : null;
  return {
    id,
    projectId,
    parentId: null,
    title,
    notes,
    status,
    priority,
    openedAt,
    dueDate,
    dueTime: status === 'done' ? '17:30' : '18:00',
    scheduleId: null,
    completedAt,
    reopenCount: 0,
    sortOrder: Number(id.replace(/\D/g, '')) || 0,
    createdAt: openedAt,
    updatedAt: completedAt || openedAt,
  };
}

function makeEntry(id, projectId, taskId, description, notes, base, daysAgo, hour, minute, minutes, tagIds) {
  const started = dateAt(base, daysAgo, hour, minute);
  const ended = new Date(started.getTime() + minutes * 60 * 1000);
  const startedAt = started.toISOString();
  const endedAt = ended.toISOString();
  return {
    id,
    clientEntryId: `${id}-client`,
    projectId,
    taskId,
    description,
    notes,
    tagIds,
    startedAt,
    endedAt,
    source: 'manual',
    createdAt: startedAt,
    updatedAt: endedAt,
    deletedAt: null,
    synced: false,
  };
}

/** 今天的紀錄只留已經做完的；一早就建立資料時，補一筆剛結束的，五天才會連續 */
function withoutFuture(entries, base) {
  const past = entries.filter((entry) => new Date(entry.endedAt) <= base);
  const midnight = dateAt(base, 0, 0, 0);
  if (past.some((entry) => new Date(entry.startedAt) >= midnight)) return past;
  const first = entries.find((entry) => new Date(entry.startedAt) >= midnight);
  const ended = new Date(base.getTime() - 5 * 60 * 1000);
  const started = new Date(Math.max(midnight, ended - 45 * 60 * 1000));
  if (!first || ended <= started) return past;
  const startedAt = started.toISOString();
  const endedAt = ended.toISOString();
  return [...past, { ...first, startedAt, endedAt, createdAt: startedAt, updatedAt: endedAt }];
}

export function buildDemoData({ now = new Date() } = {}) {
  const projects = [
    makeProject('demo-project-product', '產品體驗', '#7c3aed', now, 4, '讓 TodoTracker 的工作流更清楚、更容易持續。'),
    makeProject('demo-project-content', '內容與成長', '#0f766e', now, 4, '整理內容節奏，讓每週都有可交付的成果。'),
    makeProject('demo-project-ops', '團隊營運', '#ea580c', now, 4, '把例行工作變成穩定、可追蹤的節奏。'),
  ];

  const tasks = [
    makeTask('demo-task-1', projects[0].id, '整理首頁工作區資訊層級', 'done', now, 4, 2, 'high', '完成首頁 KPI、專案趨勢與最近紀錄的資訊整理。'),
    makeTask('demo-task-2', projects[0].id, '規劃下一版快速操作流程', 'doing', now, 3, -1, 'urgent', '先畫出從 Todo 到工作紀錄的最短路徑。'),
    makeTask('demo-task-3', projects[1].id, '撰寫產品更新週報', 'done', now, 4, 1, 'normal', '彙整本週完成項目與下一步，準備給團隊同步。'),
    makeTask('demo-task-4', projects[1].id, '整理使用者回饋與案例', 'todo', now, 2, -2, 'normal', '把零散回饋整理成可以直接交給設計與開發的案例。'),
    makeTask('demo-task-5', projects[2].id, '準備週會與行動項目', 'done', now, 4, 0, 'high', '確認會議材料、議程與後續負責人。'),
    makeTask('demo-task-6', projects[2].id, '清理工作紀錄與標籤', 'todo', now, 1, -3, 'low', '為報表補上標籤，讓之後回顧更容易搜尋。'),
  ];

  const tags = [
    { id: 'demo-tag-focus', name: '專注', color: '#7c3aed' },
    { id: 'demo-tag-meeting', name: '會議', color: '#ea580c' },
    { id: 'demo-tag-writing', name: '整理', color: '#0f766e' },
  ];

  const entries = [
    makeEntry('demo-entry-01', projects[0].id, tasks[0].id, '盤點首頁資訊層級', '確認統計、趨勢與最近紀錄各自扮演的角色。', now, 4, 9, 10, 80, [tags[0].id]),
    makeEntry('demo-entry-02', projects[1].id, tasks[2].id, '整理週報素材', '把完成項目與待追蹤事項整理成三段式摘要。', now, 4, 14, 0, 55, [tags[2].id]),
    makeEntry('demo-entry-03', projects[2].id, tasks[4].id, '準備週會議程', '確認議程順序、決策題目與會後行動項目。', now, 3, 10, 0, 50, [tags[1].id]),
    makeEntry('demo-entry-04', projects[0].id, tasks[1].id, '繪製快速操作流程', '從建立 Todo、開始計時到補寫工作紀錄，標出三個關鍵節點。', now, 3, 19, 30, 70, [tags[0].id]),
    makeEntry('demo-entry-05', projects[1].id, tasks[2].id, '校對更新週報', '補上數據與案例，讓內容可以直接在週會分享。', now, 2, 8, 40, 95, [tags[2].id]),
    makeEntry('demo-entry-06', projects[2].id, tasks[5].id, '盤點現有標籤', '找出重複標籤，保留能幫助日後搜尋的分類。', now, 2, 13, 30, 45, [tags[2].id]),
    makeEntry('demo-entry-07', projects[0].id, tasks[0].id, '調整首頁視覺節奏', '檢查卡片密度與留白，讓重要數字在截圖中清楚可讀。', now, 2, 15, 20, 60, [tags[0].id]),
    makeEntry('demo-entry-08', projects[0].id, tasks[1].id, '整理操作優先級', '把常用操作放到工作區第一層，降低切換成本。', now, 1, 9, 30, 85, [tags[0].id]),
    makeEntry('demo-entry-09', projects[1].id, tasks[3].id, '整理使用者回饋', '將回饋依照發現、影響與下一步分組。', now, 1, 15, 10, 75, [tags[2].id]),
    makeEntry('demo-entry-10', projects[2].id, tasks[4].id, '完成週會收尾', '記下決策、負責人與下次檢查時間。', now, 0, 10, 20, 65, [tags[1].id]),
    makeEntry('demo-entry-11', projects[0].id, tasks[1].id, '微調 Todo 工作流', '驗證進行中的 Todo 能在報表中連回工作紀錄。', now, 0, 14, 0, 50, [tags[0].id]),
    makeEntry('demo-entry-12', projects[2].id, tasks[5].id, '補上報表標籤', '為本週紀錄補上整理標籤，方便日後回顧。', now, 0, 19, 0, 45, [tags[2].id]),
  ];

  return {
    version: 1,
    exportedAt: now.toISOString(),
    projects,
    tags,
    tasks,
    entries: withoutFuture(entries, now),
    schedules: [],
    settings: { idleThresholdMin: 15, weekStartsOn: 1, roundToMin: 0 },
  };
}
