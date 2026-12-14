import assert from 'node:assert/strict';
import test from 'node:test';
import { pick, drop, storedEntries } from './storage-fake.mjs';

const storage = {};
globalThis.chrome = {
  storage: {
    local: {
      async get(key) { return structuredClone(pick(storage, key)); },
      async set(patch) { Object.assign(storage, structuredClone(patch)); },
      async remove(key) { drop(storage, key); },
    },
  },
};

const db = await import('../src/lib/db.js');

test('pinning a project note persists without counting as an edit', async () => {
  storage.projects = [{ id: 'p', name: 'P', notes: [
    { id: 'n', text: 'hosts', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: null },
    { id: 'm', text: 'other', createdAt: '2026-12-02T00:00:00.000Z', updatedAt: null },
  ] }];
  await db.setProjectNotePinned('p', 'n', true);
  let [pinned, other] = storage.projects[0].notes;
  assert.equal(pinned.pinned, true);
  assert.equal(pinned.updatedAt, null);
  assert.equal('pinned' in other, false);

  await db.updateProjectNote('p', 'n', 'hosts v2');
  assert.equal(storage.projects[0].notes[0].pinned, true, 'editing keeps the pin');

  await db.setProjectNotePinned('p', 'n', false);
  [pinned] = storage.projects[0].notes;
  assert.equal('pinned' in pinned, false, 'unpinning removes the field');
  assert.equal(pinned.text, 'hosts v2');
});
