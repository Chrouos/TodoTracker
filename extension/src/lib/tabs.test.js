import test from 'node:test';
import assert from 'node:assert/strict';
import { nextTabIndex } from './tabs.js';

test('arrow keys wrap around the tab list', () => {
  assert.equal(nextTabIndex('ArrowRight', 2, 3), 0);
  assert.equal(nextTabIndex('ArrowLeft', 0, 3), 2);
  assert.equal(nextTabIndex('ArrowDown', 0, 3), 1);
  assert.equal(nextTabIndex('ArrowUp', 1, 3), 0);
});

test('Home and End jump to the ends; other keys are ignored', () => {
  assert.equal(nextTabIndex('Home', 2, 3), 0);
  assert.equal(nextTabIndex('End', 0, 3), 2);
  assert.equal(nextTabIndex('Enter', 0, 3), null);
  assert.equal(nextTabIndex('ArrowRight', 0, 0), null);
});
