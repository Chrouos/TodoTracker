import test from 'node:test';
import assert from 'node:assert/strict';
import { flattenTree } from './tree.js';
import { projectListRows } from './project-list.js';

const project = (id, name, parentId = null) => ({ id, name, parentId });
const tree = flattenTree([
  project('a', 'Alpha'),
  project('a1', 'Api', 'a'),
  project('a1x', 'Login', 'a1'),
  project('a2', 'Web', 'a'),
  project('b', 'Beta'),
  project('b1', 'Docs', 'b'),
  project('c', 'Gamma'),
]);
const ids = (options) => projectListRows(tree, options).map((row) => row.id);

test('lists everything until something is collapsed or searched', () => {
  assert.deepEqual(ids(), ['a', 'a1', 'a1x', 'a2', 'b', 'b1', 'c']);
  assert.deepEqual(projectListRows(tree).filter((row) => row.hasChildren).map((row) => row.id), ['a', 'a1', 'b']);
  assert.deepEqual(projectListRows([]), []);
});

test('collapsing hides the whole subtree and only that subtree', () => {
  assert.deepEqual(ids({ collapsed: new Set(['a']) }), ['a', 'b', 'b1', 'c']);
  assert.deepEqual(ids({ collapsed: new Set(['a1']) }), ['a', 'a1', 'a2', 'b', 'b1', 'c']);
  assert.deepEqual(ids({ collapsed: new Set(['a', 'a1', 'b']) }), ['a', 'b', 'c']);
  assert.deepEqual(ids({ collapsed: new Set(['c', 'deleted']) }), ['a', 'a1', 'a1x', 'a2', 'b', 'b1', 'c'], 'ids without children are ignored');
});

test('searching keeps ancestors and descendants and looks inside collapsed projects', () => {
  const collapsed = new Set(['a', 'b']);
  assert.deepEqual(ids({ collapsed, query: ' LOGIN ' }), ['a', 'a1', 'a1x']);
  assert.deepEqual(ids({ collapsed, query: 'api' }), ['a', 'a1', 'a1x']);
  assert.deepEqual(ids({ collapsed, query: 'beta' }), ['b', 'b1']);
  assert.deepEqual(ids({ query: 'zzz' }), []);
});

test('a match nested in a match does not end the outer one early', () => {
  const nested = flattenTree([project('p', 'app'), project('p1', 'app core', 'p'), project('p2', 'misc', 'p'), project('q', 'other')]);
  assert.deepEqual(projectListRows(nested, { query: 'app' }).map((row) => row.id), ['p', 'p1', 'p2']);
});
