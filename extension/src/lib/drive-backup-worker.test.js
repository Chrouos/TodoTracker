import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.chrome = {
  runtime: { id: 'abc', getURL: (path) => `chrome-extension://abc/${path}` },
  identity: {},
  storage: { local: { get: async () => ({}), set: async () => {} } },
};
const { isOptionsPage } = await import('./drive-backup-worker.js');

test('Drive backup requests are accepted from the options page with any tab hash', () => {
  assert.equal(isOptionsPage('chrome-extension://abc/src/options/options.html'), true);
  assert.equal(isOptionsPage('chrome-extension://abc/src/options/options.html#settings'), true);
  assert.equal(isOptionsPage('chrome-extension://abc/src/options/options.html?x=1#todos'), true);
  assert.equal(isOptionsPage('chrome-extension://abc/src/popup/popup.html'), false);
  assert.equal(isOptionsPage('chrome-extension://other/src/options/options.html'), false);
  assert.equal(isOptionsPage('https://example.com/src/options/options.html'), false);
  assert.equal(isOptionsPage(undefined), false);
});
