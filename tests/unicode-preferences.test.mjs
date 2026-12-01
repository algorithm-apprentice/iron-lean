import assert from 'node:assert/strict';
import test from 'node:test';
import {
  infoviewGearPreferences,
  parseEditorPreferences,
} from '../src/editor-preferences.mjs';
import {
  defaultUnicodePreferences,
  validateUnicodePreferences,
} from '../src/unicode-preferences.mjs';

test('an older Unicode-only record keeps its customized input and gains proof defaults', () => {
  const unicode = { ...defaultUnicodePreferences(), leader: ';' };
  const parsed = parseEditorPreferences(
    JSON.stringify({ version: 1, unicode }),
  );
  assert.deepEqual(parsed.unicode, unicode);
  assert.deepEqual(parsed.proof, {
    showUnsolved: true,
    accomplished: 'double-checkmark',
    showDiagnosticGutter: true,
    editDelayMs: 750,
    unsolvedLightColor: null,
    unsolvedDarkColor: null,
  });
});

test('validates the five proof presets and rejects a malformed present section', () => {
  const unicode = defaultUnicodePreferences();
  for (const accomplished of [
    'off',
    'double-checkmark',
    'circled-checkmark',
    'octopus',
    'tada',
  ]) {
    const proof = { showUnsolved: false, accomplished };
    assert.deepEqual(
      parseEditorPreferences(JSON.stringify({ version: 1, unicode, proof }))
        .proof,
      {
        ...proof,
        showDiagnosticGutter: true,
        editDelayMs: 750,
        unsolvedLightColor: null,
        unsolvedDarkColor: null,
      },
    );
  }
  for (const proof of [
    null,
    {},
    { showUnsolved: true, accomplished: 'unknown' },
  ]) {
    assert.throws(
      () =>
        parseEditorPreferences(JSON.stringify({ version: 1, unicode, proof })),
      /proof decorations/i,
    );
  }
});

test('proof gutter preferences default each absent field and preserve explicit overrides', () => {
  const unicode = defaultUnicodePreferences();
  const original = { showUnsolved: false, accomplished: 'tada' };
  const parse = (patch) =>
    parseEditorPreferences(
      JSON.stringify({ version: 1, unicode, proof: { ...original, ...patch } }),
    ).proof;
  assert.deepEqual(parse({ showDiagnosticGutter: false }), {
    ...original,
    showDiagnosticGutter: false,
    editDelayMs: 750,
    unsolvedLightColor: null,
    unsolvedDarkColor: null,
  });
  assert.deepEqual(parse({ editDelayMs: 0 }), {
    ...original,
    showDiagnosticGutter: true,
    editDelayMs: 0,
    unsolvedLightColor: null,
    unsolvedDarkColor: null,
  });
  for (const patch of [
    { showDiagnosticGutter: null },
    { editDelayMs: null },
    { editDelayMs: -1 },
    { editDelayMs: 1.5 },
    { editDelayMs: 30_001 },
  ]) {
    assert.throws(() => parse(patch), /proof decorations/i);
  }
});

test('unsolved colors preserve independent overrides and reject invalid persisted values', () => {
  const unicode = defaultUnicodePreferences();
  const proof = {
    showUnsolved: true,
    accomplished: 'tada',
    unsolvedLightColor: '#123abc',
  };
  const parse = (patch) =>
    parseEditorPreferences(
      JSON.stringify({ version: 1, unicode, proof: { ...proof, ...patch } }),
    ).proof;
  assert.equal(parse({}).unsolvedLightColor, '#123ABC');
  assert.equal(parse({}).unsolvedDarkColor, null);
  assert.equal(
    parse({ unsolvedDarkColor: '#00ff00' }).unsolvedDarkColor,
    '#00FF00',
  );
  assert.throws(
    () => parse({ unsolvedDarkColor: 'red' }),
    /proof decorations/i,
  );
});

test('InfoView defaults are optional and validate gear and rendering overrides', () => {
  const unicode = defaultUnicodePreferences();
  const parse = (infoview) =>
    parseEditorPreferences(JSON.stringify({ version: 1, unicode, infoview }));
  assert.deepEqual(parse(undefined).infoview, {});
  assert.deepEqual(
    parse({ reverseTacticState: true, showGoalNames: false }).infoview,
    { reverseTacticState: true, showGoalNames: false },
  );
  const rendering = {
    autoOpenShowsGoal: false,
    showTooltipOnHover: false,
    debounceTime: 0,
    expectedTypeVisibility: 'Collapsed by default',
    messageOrder: 'Sort by message location',
  };
  assert.deepEqual(parse(rendering).infoview, rendering);
  for (const draft of [
    null,
    [],
    { showGoalNames: 0 },
    { autoOpenShowsGoal: 'false' },
    { allErrorsOnLine: false },
    { debounceTime: 10_001 },
    { debounceTime: -1 },
    { debounceTime: 0.1 },
    { expectedTypeVisibility: 'Collapsed' },
    { messageOrder: null },
  ])
    assert.throws(() => parse(draft), /InfoView/);
});

test('the InfoView gear cannot change rendering preferences submitted in a full config', () => {
  const gear = {
    reverseTacticState: true,
    showGoalNames: false,
    emphasizeFirstGoal: true,
    hideTypeAssumptions: false,
    hideInstanceAssumptions: true,
    hideInaccessibleAssumptions: false,
    hideLetValues: true,
  };
  assert.deepEqual(
    infoviewGearPreferences({
      ...gear,
      debounceTime: 999,
      expectedTypeVisibility: 'Hidden',
    }),
    gear,
  );
});

test('uses the pinned language defaults and round-trips a versioned preferences record', () => {
  const defaults = defaultUnicodePreferences();
  assert.deepEqual(defaults.languages, ['lean4', 'lean']);
  const unicode = {
    ...defaults,
    leader: ';',
    customTranslations: { alpha: 'α' },
  };
  assert.deepEqual(
    parseEditorPreferences(JSON.stringify({ version: 1, unicode })).unicode,
    unicode,
  );
});

test('rejects unknown schemas and leaders the upstream rewriter cannot track', () => {
  assert.throws(() => parseEditorPreferences('{"version":2}'), /version/);
  for (const leader of ['💡', ' ', '\n', '\ud800']) {
    assert.throws(
      () =>
        validateUnicodePreferences({ ...defaultUnicodePreferences(), leader }),
      /leader/i,
    );
  }
});
