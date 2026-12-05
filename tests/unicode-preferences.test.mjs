import assert from 'node:assert/strict';
import test from 'node:test';
import {
  composeConfigurationNotice,
  defaultInfoviewHostPreferences,
  defaultServerPreferences,
  infoviewGearPreferences,
  infoviewUpstreamConfig,
  parseEditorPreferences,
  resolveInfoviewTypography,
  supportsDependencyBuildMode,
  validateInfoviewPreferences,
  validateServerPreferences,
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
      enableWidgets: true,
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
    enableWidgets: false,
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
    { enableWidgets: 'true' },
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
  assert.deepEqual(parse({ enableWidgets: true }), { enableWidgets: true });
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

test('validates 2F server preferences, partial records, UTF-8 byte limits, blocked flags, and PATH safety', () => {
  const unicode = defaultUnicodePreferences();
  const parse = (server) =>
    parseEditorPreferences(JSON.stringify({ version: 1, unicode, server }))
      .server;

  assert.deepEqual(defaultServerPreferences(), {
    automaticallyBuildDependencies: false,
    serverArgs: [],
    envPathExtensions: [],
    traceServer: 'off',
  });
  // Legacy records without `server` receive defaults; partial `server` defaults omitted keys.
  assert.deepEqual(
    parseEditorPreferences(JSON.stringify({ version: 1, unicode })).server,
    defaultServerPreferences(),
  );
  assert.deepEqual(parse({ traceServer: 'messages' }), {
    automaticallyBuildDependencies: false,
    serverArgs: [],
    envPathExtensions: [],
    traceServer: 'messages',
  });
  assert.deepEqual(
    parse({
      automaticallyBuildDependencies: true,
      serverArgs: [
        '-DwarningAsError=true',
        '-Dpp.heavy=true',
        '-M',
        '4096',
        '--profile',
        '--stats',
        '-q',
      ],
      envPathExtensions: ['.', 'tools/bin', '/opt/homebrew/bin'],
      traceServer: 'verbose',
    }),
    {
      automaticallyBuildDependencies: true,
      serverArgs: [
        '-DwarningAsError=true',
        '-Dpp.heavy=true',
        '-M',
        '4096',
        '--profile',
        '--stats',
        '-q',
      ],
      envPathExtensions: ['.', 'tools/bin', '/opt/homebrew/bin'],
      traceServer: 'verbose',
    },
  );
  assert.equal(parse({ traceServer: 'compact' }).traceServer, 'compact');

  // UTF-8 byte limit (512 bytes): 171 * 3-byte CJK chars = 513 bytes rejected; 170 * 3 = 510 accepted.
  const cjk510 = '中'.repeat(170);
  const cjk513 = '中'.repeat(171);
  assert.deepEqual(
    parse({ serverArgs: [`-Dfoo=${cjk510.slice(0, 168)}`] }).serverArgs.length,
    1,
  );
  assert.throws(() => parse({ serverArgs: [cjk513] }), /server/i);
  assert.throws(() => parse({ envPathExtensions: [cjk513] }), /server|PATH/i);

  // Count limit (> 32 entries).
  assert.equal(
    validateServerPreferences({ serverArgs: Array(32).fill('-q') }).serverArgs
      .length,
    32,
  );
  assert.throws(
    () => validateServerPreferences({ serverArgs: Array(33).fill('-q') }),
    /server/i,
  );
  assert.throws(
    () =>
      validateServerPreferences({ envPathExtensions: Array(33).fill('bin') }),
    /server|PATH/i,
  );

  // Invalid shapes, unknown keys, whitespace, NUL/newlines, blocked flags, :, .., and ~.
  for (const invalid of [
    null,
    [],
    { unknownKey: true },
    { automaticallyBuildDependencies: 'true' },
    { traceServer: 'debug' },
    { serverArgs: '-q' },
    { serverArgs: [123] },
    { serverArgs: [''] },
    { serverArgs: ['   '] },
    { serverArgs: [' -q'] },
    { serverArgs: ['-q '] },
    { serverArgs: ['-q\0'] },
    { serverArgs: ['-q\n-Dfoo=true'] },
    { serverArgs: ['--'] },
    { serverArgs: ['--server'] },
    { serverArgs: ['--worker'] },
    { serverArgs: ['--stdin'] },
    { serverArgs: ['--run'] },
    { serverArgs: ['-h'] },
    { serverArgs: ['--help'] },
    { serverArgs: ['-v'] },
    { serverArgs: ['--version'] },
    { serverArgs: ['-V'] },
    { serverArgs: ['--short-version'] },
    { serverArgs: ['-g'] },
    { serverArgs: ['--githash'] },
    { serverArgs: ['--features'] },
    { serverArgs: ['--print-prefix'] },
    { serverArgs: ['--print-libdir'] },
    { serverArgs: ['--deps'] },
    { serverArgs: ['--src-deps'] },
    { serverArgs: ['--json'] },
    { serverArgs: ['--setup'] },
    { serverArgs: ['--setup=foo.json'] },
    { serverArgs: ['--incr-save=a'] },
    { serverArgs: ['--incr-load=a'] },
    { serverArgs: ['--incr-header-save=a'] },
    { serverArgs: ['--plugin'] },
    { serverArgs: ['--plugin=evil.dylib'] },
    { serverArgs: ['--pl=/tmp/evil.dylib'] },
    { serverArgs: ['--plug=/tmp/evil.dylib'] },
    { serverArgs: ['--load-dynlib'] },
    { serverArgs: ['--load-dynlib=/tmp/evil.dylib'] },
    { serverArgs: ['--l=/tmp/evil.dylib'] },
    { serverArgs: ['--load=/tmp/evil.dylib'] },
    { serverArgs: ['--w'] },
    { serverArgs: ['--ru'] },
    { serverArgs: ['--run=foo.lean'] },
    { serverArgs: ['--server=1'] },
    { serverArgs: ['--help=1'] },
    { serverArgs: ['-qh'] },
    { serverArgs: ['-qv'] },
    { serverArgs: ['-qqV'] },
    { serverArgs: ['-qg'] },
    { envPathExtensions: '/opt/bin' },
    { envPathExtensions: [''] },
    { envPathExtensions: ['  '] },
    { envPathExtensions: [' /opt/bin'] },
    { envPathExtensions: ['/a:/b'] },
    { envPathExtensions: ['/a\0b'] },
    { envPathExtensions: ['/a\nb'] },
    { envPathExtensions: ['~/bin'] },
    { envPathExtensions: ['~'] },
    { envPathExtensions: ['~user/bin'] },
    { envPathExtensions: ['..'] },
    { envPathExtensions: ['../tools'] },
    { envPathExtensions: ['tools/../bin'] },
  ]) {
    assert.throws(() => parse(invalid), /server|PATH|argument/i);
  }
});

test('checks Lean >= 4.2.0 dependencyBuildMode support and composes restart notices', () => {
  assert.equal(supportsDependencyBuildMode('4.0.0'), false);
  assert.equal(supportsDependencyBuildMode('4.1.0'), false);
  assert.equal(supportsDependencyBuildMode('4.1.9-rc1'), false);
  assert.equal(supportsDependencyBuildMode('3.51.1'), false);
  assert.equal(supportsDependencyBuildMode('4.2.0-rc1'), true);
  assert.equal(supportsDependencyBuildMode('4.2.0'), true);
  assert.equal(supportsDependencyBuildMode('4.36.0'), true);
  assert.equal(supportsDependencyBuildMode('5.0.0'), true);
  assert.equal(supportsDependencyBuildMode(undefined), undefined);
  assert.equal(supportsDependencyBuildMode('custom'), undefined);

  assert.equal(composeConfigurationNotice({}, null), null);
  assert.deepEqual(
    composeConfigurationNotice({ changedFiles: ['lakefile.toml'] }),
    {
      banner:
        'Project configuration changed (lakefile.toml). Restart Lean to apply it.',
      title: 'Project configuration changed',
      copy: 'Restart Lean to use the current Lake configuration.',
    },
  );
  assert.deepEqual(
    composeConfigurationNotice({
      changedServerPreferences: ['server arguments'],
    }),
    {
      banner:
        'Server preferences changed (server arguments). Restart Lean to apply them.',
      title: 'Lean server preferences changed',
      copy: 'Restart Lean to use the current server preferences.',
    },
  );
  assert.deepEqual(
    composeConfigurationNotice({
      changedFiles: ['lean-toolchain'],
      changedServerPreferences: ['server arguments', 'PATH extensions'],
    }),
    {
      banner:
        'Project configuration (lean-toolchain) and server preferences (server arguments, PATH extensions) changed. Restart Lean to apply them.',
      title: 'Configuration and server preferences changed',
      copy: 'Restart Lean to use the current Lake configuration and server preferences.',
    },
  );
  assert.deepEqual(
    composeConfigurationNotice({
      configCheckError: 'EACCES',
    }),
    {
      banner: 'Cannot verify project configuration: EACCES',
      title: 'Project configuration changed',
      copy: 'Restart Lean to use the current Lake configuration.',
    },
  );
  assert.deepEqual(
    composeConfigurationNotice({
      configCheckError: 'EACCES',
      changedServerPreferences: ['PATH extensions'],
    }),
    {
      banner:
        'Server preferences changed (PATH extensions). Restart Lean to apply them. Cannot verify project configuration: EACCES',
      title: 'Lean server preferences changed',
      copy: 'Restart Lean to use the current server preferences.',
    },
  );
});

test('describes a changed standalone pin as a Lean toolchain change', () => {
  assert.deepEqual(
    composeConfigurationNotice({
      standalone: true,
      changedFiles: ['lean-toolchain'],
    }),
    {
      banner:
        'Lean toolchain changed (lean-toolchain). Restart Lean to apply it.',
      title: 'Lean toolchain changed',
      copy: 'Restart Lean to use the current Lean toolchain.',
    },
  );
});
