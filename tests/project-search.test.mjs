import assert from 'node:assert/strict';
import test from 'node:test';
import { findInText, projectPathFilter } from '../src/project-search.mjs';

test('project search applies component-aware include and exclude patterns', () => {
  const filter = projectPathFilter(
    '**/*.lean, Guide/*.md',
    '**/.draft/**, **/Skip.lean',
  );
  assert.deepEqual(
    [
      'Root.lean',
      'src/Roots.lean',
      'src/.draft/Local.lean',
      'src/Skip.lean',
      'Guide/Help.md',
      'Guide/nested/Help.md',
      'Guide/.note.md',
    ].filter(filter),
    ['Root.lean', 'src/Roots.lean', 'Guide/Help.md', 'Guide/.note.md'],
  );
});

test('a long nonmatching pattern with repeated wildcards stays bounded', () => {
  const filter = projectPathFilter(`${'*a'.repeat(36)}b.lean`, '');
  assert.equal(filter(`${'a'.repeat(150)}c.lean`), false);
  assert.equal(filter(`${'a'.repeat(150)}b.lean`), true);
});

test('project search is literal and reports nonoverlapping UTF-16 positions', () => {
  const matches = [
    ...findInText('\ufeff😀 [sum] [SUM]\r\n[sum]\rEnd', '[sum]', false),
  ];
  assert.deepEqual(
    matches.map(({ range }) => range),
    [
      { start: { line: 0, character: 3 }, end: { line: 0, character: 8 } },
      { start: { line: 0, character: 9 }, end: { line: 0, character: 14 } },
      { start: { line: 1, character: 0 }, end: { line: 1, character: 5 } },
    ],
  );
  assert.equal([...findInText('[SUM] [sum]', '[sum]', true)].length, 1);
  assert.equal([...findInText('anything', '', true)].length, 0);
});
