export const livePreviewFixtures = {
  inlineToggle: [
    {
      source: '**Bold** plain',
      start: 0,
      end: 14,
      command: 'bold',
      expected: { source: '**Bold plain**', selectionStart: 2, selectionEnd: 12 },
    },
    {
      source: '[docs](https://example.com)',
      start: 0,
      end: 27,
      command: 'link',
      expected: { source: 'docs', selectionStart: 0, selectionEnd: 4 },
    },
  ],
  blockToggle: [
    {
      source: '```js\nfirst\nsecond\n```',
      command: 'code-block',
      expected: { source: 'first\nsecond', selectionStart: 0, selectionEnd: 12 },
    },
    {
      source: '---',
      command: 'rule',
      expected: { source: '', selectionStart: 0, selectionEnd: 0 },
    },
  ],
  toolbarState: [
    {
      source: 'Text **Bold**',
      start: 7,
      end: 11,
      expected: { bold: true, rule: false, codeBlock: false },
    },
    {
      source: '---',
      start: 0,
      end: 0,
      expected: { bold: false, rule: true, codeBlock: false },
    },
  ],
};
