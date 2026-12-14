import assert from 'node:assert/strict';
import test from 'node:test';
import { pick, drop, storedEntries } from './storage-fake.mjs';
const storage = {};
let external;
const event = () => ({ addListener() {} });
globalThis.chrome = {
  runtime: { onInstalled: event(), onStartup: event(), onMessage: event(), onMessageExternal: { addListener(fn) { external = fn; } } },
  alarms: { onAlarm: event() }, idle: { onStateChanged: event() },
  notifications: { onClicked: event(), onButtonClicked: event() },
  commands: { onCommand: event() },
  storage: { onChanged: event(), local: {
    async get(key) { return structuredClone(pick(storage, key)); },
    async set(patch) { Object.assign(storage, structuredClone(patch)); },
    async remove(key) { drop(storage, key); },
  } },
};
await import('../src/background.js');
const call = (type, payload, origin = 'http://localhost:3000') => new Promise(resolve => external({ type, payload }, { origin }, resolve));

test('external calendar CRUD returns snapshots and rejects invalid inputs and origins', async () => {
  assert.deepEqual((await call('getAll')).data.calendarPlans, []);
  const created = await call('upsertCalendarPlan', { title: 'Plan', allDay: true, startDate: '2026-10-20', endDate: '2026-10-21' });
  assert.equal(created.ok, true);
  assert.equal((await call('getAll')).data.calendarPlans[0].title, 'Plan');
  assert.equal((await call('upsertCalendarPlan', { title: '' })).ok, false);
  assert.deepEqual(await call('getAll', null, 'https://example.com'), { ok: false, error: 'origin_not_allowed' });
  for (const origin of ['http://localhost:3001', 'http://localhost', 'http://127.0.0.1:8080', 'https://localhost:3000', 'http://localhost:30000']) {
    assert.deepEqual(await call('getAll', null, origin), { ok: false, error: 'origin_not_allowed' }, origin);
  }
  assert.equal((await call('getAll', null, 'http://127.0.0.1:3000')).ok, true);
  await call('deleteCalendarPlan', { id: created.data.id });
  assert.deepEqual((await call('getAll')).data.calendarPlans, []);
});

test('RPC forwards timer note guards without storing transport metadata', async () => {
  const first = (await call('startTimer', { notes: 'First' })).data;
  const second = (await call('startTimer', { notes: 'Second' })).data;
  await call('patchTimer', { notes: 'Late', expectedEntryId: first.entryId });
  assert.equal(storage.timer.notes, 'Second');
  await call('patchTimer', { notes: 'Saved', expectedEntryId: second.entryId });
  assert.equal(storage.timer.notes, 'Saved');
  assert.equal('expectedEntryId' in storage.timer, false);
  await call('patchTimer', { notes: 'First late saved', expectedEntryId: first.entryId, noteOwnerEntryId: first.entryId });
  assert.equal(storedEntries(storage).find(entry => entry.id === first.entryId).notes, 'First late saved');
  assert.equal(storage.timer.notes, 'Saved');
  assert.equal('noteOwnerEntryId' in storage.timer, false);
});

test('RPC lets the web restore a deleted entry and correct a running timer start', async () => {
  const entry = (await call('upsertEntry', { description: 'Undo me', startedAt: '2026-01-01T09:00:00.000Z', endedAt: '2026-01-01T10:00:00.000Z' })).data;
  await call('deleteEntry', { id: entry.id });
  assert.ok(storedEntries(storage).find((e) => e.id === entry.id).deletedAt);
  assert.equal((await call('restoreEntry', { id: entry.id })).ok, true);
  assert.equal(storedEntries(storage).find((e) => e.id === entry.id).deletedAt, null);

  await call('startTimer', {});
  const earlier = new Date(Date.now() - 3600000).toISOString();
  assert.equal((await call('setTimerStart', { startedAt: earlier })).data.startedAt, earlier);
  const future = new Date(Date.now() + 3600000).toISOString();
  assert.equal((await call('setTimerStart', { startedAt: future })).data, null);
  assert.equal(storage.timer.startedAt, earlier);
  await call('stopTimer');
});
