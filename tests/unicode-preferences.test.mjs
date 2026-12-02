import assert from 'node:assert/strict';
import test from 'node:test';
import {
  defaultInfoviewHostPreferences,
  infoviewGearPreferences,
  infoviewUpstreamConfig,
  parseEditorPreferences,
  resolveInfoviewTypography,
  validateInfoviewPreferences,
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
      autoOpen: false,
      fontFamily: 'serif',
      fontSize: 18,
      lineSpacing: 'relaxed',
    }),
    gear,
  );
});

test('validates 2E.2 InfoView auto-open and typography preferences, legacy records, and boundaries', () => {
  const unicode = defaultUnicodePreferences();
  const parse = (infoview) =>
    parseEditorPreferences(JSON.stringify({ version: 1, unicode, infoview }))
      .infoview;

  assert.deepEqual(defaultInfoviewHostPreferences(), {
    autoOpen: true,
    fontFamily: 'monospace',
    fontSize: 13,
    lineSpacing: 'default',
  });

  // Legacy records containing only 2B.2/2B.3 fields still parse without injecting 2E.2 keys.
  assert.deepEqual(parse({ reverseTacticState: true, debounceTime: 100 }), {
    reverseTacticState: true,
    debounceTime: 100,
  });

  // Valid boundary values for all four 2E.2 fields.
  for (const valid of [
    {
      autoOpen: false,
      fontFamily: 'monospace',
      fontSize: 10,
      lineSpacing: 'compact',
    },
    {
      autoOpen: true,
      fontFamily: 'sans',
      fontSize: 13,
      lineSpacing: 'default',
    },
    {
      autoOpen: false,
      fontFamily: 'serif',
      fontSize: 24,
      lineSpacing: 'relaxed',
    },
  ]) {
    assert.deepEqual(parse(valid), valid);
  }

  // Invalid persisted / programmatic values and unknown keys alongside valid 2E.2 fields.
  for (const invalid of [
    { autoOpen: 'false' },
    { autoOpen: null },
    { fontFamily: 'default' },
    { fontFamily: 'comic-sans' },
    { fontFamily: null },
    { fontSize: 9 },
    { fontSize: 25 },
    { fontSize: 13.5 },
    { fontSize: '16' },
    { fontSize: '' },
    { fontSize: true },
    { fontSize: null },
    { lineSpacing: 'loose' },
    { lineSpacing: 1.55 },
    { lineSpacing: null },
    { autoOpen: false, fontSize: 16, unknownKey: true },
  ]) {
    assert.throws(() => parse(invalid), /InfoView/);
  }
  for (const nonJson of [
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ]) {
    assert.throws(
      () => validateInfoviewPreferences({ fontSize: nonJson }),
      /InfoView/,
    );
  }
});

test('resolves InfoView typography tokens monotonically and strips host-only keys from upstream config', () => {
  assert.deepEqual(resolveInfoviewTypography({}), {
    fontFamily: '"SF Mono", Menlo, monospace',
    fontSize: '13px',
    lineHeight: '20px',
    isDefault: { fontFamily: true, fontSize: true, lineHeight: true },
  });
  assert.deepEqual(
    resolveInfoviewTypography({
      fontFamily: 'sans',
      fontSize: 16,
      lineSpacing: 'relaxed',
    }),
    {
      fontFamily: 'system-ui, sans-serif',
      fontSize: '16px',
      lineHeight: '29px',
      isDefault: { fontFamily: false, fontSize: false, lineHeight: false },
    },
  );
  assert.deepEqual(
    resolveInfoviewTypography({
      fontFamily: 'serif',
      fontSize: 10,
      lineSpacing: 'compact',
    }),
    {
      fontFamily: 'ui-serif, Georgia, serif',
      fontSize: '10px',
      lineHeight: '14px',
      isDefault: { fontFamily: false, fontSize: false, lineHeight: false },
    },
  );
  assert.deepEqual(
    resolveInfoviewTypography({
      fontSize: 24,
      lineSpacing: 'relaxed',
    }),
    {
      fontFamily: '"SF Mono", Menlo, monospace',
      fontSize: '24px',
      lineHeight: '43px',
      isDefault: { fontFamily: true, fontSize: false, lineHeight: false },
    },
  );
  for (let size = 10; size <= 24; size++) {
    const compact = Number.parseInt(
      resolveInfoviewTypography({ fontSize: size, lineSpacing: 'compact' })
        .lineHeight,
      10,
    );
    const medium = Number.parseInt(
      resolveInfoviewTypography({ fontSize: size, lineSpacing: 'default' })
        .lineHeight,
      10,
    );
    const relaxed = Number.parseInt(
      resolveInfoviewTypography({ fontSize: size, lineSpacing: 'relaxed' })
        .lineHeight,
      10,
    );
    assert.ok(
      compact < medium && medium < relaxed,
      `monotonic lineHeight at ${size}px`,
    );
  }

  const base = {
    allErrorsOnLine: true,
    autoOpenShowsGoal: true,
    debounceTime: 50,
    expectedTypeVisibility: 'Expanded by default',
    showGoalNames: true,
    emphasizeFirstGoal: false,
    reverseTacticState: false,
    hideTypeAssumptions: false,
    hideInstanceAssumptions: false,
    hideInaccessibleAssumptions: false,
    hideLetValues: false,
    showTooltipOnHover: true,
    messageOrder: 'Sort by proximity to text cursor',
  };
  const upstream = infoviewUpstreamConfig(
    {
      autoOpen: false,
      fontFamily: 'sans',
      fontSize: 16,
      lineSpacing: 'relaxed',
      debounceTime: 125,
      showGoalNames: false,
    },
    base,
  );
  assert.deepEqual(upstream, {
    ...base,
    debounceTime: 125,
    showGoalNames: false,
  });
  for (const hostKey of ['autoOpen', 'fontFamily', 'fontSize', 'lineSpacing']) {
    assert.equal(Object.hasOwn(upstream, hostKey), false);
  }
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
