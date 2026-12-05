import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_LOGGING_ALLOWED_METHODS,
  defaultDiagnosticsPreferences,
  parseEditorPreferences,
  validateDiagnosticsPreferences,
} from '../src/editor-preferences.mjs';
import {
  buildLspLogConfig,
  changedServerPreferenceLabels,
  loggingConfigChanged,
  visibleSetupIssues,
} from '../src/setup-diagnostics.mjs';

test('validates diagnostics preferences, defaults, legacy partial records, and always-ask enforcement', () => {
  assert.equal(DEFAULT_LOGGING_ALLOWED_METHODS.length, 29);
  const defaults = defaultDiagnosticsPreferences();
  assert.deepEqual(defaults, {
    autofocusOutput: false,
    showSetupWarnings: true,
    logging: {
      enabled: false,
      dir: '',
      allowedMethods: [...DEFAULT_LOGGING_ALLOWED_METHODS],
      disallowedMethods: [],
    },
  });

  // Legacy record without diagnostics section defaults cleanly.
  const legacy = parseEditorPreferences(
    JSON.stringify({
      version: 1,
      unicode: {
        enabled: true,
        leader: '\\',
        eagerReplacementEnabled: true,
        languages: ['lean4'],
        customTranslations: {},
      },
    }),
  );
  assert.deepEqual(legacy.diagnostics, defaults);

  // Deduplicates methods and preserves empty allowedMethods ("allow all").
  const custom = validateDiagnosticsPreferences({
    autofocusOutput: true,
    showSetupWarnings: false,
    logging: {
      enabled: true,
      dir: '.lake/logs',
      allowedMethods: [],
      disallowedMethods: ['$/lean/fileProgress', '$/lean/fileProgress'],
    },
  });
  assert.deepEqual(custom, {
    autofocusOutput: true,
    showSetupWarnings: false,
    logging: {
      enabled: true,
      dir: '.lake/logs',
      allowedMethods: [],
      disallowedMethods: ['$/lean/fileProgress'],
    },
  });

  // Rejects unknown keys including any attempt to disable install consent.
  assert.throws(
    () =>
      validateDiagnosticsPreferences({
        alwaysAskBeforeInstallingLeanVersions: false,
      }),
    /unsupported|unknown/i,
  );
  assert.throws(
    () =>
      validateDiagnosticsPreferences({
        logging: { enabled: true, extra: 1 },
      }),
    /unsupported|unknown/i,
  );

  // Rejects unsafe logging.dir values.
  for (const badDir of [
    '..',
    '../outside',
    'a/../b',
    './logs',
    'a/./b',
    '~',
    '~/logs',
    'a\\b',
    '.',
    '/',
    '///',
    ' .lake/logs',
    '.lake/logs ',
    'bad\0dir',
    'bad\ndir',
    'a'.repeat(513),
  ]) {
    assert.throws(
      () => validateDiagnosticsPreferences({ logging: { dir: badDir } }),
      /log directory|logging/i,
      `expected rejection for dir=${JSON.stringify(badDir)}`,
    );
  }

  // Rejects invalid LSP method filters and non-boolean / malformed persisted records.
  assert.throws(
    () =>
      validateDiagnosticsPreferences({
        logging: { allowedMethods: ['bad method!'] },
      }),
    /method/i,
  );
  assert.throws(
    () =>
      validateDiagnosticsPreferences({
        logging: { allowedMethods: [''] },
      }),
    /method/i,
  );
  assert.throws(
    () =>
      validateDiagnosticsPreferences({
        logging: { allowedMethods: ['a'.repeat(129)] },
      }),
    /method/i,
  );
  assert.throws(
    () =>
      validateDiagnosticsPreferences({
        logging: {
          disallowedMethods: Array.from({ length: 129 }, (_, i) => `m/${i}`),
        },
      }),
    /method/i,
  );
  assert.throws(
    () => validateDiagnosticsPreferences({ autofocusOutput: 'yes' }),
    /boolean/i,
  );
  assert.throws(
    () => validateDiagnosticsPreferences({ showSetupWarnings: 1 }),
    /boolean/i,
  );
  assert.throws(
    () => validateDiagnosticsPreferences({ logging: { enabled: 'true' } }),
    /boolean/i,
  );
  assert.throws(
    () => validateDiagnosticsPreferences({ logging: null }),
    /object/i,
  );
  assert.throws(() => validateDiagnosticsPreferences([]), /object/i);

  // Round-trip persistence and malformed diagnostics rejection via parseEditorPreferences.
  const roundTrip = parseEditorPreferences(
    JSON.stringify({
      version: 1,
      unicode: legacy.unicode,
      diagnostics: custom,
    }),
  );
  assert.deepEqual(roundTrip.diagnostics, custom);
  assert.throws(
    () =>
      parseEditorPreferences(
        JSON.stringify({
          version: 1,
          unicode: legacy.unicode,
          diagnostics: { alwaysAskBeforeInstallingLeanVersions: false },
        }),
      ),
    /unsupported/i,
  );
});

test('computes logCfg, restart sensitivity, and setup warning visibility cleanly', () => {
  const offA = {
    enabled: false,
    dir: '',
    allowedMethods: ['textDocument/hover'],
    disallowedMethods: [],
  };
  const offB = {
    enabled: false,
    dir: '.lake/logs',
    allowedMethods: [],
    disallowedMethods: ['$/lean/fileProgress'],
  };
  // Editing logging.dir or filters while disabled must not trigger a restart notice.
  assert.equal(loggingConfigChanged(offA, offB), false);

  const onA = { ...offA, enabled: true };
  const onB = { ...offB, enabled: true };
  assert.equal(loggingConfigChanged(offA, onA), true);
  assert.equal(loggingConfigChanged(onA, onB), true);
  assert.equal(loggingConfigChanged(onA, { ...onA }), false);

  const server = { serverArgs: [], envPathExtensions: [] };
  assert.deepEqual(
    changedServerPreferenceLabels(
      { serverArgs: [], envPathExtensions: [], logging: offA },
      server,
      offB,
    ),
    [],
  );
  assert.deepEqual(
    changedServerPreferenceLabels(
      { serverArgs: [], envPathExtensions: [], logging: offA },
      server,
      onA,
    ),
    ['server logging'],
  );
  assert.deepEqual(
    changedServerPreferenceLabels(
      { serverArgs: [], envPathExtensions: [], logging: onA },
      { serverArgs: ['-Dfoo'], envPathExtensions: [] },
      onB,
    ),
    ['server arguments', 'server logging'],
  );

  assert.equal(buildLspLogConfig(offA, '/tmp/logs'), undefined);
  assert.equal(buildLspLogConfig(onA, null), undefined);
  assert.deepEqual(buildLspLogConfig(onA, '/tmp/logs'), {
    logDir: '/tmp/logs',
    allowedMethods: ['textDocument/hover'],
  });
  // Empty allowedMethods omits allowedMethods (allowing all except disallowedMethods).
  assert.deepEqual(buildLspLogConfig(onB, '/tmp/logs'), {
    logDir: '/tmp/logs',
    disallowedMethods: ['$/lean/fileProgress'],
  });

  // showSetupWarnings: false hides warnings while keeping errors visible.
  const report = {
    errors: [{ id: 'elan', title: 'Elan missing', detail: 'Install Elan.' }],
    warnings: [
      {
        id: 'clt',
        title: 'Git missing',
        detail: 'Install Command Line Tools.',
      },
    ],
  };
  assert.deepEqual(visibleSetupIssues(report, true), {
    errors: report.errors,
    warnings: report.warnings,
  });
  assert.deepEqual(visibleSetupIssues(report, false), {
    errors: report.errors,
    warnings: [],
  });
});
