import assert from 'node:assert/strict';
import test from 'node:test';
import { validLeanModuleName } from '../src/lean-module-name.mjs';

test('preserves Lean identifiers and escaped module components', () => {
  for (const name of [
    'Mathlib.Data.Set',
    'Énergie.α₂',
    '𝒜.Greek?',
    'Foo.«some.name with spaces»',
    '«x«y».Z',
  ]) {
    assert.equal(validLeanModuleName(name), true, name);
  }
});

test('rejects malformed or synthetic module names', () => {
  for (const name of [
    'Foo..Bar',
    'not a module name',
    'Foo.',
    '.Bar',
    'Foo.0',
    'Foo.«unterminated',
    'Foo.«a»b',
    '\nFoo',
    'λ.X',
    '«external:file:///tmp/A.lean»',
  ]) {
    assert.equal(validLeanModuleName(name), false, name);
  }
});
