import { validateShortcuts } from './keyboard-shortcuts.mjs';
import {
  defaultUnicodePreferences,
  validateUnicodePreferences,
} from './unicode-preferences.mjs';

const accomplishedStyles = [
  'off',
  'double-checkmark',
  'circled-checkmark',
  'octopus',
  'tada',
];
const infoviewGearFields = [
  'reverseTacticState',
  'showGoalNames',
  'emphasizeFirstGoal',
  'hideTypeAssumptions',
  'hideInstanceAssumptions',
  'hideInaccessibleAssumptions',
  'hideLetValues',
];

const infoviewFontFamilies = {
  monospace: '"SF Mono", Menlo, monospace',
  sans: 'system-ui, sans-serif',
  serif: 'ui-serif, Georgia, serif',
};
const infoviewLineSpacingFactors = {
  compact: 1.35,
  default: 1.55,
  relaxed: 1.8,
};
const infoviewHostKeys = new Set([
  'autoOpen',
  'enableWidgets',
  'fontFamily',
  'fontSize',
  'lineSpacing',
]);

const isBoolean = (value) => typeof value === 'boolean';
const infoviewValidators = new Map([
  ...infoviewGearFields.map((field) => [field, isBoolean]),
  ['autoOpen', isBoolean],
  ['enableWidgets', isBoolean],
  [
    'fontFamily',
    (value) =>
      typeof value === 'string' && Object.hasOwn(infoviewFontFamilies, value),
  ],
  [
    'fontSize',
    (value) => Number.isInteger(value) && value >= 10 && value <= 24,
  ],
  [
    'lineSpacing',
    (value) =>
      typeof value === 'string' &&
      Object.hasOwn(infoviewLineSpacingFactors, value),
  ],
  ['autoOpenShowsGoal', isBoolean],
  ['showTooltipOnHover', isBoolean],
  [
    'debounceTime',
    (value) => Number.isInteger(value) && value >= 0 && value <= 10_000,
  ],
  [
    'expectedTypeVisibility',
    (value) =>
      ['Expanded by default', 'Collapsed by default', 'Hidden'].includes(value),
  ],
  [
    'messageOrder',
    (value) =>
      ['Sort by proximity to text cursor', 'Sort by message location'].includes(
        value,
      ),
  ],
]);

export function defaultInfoviewHostPreferences() {
  return {
    autoOpen: true,
    enableWidgets: false,
    fontFamily: 'monospace',
    fontSize: 13,
    lineSpacing: 'default',
  };
}

export function resolveInfoviewTypography(overrides = {}) {
  const defaults = defaultInfoviewHostPreferences();
  const fontFamilyKey = overrides?.fontFamily ?? defaults.fontFamily;
  const fontSizeNum = overrides?.fontSize ?? defaults.fontSize;
  const lineSpacingKey = overrides?.lineSpacing ?? defaults.lineSpacing;
  const lineHeightPx = Math.round(
    fontSizeNum * infoviewLineSpacingFactors[lineSpacingKey],
  );
  const defaultLineHeightPx = Math.round(
    defaults.fontSize * infoviewLineSpacingFactors[defaults.lineSpacing],
  );
  return {
    fontFamily: infoviewFontFamilies[fontFamilyKey],
    fontSize: `${fontSizeNum}px`,
    lineHeight: `${lineHeightPx}px`,
    isDefault: {
      fontFamily: fontFamilyKey === defaults.fontFamily,
      fontSize: fontSizeNum === defaults.fontSize,
      lineHeight: lineHeightPx === defaultLineHeightPx,
    },
  };
}

export function infoviewUpstreamConfig(overrides = {}, base = {}) {
  const merged = { ...base };
  for (const [key, value] of Object.entries(overrides ?? {})) {
    if (!infoviewHostKeys.has(key)) merged[key] = value;
  }
  return merged;
}

export function validateInfoviewPreferences(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.entries(value).some(
      ([key, setting]) => !infoviewValidators.get(key)?.(setting),
    )
  ) {
    throw new Error('Invalid InfoView preferences.');
  }
  return { ...value };
}

export function infoviewGearPreferences(config) {
  return validateInfoviewPreferences(
    Object.fromEntries(infoviewGearFields.map((key) => [key, config?.[key]])),
  );
}

export function defaultProofPreferences() {
  return {
    showUnsolved: true,
    accomplished: 'double-checkmark',
    showDiagnosticGutter: true,
    editDelayMs: 750,
    unsolvedLightColor: null,
    unsolvedDarkColor: null,
  };
}

function proofColor(value = null) {
  if (value === null) return null;
  if (typeof value !== 'string' || !/^#[\da-f]{6}$/i.test(value)) {
    throw new Error(
      'Proof decorations colors must be blank or in #RRGGBB format.',
    );
  }
  return value.toUpperCase();
}

export function validateProofPreferences(value) {
  const { showDiagnosticGutter = true, editDelayMs = 750 } = value ?? {};
  if (
    typeof value?.showUnsolved !== 'boolean' ||
    !accomplishedStyles.includes(value?.accomplished) ||
    typeof showDiagnosticGutter !== 'boolean' ||
    !Number.isInteger(editDelayMs) ||
    editDelayMs < 0 ||
    editDelayMs > 30_000
  ) {
    throw new Error('Invalid proof decorations preferences.');
  }
  return {
    showUnsolved: value.showUnsolved,
    accomplished: value.accomplished,
    showDiagnosticGutter,
    editDelayMs,
    unsolvedLightColor: proofColor(value.unsolvedLightColor),
    unsolvedDarkColor: proofColor(value.unsolvedDarkColor),
  };
}

const utf8Encoder = new TextEncoder();
const MAX_SERVER_LIST_ITEMS = 32;
const MAX_SERVER_ITEM_UTF8_BYTES = 512;
const serverTraceLevels = ['off', 'messages', 'compact', 'verbose'];
const blockedServerLongFlags = [
  '--server',
  '--worker',
  '--stdin',
  '--run',
  '--help',
  '--version',
  '--short-version',
  '--githash',
  '--features',
  '--print-prefix',
  '--print-libdir',
  '--deps',
  '--src-deps',
  '--json',
  '--setup',
  '--incr-save',
  '--incr-load',
  '--incr-header-save',
  '--plugin',
  '--load-dynlib',
];
const blockedServerShortFlags = new Set(['h', 'v', 'V', 'g']);
const serverPreferenceKeys = new Set([
  'automaticallyBuildDependencies',
  'serverArgs',
  'envPathExtensions',
  'traceServer',
]);

function isValidServerTextEntry(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value === value.trim() &&
    !/[\0\r\n]/.test(value) &&
    utf8Encoder.encode(value).length <= MAX_SERVER_ITEM_UTF8_BYTES
  );
}

function isBlockedServerArg(value) {
  if (value === '--') return true;
  if (value.startsWith('--')) {
    const flag = value.split('=')[0];
    return (
      flag.length > 2 &&
      blockedServerLongFlags.some((blocked) => blocked.startsWith(flag))
    );
  }
  if (value.startsWith('-') && value.length > 1) {
    const rest = value.slice(1).replace(/^q+/, '');
    return rest.length > 0 && blockedServerShortFlags.has(rest[0]);
  }
  return false;
}

function isValidEnvPathEntry(value) {
  if (!isValidServerTextEntry(value)) return false;
  if (value.includes(':')) return false;
  if (value.startsWith('~')) return false;
  if (value.split(/[\\/]/).includes('..')) return false;
  return true;
}

export function defaultServerPreferences() {
  return {
    automaticallyBuildDependencies: false,
    serverArgs: [],
    envPathExtensions: [],
    traceServer: 'off',
  };
}

export function validateServerPreferences(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid Lean server preferences.');
  }
  for (const key of Object.keys(value)) {
    if (!serverPreferenceKeys.has(key)) {
      throw new Error('Invalid Lean server preferences.');
    }
  }
  const defaults = defaultServerPreferences();
  const automaticallyBuildDependencies = Object.hasOwn(
    value,
    'automaticallyBuildDependencies',
  )
    ? value.automaticallyBuildDependencies
    : defaults.automaticallyBuildDependencies;
  const serverArgs = Object.hasOwn(value, 'serverArgs')
    ? value.serverArgs
    : defaults.serverArgs;
  const envPathExtensions = Object.hasOwn(value, 'envPathExtensions')
    ? value.envPathExtensions
    : defaults.envPathExtensions;
  const traceServer = Object.hasOwn(value, 'traceServer')
    ? value.traceServer
    : defaults.traceServer;

  if (
    typeof automaticallyBuildDependencies !== 'boolean' ||
    !serverTraceLevels.includes(traceServer)
  ) {
    throw new Error('Invalid Lean server preferences.');
  }
  if (
    !Array.isArray(serverArgs) ||
    serverArgs.length > MAX_SERVER_LIST_ITEMS ||
    serverArgs.some(
      (arg) => !isValidServerTextEntry(arg) || isBlockedServerArg(arg),
    )
  ) {
    throw new Error(
      'Invalid Lean server arguments. Use one safe argument per line (no mode-switching or dynamic-library flags).',
    );
  }
  if (
    !Array.isArray(envPathExtensions) ||
    envPathExtensions.length > MAX_SERVER_LIST_ITEMS ||
    envPathExtensions.some((entry) => !isValidEnvPathEntry(entry))
  ) {
    throw new Error(
      'Invalid additional PATH directories. Use one directory per line without ":", "~", or "..".',
    );
  }
  return {
    automaticallyBuildDependencies,
    serverArgs: [...serverArgs],
    envPathExtensions: [...envPathExtensions],
    traceServer,
  };
}

export function supportsDependencyBuildMode(version) {
  if (typeof version !== 'string') return undefined;
  const match = version.trim().match(/^v?(\d+)\.(\d+)(?:\.(\d+))?(?:-|$)/);
  if (!match) return undefined;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > 4 || (major === 4 && minor >= 2);
}

export function composeConfigurationNotice({
  changedFiles = [],
  configCheckError = '',
  changedServerPreferences = [],
  defaultToolchainChanged = false,
  standalone = false,
} = {}) {
  const hasFiles = changedFiles.length > 0;
  const hasServer = changedServerPreferences.length > 0;
  const hasError = Boolean(configCheckError);
  const hasDefault = Boolean(defaultToolchainChanged);
  if (!hasFiles && !hasServer && !hasError && !hasDefault) return null;

  const configuration = standalone ? 'Lean toolchain' : 'Project configuration';
  const current = standalone ? 'Lean toolchain' : 'Lake configuration';
  const verificationError = standalone
    ? `Cannot verify the Lean toolchain: ${configCheckError}`
    : `Cannot verify project configuration: ${configCheckError}`;
  let banner;
  let title;
  let copy;
  if (hasFiles && hasServer) {
    banner = `${configuration} (${changedFiles.join(', ')}) and server preferences (${changedServerPreferences.join(', ')}) changed. Restart Lean to apply them.`;
    title = 'Configuration and server preferences changed';
    copy = `Restart Lean to use the current ${current} and server preferences.`;
  } else if (hasFiles) {
    banner = `${configuration} changed (${changedFiles.join(', ')}). Restart Lean to apply it.`;
    title = `${configuration} changed`;
    copy = `Restart Lean to use the current ${current}.`;
  } else if (hasServer) {
    banner = `Server preferences changed (${changedServerPreferences.join(', ')}). Restart Lean to apply them.`;
    title = 'Lean server preferences changed';
    copy = 'Restart Lean to use the current server preferences.';
  } else if (hasDefault) {
    banner =
      'The default Lean version changed. Restart Lean to use the current default Lean version.';
    title = 'Default Lean version changed';
    copy = 'Restart Lean to use the current default Lean version.';
  } else {
    banner = verificationError;
    title = `${configuration} changed`;
    copy = `Restart Lean to use the current ${current}.`;
  }

  if (hasDefault && (hasFiles || hasServer)) {
    banner = `${banner} Default Lean version also changed.`;
  }
  if (hasError && (hasFiles || hasServer || hasDefault)) {
    banner = `${banner} ${verificationError}`;
  }
  return { banner, title, copy };
}

export const DEFAULT_LOGGING_ALLOWED_METHODS = [
  'textDocument/didOpen',
  'textDocument/didChange',
  'textDocument/didClose',
  'textDocument/didSave',
  'textDocument/hover',
  'textDocument/documentHighlight',
  'completionItem/resolve',
  'codeAction/resolve',
  'textDocument/definition',
  'textDocument/declaration',
  'textDocument/typeDefinition',
  'textDocument/references',
  'textDocument/prepareCallHierarchy',
  'callHierarchy/incomingCalls',
  'callHierarchy/outgoingCalls',
  '$/lean/prepareModuleHierarchy',
  '$/lean/moduleHierarchy/imports',
  '$/lean/moduleHierarchy/importedBy',
  'textDocument/prepareRename',
  'textDocument/rename',
  'workspace/symbol',
  '$/lean/rpc/call',
  'Lean.Widget.getInteractiveDiagnostics',
  'Lean.Widget.getInteractiveGoals',
  'Lean.Widget.getInteractiveTermGoal',
  'Lean.Widget.InteractiveDiagnostics.infoToInteractive',
  'Lean.Widget.getGoToLocation',
  'Lean.Widget.lazyTraceChildrenToInteractive',
  'Lean.Widget.highlightMatches',
];

const MAX_LOG_DIR_BYTES = 512;
const MAX_LOGGING_METHODS = 128;
const LSP_METHOD_PATTERN = /^[A-Za-z0-9_$/.-]{1,128}$/;

function validateLogDirectorySyntax(dir) {
  if (typeof dir !== 'string')
    throw new Error('Logging directory must be a string.');
  if (utf8Encoder.encode(dir).length > MAX_LOG_DIR_BYTES)
    throw new Error('Log directory path exceeds the 512-byte limit.');
  if (dir === '') return '';
  if (
    dir.trim() !== dir ||
    /[\p{Cc}]/u.test(dir) ||
    dir.includes('~') ||
    dir.includes('\\') ||
    dir === '.' ||
    /^\/+$/.test(dir) ||
    dir.split('/').includes('.') ||
    dir.split('/').includes('..')
  ) {
    throw new Error('Choose a valid log directory path.');
  }
  return dir;
}

function validateMethodList(list, label) {
  if (!Array.isArray(list)) throw new Error(`${label} must be an array.`);
  if (list.length > MAX_LOGGING_METHODS)
    throw new Error(`${label} cannot exceed ${MAX_LOGGING_METHODS} methods.`);
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string' || !LSP_METHOD_PATTERN.test(item)) {
      throw new Error(`Invalid LSP method name in ${label}.`);
    }
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

export function defaultDiagnosticsPreferences() {
  return {
    autofocusOutput: false,
    showSetupWarnings: true,
    logging: {
      enabled: false,
      dir: '',
      allowedMethods: [...DEFAULT_LOGGING_ALLOWED_METHODS],
      disallowedMethods: [],
    },
  };
}

export function validateDiagnosticsPreferences(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Diagnostics preferences must be an object.');
  }
  const defaults = defaultDiagnosticsPreferences();
  const allowedTop = new Set([
    'autofocusOutput',
    'showSetupWarnings',
    'logging',
  ]);
  for (const key of Object.keys(value)) {
    if (!allowedTop.has(key)) {
      throw new Error(`Unsupported diagnostics preference: ${key}`);
    }
  }
  const autofocusOutput = Object.hasOwn(value, 'autofocusOutput')
    ? value.autofocusOutput
    : defaults.autofocusOutput;
  const showSetupWarnings = Object.hasOwn(value, 'showSetupWarnings')
    ? value.showSetupWarnings
    : defaults.showSetupWarnings;
  if (typeof autofocusOutput !== 'boolean') {
    throw new Error('autofocusOutput must be a boolean.');
  }
  if (typeof showSetupWarnings !== 'boolean') {
    throw new Error('showSetupWarnings must be a boolean.');
  }
  let logging = defaults.logging;
  if (Object.hasOwn(value, 'logging')) {
    const raw = value.logging;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('Logging preferences must be an object.');
    }
    const allowedLogging = new Set([
      'enabled',
      'dir',
      'allowedMethods',
      'disallowedMethods',
    ]);
    for (const key of Object.keys(raw)) {
      if (!allowedLogging.has(key)) {
        throw new Error(`Unsupported logging preference: ${key}`);
      }
    }
    const enabled = Object.hasOwn(raw, 'enabled')
      ? raw.enabled
      : defaults.logging.enabled;
    if (typeof enabled !== 'boolean') {
      throw new Error('logging.enabled must be a boolean.');
    }
    const dir = Object.hasOwn(raw, 'dir')
      ? validateLogDirectorySyntax(raw.dir)
      : defaults.logging.dir;
    const allowedMethods = Object.hasOwn(raw, 'allowedMethods')
      ? validateMethodList(raw.allowedMethods, 'allowedMethods')
      : [...defaults.logging.allowedMethods];
    const disallowedMethods = Object.hasOwn(raw, 'disallowedMethods')
      ? validateMethodList(raw.disallowedMethods, 'disallowedMethods')
      : [...defaults.logging.disallowedMethods];
    logging = { enabled, dir, allowedMethods, disallowedMethods };
  }
  return { autofocusOutput, showSetupWarnings, logging };
}

export function defaultEditorPreferences() {
  return {
    unicode: defaultUnicodePreferences(),
    proof: defaultProofPreferences(),
    infoview: {},
    server: defaultServerPreferences(),
    diagnostics: defaultDiagnosticsPreferences(),
    shortcuts: {},
  };
}

export function parseEditorPreferences(record) {
  if (record === null) return defaultEditorPreferences();
  const parsed = JSON.parse(record);
  if (parsed?.version !== 1)
    throw new Error('Unsupported preferences file version.');
  return {
    unicode: validateUnicodePreferences(parsed.unicode),
    proof: Object.hasOwn(parsed, 'proof')
      ? validateProofPreferences(parsed.proof)
      : defaultProofPreferences(),
    infoview: Object.hasOwn(parsed, 'infoview')
      ? validateInfoviewPreferences(parsed.infoview)
      : {},
    server: Object.hasOwn(parsed, 'server')
      ? validateServerPreferences(parsed.server)
      : defaultServerPreferences(),
    diagnostics: Object.hasOwn(parsed, 'diagnostics')
      ? validateDiagnosticsPreferences(parsed.diagnostics)
      : defaultDiagnosticsPreferences(),
    shortcuts: Object.hasOwn(parsed, 'shortcuts')
      ? validateShortcuts(parsed.shortcuts)
      : {},
  };
}
