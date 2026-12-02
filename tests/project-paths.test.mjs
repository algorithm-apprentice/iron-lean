import assert from 'node:assert/strict';
import test from 'node:test';
import { filePicks } from '../src/project-paths.mjs';

test('quick open ranks filename prefixes before path matches', () => {
  const files = [
    'Guide/Overview.md',
    'Sources/guide.lean',
    'guide.md',
    'notes.md',
  ];
  assert.deepEqual(
    filePicks(files, 'GUIDE').map(({ path }) => path),
    ['Sources/guide.lean', 'guide.md', 'Guide/Overview.md'],
  );
  assert.equal(filePicks(files, '').length, files.length);
});
