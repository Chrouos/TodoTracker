import test from 'node:test';
import assert from 'node:assert/strict';
import { orderProjectNotes } from './project-notes.js';

const note = (id, createdAt, text = id, extra = {}) => ({ id, text, createdAt, updatedAt: null, ...extra });
const ids = (notes) => notes.map((item) => item.id);

test('puts pinned notes in their own group and keeps both groups newest first', () => {
  const notes = [
    note('old', '2026-12-01T00:00:00Z'),
    note('pinnedOld', '2026-12-02T00:00:00Z', 'hosts', { pinned: true }),
    note('new', '2026-12-05T00:00:00Z'),
    note('pinnedNew', '2026-12-04T00:00:00Z', 'goal', { pinned: true }),
  ];
  const result = orderProjectNotes(notes, '');
  assert.deepEqual(ids(result.pinned), ['pinnedNew', 'pinnedOld']);
  assert.deepEqual(ids(result.timeline), ['new', 'old']);
  assert.equal(result.total, 4);
  assert.equal(result.matched, 4);
  assert.deepEqual(ids(notes), ['old', 'pinnedOld', 'new', 'pinnedNew'], 'input order is untouched');
});

test('treats a missing or false pinned field as not pinned', () => {
  const result = orderProjectNotes([
    note('a', '2026-12-01T00:00:00Z'),
    note('b', '2026-12-02T00:00:00Z', 'b', { pinned: false }),
  ]);
  assert.deepEqual(ids(result.pinned), []);
  assert.deepEqual(ids(result.timeline), ['b', 'a']);
});

test('filters by trimmed, case-insensitive text in both groups', () => {
  const notes = [
    note('db', '2026-12-01T00:00:00Z', 'Switched to **Postgres**'),
    note('host', '2026-12-02T00:00:00Z', 'postgres host 10.0.0.5', { pinned: true }),
    note('meeting', '2026-12-03T00:00:00Z', '週會：加入匯出'),
  ];
  const result = orderProjectNotes(notes, '  POSTGRES ');
  assert.deepEqual(ids(result.pinned), ['host']);
  assert.deepEqual(ids(result.timeline), ['db']);
  assert.equal(result.total, 3);
  assert.equal(result.matched, 2);
  assert.deepEqual(ids(orderProjectNotes(notes, '匯出').timeline), ['meeting']);
});

test('reports no matches without losing the total', () => {
  const result = orderProjectNotes([note('a', '2026-12-01T00:00:00Z', 'alpha')], 'zzz');
  assert.deepEqual(result, { pinned: [], timeline: [], total: 1, matched: 0 });
  assert.deepEqual(orderProjectNotes(undefined, ''), { pinned: [], timeline: [], total: 0, matched: 0 });
});
