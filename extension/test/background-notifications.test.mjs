import assert from 'node:assert/strict';
import test from 'node:test';
import { pick, drop, storedEntries } from './storage-fake.mjs';

const storage = {};
const listeners = {};
const created = [];
const cleared = [];
const event = (name) => ({ addListener(fn) { listeners[name] = fn; } });
globalThis.chrome = {
  runtime: { onInstalled: event('installed'), onStartup: event('startup'), onMessage: event('message'), onMessageExternal: event('external'), getURL: (path) => path },
  alarms: { onAlarm: event('alarm'), create() {}, clear: async () => {}, get: async () => null },
  idle: { onStateChanged: event('idle'), setDetectionInterval() {} },
  notifications: {
    onClicked: event('clicked'),
    onButtonClicked: event('button'),
    create(id, options) { created.push({ id, ...options }); },
    clear(id) { cleared.push(id); },
  },
  commands: { onCommand: event('command') },
  action: { setBadgeText() {}, setBadgeBackgroundColor() {}, setTitle() {} },
  i18n: { getUILanguage: () => 'en' },
  storage: { onChanged: event('storage'), local: {
    async get(key) { return structuredClone(pick(storage, key)); },
    async set(patch) { Object.assign(storage, structuredClone(patch)); },
    async remove(key) { drop(storage, key); },
  } },
};

const db = await import('../src/lib/db.js');
await import('../src/background.js');
const { localDateKey } = await import('../src/lib/reminders.js');

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
const fire = async (name) => { listeners.alarm({ name }); await settle(); };
const reset = () => { created.length = 0; cleared.length = 0; };
const today = localDateKey(new Date());
const yesterday = localDateKey(new Date(Date.now() - 86400e3));

test('the daily digest lists overdue and due-today Todos once a day', async () => {
  reset();
  // 00:00 讓測試在任何時間跑都已經過了摘要時間
  await db.saveSettings({ language: 'en', dailyDigestTime: '00:00', longTimerHours: 0 });
  await db.upsertTask({ title: 'Late report', dueDate: yesterday });
  await db.upsertTask({ title: 'Call vendor', dueDate: today });
  await db.upsertTask({ title: 'Someday', dueDate: '2999-01-01' });
  await fire('tt-sched');

  const digest = created.filter((item) => item.id.startsWith('ts-digest-'));
  assert.equal(digest.length, 1);
  assert.equal(digest[0].title, 'Todos for today');
  assert.match(digest[0].message, /1 overdue · 1 due today/);
  assert.match(digest[0].message, /• Late report\n• Call vendor/);
  assert.doesNotMatch(digest[0].message, /Someday/);

  reset();
  await fire('tt-sched');
  assert.equal(created.filter((item) => item.id.startsWith('ts-digest-')).length, 0, 'only once a day');
});

test('Todo reminders carry Start and Snooze buttons that do what they say', async () => {
  reset();
  const task = await db.upsertTask({ title: 'Ship build', dueDate: today, dueTime: '00:00' });
  await fire('tt-sched');
  const reminder = created.find((item) => item.id === `ts-due-${task.id}`);
  assert.ok(reminder, 'reminder sent');
  assert.deepEqual(reminder.buttons.map((button) => button.title), ['Start timer', 'Snooze 10 min']);

  // 延後：10 分鐘內不會再提醒
  listeners.button(reminder.id, 1);
  await settle();
  assert.ok(cleared.includes(reminder.id));
  const snoozed = (await db.listTasks()).find((item) => item.id === task.id);
  assert.ok(new Date(snoozed.snoozeUntil).getTime() > Date.now() + 9 * 60e3);
  reset();
  await fire('tt-sched');
  assert.equal(created.some((item) => item.id === reminder.id), false);

  // 開始計時：計時綁到這張 Todo
  listeners.button(reminder.id, 0);
  await settle();
  const timer = await db.getTimer();
  assert.equal(timer.taskId, task.id);
  assert.equal(timer.description, 'Ship build');

  // 已經在計時這張 Todo：再按一次不會切成兩筆
  listeners.button(reminder.id, 0);
  await settle();
  assert.equal((await db.getTimer()).entryId, timer.entryId);
  await db.stopTimer();
});

test('a timer left running too long asks once, and Stop stops it', async () => {
  reset();
  await db.saveSettings({ longTimerHours: 4 });
  await db.startTimer({ description: 'Forgot me' });
  await db.patchTimer({ startedAt: new Date(Date.now() - 5 * 3600e3).toISOString() });
  await fire('tt-tick');
  const warning = created.find((item) => item.id.startsWith('ts-long-'));
  assert.ok(warning);
  assert.equal(warning.title, 'Timer running for 5 hours');
  assert.equal(warning.message, 'Forgot me: did you forget to stop it?');
  assert.deepEqual(warning.buttons.map((button) => button.title), ['Stop timer', 'Keep running']);

  reset();
  await fire('tt-tick');
  assert.equal(created.length, 0, 'asks only once per timer');

  listeners.button(warning.id, 1);
  await settle();
  assert.ok(await db.getTimer(), 'Keep running leaves the timer alone');
  listeners.button(warning.id, 0);
  await settle();
  assert.equal(await db.getTimer(), null);
});

test('a "Todo created" notification only offers Start, so snoozing cannot use up the due reminder', async () => {
  reset();
  await db.upsertSchedule({ title: 'Daily standup', createTime: '00:00', dueTime: '23:59', weekdays: [0, 1, 2, 3, 4, 5, 6], enabled: true });
  await fire('tt-sched');
  const createdNote = created.find((item) => item.id.startsWith('ts-new-'));
  assert.ok(createdNote, 'schedule created a Todo');
  assert.deepEqual(createdNote.buttons.map((button) => button.title), ['Start timer']);
  const id = createdNote.id.slice('ts-new-'.length);
  listeners.button(createdNote.id, 1);
  await settle();
  assert.equal((await db.listTasks()).find((t) => t.id === id).snoozeUntil, null);
});

test('the toggle shortcut copes with a timer another page already stopped', async () => {
  const errors = [];
  const onError = (error) => errors.push(error);
  process.on('unhandledRejection', onError);
  await db.startTimer({ description: 'Raced' });
  // 模擬：讀到計時後，別的頁面先停掉了
  await db.stopTimer();
  await chrome.storage.local.set({ timer: { entryId: 'ghost', startedAt: new Date().toISOString() } });
  const original = chrome.storage.local.get;
  let first = true;
  chrome.storage.local.get = async (key) => {
    if (key === 'timer' && !first) return {};
    if (key === 'timer') first = false;
    return original(key);
  };
  listeners.command('toggle-timer');
  await settle();
  chrome.storage.local.get = original;
  process.off('unhandledRejection', onError);
  assert.deepEqual(errors, []);
});

test('the badge resyncs when a timer starts, stops or moves its start, not when its text is saved', async () => {
  const badge = [];
  const { setBadgeText } = chrome.action;
  chrome.action.setBadgeText = ({ text }) => { badge.push(text); };
  try {
    const timer = { entryId: 'badge', startedAt: new Date(Date.now() - 120e3).toISOString(), description: 'a' };
    storage.timer = timer;
    listeners.storage({ timer: { newValue: timer } }, 'local');
    await settle();
    assert.equal(badge.length, 1);
    storage.timer = { ...timer, description: 'ab', notes: 'typing' };
    listeners.storage({ timer: { oldValue: timer, newValue: storage.timer } }, 'local');
    await settle();
    assert.equal(badge.length, 1, 'saving text does not touch the badge');
    const moved = { ...storage.timer, startedAt: new Date(Date.now() - 3600e3).toISOString() };
    storage.timer = moved;
    listeners.storage({ timer: { oldValue: timer, newValue: moved } }, 'local');
    await settle();
    assert.equal(badge.length, 2);
    delete storage.timer;
    listeners.storage({ timer: { oldValue: moved } }, 'local');
    await settle();
    assert.deepEqual(badge.slice(2), ['']);
  } finally {
    chrome.action.setBadgeText = setBadgeText;
  }
});
