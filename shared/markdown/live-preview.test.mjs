import assert from 'node:assert/strict';
import test from 'node:test';
import { livePreviewFixtures } from './live-preview-fixtures.js';
import {
  activeToolbarState,
  toggleBlockSource,
  toggleInlineSource,
} from './live-preview.js';

test('toggles bold, italic, and inline code around a source selection', () => {
  for (const [command, expected] of [
    ['bold', '**Text**'],
    ['italic', '*Text*'],
    ['inline-code', '`Text`'],
  ]) {
    const added = toggleInlineSource('Text', 0, 4, command);
    const removed = toggleInlineSource(
      added.source,
      added.selectionStart,
      added.selectionEnd,
      command,
    );

    assert.equal(added.source, expected);
    assert.equal(removed.source, 'Text');
    assert.deepEqual(
      [removed.selectionStart, removed.selectionEnd],
      [0, 4],
    );
  }
});

test('normalizes mixed bold selection instead of nesting duplicate markers', () => {
  assert.deepEqual(toggleInlineSource('**Bold** plain', 0, 14, 'bold'), {
    source: '**Bold plain**',
    selectionStart: 2,
    selectionEnd: 12,
  });
});

test('inserts a useful placeholder for a collapsed inline selection', () => {
  assert.deepEqual(toggleInlineSource('', 0, 0, 'bold'), {
    source: '**粗體文字**',
    selectionStart: 2,
    selectionEnd: 6,
  });
});

test('removes a selected link while preserving its label', () => {
  assert.deepEqual(toggleInlineSource('[docs](https://example.com)', 0, 27, 'link'), {
    source: 'docs',
    selectionStart: 0,
    selectionEnd: 4,
  });
});

test('toggles block syntax off and applies heading and rule syntax', () => {
  for (const [command, source, expected] of [
    ['heading', '## Heading', 'Heading'],
    ['unordered-list', '- Item', 'Item'],
    ['ordered-list', '1. Item', 'Item'],
    ['task', '- [ ] Task', 'Task'],
    ['quote', '> Quote', 'Quote'],
    ['code-block', '```js\nconst value = 1;\n```', 'const value = 1;'],
    ['rule', '---', ''],
  ]) {
    assert.equal(toggleBlockSource(source, command).source, expected);
  }

  assert.equal(toggleBlockSource('Heading', 'heading').source, '## Heading');
  assert.equal(toggleBlockSource('Paragraph', 'rule').source, '---');
});

test('inserts a complete table template and reports active toolbar state', () => {
  const existingTable = '| A | B |\n| --- | --- |\n| 1 | 2 |';
  assert.equal(
    toggleBlockSource('', 'table').source,
    '| Column 1 | Column 2 |\n| --- | --- |\n| Value 1 | Value 2 |',
  );
  assert.equal(toggleBlockSource(existingTable, 'table').source, existingTable);
  assert.deepEqual(activeToolbarState('Text **Bold**', 7, 11), {
    bold: true,
    italic: false,
    inlineCode: false,
    link: false,
    heading: false,
    unorderedList: false,
    orderedList: false,
    task: false,
    quote: false,
    codeBlock: false,
    table: false,
    rule: false,
  });
  assert.equal(activeToolbarState('---', 0, 0).rule, true);
});

test('keeps shared live preview parity fixtures executable', () => {
  for (const fixture of livePreviewFixtures.inlineToggle) {
    assert.deepEqual(
      toggleInlineSource(fixture.source, fixture.start, fixture.end, fixture.command),
      fixture.expected,
    );
  }
  for (const fixture of livePreviewFixtures.blockToggle) {
    assert.deepEqual(toggleBlockSource(fixture.source, fixture.command), fixture.expected);
  }
  for (const fixture of livePreviewFixtures.toolbarState) {
    const state = activeToolbarState(fixture.source, fixture.start, fixture.end);
    for (const [key, expected] of Object.entries(fixture.expected)) assert.equal(state[key], expected);
  }
});
