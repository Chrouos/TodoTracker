import test from 'node:test';
import assert from 'node:assert/strict';
import { linkNoteHost, orderProjectNotes, splitNoteTitle } from './project-notes.js';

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

const titleAndBody = (text) => {
  const { title, body } = splitNoteTitle(text);
  return { title, body };
};

test('uses the first line as a plain-text title and the rest as the body', () => {
  assert.deepEqual(titleAndBody('# 地方稅｜PostgreSQL 資料庫\n\n## 1. 環境總覽\n| a | b |'), {
    title: '地方稅｜PostgreSQL 資料庫',
    body: '## 1. 環境總覽\n| a | b |',
  });
  assert.deepEqual(titleAndBody('###### Deep\nmore'), { title: 'Deep', body: 'more' });
  assert.deepEqual(titleAndBody('Client asked for an export\nby Friday'), { title: 'Client asked for an export', body: 'by Friday' });
});

test('strips quote, list and task markers from the title', () => {
  assert.equal(splitNoteTitle('> quoted idea').title, 'quoted idea');
  assert.equal(splitNoteTitle('- first item\n- second').title, 'first item');
  assert.equal(splitNoteTitle('* starred').title, 'starred');
  assert.equal(splitNoteTitle('+ plus').title, 'plus');
  assert.equal(splitNoteTitle('12. numbered').title, 'numbered');
  assert.equal(splitNoteTitle('- [ ] open task').title, 'open task');
  assert.equal(splitNoteTitle('- [x] done task').title, 'done task');
});

test('strips inline emphasis, code and link syntax from the title', () => {
  assert.equal(splitNoteTitle('Switched to **Postgres** and __pgbouncer__').title, 'Switched to Postgres and pgbouncer');
  assert.equal(splitNoteTitle('An *important* _note_ on `psql`').title, 'An important note on psql');
  assert.equal(splitNoteTitle('See [the runbook](https://example.com/run) now').title, 'See the runbook now');
  assert.equal(splitNoteTitle('keep my_snake_case and 2*3*4').title, 'keep my_snake_case and 2*3*4');
});

test('keeps other first lines as written', () => {
  assert.deepEqual(titleAndBody('https://ci.example.com/job/42\n```\nnpm test\n```'), {
    title: 'https://ci.example.com/job/42',
    body: '```\nnpm test\n```',
  });
  assert.equal(splitNoteTitle('--新世代智慧客服\napp01.example.internal').title, '--新世代智慧客服');
});

test('a single-line note has an empty body and leading blank lines are skipped', () => {
  assert.deepEqual(titleAndBody('地方稅驗證環境的 CI/CD 已完成建置'), { title: '地方稅驗證環境的 CI/CD 已完成建置', body: '' });
  assert.deepEqual(titleAndBody('\n  \r\n# Title\r\n\r\nbody'), { title: 'Title', body: 'body' });
  assert.deepEqual(titleAndBody(''), { title: '', body: '' });
  assert.deepEqual(titleAndBody(undefined), { title: '', body: '' });
});

test('a table row or code fence on the first line is not a title', () => {
  assert.deepEqual(titleAndBody('| host | ip |\n| --- | --- |'), { title: '', body: '| host | ip |\n| --- | --- |' });
  assert.deepEqual(titleAndBody('\n```sql\nselect 1;\n```'), { title: '', body: '```sql\nselect 1;\n```' });
});

test('keeps http links in the title clickable', () => {
  const parts = (text) => splitNoteTitle(text).parts;
  assert.deepEqual(parts('[Overview](https://example.com/a_b_c/#pages)'), [{ text: 'Overview', url: 'https://example.com/a_b_c/#pages' }]);
  assert.deepEqual(parts('## See **[one](https://a.test/*x*)** and *[two](http://b.test)* now'), [
    { text: 'See ' }, { text: 'one', url: 'https://a.test/*x*' }, { text: ' and ' }, { text: 'two', url: 'http://b.test' }, { text: ' now' },
  ]);
  assert.deepEqual(parts('[bad](javascript:alert(1)) ![pic](https://a.test/p.png)').filter((part) => part.url), [], 'unsafe links and images stay plain text');
  assert.deepEqual(parts('no links'), [{ text: 'no links' }]);
  assert.deepEqual(parts(''), []);
});

test('names the site only for a note that is a single link', () => {
  const host = (text) => linkNoteHost(splitNoteTitle(text));
  assert.equal(host('[Overview](https://docs.example.com/x/#pages)'), 'docs.example.com');
  assert.equal(host('[Local](http://10.0.0.1:7155/docs)'), '10.0.0.1:7155');
  assert.equal(host('[Overview](https://docs.example.com)\nwith details'), '');
  assert.equal(host('See [Overview](https://docs.example.com)'), '');
  assert.equal(host('plain'), '');
  assert.equal(host(''), '');
});
