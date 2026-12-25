import test from 'node:test';
import assert from 'node:assert/strict';
import { pick, drop, storedEntries } from './storage-fake.mjs';

// 計時中關掉 Chrome，隔了很久才重開：background.js 載入時要補上那段離開
const now = Date.now(), hour = 36e5, minute = 60e3;
const iso = (at) => new Date(at).toISOString();
const timer = (extra) => ({ entryId: 'e', clientEntryId: 'e', startedAt: iso(now - 16 * hour), projectId: null, taskId: null, description: '', notes: '', tagIds: [], idleSince: null, ...extra });
const storage = { timer: timer(), lastSeen: now - 15 * hour };
const listeners = {}, asked = [];
const event = (name) => ({ addListener: (fn) => { (listeners[name] ||= []).push(fn); } });
globalThis.chrome = {
  storage: { onChanged: event('changed'), local: {
    async get(key) { return structuredClone(pick(storage, key)); },
    async set(patch) { Object.assign(storage, structuredClone(patch)); },
    async remove(key) { drop(storage, key); },
  } },
  action: { setBadgeText() {}, setTitle() {}, setBadgeBackgroundColor() {} },
  alarms: { async get() { return null; }, create() {}, async clear() {}, onAlarm: event('alarm') },
  idle: { setDetectionInterval() {}, async queryState() { return 'active'; }, onStateChanged: event('idle') },
  notifications: { create(id) { asked.push(id); }, clear() {}, onClicked: event('clicked'), onButtonClicked: event('button') },
  commands: { onCommand: event('command') },
  i18n: { getUILanguage: () => 'en' },
  runtime: { onStartup: event('startup'), onInstalled: event('installed'), onMessage: event('message'), onMessageExternal: event('external'), getURL: (path) => path },
};
const db = await import('../src/lib/db.js');
const { idleSeconds } = await import('../src/lib/idle.js');
await import('../src/background.js');

const settle = (ms = 80) => new Promise((done) => setTimeout(done, ms));
const fire = async (name, ...args) => { await Promise.all((listeners[name] || []).map((fn) => fn(...args))); await settle(); };
const reset = (next) => { for (const key of Object.keys(storage)) delete storage[key]; asked.length = 0; Object.assign(storage, next); };
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 5, `${message}: ${actual} vs ${expected}`);

test('time while Chrome was closed is offered for removal, once', async () => {
  await fire('alarm', { name: 'tt-tick' });
  await fire('idle', 'active');
  near(idleSeconds(storage.timer), 15 * 3600, 'gap');
  assert.equal(storage.timer.idlePeriods.length, 1);
  assert.equal(asked.filter((id) => id === 'ts-idle-e').length, 1);
  assert.ok(storage.lastSeen >= now);
});

test('a new timer is not affected by an old heartbeat', async () => {
  reset({ lastSeen: now - 15 * hour, timer: timer({ startedAt: iso(now - minute) }) });
  await fire('alarm', { name: 'tt-tick' });
  assert.equal(idleSeconds(storage.timer), 0);
});

test('moving the start of a new timer back does not count as time away', async () => {
  reset({ lastSeen: now - 15 * hour });
  await db.startTimer({ description: 'Forgot to start' });
  await db.setTimerStart(iso(now - 3 * hour));
  await fire('alarm', { name: 'tt-tick' });
  assert.equal(idleSeconds(storage.timer), 0);
});

test('waking up locked still records the whole night, and keeping it asks no more', async () => {
  reset({ lastSeen: now - 15 * hour, timer: timer() });
  await fire('idle', 'locked');
  await fire('idle', 'active');
  near(idleSeconds(storage.timer), 15 * 3600, 'night');
  await db.resolveIdleTimer(0);
  await fire('alarm', { name: 'tt-tick' });
  assert.equal(idleSeconds(storage.timer), 0);
  assert.equal(storage.timer.startedAt, iso(now - 16 * hour));
});

test('work done after coming back is not removed with the idle time', async () => {
  // 兩小時前開始，離開 30 分鐘，回來又做了一小時才按扣除
  reset({ lastSeen: Date.now(), timer: timer({ startedAt: iso(now - 2 * hour), idlePeriods: [{ since: iso(now - 90 * minute), until: iso(now - 60 * minute) }] }) });
  await db.resolveIdleTimer(idleSeconds(storage.timer));
  near(new Date(storage.timer.startedAt).getTime() / 1000, (now - 90 * minute) / 1000, 'start');
  assert.deepEqual(storage.timer.idlePeriods, []);
});

test('several absences add up, and a short screen lock does not keep counting', async () => {
  reset({ lastSeen: Date.now(), timer: timer({ startedAt: iso(now - 2 * hour), idlePeriods: [
    { since: iso(now - 100 * minute), until: iso(now - 90 * minute) }, { since: iso(now - 50 * minute), until: iso(now - 45 * minute) },
  ] }) });
  assert.equal(idleSeconds(storage.timer), 15 * 60);
  await fire('idle', 'locked');
  assert.ok(storage.timer.idleSince);
  await fire('idle', 'active');
  assert.equal(storage.timer.idleSince, null);
  near(idleSeconds(storage.timer, Date.now() + hour), 15 * 60, 'an hour later');
  // 開始時間改到第一段之後，只剩第二段要問
  await db.setTimerStart(iso(now - 80 * minute));
  near(idleSeconds(storage.timer), 5 * 60, 'after moving the start');
});

test('text typed right before the popup closes is saved by the background', async () => {
  reset({ lastSeen: Date.now(), timer: timer({ startedAt: iso(now - minute) }) });
  await fire('message', { type: 'stash', slot: 'notes', entryId: 'e', value: 'hal' });
  await fire('message', { type: 'stash', slot: 'notes', entryId: 'e', value: 'half a sentence' });
  await fire('message', { type: 'stash', slot: 'description', entryId: 'e', value: 'Design' });
  await settle(800);
  assert.equal(storage.timer.notes, 'half a sentence');
  assert.equal(storage.timer.description, 'Design');

  // 計時已經停了，文字要進到那筆紀錄，不是新的計時
  await fire('message', { type: 'stash', slot: 'notes', entryId: 'e', value: 'finished' });
  await db.stopTimer();
  await db.startTimer({ description: 'Next' });
  await settle(800);
  assert.equal(storedEntries(storage).find((entry) => entry.id === 'e').notes, 'finished');
  assert.equal(storage.timer.notes, '');

  await fire('message', { type: 'stash', slot: 'notes', entryId: storage.timer.entryId, value: 'cancelled' });
  await fire('message', { type: 'stash', slot: 'notes', entryId: null, value: null });
  await settle(800);
  assert.equal(storage.timer.notes, '');
});
