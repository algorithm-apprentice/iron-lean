import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DOWNLOAD_PRESETS,
  suggestDownloadFolderName,
  validDownloadFolderName,
} from '../src/project-download.mjs';

test('exposes the official Mathlib and Mathematics in Lean presets', () => {
  assert.deepEqual(
    DOWNLOAD_PRESETS.map(({ id, url, folder }) => ({ id, url, folder })),
    [
      {
        id: 'mathlib',
        url: 'https://github.com/leanprover-community/mathlib4',
        folder: 'mathlib4',
      },
      {
        id: 'mathematics-in-lean',
        url: 'https://github.com/leanprover-community/mathematics_in_lean',
        folder: 'mathematics_in_lean',
      },
    ],
  );
});

test('validates download folder names and rejects Lean root markers', () => {
  for (const valid of [
    'mathlib4',
    'mathematics_in_lean',
    'lean-4.36',
    '2026_proofs',
    'A',
    'a'.repeat(64),
  ]) {
    assert.equal(validDownloadFolderName(valid), true, valid);
  }
  for (const invalid of [
    '',
    ' ',
    '.hidden',
    '..',
    '.git',
    '.lake',
    '.iron-lean-download-1',
    '-leading-dash',
    'trailing-dot.',
    'has space',
    'dir/name',
    'dir\\name',
    'a'.repeat(65),
    'lean-toolchain',
    'Lean-Toolchain',
    'lakefile.lean',
    'LAKEFILE.TOML',
    'lake-manifest.json',
  ]) {
    assert.equal(validDownloadFolderName(invalid), false, invalid);
  }
});

test('suggests sanitized folder names from HTTPS URLs without suggesting markers', () => {
  assert.equal(
    suggestDownloadFolderName(
      'https://github.com/leanprover-community/mathlib4',
    ),
    'mathlib4',
  );
  assert.equal(
    suggestDownloadFolderName(
      'https://github.com/leanprover-community/mathematics_in_lean.git/',
    ),
    'mathematics_in_lean',
  );
  assert.equal(
    suggestDownloadFolderName('https://github.com/org/my-repo.GIT///'),
    'my-repo',
  );
  assert.equal(suggestDownloadFolderName('https://github.com/'), '');
  assert.equal(suggestDownloadFolderName('https://github.com'), '');
  assert.equal(
    suggestDownloadFolderName('https://example.com/org/lakefile.lean'),
    '',
  );
  assert.equal(
    suggestDownloadFolderName('https://example.com/org/lean-toolchain.git'),
    '',
  );
  assert.equal(
    suggestDownloadFolderName(
      'http://github.com/leanprover-community/mathlib4',
    ),
    '',
  );
  assert.equal(
    suggestDownloadFolderName('https://github.com/org/repo?foo=1'),
    '',
  );
  assert.equal(suggestDownloadFolderName('https://[invalid'), '');
});
