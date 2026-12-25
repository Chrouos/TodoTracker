import test from 'node:test';
import assert from 'node:assert/strict';

// 計時中關掉 Chrome，隔了很久才重開：background.js 載入時要補上那段離開
const now = Date.now(), hour = 36e5;
let storage = {
  timer: { entryId: 'e', startedAt: new Date(now - 16 * hour).toISOString(), notes: '', tagIds: [], idlePeriods: [] },
  lastSeen: now - 15 * hour,
};
const listeners = {};
const event = (name) => ({ addListener: (fn) => { listeners[name] = fn; } });
globalThis.chrome = {
  storage: {
    local: {
      async get(key) { return key in storage ? structuredClone({ [key]: storage[key] }) : {}; },
      async set(patch) { Object.assign(storage, structuredClone(patch)); },
    },
    onChanged: event('changed'),
  },
  action: { async setBadgeText() {}, async setTitle() {}, async setBadgeBackgroundColor() {} },
  alarms: { async get() { return null; }, create() {}, clear() {}, onAlarm: event('alarm') },
  idle: { setDetectionInterval() {}, async queryState() { return 'active'; }, onStateChanged: event('idle') },
  notifications: { create() {}, onClicked: event('notification') },
  runtime: {
    onStartup: event('startup'), onInstalled: event('installed'),
    onMessage: event('message'), onMessageExternal: event('external'),
  },
};
const settle = () => new Promise((done) => setTimeout(done, 100));

test('計時中關機，重開後會問那段要不要扣掉，而且只記一次', async () => {
  await import('../src/background.js');
  listeners.alarm({ name: 'tt-tick' });
  listeners.idle('active');
  await settle();
  assert.equal(storage.timer.idlePeriods.length, 1);
  const [gap] = storage.timer.idlePeriods;
  assert.equal(new Date(gap.since).getTime(), now - 15 * hour);
  assert.ok(new Date(gap.until).getTime() >= now);
  assert.ok(storage.lastSeen >= now);
});

test('新開的計時不會被很久以前的紀錄影響', async () => {
  storage = { lastSeen: now - 15 * hour, timer: { entryId: 'f', startedAt: new Date(now - 60e3).toISOString(), idlePeriods: [] } };
  listeners.alarm({ name: 'tt-tick' });
  await settle();
  assert.deepEqual(storage.timer.idlePeriods, []);
});

test('離開期間已經記過的閒置不會重複算', async () => {
  const noted = [{ since: new Date(now - 14 * hour).toISOString(), until: new Date(now - 1000).toISOString() }];
  storage = { lastSeen: now - 14 * hour, timer: { entryId: 'g', startedAt: new Date(now - 16 * hour).toISOString(), idlePeriods: noted } };
  listeners.alarm({ name: 'tt-tick' });
  await settle();
  assert.deepEqual(storage.timer.idlePeriods, noted);
});

test('電腦醒來時鎖定事件先到，整晚還是記得到，按保留後也不再問', async () => {
  const slept = now - 15 * hour;
  storage = { lastSeen: slept, timer: { entryId: 'h', startedAt: new Date(now - 16 * hour).toISOString(), idlePeriods: [] } };
  await listeners.idle('locked');
  await listeners.idle('active');
  assert.equal(storage.timer.idlePeriods.length, 1);
  assert.equal(new Date(storage.timer.idlePeriods[0].since).getTime(), slept);
  assert.ok(storage.timer.idlePeriods[0].until);
  storage.timer.idlePeriods = [];
  listeners.alarm({ name: 'tt-tick' });
  await settle();
  assert.deepEqual(storage.timer.idlePeriods, []);
});
