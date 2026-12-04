import assert from 'node:assert/strict';
import test from 'node:test';
import {
  nextPendingSetup,
  openCacheFilePicks,
} from '../src/lake-workflows.mjs';

test('orders open editable Lean tabs with active file first and excludes read-only or Markdown tabs', () => {
  const tabs = [
    { uri: 'file:///p/Z.lean', relative: 'Z.lean', readOnly: false },
    { uri: 'file:///p/A.lean', relative: 'A.lean', readOnly: false },
    { uri: 'file:///p/Guide.md', relative: 'Guide.md', readOnly: false },
    { uri: 'file:///p/Dep.lean', relative: 'Dep.lean', readOnly: true },
    { uri: 'file:///p/M.lean', relative: 'M.lean', readOnly: false },
  ];
  assert.deepEqual(
    openCacheFilePicks(tabs, tabs[4]).map((tab) => tab.relative),
    ['M.lean', 'A.lean', 'Z.lean'],
  );
  assert.deepEqual(
    openCacheFilePicks(tabs, tabs[2]).map((tab) => tab.relative),
    ['A.lean', 'M.lean', 'Z.lean'],
  );
  assert.deepEqual(openCacheFilePicks([tabs[2], tabs[3]], tabs[2]), []);
});

test('updates pendingAcquireSetup only on completing qualifying workflows', () => {
  assert.equal(
    nextPendingSetup('created-mathlib', 'build', 'completed'),
    undefined,
  );
  assert.equal(
    nextPendingSetup('created-mathlib', 'build', 'failed'),
    'created-mathlib',
  );
  assert.equal(
    nextPendingSetup('created-mathlib', 'clean', 'completed'),
    'created-mathlib',
  );
  assert.equal(
    nextPendingSetup('created-mathlib', 'fetch-project-cache', 'completed'),
    undefined,
  );
  assert.equal(
    nextPendingSetup('created-mathlib', 'fetch-file-caches', 'completed'),
    'created-mathlib',
  );
  assert.equal(nextPendingSetup('downloaded', 'build', 'completed'), undefined);
  assert.equal(
    nextPendingSetup('downloaded', 'clean', 'completed'),
    'downloaded',
  );
  assert.equal(
    nextPendingSetup('downloaded', 'post-trust-setup', 'cancelled'),
    'downloaded',
  );
  assert.equal(
    nextPendingSetup('downloaded', 'post-trust-setup', 'completed'),
    undefined,
  );
  assert.equal(
    nextPendingSetup('downloaded', 'update-dependency', 'completed'),
    undefined,
  );
  assert.equal(
    nextPendingSetup('downloaded', 'update-dependency', 'cancelled'),
    'downloaded',
  );
  assert.equal(
    nextPendingSetup('downloaded', 'update-dependency', 'skipped'),
    'downloaded',
  );
  assert.equal(
    nextPendingSetup('created-mathlib', 'update-dependency', 'completed'),
    'created-mathlib',
  );
});
