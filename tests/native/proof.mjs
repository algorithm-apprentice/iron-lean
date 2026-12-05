import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { defaultUnicodePreferences } from '../../src/unicode-preferences.mjs';
import {
  createScaffoldFixture,
  verifyProjectCreation,
} from './create-projects.mjs';
import {
  createDownloadFixture,
  verifyProjectDownload,
} from './download-projects.mjs';
import {
  createElanManagerFixture,
  verifyElanManagerPreProject,
  verifyElanManagerProject,
} from './elan-manager.mjs';
import {
  createIndexedNavigationFixture,
  verifyIndexedNavigation,
  verifyModuleNavigation,
} from './indexed-navigation.mjs';
import { verifyDetachedInfoview } from './infoview-window.mjs';
import {
  createLakeWorkflowFixture,
  verifyLakeWorkflows,
} from './lake-workflows.mjs';
import { verifyLakefileEditing } from './lakefile-editing.mjs';
import {
  startMockLoogleServer,
  verifyLooglePreProject,
  verifyLoogleProject,
} from './loogle.mjs';
import { jumpSource, verifySourceJumps } from './navigation.mjs';
import {
  createNestedProjectFixture,
  verifyNestedProjects,
} from './nested-projects.mjs';
import { verifyProjectNavigation } from './project-navigation.mjs';
import {
  createTerminalFixture,
  verifyProjectTerminal,
} from './project-terminal.mjs';
import { verifyProjectToolchain } from './project-toolchain.mjs';
import { verifyPublishedReleases } from './published-releases.mjs';
import {
  verifySetupDiagnosticsPreProject,
  verifySetupDiagnosticsProject,
} from './setup-diagnostics.mjs';
import {
  createStandaloneFixture,
  verifyStandaloneFiles,
} from './standalone-files.mjs';
import { symbolSource, verifySymbolNavigation } from './symbol-navigation.mjs';
import {
  createSystemSetupFixture,
  verifySystemSetupPreProject,
  verifySystemSetupProject,
} from './system-setup.mjs';
import {
  createUpdateDependencyFixture,
  verifyUpdateDependency,
} from './update-dependency.mjs';
import { verifyWidgets } from './widgets.mjs';

const binary = fileURLToPath(
  new URL('../../src-tauri/target/debug/iron-lean', import.meta.url),
);
const fixture = fileURLToPath(new URL('../fixtures/proof/', import.meta.url));
const lakeConfig = await readFile(`${fixture}lakefile.toml`, 'utf8');
const sandbox = await mkdtemp(join(tmpdir(), 'iron-lean-proof-'));
const mathlib = process.env.IRON_LEAN_MATHLIB_FIXTURE;
const workspaceEditsOnly = process.argv.includes('--workspace-edits');
const renameOnly = process.argv.includes('--rename');
const sourceJumpsOnly = process.argv.includes('--source-jumps');
const indexedNavigationOnly = process.argv.includes('--indexed-navigation');
const moduleNavigationOnly = process.argv.includes('--module-navigation');
const symbolNavigationOnly = process.argv.includes('--symbol-navigation');
const projectNavigationOnly = process.argv.includes('--project-navigation');
const projectToolchainOnly = process.argv.includes('--project-toolchain');
const nestedProjectsOnly = process.argv.includes('--nested-projects');
const createProjectsOnly =
  process.argv.includes('--create-projects') ||
  process.argv.includes('--create-project-picker-ax');
const liveDownloadProject = process.argv.includes('--download-project-live');
const downloadProjectsOnly =
  liveDownloadProject ||
  process.argv.includes('--download-projects') ||
  process.argv.includes('--download-project-picker-ax');
const lakeWorkflowsOnly = process.argv.includes('--lake-workflows');
const updateDependencyOnly = process.argv.includes('--update-dependency');
const lakefileEditingOnly = process.argv.includes('--lakefile-editing');
const physicalTerminal = process.argv.includes('--project-terminal-physical');
const terminalOnly =
  physicalTerminal || process.argv.includes('--project-terminal');
const setupDiagnosticsOnly = process.argv.includes('--setup-diagnostics');
const elanManagerOnly = process.argv.includes('--elan-manager');
const systemSetupOnly = process.argv.includes('--system-setup');
const loogleOnly = process.argv.includes('--loogle');
const widgetsAtStartup = process.argv.find((arg) =>
  ['--widgets-start-visible', '--widgets-start-hidden'].includes(arg),
);
const widgetsOnly =
  process.argv.includes('--widgets') || Boolean(widgetsAtStartup);
const standaloneFilesOnly =
  process.argv.includes('--standalone-files') ||
  process.argv.includes('--standalone-picker-ax');
const livePublishedReleases = process.argv.includes(
  '--published-releases-live',
);
const publishedReleasesOnly =
  livePublishedReleases || process.argv.includes('--published-releases');
const isolatedToolchainCase =
  projectToolchainOnly ||
  publishedReleasesOnly ||
  nestedProjectsOnly ||
  standaloneFilesOnly ||
  createProjectsOnly ||
  downloadProjectsOnly ||
  lakeWorkflowsOnly ||
  updateDependencyOnly ||
  lakefileEditingOnly ||
  terminalOnly ||
  setupDiagnosticsOnly ||
  elanManagerOnly;
const liveAnnotations = process.argv.includes('--annotations-live');
const annotationsOnly =
  liveAnnotations || process.argv.includes('--annotations');
const liveFolding = process.argv.includes('--folding-live');
const foldingOnly = liveFolding || process.argv.includes('--folding');
const rpcBurstOnly = process.argv.includes('--rpc-burst');
const editorDefaultsOnly = process.argv.includes('--editor-defaults');
const saveDefaultsOnly = process.argv.includes('--save-defaults');
const trustModalOnly = process.argv.includes('--trust-modal');
const markdownOnly = process.argv.includes('--markdown-documents');
const stickyOnly = process.argv.includes('--sticky-scroll');
const docMarkupOnly = process.argv.includes('--doc-markup');
const copyProofCommentOnly = process.argv.includes('--copy-proof-comment');
const toggleInfoviewOnly = process.argv.includes('--toggle-infoview');
const stopLeanOnly = process.argv.includes('--stop-lean');
const restartLeanFileOnly = process.argv.includes('--restart-lean-file');
const infoviewPauseEditsOnly = process.argv.includes('--infoview-pause-edits');
const infoviewPinsOnly = process.argv.includes('--infoview-pins');
const infoviewPinEditsOnly = process.argv.includes('--infoview-pin-edits');
const infoviewColorsOnly = process.argv.includes('--infoview-colors');
const infoviewTraceContextOnly = process.argv.includes(
  '--infoview-trace-context',
);
const infoviewDisplayOnly = process.argv.includes(
  '--infoview-display-commands',
);
const restartBackgroundSource =
  'example : True := trivial\n#check missingRestartFixtureName\n';
const infoviewSettingsMode = process.argv.find((arg) =>
  arg.startsWith('--infoview-settings-'),
);
const infoviewRenderingMode = process.argv.find((arg) =>
  arg.startsWith('--infoview-rendering-'),
);
const infoviewTypographyMode = process.argv.find((arg) =>
  arg.startsWith('--infoview-typography-'),
);
const serverPreferencesMode = process.argv.find((arg) =>
  arg.startsWith('--server-preferences-'),
);
const redisplaySetupErrorOnly = process.argv.includes(
  '--redisplay-setup-error',
);
const diagnosticDecorationsOnly = process.argv.includes(
  '--diagnostic-decorations',
);
const markdownSource =
  '# Guide\n\n```lean\ntheorem fenceDemo : True := by\n  trivial\n```\n';
if (
  mathlib &&
  (workspaceEditsOnly ||
    renameOnly ||
    sourceJumpsOnly ||
    indexedNavigationOnly ||
    moduleNavigationOnly ||
    symbolNavigationOnly ||
    projectNavigationOnly ||
    isolatedToolchainCase)
)
  throw new Error(
    'Workspace edit, rename, navigation, and toolchain change tests require the disposable proof fixture.',
  );
const organizeSource = '#check fixtureBlueNumber\n#check fixtureRedNumber\n';
const dependencyFailure = process.argv.includes('--dependency-failure');
const project =
  mathlib ||
  join(
    sandbox,
    'Proof workspace é with a deliberately long path to test the minimum workbench width',
  );
let lakeTestTrap;
let downloadFixture;
let updateDependencyFixture;
let terminalFixture;
let elanManagerFixture;
let systemSetupFixture;
let loogleServer;
let widgetReplacement;
if (!mathlib) {
  await mkdir(project);
  for (const file of ['lean-toolchain', 'lakefile.toml', 'Proof.lean']) {
    await copyFile(join(fixture, file), join(project, file));
  }
  if (widgetsOnly) {
    await copyFile(
      join(fixture, 'WidgetProof.lean'),
      join(project, 'Proof.lean'),
    );
    await writeFile(
      join(project, 'Other.lean'),
      'def widgetOther : Nat := 7\n',
    );
    if (!widgetsAtStartup) {
      widgetReplacement = join(sandbox, 'Replacement widget workspace');
      await mkdir(widgetReplacement);
      for (const file of ['lean-toolchain', 'lakefile.toml', 'Proof.lean'])
        await copyFile(join(project, file), join(widgetReplacement, file));
    }
  }
  if (nestedProjectsOnly) await createNestedProjectFixture(project);
  if (standaloneFilesOnly)
    lakeTestTrap = await createStandaloneFixture(project, sandbox);
  if (downloadProjectsOnly) {
    if (liveDownloadProject) {
      await mkdir(join(sandbox, 'Download Parent'));
    } else {
      downloadFixture = await createDownloadFixture(
        sandbox,
        await readFile(join(project, 'Proof.lean'), 'utf8'),
      );
    }
  }
  if (sourceJumpsOnly) {
    await writeFile(join(project, 'Proof.lean'), jumpSource);
    await writeFile(
      join(project, 'JumpTarget.lean'),
      '-- 😀\n\ndef second := 2\n',
    );
    await writeFile(join(project, 'Other.lean'), 'def other := 3\n');
    await writeFile(join(project, 'Guide.md'), markdownSource);
  }
  if (indexedNavigationOnly || moduleNavigationOnly || symbolNavigationOnly)
    await createIndexedNavigationFixture(project, moduleNavigationOnly);
  if (symbolNavigationOnly)
    await writeFile(join(project, 'Proof.lean'), symbolSource);
  if (projectNavigationOnly) {
    await writeFile(
      join(project, 'Proof.lean'),
      '-- 😀 Needle\nexample : True := trivial\n',
    );
    await writeFile(join(project, 'Guide.md'), '# Guide\n');
    await writeFile(join(project, 'SearchNotes.md'), '# Needle notes\n');
    await writeFile(join(project, 'Stale.lean'), 'def movedFile := 1\n');
  }
  if (infoviewPinsOnly) {
    await writeFile(
      join(project, 'Second.lean'),
      'example : True := by\n  trivial\n',
    );
  }
  if (infoviewPinEditsOnly) {
    await writeFile(
      join(project, 'Bom.lean'),
      '\uFEFFexample : True := by\n  trivial\n',
    );
  }
  if (infoviewPauseEditsOnly) {
    const proofFile = join(project, 'Proof.lean');
    await writeFile(
      proofFile,
      `${await readFile(proofFile, 'utf8')}\n#check UnknownBefore\n`,
    );
    await writeFile(
      join(project, 'Clean.lean'),
      'def cleanGoal : Nat := by\n  have h : True := by trivial\n  exact 0\n',
    );
  }
  if (infoviewRenderingMode) {
    const proofFile = join(project, 'Proof.lean');
    await writeFile(
      proofFile,
      `${await readFile(proofFile, 'utf8')}\n#check UnknownEarly\n\n#check UnknownLater\n`,
    );
  }
  if (restartLeanFileOnly) {
    const proofFile = join(project, 'Proof.lean');
    await writeFile(
      proofFile,
      `import RestartDependency\n\n${await readFile(proofFile, 'utf8')}\n#eval restartValue\n`,
    );
    await writeFile(
      join(project, 'RestartDependency.lean'),
      'def restartValue : Nat := 1\n',
    );
    await writeFile(
      join(project, 'lakefile.toml'),
      `${lakeConfig}\n[[lean_lib]]\nname = "RestartDependency"\n`,
    );
  }
  if (serverPreferencesMode) {
    await mkdir(join(project, 'tools/bin'), { recursive: true });
    await writeFile(join(project, 'DepA.lean'), 'def depVal : Nat := 1\n');
    await writeFile(
      join(project, 'DepB.lean'),
      'import DepA\nexample : depVal = 2 := rfl\n',
    );
    await writeFile(
      join(project, 'Proof.lean'),
      [
        'example : True := by sorry',
        '#eval (show IO Unit from do IO.println ((← IO.getEnv "PATH").getD ""))',
        '',
      ].join('\n'),
    );
    await writeFile(
      join(project, 'lakefile.toml'),
      `${lakeConfig}\n[[lean_lib]]\nname = "DepA"\n[[lean_lib]]\nname = "DepB"\n`,
    );
  }
  await mkdir(join(project, 'Sources é'));
  await writeFile(
    join(project, 'Sources é/Scratch.lean'),
    editorDefaultsOnly
      ? 'example : True := by\n    trivial\n'
      : restartLeanFileOnly
        ? restartBackgroundSource
        : 'example : True := trivial\n',
  );
  if (workspaceEditsOnly) {
    await writeFile(join(project, 'Extra.lean'), 'def extraValue : Nat := 1\n');
    await mkdir(join(project, 'ImportsFixture'));
    await writeFile(
      join(project, 'ImportsFixture', 'Blue.lean'),
      'def fixtureBlueNumber : Nat := 7\n',
    );
    await writeFile(
      join(project, 'ImportsFixture', 'Red.lean'),
      'def fixtureRedNumber : Nat := 9\n',
    );
    await writeFile(
      join(project, 'ImportsFixture.lean'),
      'import ImportsFixture.Blue\nimport ImportsFixture.Red\n',
    );
    await writeFile(join(project, 'Organize.lean'), organizeSource);
    await writeFile(
      join(project, 'lakefile.toml'),
      `${lakeConfig}\n[[lean_lib]]\nname = "ImportsFixture"\n`,
    );
  }
  if (renameOnly) {
    const proofFile = join(project, 'Proof.lean');
    await writeFile(
      proofFile,
      `${await readFile(proofFile, 'utf8')}\ndef renameTarget : Nat := 7\n\ndef same (value : Nat) : Nat := value\n`,
    );
    await writeFile(
      join(project, 'RenameUse.lean'),
      'import Proof\n\n#check renameTarget\n',
    );
  }
  if (saveDefaultsOnly)
    await writeFile(join(project, 'Proof.lean'), 'def baseline : Nat := 1\r\n');
  if (markdownOnly || renameOnly || stickyOnly || infoviewDisplayOnly)
    await writeFile(join(project, 'Guide.md'), markdownSource);
  if (markdownOnly) {
    await writeFile(join(project, 'Notes.markdown'), '# Notes\n');
    await writeFile(join(project, 'ProofNotes.lean4markdown'), markdownSource);
  }
}
const dependencyFile = join(sandbox, 'dependency/BrokenDependency.lean');
if (dependencyFailure) {
  await mkdir(join(sandbox, 'dependency'));
  await writeFile(
    join(sandbox, 'dependency/lakefile.toml'),
    'name = "broken-dependency"\n[[lean_lib]]\nname = "BrokenDependency"\n',
  );
  await copyFile(
    join(fixture, 'lean-toolchain'),
    join(sandbox, 'dependency/lean-toolchain'),
  );
  await writeFile(
    dependencyFile,
    'theorem dependencyProof : True := (1 : Nat)\n',
  );
  await writeFile(
    join(project, 'lakefile.toml'),
    `${lakeConfig}\n[[require]]\nname = "broken-dependency"\npath = "../dependency"\n`,
  );
  await writeFile(
    join(project, 'Proof.lean'),
    'import BrokenDependency\n\nexample : True := by\n  exact dependencyProof\n',
  );
}
const source = await readFile(join(project, 'Proof.lean'), 'utf8');
const missingToolchain = process.argv.includes('--missing-toolchain');
const approvedInstall = process.argv.includes('--approved-install');
const forcedStop = process.argv.includes('--forced-stop');
const highlightOnly = process.argv.includes('--highlighting');
const highlightFallback = process.argv.includes('--highlighting-fallback');
const unicodeIME = process.argv.includes('--unicode-ime');
const unicodeTab = process.argv.includes('--unicode-tab');
const unicodeFind = process.argv.includes('--unicode-find');
const unicodeOnly =
  process.argv.includes('--unicode-input') ||
  unicodeIME ||
  unicodeTab ||
  unicodeFind;
const elanHome = join(sandbox, 'elan');
const override = approvedInstall
  ? 'leanprover/lean4:v4.36.0'
  : 'leanprover/lean4:v4.35.0';
const localElan = process.env.ELAN_HOME || join(homedir(), '.elan');
if (indexedNavigationOnly || moduleNavigationOnly || symbolNavigationOnly) {
  execFileSync(
    join(localElan, 'toolchains', 'leanprover--lean4---v4.36.0', 'bin', 'lake'),
    ['build'],
    { cwd: project, timeout: 15_000 },
  );
}
if (
  workspaceEditsOnly ||
  renameOnly ||
  restartLeanFileOnly ||
  serverPreferencesMode === '--server-preferences-save'
) {
  const target = renameOnly
    ? 'Proof'
    : restartLeanFileOnly
      ? 'RestartDependency'
      : serverPreferencesMode
        ? 'DepA'
        : 'ImportsFixture';
  execFileSync(
    join(localElan, 'toolchains', 'leanprover--lean4---v4.36.0', 'bin', 'lake'),
    ['build', target],
    { cwd: project, timeout: 15_000 },
  );
  if (serverPreferencesMode === '--server-preferences-save') {
    await delay(50);
    await writeFile(join(project, 'DepA.lean'), 'def depVal : Nat := 2\n');
  }
}
const prefsHome = process.env.IRON_LEAN_PREFS_HOME || join(sandbox, 'settings');
const prefsFile = join(prefsHome, 'preferences.json');
if (widgetsAtStartup) {
  await mkdir(prefsHome, { recursive: true });
  await writeFile(
    prefsFile,
    JSON.stringify({
      version: 1,
      unicode: defaultUnicodePreferences(),
      infoview: {
        enableWidgets: true,
        autoOpen: widgetsAtStartup === '--widgets-start-visible',
      },
    }),
    { flag: 'wx' },
  );
}
const settingsMode = process.argv.find((argument) =>
  argument.startsWith('--unicode-settings-'),
);
const proofSettingsMode = process.argv.find(
  (argument) =>
    argument === '--proof-decorations' ||
    argument.startsWith('--proof-decorations-'),
);
const legacyProofSettings = {
  version: 1,
  unicode: { ...defaultUnicodePreferences(), leader: ';' },
};
const legacyInfoviewRecord = JSON.stringify({
  version: 1,
  unicode: {
    ...defaultUnicodePreferences(),
    leader: ';',
    eagerReplacementEnabled: false,
  },
});
const invalidInfoviewRecord = legacyInfoviewRecord.replace(
  /}$/,
  ',"infoview":{"showGoalNames":0}}',
);
if (
  infoviewSettingsMode &&
  infoviewSettingsMode !== '--infoview-settings-reload'
) {
  await mkdir(prefsHome, { recursive: true });
  await writeFile(
    prefsFile,
    infoviewSettingsMode === '--infoview-settings-invalid'
      ? invalidInfoviewRecord
      : legacyInfoviewRecord,
    { flag: 'wx' },
  );
}
if (infoviewRenderingMode === '--infoview-rendering-save') {
  await mkdir(prefsHome, { recursive: true });
  await writeFile(
    prefsFile,
    JSON.stringify({
      ...JSON.parse(legacyInfoviewRecord),
      infoview: { showGoalNames: false },
    }),
    { flag: 'wx' },
  );
}
const malformedTypographyRecord = JSON.stringify({
  ...JSON.parse(legacyInfoviewRecord),
  infoview: { autoOpen: false, fontSize: 99 },
});
if (infoviewTypographyMode === '--infoview-typography-malformed') {
  await mkdir(prefsHome, { recursive: true });
  await writeFile(prefsFile, malformedTypographyRecord, { flag: 'wx' });
}
const malformedServerRecord = JSON.stringify({
  ...JSON.parse(legacyInfoviewRecord),
  server: { traceServer: 'loud', serverArgs: ['--plugin=evil.dylib'] },
});
if (serverPreferencesMode === '--server-preferences-malformed') {
  await mkdir(prefsHome, { recursive: true });
  await writeFile(prefsFile, malformedServerRecord, { flag: 'wx' });
}
if (dependencyFailure) {
  await mkdir(prefsHome, { recursive: true });
  await writeFile(
    prefsFile,
    JSON.stringify({
      version: 1,
      unicode: defaultUnicodePreferences(),
      server: { automaticallyBuildDependencies: true },
    }),
    { flag: 'wx' },
  );
}
if (redisplaySetupErrorOnly) {
  await mkdir(prefsHome, { recursive: true });
  await writeFile(
    prefsFile,
    JSON.stringify({
      version: 1,
      unicode: defaultUnicodePreferences(),
      infoview: { autoOpen: false },
    }),
    { flag: 'wx' },
  );
}
const invalidProofSettings = JSON.stringify({
  ...legacyProofSettings,
  proof: {
    showUnsolved: true,
    accomplished: 'tada',
    unsolvedLightColor: '#123456',
    unsolvedDarkColor: 'invalid',
  },
});
const customProofColors = { light: '#604CB4', dark: '#F5AD42' };
if (proofSettingsMode && proofSettingsMode !== '--proof-decorations-reload') {
  await mkdir(prefsHome, { recursive: true });
  await writeFile(
    prefsFile,
    proofSettingsMode === '--proof-decorations-invalid'
      ? invalidProofSettings
      : JSON.stringify(legacyProofSettings),
    { flag: 'wx' },
  );
}
const unicodeSymbols = process.argv.includes('--unicode-symbols');
const semanticOnly = process.argv.includes('--semantic-highlighting');
const diagnosticsOnly = process.argv.includes('--diagnostics');
const codeActionsOnly = process.argv.includes('--code-actions');
if (unicodeSymbols) {
  await mkdir(prefsHome, { recursive: true });
  await writeFile(
    prefsFile,
    JSON.stringify({
      version: 1,
      unicode: {
        ...defaultUnicodePreferences(),
        customTranslations: { '[literal]': '🟣' },
      },
    }),
    { flag: 'wx' },
  );
}
if (settingsMode === '--unicode-settings-unsupported') {
  await mkdir(prefsHome, { recursive: true });
  await writeFile(prefsFile, '{"version":90,"untouched":true}', { flag: 'wx' });
} else if (settingsMode === '--unicode-settings-save') {
  await assert.rejects(readFile(prefsFile), { code: 'ENOENT' });
}
if (approvedInstall) {
  await mkdir(join(elanHome, 'bin'), { recursive: true });
  await writeFile(
    join(elanHome, 'bin/elan'),
    `#!/bin/sh
if [ "$*" = 'toolchain install -- leanprover/lean4:v4.36.0' ]; then
  printf '%s' "$*" > "$ELAN_HOME/install-started"
  for i in $(seq 1 200); do
    [ -f "$ELAN_HOME/release-install" ] && break
    sleep 0.05
  done
  [ -f "$ELAN_HOME/release-install" ] || exit 1
  mkdir -p "$ELAN_HOME/toolchains" || exit 1
  ln -s "$IRON_LEAN_LOCAL_TOOLCHAIN" "$ELAN_HOME/toolchains/leanprover--lean4---v4.36.0"
else
  exec "$IRON_LEAN_REAL_ELAN" "$@"
fi
`,
    { mode: 0o700 },
  );
}
if (isolatedToolchainCase) {
  await Promise.all(
    ['bin', 'toolchains'].map((directory) =>
      mkdir(join(elanHome, directory), { recursive: true }),
    ),
  );
  const installed = 'leanprover--lean4---v4.36.0';
  if (standaloneFilesOnly) {
    await writeFile(
      join(elanHome, 'settings.toml'),
      'default_toolchain = "leanprover/lean4:v4.36.0"\nversion = "12"\n',
    );
  } else if (setupDiagnosticsOnly) {
    await writeFile(
      join(elanHome, 'settings.toml'),
      'default_toolchain = "stable"\nversion = "12"\n',
    );
  }
  const sysroot = join(localElan, 'toolchains', installed);
  const testToolchain = join(elanHome, 'toolchains', installed);
  let lakeWorkflowFixture;
  if (elanManagerOnly) {
    elanManagerFixture = await createElanManagerFixture(
      sandbox,
      elanHome,
      join(localElan, 'bin/elan'),
      sysroot,
    );
  } else if (createProjectsOnly)
    await createScaffoldFixture(sandbox, sysroot, testToolchain);
  else if (lakeWorkflowsOnly)
    lakeWorkflowFixture = await createLakeWorkflowFixture(
      project,
      sandbox,
      sysroot,
      testToolchain,
      elanHome,
    );
  else if (updateDependencyOnly)
    updateDependencyFixture = await createUpdateDependencyFixture(
      project,
      sandbox,
      sysroot,
      testToolchain,
      elanHome,
    );
  else await symlink(sysroot, testToolchain);
  if (terminalOnly)
    terminalFixture = await createTerminalFixture(
      project,
      sandbox,
      elanHome,
      sysroot,
    );
  if (publishedReleasesOnly && !livePublishedReleases) {
    await symlink(
      join(localElan, 'toolchains', installed),
      join(elanHome, 'toolchains', 'leanprover--lean4---v4.35.0-rc1'),
    );
  }
  if (!lakeWorkflowsOnly && !updateDependencyOnly && !elanManagerOnly) {
    await writeFile(
      join(elanHome, 'bin/elan'),
      `#!/bin/sh
printf '%s|%s\n' "$PWD" "$*" >> "$ELAN_HOME/commands"
if [ "$*" = 'toolchain list' ] && [ -f "$ELAN_HOME/fail-listing" ]; then exit 1; fi
if [ "$*" = 'dump-state --no-net' ] && [ -f "$ELAN_HOME/hold-preflight" ]; then
  if [ -f "$ELAN_HOME/capture-preflight-result" ]; then
    result=$("$IRON_LEAN_REAL_ELAN" "$@") || exit "$?"
  else
    result=''
  fi
  printf '%s' "$PWD" > "$ELAN_HOME/preflight-started"
  for i in $(seq 1 200); do
    [ ! -f "$ELAN_HOME/hold-preflight" ] && break
    sleep 0.05
  done
  [ ! -f "$ELAN_HOME/hold-preflight" ] || exit 1
  if [ -n "$result" ]; then
    printf '%s\n' "$result"
    exit 0
  fi
fi
if [ "$1" = 'toolchain' ] && [ "$2" = 'install' ]; then
  printf '%s' "$*" > "$ELAN_HOME/install-started"
  exit 1
fi
exec "$IRON_LEAN_REAL_ELAN" "$@"
`,
      { mode: 0o700 },
    );
  }
  if (lakeWorkflowFixture) {
    downloadFixture = { sources: lakeWorkflowFixture.sources };
  } else if (updateDependencyFixture) {
    downloadFixture = { sources: updateDependencyFixture.sources };
  }
}
if (systemSetupOnly) {
  systemSetupFixture = await createSystemSetupFixture(
    sandbox,
    join(localElan, 'bin/elan'),
    join(localElan, 'toolchains', 'leanprover--lean4---v4.36.0'),
  );
}
if (loogleOnly) {
  loogleServer = await startMockLoogleServer();
}
const listener = createServer();
await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
const { port } = listener.address();
await new Promise((resolve) => listener.close(resolve));

const app = spawn(binary, {
  env: {
    ...process.env,
    ...(moduleNavigationOnly ? { LC_ALL: 'en_US.ISO8859-1' } : {}),
    TAURI_WEBDRIVER_PORT: String(port),
    IRON_LEAN_DELAY_STARTUP_LOG: '1',
    IRON_LEAN_PREFS_HOME: prefsHome,
    ...(missingToolchain || approvedInstall
      ? { ELAN_HOME: elanHome, ELAN_TOOLCHAIN: override }
      : {}),
    ...(approvedInstall
      ? {
          IRON_LEAN_REAL_ELAN: join(homedir(), '.elan/bin/elan'),
          IRON_LEAN_LOCAL_TOOLCHAIN: join(
            localElan,
            'toolchains/leanprover--lean4---v4.36.0',
          ),
        }
      : {}),
    ...(isolatedToolchainCase
      ? {
          ELAN_HOME: elanHome,
          ELAN_TOOLCHAIN: '',
          IRON_LEAN_REAL_ELAN: join(localElan, 'bin/elan'),
        }
      : {}),
    ...(standaloneFilesOnly
      ? {
          LAKE: lakeTestTrap,
          IRON_LEAN_TEST_FILE_PICKER_DIRECTORY: join(
            sandbox,
            'Standalone Files',
          ),
          IRON_LEAN_LAKE_TRAP_LOG: join(sandbox, 'lake-trap-invocation'),
          IRON_LEAN_STANDALONE_TEST_SYSROOT: join(
            localElan,
            'toolchains/leanprover--lean4---v4.36.0',
          ),
        }
      : {}),
    ...(downloadFixture
      ? {
          IRON_LEAN_ALLOW_FILE_CLONE_ROOT: downloadFixture.sources,
          ...(downloadFixture.wrapper
            ? { IRON_LEAN_TEST_GIT: downloadFixture.wrapper }
            : {}),
        }
      : {}),
    ...(terminalFixture
      ? { SHELL: '/bin/zsh', ZDOTDIR: terminalFixture.shellHome }
      : {}),
    ...(setupDiagnosticsOnly
      ? {
          IRON_LEAN_TEST_EXPORT_PATH: join(sandbox, 'setup-info.md'),
          IRON_LEAN_TEST_OPEN_URL_LOG: join(sandbox, 'help-urls.log'),
        }
      : {}),
    ...(systemSetupFixture
      ? {
          HOME: systemSetupFixture.testHome,
          ELAN_HOME: systemSetupFixture.elanHome,
          ELAN_TOOLCHAIN: '',
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
          IRON_LEAN_TEST_XCODE_SELECT: systemSetupFixture.xcodeSelectStub,
          IRON_LEAN_TEST_ELAN_ARCHIVE: systemSetupFixture.elanArchive,
        }
      : {}),
    ...(loogleServer
      ? {
          IRON_LEAN_TEST_LOOGLE_URL: loogleServer.url,
          IRON_LEAN_TEST_OPEN_URL_LOG: join(sandbox, 'loogle-urls.log'),
        }
      : {}),
  },
  stdio: 'inherit',
});
const exited = new Promise((resolve, reject) => {
  app.once('exit', resolve);
  app.once('error', reject);
});

async function eventually(label, read, matches) {
  const deadline = Date.now() + 20_000;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await read();
      if (matches(last)) return last;
    } catch (error) {
      last = String(error);
    }
    await delay(100);
  }
  assert.fail(`${label}: ${JSON.stringify(last)}`);
}

async function webdriver(path, data, method = data ? 'POST' : 'GET') {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(3_000),
  });
  const { value } = await response.json();
  if (!response.ok) throw new Error(value?.message ?? String(response.status));
  return value;
}

function processes() {
  return execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,command='], {
    encoding: 'utf8',
  })
    .split('\n')
    .flatMap((line) => {
      const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
      return match
        ? [
            {
              pid: Number(match[1]),
              parent: Number(match[2]),
              command: match[3],
            },
          ]
        : [];
    });
}

function leanProcesses() {
  const snapshot = processes();
  const lake = snapshot.find(
    ({ parent, command }) =>
      parent === app.pid && command.includes('lake serve'),
  );
  assert.ok(lake, 'Lake process is running');
  const watchdog = snapshot.find(
    ({ parent, command }) =>
      parent === lake.pid && command.includes('lean --server'),
  );
  assert.ok(watchdog, 'The Lean watchdog is running');
  const workers = snapshot.filter(
    ({ parent, command }) =>
      parent === watchdog.pid && command.includes('lean --worker'),
  );
  assert.ok(workers.length, 'At least one Lean file worker is running');
  return {
    lake: lake.pid,
    watchdog: watchdog.pid,
    pids: new Set([lake.pid, watchdog.pid, ...workers.map(({ pid }) => pid)]),
  };
}

function waitForLeanExit(pids) {
  return eventually(
    'Closing the window reaps Lake, the watchdog, and file workers',
    processes,
    (active) => !active.some(({ pid }) => pids.has(pid)),
  );
}

let session;
try {
  await eventually(
    'WebDriver is listening',
    () => webdriver('/status'),
    Boolean,
  );
  ({ sessionId: session } = await webdriver('/session', {
    capabilities: { alwaysMatch: {} },
  }));
  const js = (script, ...args) =>
    webdriver(`/session/${session}/execute/sync`, { script, args });
  async function pointerAt(selector, click = false) {
    const point = await js(
      `const node = document.querySelector(arguments[0]);
      const rect = node?.getBoundingClientRect();
      if (!rect?.width || !rect.height) return null;
      const x = Math.floor(rect.left + rect.width / 2);
      const y = Math.floor(rect.top + rect.height / 2);
      return node.contains(document.elementFromPoint(x, y)) ? {x, y} : null;`,
      selector,
    );
    assert.ok(point, `The pointer can reach ${selector}`);
    return webdriver(`/session/${session}/actions`, {
      actions: [
        {
          type: 'pointer',
          id: 'mouse',
          parameters: { pointerType: 'mouse' },
          actions: [
            { type: 'pointerMove', ...point },
            ...(click
              ? [
                  { type: 'pointerDown', button: 0 },
                  { type: 'pointerUp', button: 0 },
                ]
              : []),
          ],
        },
      ],
    });
  }
  const screenshotDirectory = process.env.IRON_LEAN_UI_REVIEW_DIR;
  async function capture(name) {
    if (!screenshotDirectory) return;
    const png = await webdriver(`/session/${session}/screenshot`);
    await writeFile(
      join(screenshotDirectory, `${name}.png`),
      Buffer.from(png, 'base64'),
    );
  }
  const status = () =>
    js('return document.querySelector("#status").textContent');
  const operationError = () =>
    js('return document.querySelector("#operation-error").textContent');
  const fileMenu = () => js('return window.ironLeanTest.fileMenu();');
  const state = () =>
    js(`return {
    panel: document.querySelector('#infoview').textContent,
    status: document.querySelector('#status').textContent,
    output: document.querySelector('#output').textContent,
    startEnabled: window.ironLeanTest.leanAvailable(),
    proofProgress: window.ironLeanTest.proofProgress(),
  };`);
  await eventually(
    'JavaScript loaded',
    () => js('return !!window.ironLeanTest'),
    Boolean,
  );
  const initialMode = process.env.IRON_LEAN_INITIAL_APPEARANCE;
  if (initialMode) {
    await js(
      'void window.ironLeanTest.appearance(arguments[0]);',
      initialMode === 'dark',
    );
    await eventually(
      'The native appearance is active before opening a file',
      () => js('return document.documentElement.style.colorScheme;'),
      (mode) => mode === initialMode,
    );
  }
  await eventually(
    'The empty File menu permits Open but not Save',
    async () => ({ items: await fileMenu(), error: await operationError() }),
    ({ items }) => items[0] && !items[1],
  );
  const verifySemantic = async () => {
    const text =
      '#eval IO.sleep 750\ndef keep (x : Nat) : Nat := let _ := "😀"; x -- prose\n';
    await js(
      'void window.ironLeanTest.appearance(true); window.ironLeanTest.replace(arguments[0]);',
      text,
    );
    const colors = () =>
      js(`window.ironLeanTest.renderEditor();
      const leaves = Array.from(document.querySelectorAll('.view-lines span')).filter(node => !node.childElementCount);
      const tone = (node) => node && getComputedStyle(node).color;
      return { variable: tone(leaves.filter(node => /\\bx\\b/.test(node.textContent)).at(-1)),
        remark: tone(leaves.find(node => node.textContent.includes('prose'))) };`);
    const lexical = await eventually(
      'The lexical fallback is visible before startup',
      colors,
      (value) => value.variable && value.remark,
    );
    assert.notEqual(lexical.variable, 'rgb(156, 220, 254)');
    await js(`window.ironLeanTest.semanticCalls = 0;
      window.ironLeanTest.semanticReply = (reply) => {
        window.ironLeanTest.semanticCalls++;
        if (window.ironLeanTest.semanticCalls === 1) return new Promise(resolve => { window.ironLeanTest.releaseSemantic = () => resolve({data: []}); });
        return reply;
      };`);
    await start();
    await eventually(
      'The initial semantic request is held',
      () => js('return !!window.ironLeanTest.releaseSemantic;'),
      Boolean,
    );
    await eventually(
      'Lean finished checking the document while the initial reply is held',
      () => js('return window.ironLeanTest.proofProgress();'),
      (value) => value.last?.processing?.length === 0,
    );
    await js('window.ironLeanTest.releaseSemantic();');
    await eventually(
      'Completed progress produces a fresh semantic request',
      () => js('return window.ironLeanTest.semanticCalls;'),
      (calls) => calls > 1,
    );
    await eventually(
      'Dark semantic colors render over the lexical view',
      colors,
      (value) =>
        value.variable === 'rgb(156, 220, 254)' &&
        value.remark === lexical.remark,
    );
    await js('void window.ironLeanTest.appearance(false);');
    await eventually(
      'Light semantic colors apply to the same edited model',
      colors,
      (value) => value.variable === 'rgb(0, 16, 128)',
    );
    assert.equal(await js('return window.ironLeanTest.text();'), text);
    await js('void window.ironLeanTest.appearance(true);');
    await eventually(
      'Dark semantic colors are restored',
      colors,
      (value) => value.variable === 'rgb(156, 220, 254)',
    );
    await js(
      'window.ironLeanTest.semanticReply = () => ({ data: [0, 1, 1, 999, 0] }); window.ironLeanTest.refreshSemantic();',
    );
    await eventually(
      'Malformed current data clears the existing overlay',
      colors,
      (value) => value.variable === lexical.variable,
    );
    await js(
      'window.ironLeanTest.semanticReply = undefined; window.ironLeanTest.refreshSemantic();',
    );
    await eventually(
      'Valid data can recolor after a malformed response',
      colors,
      (value) => value.variable === 'rgb(156, 220, 254)',
    );
    await js(
      `window.ironLeanTest.semanticCalls = 0;
      window.ironLeanTest.semanticReply = (reply) => { window.ironLeanTest.semanticCalls++; return reply; };
      window.ironLeanTest.beforeDocumentSync = () => new Promise(resolve => { window.ironLeanTest.releaseEditSync = resolve; });
      window.ironLeanTest.replace(arguments[0]);`,
      `${text}-- edited\n`,
    );
    await eventually(
      'The edit acknowledgement is held',
      () => js('return !!window.ironLeanTest.releaseEditSync;'),
      Boolean,
    );
    await eventually(
      'Completed progress arrives before the edit becomes synchronized',
      () => js('return window.ironLeanTest.proofProgress();'),
      (value) =>
        value.last?.textDocument.version === value.wire &&
        value.last.processing.length === 0,
    );
    const callsBeforeSync = await js(
      'return window.ironLeanTest.semanticCalls;',
    );
    await js(
      'window.ironLeanTest.beforeDocumentSync = undefined; window.ironLeanTest.releaseEditSync();',
    );
    await eventually(
      'Synchronization publishes the earlier completion',
      () => js('return window.ironLeanTest.semanticCalls;'),
      (calls) => calls > callsBeforeSync,
    );
    await eventually(
      'The synchronized edit regains semantic colors',
      colors,
      (value) => value.variable === 'rgb(156, 220, 254)',
    );
    await js('return window.ironLeanTest.stop();');
    await eventually(
      'Stopping Lean reverts to lexical colors',
      colors,
      (value) => value.variable === lexical.variable,
    );
    await js('void window.ironLeanTest.quit();');
    await eventually(
      'Quit protects the edited buffer',
      () => js('return document.querySelector("#unsaved").open;'),
      Boolean,
    );
    await js(
      'document.querySelector("#unsaved button[value=discard]").click();',
    ).catch((error) => {
      if (error?.cause?.code !== 'UND_ERR_SOCKET') throw error;
    });
    await eventually(
      'The semantic test closes',
      () => app.exitCode,
      (code) => code === 0,
    );
    console.log(
      'Native Monaco semantic foreground, in-flight refresh, malformed clear, and lexical fallback passed.',
    );
  };
  if (unicodeSymbols) {
    const empty = await js('return window.ironLeanTest.menu();');
    assert.equal(empty['lean-copy-symbol'], true);
    assert.equal(empty['lean-insert-symbol'], false);
    await js('void window.ironLeanTest.menu("lean-copy-symbol");');
    await eventually(
      'The symbol picker opens without a model',
      () => js('return document.querySelector("#symbol-picker").open;'),
      Boolean,
    );
    assert.equal(
      await js(
        'return document.querySelector("#symbol-picker button[value=alternate]").disabled;',
      ),
      true,
    );
    await js(
      'document.querySelector("#symbol-picker button[value=cancel]").click();',
    );
    await eventually(
      'The empty workspace is active again',
      fileMenu,
      (items) => items[0],
    );
  }
  await js(`window.ironLeanCsp = [];
    document.addEventListener('securitypolicyviolation', event => {
      if (event.violatedDirective.startsWith('script-src')) window.ironLeanCsp.push(event.blockedURI);
    });
    const source = 'window.ironLeanUnexpectedScript = true;';
    const blob = URL.createObjectURL(new Blob([source], {type: 'text/javascript'}));
    for (const url of [blob, 'data:text/javascript,' + encodeURIComponent(source), 'https://iron-lean-csp.invalid/probe.js']) {
      const script = document.createElement('script');
      script.src = url;
      document.head.append(script);
    }`);
  await eventually(
    'The WebView blocks blob, data, and remote scripts',
    () => js('return window.ironLeanCsp;'),
    (violations) =>
      ['blob', 'data', 'https://iron-lean-csp.invalid'].every((source) =>
        violations.some((uri) => uri.startsWith(source)),
      ),
  );
  assert.equal(
    await js('return window.ironLeanUnexpectedScript ?? null;'),
    null,
  );
  const menu = () => js('return window.ironLeanTest.menu();');
  const dispatch = (id) =>
    js('void window.ironLeanTest.menu(arguments[0]);', id);
  if (setupDiagnosticsOnly) {
    await verifySetupDiagnosticsPreProject({
      js,
      menu,
      dispatch,
      eventually,
      exportPath: join(sandbox, 'setup-info.md'),
      urlLogPath: join(sandbox, 'help-urls.log'),
      capture,
    });
  } else if (elanManagerOnly) {
    await verifyElanManagerPreProject({
      js,
      menu,
      dispatch,
      eventually,
      fixture: elanManagerFixture,
      capture,
    });
  } else if (systemSetupOnly) {
    await verifySystemSetupPreProject({
      js,
      menu,
      dispatch,
      eventually,
      fixture: systemSetupFixture,
    });
  } else if (loogleOnly) {
    await verifyLooglePreProject({
      js,
      menu,
      dispatch,
      eventually,
      mockServer: loogleServer,
      urlLogPath: join(sandbox, 'loogle-urls.log'),
    });
  }
  await js(
    `window.confirm = () => true;
    void window.ironLeanTest.openProject(arguments[0]);`,
    project,
  );
  await eventually('Fixture opened', status, (text) =>
    text.includes('Project opened'),
  );
  const trustOpen = () =>
    js('return document.querySelector("#trust-dialog").open;');
  await eventually(
    'An untrusted folder without an editor cannot start Lean',
    menu,
    (items) => items['file-open-project'] && !items['lean-start'],
  );
  assert.equal(await trustOpen(), false);
  const clickFile = (name) =>
    js(
      `const file = Array.from(document.querySelectorAll('#files button')).find((node) => node.dataset.file === arguments[0]);
    if (!file) return false;
    if (file.parentElement.tagName === 'DETAILS') file.parentElement.open = true;
    file.click(); return true;`,
      name,
    );
  if (markdownOnly) {
    const select = async (name) => {
      assert.equal(await clickFile(name), true);
      await eventually(
        `Opens ${name} without starting Lean`,
        () => js('return window.ironLeanTest.tab()?.relative;'),
        (value) => value === name,
      );
      assert.equal(await trustOpen(), false);
      assert.equal((await menu())['lean-start'], false);
    };
    const replace = (value) =>
      js('window.ironLeanTest.replace(arguments[0]);', value);
    const diskText = (name, expected) =>
      eventually(
        `Saves ${name} exactly`,
        () => readFile(join(project, name), 'utf8'),
        (value) => value === expected,
      );
    await select('Guide.md');
    const options = await js('return window.ironLeanTest.leanEditorOptions();');
    assert.equal(options.language, 'markdown');
    assert.equal(options.quickSuggestionsDelay, 10);
    assert.equal(options.autoClosingOvertype, 'auto');
    await dispatch('app-settings');
    await eventually(
      'Unicode settings are available from Markdown',
      () => js('return document.querySelector("#unicode-settings").open;'),
      Boolean,
    );
    await js(
      `document.querySelector('#unicode-leader').value = ')'; document.querySelector('#unicode-settings button[value=apply]').click();`,
    );
    await eventually(
      'The changed setting leaves Markdown options ordinary',
      () =>
        js(
          `return !document.querySelector('#unicode-settings').open && window.ironLeanTest.leanEditorOptions().autoClosingOvertype === 'auto';`,
        ),
      Boolean,
    );
    await dispatch('app-settings');
    await eventually(
      'Unicode settings reopen',
      () => js('return document.querySelector("#unicode-settings").open;'),
      Boolean,
    );
    await js(
      'document.querySelector("#unicode-leader").value = arguments[0]; document.querySelector("#unicode-settings button[value=apply]").click();',
      '\\',
    );
    await eventually(
      'Settings close',
      () => js('return !document.querySelector("#unicode-settings").open;'),
      Boolean,
    );
    const editedGuide = `${markdownSource}\nHard break  \nFinal`;
    await replace(editedGuide);
    await eventually(
      'Markdown edits enable Save',
      fileMenu,
      (items) => items[1],
    );
    await dispatch('file-save');
    await diskText('Guide.md', editedGuide);
    await select('Notes.markdown');
    await replace('# Notes  \n\n');
    await eventually(
      'Markdown edits enable Save All',
      menu,
      (items) => items['file-save-all'],
    );
    await dispatch('file-save-all');
    await diskText('Notes.markdown', '# Notes  \n\n');
    await select('ProofNotes.lean4markdown');
    assert.equal(
      (await js('return window.ironLeanTest.leanEditorOptions();')).language,
      'lean4markdown',
    );
    for (const [dark, expected] of [
      [true, 'rgb(86, 156, 214)'],
      [false, 'rgb(0, 0, 255)'],
    ]) {
      await js('void window.ironLeanTest.appearance(arguments[0]);', dark);
      await eventually(
        'The Lean fence paints in the Markdown editor',
        () =>
          js(
            `window.ironLeanTest.renderEditor(); const token = Array.from(document.querySelectorAll('#editor .view-lines span')).find(node => !node.children.length && node.textContent === 'theorem'); return token && getComputedStyle(token).color;`,
          ),
        (color) => color === expected,
      );
      await capture(dark ? 'lean-markdown-dark' : 'lean-markdown-light');
    }
    await replace('# Close and save  \nNext');
    await dispatch('file-close-editor');
    await eventually(
      'Closing edited Markdown offers its ordinary save prompt',
      () => js('return document.querySelector("#unsaved").open;'),
      Boolean,
    );
    await js('document.querySelector("#unsaved button[value=save]").click();');
    await diskText('ProofNotes.lean4markdown', '# Close and save  \nNext');
    await eventually(
      'The Markdown tab is closed',
      () =>
        js(
          'return !document.querySelector(`#tabs button[aria-label="ProofNotes.lean4markdown"]`);',
        ),
      Boolean,
    );
    await js('window.ironLeanTest.documentTraffic = [];');
  }
  assert.equal(await clickFile('Proof.lean'), true);
  await eventually(
    'The first file opened',
    () => js('return window.ironLeanTest.text();'),
    (text) => text === source,
  );
  const start = async () => {
    if (!(await trustOpen())) {
      const state = await eventually(
        'The Lean menu permits startup or restart',
        menu,
        (items) => items['lean-start'] || items['lean-restart'],
      );
      await dispatch(state['lean-restart'] ? 'lean-restart' : 'lean-start');
    }
    if ((await js('return window.ironLeanTest.trustState();')) !== 'trusted') {
      await eventually('The modal offers project trust', trustOpen, Boolean);
      await js('document.querySelector("#trust-project").click();');
    }
  };
  const hasGoals = ({ panel, status, startEnabled }) =>
    /hp\s*:\s*P/.test(panel) &&
    /hq\s*:\s*Q/.test(panel) &&
    /⊢\s*P\s*∧\s*Q/.test(panel) &&
    status.includes('Proof state available') &&
    startEnabled;
  await eventually(
    'The first editable Lean file opens the trust modal',
    trustOpen,
    Boolean,
  );
  await eventually(
    'Not Now has initial keyboard focus',
    () => js('return document.activeElement.id;'),
    (id) => id === 'defer-trust',
  );
  assert.doesNotMatch((await state()).output, /lake serve/);
  assert.equal(
    await js('return document.querySelector("#infoview").hidden;'),
    true,
  );
  assert.match(await status(), /project trust required/i);
  assert.equal(
    await js(`const file = document.querySelector('#files button[aria-current="true"] .codicon-file');
    return !!file && getComputedStyle(file, '::before').content !== 'none';`),
    true,
  );
  await capture('trust-before-start');
  if (trustModalOnly && screenshotDirectory) {
    await js('void window.ironLeanTest.resize(840, 600);');
    for (const dark of [true, false]) {
      await js('void window.ironLeanTest.appearance(arguments[0]);', dark);
      await eventually(
        'The compact trust modal uses the requested appearance',
        () =>
          js(`const modal = document.querySelector('#trust-dialog').getBoundingClientRect();
        return { width: innerWidth, height: innerHeight, centered: Math.abs((modal.left + modal.right) / 2 - innerWidth / 2) < 1,
          color: getComputedStyle(document.querySelector('#status-bar')).backgroundColor };`),
        ({ width, height, centered, color }) =>
          width <= 841 &&
          height <= 601 &&
          centered &&
          color === (dark ? 'rgb(24, 24, 24)' : 'rgb(248, 248, 248)'),
      );
      await capture(dark ? 'trust-modal-dark' : 'trust-modal-light');
    }
  }
  if (trustModalOnly) {
    const physical = process.argv.includes('--trust-modal-keyboard');
    const key = (mode) =>
      execFileSync('/usr/bin/swift', [
        fileURLToPath(new URL('./ime.swift', import.meta.url)),
        String(app.pid),
        mode,
      ]);
    if (physical) key('--tab');
    await eventually(
      'The approval focus outline contrasts with its fill',
      () =>
        js(
          `const button = document.querySelector('#trust-project');
       if (!arguments[0]) button.focus();
       const style = getComputedStyle(button);
       const rule = Array.from(document.styleSheets).flatMap(sheet => Array.from(sheet.cssRules)).find(rule => rule.selectorText === '#trust-project:focus');
       return { focused: document.activeElement.id, width: style.outlineWidth, offset: style.outlineOffset, outline: style.outlineColor, fill: style.backgroundColor,
         declaredOffset: rule?.style.outlineOffset, declaredOutline: rule?.style.outline };`,
          physical,
        ),
      ({
        focused,
        width,
        offset,
        outline,
        fill,
        declaredOffset,
        declaredOutline,
      }) =>
        focused === 'trust-project' &&
        (physical
          ? parseFloat(width) >= 2 && parseFloat(offset) > 0 && outline !== fill
          : parseFloat(declaredOffset) > 0 &&
            declaredOutline?.includes('var(--text)')),
    );
    if (physical) await capture('trust-modal-approval-focus');
    if (physical) key('--escape');
    else await js('document.querySelector("#trust-dialog").close();');
  } else await js('document.querySelector("#defer-trust").click();');
  await eventually(
    'Deferral restores the editor and available commands',
    fileMenu,
    (items) => items[0] && !items[1],
  );
  const type = async (value) => {
    for (const character of value)
      await js('window.ironLeanTest.type(arguments[0]);', character);
  };
  if (sourceJumpsOnly) {
    await verifySourceJumps({
      js,
      start,
      dispatch,
      menu,
      clickFile,
      eventually,
      appPid: app.pid,
      wd: (path, data) => webdriver(`/session/${session}${path}`, data),
    });
  } else if (indexedNavigationOnly) {
    await verifyIndexedNavigation({
      js,
      start,
      dispatch,
      menu,
      eventually,
      clickFile,
      capture,
      appPid: app.pid,
      switchWindow: (handle) =>
        webdriver(`/session/${session}/window`, { handle }),
    });
  } else if (moduleNavigationOnly) {
    await verifyModuleNavigation({
      js,
      start,
      dispatch,
      menu,
      eventually,
      clickFile,
    });
  } else if (symbolNavigationOnly) {
    await verifySymbolNavigation({ js, start, dispatch, menu, eventually });
  } else if (projectNavigationOnly) {
    await verifyProjectNavigation({
      js,
      dispatch,
      menu,
      eventually,
      project,
      clickFile,
      prefsFile,
      appPid: app.pid,
    });
  } else if (publishedReleasesOnly) {
    await verifyPublishedReleases({
      js,
      dispatch,
      menu,
      eventually,
      project,
      elanHome,
      live: livePublishedReleases,
    });
  } else if (nestedProjectsOnly) {
    await verifyNestedProjects({
      js,
      start,
      dispatch,
      menu,
      eventually,
      project,
      elanHome,
      source,
      clickFile,
      state,
      hasGoals,
    });
  } else if (createProjectsOnly) {
    await verifyProjectCreation({
      js,
      menu,
      dispatch,
      eventually,
      project,
      start,
      state,
      hasGoals,
      source,
      clickFile,
      elanHome,
      appPid: app.pid,
    });
  } else if (downloadProjectsOnly) {
    await verifyProjectDownload({
      js,
      menu,
      dispatch,
      eventually,
      project,
      start,
      state,
      hasGoals,
      source,
      clickFile,
      elanHome,
      appPid: app.pid,
      processes,
      live: liveDownloadProject,
    });
  } else if (lakeWorkflowsOnly) {
    await verifyLakeWorkflows({
      js,
      menu,
      dispatch,
      eventually,
      project,
      start,
      state,
      hasGoals,
      source,
      clickFile,
      elanHome,
      processes,
    });
  } else if (lakefileEditingOnly) {
    await verifyLakefileEditing({
      js,
      menu,
      dispatch,
      eventually,
      project,
      sandbox,
      start,
      state,
      hasGoals,
      source,
      clickFile,
      elanHome,
    });
  } else if (setupDiagnosticsOnly) {
    await verifySetupDiagnosticsProject({
      js,
      menu,
      dispatch,
      eventually,
      project,
      start,
      state,
      hasGoals,
    });
  } else if (elanManagerOnly) {
    await verifyElanManagerProject({
      js,
      menu,
      dispatch,
      eventually,
      start,
      state,
      hasGoals,
    });
  } else if (systemSetupOnly) {
    await verifySystemSetupProject({
      js,
      menu,
      dispatch,
      eventually,
      start,
      state,
      hasGoals,
      fixture: systemSetupFixture,
    });
  } else if (loogleOnly) {
    await verifyLoogleProject({
      js,
      dispatch,
      eventually,
      clickFile,
      mockServer: loogleServer,
    });
  } else if (widgetsOnly) {
    await verifyWidgets({
      js,
      start,
      dispatch,
      eventually,
      project,
      source,
      capture,
      clickFile,
      startup: widgetsAtStartup,
      prefsFile,
      replacement: widgetReplacement,
      wd: (path, data) => webdriver(`/session/${session}${path}`, data),
    });
  } else if (terminalOnly) {
    await verifyProjectTerminal({
      js,
      menu,
      dispatch,
      eventually,
      project,
      sandbox,
      start,
      state,
      hasGoals,
      source,
      clickFile,
      elanHome,
      fixture: terminalFixture,
      app,
      processes,
      physical: physicalTerminal,
    });
  } else if (updateDependencyOnly) {
    await verifyUpdateDependency({
      js,
      menu,
      dispatch,
      eventually,
      project,
      start,
      state,
      hasGoals,
      source,
      clickFile,
      elanHome,
      processes,
      fixture: updateDependencyFixture,
    });
  } else if (standaloneFilesOnly) {
    await verifyStandaloneFiles({
      js,
      start,
      dispatch,
      menu,
      eventually,
      project,
      elanHome,
      source,
      state,
      hasGoals,
      sysroot: join(localElan, 'toolchains/leanprover--lean4---v4.36.0'),
      appPid: app.pid,
      processes,
    });
  } else if (projectToolchainOnly) {
    await verifyProjectToolchain({
      js,
      start,
      dispatch,
      menu,
      eventually,
      project,
      elanHome,
      source,
      clickFile,
      state,
      hasGoals,
      wd: (path, data) => webdriver(`/session/${session}${path}`, data),
    });
  } else if (process.argv.includes('--detached-infoview')) {
    await verifyDetachedInfoview({
      js,
      start,
      dispatch,
      menu,
      eventually,
      capture,
      pointerAt,
      source,
      clickFile,
      appPid: app.pid,
      wd: (path, data, method) =>
        webdriver(`/session/${session}${path}`, data, method),
      leanProcesses,
      waitForLeanExit,
      waitForAppExit: () =>
        eventually(
          'Confirmed quit closes both windows and exits the app',
          () => app.exitCode,
          (code) => code === 0,
        ),
    });
  } else if (redisplaySetupErrorOnly) {
    const paneHidden = () =>
      js('return document.querySelector("#proof-pane").hidden;');
    const checked = () => js('return window.ironLeanTest.menuChecked();');
    // 1. Starts hidden via autoOpen: false; deferred trust is not a setup error.
    await eventually(
      'Starts hidden and Show Setup Error is disabled under deferred trust',
      async () => ({
        hidden: await paneHidden(),
        showErrEnabled: (await menu())['lean-show-setup-error'],
      }),
      ({ hidden, showErrEnabled }) => hidden && !showErrEnabled,
    );
    await js(
      'void window.ironLeanTest.dispatchCommand("lean-show-setup-error");',
    );
    await delay(100);
    assert.equal(
      await paneHidden(),
      true,
      'Stale Show Setup Error dispatch leaves hidden #proof-pane hidden',
    );

    // 2. Trigger genuinely overflowing startup failure while #proof-pane is hidden.
    const originalToolchain = await readFile(
      join(project, 'lean-toolchain'),
      'utf8',
    );
    const longInvalidToolchain = `${[
      'invalid-toolchain',
      ...Array.from(
        { length: 65 },
        (_, i) => `detail-segment-${String(i).padStart(2, '0')}`,
      ),
    ].join(' ')}\n`;
    await writeFile(join(project, 'lean-toolchain'), longInvalidToolchain);
    await start();
    await eventually(
      'Long preflight failure enables Show Setup Error while #proof-pane remains hidden',
      async () => ({
        hidden: await paneHidden(),
        showErrEnabled: (await menu())['lean-show-setup-error'],
      }),
      ({ hidden, showErrEnabled }) => hidden && showErrEnabled,
    );

    // Compact 840x600 size: invoke Show Setup Error -> reveals #proof-pane, checks menu, overflows #lean-context, and scrolls/focuses #retry-lean.
    await js('void window.ironLeanTest.resize(840, 600);');
    await eventually(
      'Window is compact for setup-error visual review',
      () => js('return innerWidth <= 840 && innerHeight <= 601;'),
      Boolean,
    );
    await dispatch('lean-show-setup-error');
    await eventually(
      'Show Setup Error reveals #proof-pane, checks View → Lean InfoView, scrolls overflowing #lean-context, and focuses #retry-lean',
      async () => ({
        hidden: await paneHidden(),
        viewChecked: (await checked())['view-lean-infoview'],
        activeId: await js('return document.activeElement?.id ?? "";'),
        overflows:
          await js(`const ctx = document.querySelector('#lean-context');
          return Boolean(ctx && ctx.scrollHeight > ctx.clientHeight);`),
        retryVisible:
          await js(`const btn = document.querySelector('#retry-lean');
          const ctx = document.querySelector('#lean-context');
          const status = document.querySelector('#status-bar');
          if (!btn || !ctx || !status) return false;
          const b = btn.getBoundingClientRect();
          const c = ctx.getBoundingClientRect();
          const s = status.getBoundingClientRect();
          return b.height > 0 && b.top >= c.top - 1 && b.bottom <= c.bottom + 1 && b.bottom <= s.top + 1;`),
      }),
      ({ hidden, viewChecked, activeId, overflows, retryVisible }) =>
        !hidden &&
        viewChecked &&
        activeId === 'retry-lean' &&
        overflows &&
        retryVisible,
    );
    if (screenshotDirectory) {
      for (const [dark, name] of [
        [false, 'setup-error-redisplay-light'],
        [true, 'setup-error-redisplay-dark'],
      ]) {
        await js('void window.ironLeanTest.appearance(arguments[0]);', dark);
        await delay(80);
        await js('window.ironLeanTest.renderEditor();');
        await capture(name);
      }
      await js('void window.ironLeanTest.appearance(false);');
    }

    // 3. When #proof-pane is already visible, Show Setup Error still moves focus to #retry-lean.
    await js('window.ironLeanTest.focusEditor();');
    await eventually(
      'Editor focused before re-invoking Show Setup Error',
      () =>
        js(
          'return document.querySelector("#editor").contains(document.activeElement);',
        ),
      Boolean,
    );
    await dispatch('lean-show-setup-error');
    await eventually(
      'Show Setup Error focuses #retry-lean even when #proof-pane is already visible',
      () => js('return document.activeElement?.id ?? "";'),
      (id) => id === 'retry-lean',
    );

    // 4. Recover cleanly -> Show Setup Error disables in healthy, restart-notice, and stopped states.
    await writeFile(join(project, 'lean-toolchain'), originalToolchain);
    await start();
    await eventually(
      'Healthy Lean disables Show Setup Error',
      async () => ({
        ready: (await menu())['lean-stop'],
        showErrEnabled: (await menu())['lean-show-setup-error'],
      }),
      ({ ready, showErrEnabled }) => ready && !showErrEnabled,
    );
    await dispatch('app-settings');
    await eventually(
      'Settings opens to trigger restart-notice state',
      () => js('return document.querySelector("#unicode-settings").open;'),
      Boolean,
    );
    await js(`document.querySelector('#server-args').value = '-q';
      document.querySelector('#unicode-settings button[value=apply]').click();`);
    await eventually(
      'Restart notice is active while Show Setup Error stays disabled',
      async () => ({
        banner: await js(
          'return document.querySelector("#configuration").textContent;',
        ),
        showErrEnabled: (await menu())['lean-show-setup-error'],
      }),
      ({ banner, showErrEnabled }) =>
        banner.includes('server arguments') && !showErrEnabled,
    );
    await dispatch('lean-stop');
    await eventually(
      'Stopped state keeps Show Setup Error disabled',
      async () => ({
        stopped: !(await menu())['lean-stop'],
        showErrEnabled: (await menu())['lean-show-setup-error'],
      }),
      ({ stopped, showErrEnabled }) => stopped && !showErrEnabled,
    );

    // 5. Project switch clears an active setup error and disables Show Setup Error.
    await writeFile(join(project, 'lean-toolchain'), longInvalidToolchain);
    await start();
    await eventually(
      'Setup error active before project switch',
      menu,
      (items) => items['lean-show-setup-error'],
    );
    const secondProject = join(sandbox, 'SecondProject');
    await mkdir(secondProject);
    for (const file of ['lean-toolchain', 'lakefile.toml', 'Proof.lean']) {
      await copyFile(join(fixture, file), join(secondProject, file));
    }
    await js(
      'void window.ironLeanTest.openProject(arguments[0]);',
      secondProject,
    );
    await eventually(
      'Switching projects clears setup error and disables Show Setup Error',
      async () => ({
        title: await js(
          'return document.querySelector("#project").textContent;',
        ),
        showErrEnabled: (await menu())['lean-show-setup-error'],
      }),
      ({ title, showErrEnabled }) =>
        title === 'SecondProject' && !showErrEnabled,
    );
    console.log('Native setup-error redisplay passed.');
  } else if (serverPreferencesMode) {
    const reload = serverPreferencesMode === '--server-preferences-reload';
    const malformed =
      serverPreferencesMode === '--server-preferences-malformed';
    const settingsOpen = () =>
      js('return document.querySelector("#unicode-settings").open;');
    const openSettings = async () => {
      await eventually(
        'The Settings command is available',
        menu,
        (items) => items['app-settings'],
      );
      await dispatch('app-settings');
      await eventually('Settings opens', settingsOpen, Boolean);
    };
    const apply = async () => {
      await js(
        'document.querySelector("#unicode-settings button[value=apply]").click();',
      );
      await eventually(
        'Applying closes Settings',
        settingsOpen,
        (open) => !open,
      );
    };
    const realProject = await realpath(project);
    const expectedToolDir = join(realProject, 'tools', 'bin');
    const markers = () => js('return window.ironLeanTest.markers();');
    const configBanner = () =>
      js(`const node = document.querySelector('#configuration');
      return node.hidden ? '' : node.textContent;`);
    const contextView = () =>
      js(`const node = document.querySelector('#lean-context');
      return node.hidden ? null : {
        title: node.querySelector('h2')?.textContent ?? '',
        copy: node.querySelector('p')?.textContent ?? '',
      };`);
    const outputText = () =>
      js('return document.querySelector("#output").textContent;');
    const evalPathText = () =>
      js(`const msgs = [...document.querySelectorAll('#infoview details')];
      return msgs.map(n => n.textContent).join('\\n');`);

    if (malformed) {
      await eventually(
        'Malformed server preferences fall back to defaults and log to output',
        outputText,
        (text) => /Invalid Lean server/i.test(text),
      );
      assert.equal(await readFile(prefsFile, 'utf8'), malformedServerRecord);
      assert.deepEqual(
        await js('return window.ironLeanTest.serverPreferences();'),
        {
          automaticallyBuildDependencies: false,
          serverArgs: [],
          envPathExtensions: [],
          traceServer: 'off',
        },
      );
      await start();
      await eventually(
        'Lean starts with fallback defaults',
        menu,
        (m) => m['lean-stop'],
      );
      await openSettings();
      await js(
        'document.querySelector("#unicode-settings button[value=reset]").click();',
      );
      await eventually(
        'Reset Unsupported Preferences closes Settings',
        settingsOpen,
        (open) => !open,
      );
      assert.deepEqual(JSON.parse(await readFile(prefsFile, 'utf8')).server, {
        automaticallyBuildDependencies: false,
        serverArgs: [],
        envPathExtensions: [],
        traceServer: 'off',
      });
      console.log(
        `Native Lean server preferences passed (${serverPreferencesMode}).`,
      );
    } else if (reload) {
      await eventually(
        'Relaunch restores all four server preferences',
        () => js('return window.ironLeanTest.serverPreferences();'),
        (prefs) =>
          prefs.automaticallyBuildDependencies === true &&
          JSON.stringify(prefs.serverArgs) ===
            JSON.stringify(['-DwarningAsError=true']) &&
          JSON.stringify(prefs.envPathExtensions) ===
            JSON.stringify(['tools/bin']) &&
          prefs.traceServer === 'messages',
      );
      await js('window.ironLeanTest.position(2, 1);');
      await start();
      await eventually(
        'Persisted -DwarningAsError=true promotes sorry to Error and persisted PATH extension reaches Lean #eval',
        async () => ({
          sorryError: (await markers()).some(
            (m) => m.severity === 8 && m.message.includes('sorry'),
          ),
          pathShown: (await evalPathText()).includes(expectedToolDir),
          traced: (await outputText()).includes('[Trace - '),
        }),
        ({ sorryError, pathShown, traced }) =>
          sorryError && pathShown && traced,
      );

      // Clear envPathExtensions and restart -> proves host PATH was never mutated.
      await openSettings();
      await js('document.querySelector("#server-env-path").value = "";');
      await apply();
      await eventually(
        'Clearing PATH extensions shows restart notice',
        configBanner,
        (text) => text.includes('PATH extensions'),
      );
      await dispatch('lean-restart');
      await eventually(
        'Restarting clears the notice and removes tools/bin from child PATH',
        async () => ({
          banner: await configBanner(),
          ready: (await menu())['lean-stop'],
          panel: await evalPathText(),
        }),
        ({ banner, ready, panel }) =>
          ready &&
          banner === '' &&
          panel.includes('/usr/bin') &&
          !panel.includes(expectedToolDir),
      );
      console.log(
        `Native Lean server preferences passed (${serverPreferencesMode}).`,
      );
    } else {
      await start();
      await eventually(
        'Lean starts on Proof.lean',
        menu,
        (m) => m['lean-stop'],
      );

      // 1. Default automaticallyBuildDependencies: false -> opens DepB with 'never' and reports out-of-date imports
      assert.equal(await clickFile('DepB.lean'), true);
      await eventually(
        'DepB opens with dependencyBuildMode: never and reports out-of-date imports',
        async () => ({
          modes: await js('return window.ironLeanTest.didOpenModes;'),
          diags: await markers(),
        }),
        ({ modes, diags }) =>
          modes.some(
            (m) =>
              m.uri.endsWith('/DepB.lean') && m.dependencyBuildMode === 'never',
          ) && diags.some((d) => /out of date|out-of-date/i.test(d.message)),
      );

      // Switch to Proof.lean, type unfinished Unicode abbreviation, test invalid inputs and server-only save isolation
      assert.equal(await clickFile('Proof.lean'), true);
      await eventually(
        'Proof.lean renders warning for sorry and child PATH without tools/bin',
        async () => ({
          diags: await markers(),
          panel: await evalPathText(),
        }),
        ({ diags, panel }) =>
          diags.some((d) => d.severity === 4 && d.message.includes('sorry')) &&
          !panel.includes(expectedToolDir),
      );
      await js('window.ironLeanTest.position(2, 1);');
      await type('-- \\a');
      const canConvert = async () =>
        (await menu())['lean-convert-abbreviation'];
      await eventually(
        'Unfinished abbreviation is convertible before server Settings save',
        canConvert,
        Boolean,
      );

      const sessionBefore = await js(
        'return window.ironLeanTest.serverSession();',
      );
      const configChangesBefore = await js(
        'return window.ironLeanTest.infoviewConfigChanges();',
      );
      await openSettings();
      for (const [selector, bad] of [
        ['#server-env-path', '/a:/b'],
        ['#server-env-path', '../escape'],
        ['#server-env-path', '~/bin'],
        ['#server-args', '--plugin=evil.dylib'],
        ['#server-args', '--worker'],
        ['#server-args', '--'],
      ]) {
        await js(
          `document.querySelector('#server-args').value = '';
          document.querySelector('#server-env-path').value = '';
          document.querySelector(arguments[0]).value = arguments[1];
          document.querySelector('#unicode-settings button[value=apply]').click();`,
          selector,
          bad,
        );
        await eventually(
          `Invalid ${selector} value "${bad}" reports error and keeps Settings open`,
          async () => ({
            open: await settingsOpen(),
            err: await js(
              'return document.querySelector("#unicode-settings-error").textContent;',
            ),
          }),
          ({ open, err }) => open && err.length > 0,
        );
      }

      // Apply valid automaticallyBuildDependencies: true (server-only save)
      await js(`document.querySelector('#server-args').value = '';
        document.querySelector('#server-env-path').value = '';
        document.querySelector('#server-auto-build-deps').checked = true;`);
      await apply();
      assert.equal(
        await js('return window.ironLeanTest.serverSession();'),
        sessionBefore,
        'Changing automaticallyBuildDependencies does not restart Lean',
      );
      assert.equal(
        await js('return window.ironLeanTest.infoviewConfigChanges();'),
        configChangesBefore,
        'Server-only Apply emits zero redundant changedInfoviewConfig calls',
      );
      assert.equal(
        await configBanner(),
        '',
        'Changing automaticallyBuildDependencies shows no restart notice',
      );
      await eventually(
        'Unfinished abbreviation survives server-only Apply',
        canConvert,
        Boolean,
      );
      await dispatch('lean-convert-abbreviation');
      await eventually(
        'Abbreviation converts to alpha',
        () => js('return window.ironLeanTest.text();'),
        (text) => text.includes('-- α'),
      );
      await js(
        'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(2, 1);',
        await readFile(join(project, 'Proof.lean'), 'utf8'),
      );

      // Reopen DepB -> sends dependencyBuildMode: 'always', builds DepA automatically, clears error;
      // Restart File also sends 'always' when automaticallyBuildDependencies is true.
      assert.equal(await clickFile('DepB.lean'), true);
      await eventually(
        'The verified DepB editor is selected before Close Editor',
        () => js('return window.ironLeanTest.tab()?.relative;'),
        (relative) => relative === 'DepB.lean',
      );
      await dispatch('file-close-editor');
      await eventually(
        'DepB closes and releases the workbench',
        async () => ({
          selected: await js('return window.ironLeanTest.tab()?.relative;'),
          canNavigate: (await menu())['go-file'],
        }),
        ({ selected, canNavigate }) => selected === 'Proof.lean' && canNavigate,
      );
      assert.equal(await clickFile('DepB.lean'), true);
      await eventually(
        'DepB reopens with dependencyBuildMode: always and builds DepA cleanly',
        async () => ({
          modes: await js('return window.ironLeanTest.didOpenModes;'),
          diags: await markers(),
          ready: (await menu())['lean-restart-file'],
        }),
        ({ modes, diags, ready }) =>
          ready &&
          modes.at(-1)?.uri.endsWith('/DepB.lean') &&
          modes.at(-1)?.dependencyBuildMode === 'always' &&
          diags.length === 0,
      );
      await dispatch('lean-restart-file');
      await eventually(
        'Restart File under automaticallyBuildDependencies: true sends dependencyBuildMode: always',
        () => js('return window.ironLeanTest.didOpenModes;'),
        (modes) =>
          modes.filter(
            (m) =>
              m.uri.endsWith('/DepB.lean') &&
              m.dependencyBuildMode === 'always',
          ).length >= 2,
      );

      // 2. serverArgs + envPathExtensions + configuration-notice composition
      assert.equal(await clickFile('Proof.lean'), true);
      await eventually(
        'The verified proof editor is selected before opening Settings',
        () => js('return window.ironLeanTest.tab()?.relative;'),
        (relative) => relative === 'Proof.lean',
      );
      await openSettings();
      await js(`document.querySelector('#server-args').value = '-DwarningAsError=true';
        document.querySelector('#server-env-path').value = 'tools/bin';`);
      await apply();
      assert.equal(
        await js('return window.ironLeanTest.serverSession();'),
        sessionBefore,
        'Changing serverArgs/envPathExtensions does not kill the running server',
      );
      await eventually(
        'Server-preferences restart notice renders in #configuration and #lean-context',
        async () => ({
          banner: await configBanner(),
          ctx: await contextView(),
        }),
        ({ banner, ctx }) =>
          banner.includes(
            'Server preferences changed (server arguments, PATH extensions)',
          ) && ctx?.title === 'Lean server preferences changed',
      );
      await js('void window.ironLeanTest.resize(840, 600);');
      await eventually(
        'Window compact for 2F captures',
        () => js('return innerWidth <= 840 && innerHeight <= 601;'),
        Boolean,
      );
      if (screenshotDirectory) {
        for (const [dark, name] of [
          [false, 'server-prefs-restart-notice-light'],
          [true, 'server-prefs-restart-notice-dark'],
        ]) {
          await js('void window.ironLeanTest.appearance(arguments[0]);', dark);
          await delay(80);
          await js('window.ironLeanTest.renderEditor();');
          await capture(name);
        }
        await js('void window.ironLeanTest.appearance(false);');
      }

      // Compose with a Lake config change, revert server prefs independently, then restore Lake file.
      const originalLake = await readFile(
        join(project, 'lakefile.toml'),
        'utf8',
      );
      await writeFile(
        join(project, 'lakefile.toml'),
        `${originalLake}\n# trigger\n`,
      );
      await eventually(
        'Combined Lake + server-preferences restart notice renders',
        async () => ({
          banner: await configBanner(),
          ctx: await contextView(),
        }),
        ({ banner, ctx }) =>
          banner.includes('lakefile.toml') &&
          banner.includes('server arguments, PATH extensions') &&
          ctx?.title === 'Configuration and server preferences changed',
      );
      await openSettings();
      await js(`document.querySelector('#server-args').value = '';
        document.querySelector('#server-env-path').value = '';`);
      await apply();
      await eventually(
        'Reverting server prefs keeps Lake config notice intact',
        async () => ({
          banner: await configBanner(),
          ctx: await contextView(),
        }),
        ({ banner, ctx }) =>
          banner.includes('Project configuration changed (lakefile.toml)') &&
          ctx?.title === 'Project configuration changed',
      );
      await writeFile(join(project, 'lakefile.toml'), originalLake);
      await eventually(
        'Restoring lakefile.toml clears notice',
        configBanner,
        (b) => b === '',
      );

      // Re-apply -DwarningAsError=true + tools/bin, then Restart Lean and verify both live effects!
      await openSettings();
      await js(`document.querySelector('#server-args').value = '-DwarningAsError=true';
        document.querySelector('#server-env-path').value = 'tools/bin';`);
      await apply();
      await eventually(
        'Restart notice returns before Restart Lean',
        configBanner,
        (b) => b.includes('server arguments, PATH extensions'),
      );
      await js('window.ironLeanTest.position(2, 1);');
      await dispatch('lean-restart');
      await eventually(
        'Restart applies -DwarningAsError=true (sorry -> Error) and tools/bin in real child PATH',
        async () => ({
          banner: await configBanner(),
          sorryError: (await markers()).some(
            (m) => m.severity === 8 && m.message.includes('sorry'),
          ),
          pathShown: (await evalPathText()).includes(expectedToolDir),
        }),
        ({ banner, sorryError, pathShown }) =>
          banner === '' && sorryError && pathShown,
      );

      // 3. Live traceServer: off -> messages -> compact -> verbose -> off (without restarting or auto-opening Output)
      assert.equal(
        await js('return document.querySelector("#lean-output").hidden;'),
        true,
      );
      const setTrace = async (level) => {
        await openSettings();
        await js(
          'document.querySelector("#server-trace").value = arguments[0];',
          level,
        );
        await apply();
      };
      const sessionAfterRestart = await js(
        'return window.ironLeanTest.serverSession();',
      );
      await setTrace('messages');
      await js('window.ironLeanTest.position(1, 5);');
      await eventually(
        'messages trace logs request/response headers without auto-opening Output',
        async () => ({
          hidden: await js(
            'return document.querySelector("#lean-output").hidden;',
          ),
          text: await outputText(),
          session: await js('return window.ironLeanTest.serverSession();'),
        }),
        ({ hidden, text, session }) =>
          hidden &&
          session === sessionAfterRestart &&
          text.includes('[Trace - ') &&
          text.includes('Sending request') &&
          text.includes('Received response'),
      );
      const lenAfterMessages = (await outputText()).length;
      await setTrace('compact');
      await js('window.ironLeanTest.position(2, 5);');
      await eventually(
        'compact trace appends single-line JSON preview',
        async () => (await outputText()).slice(lenAfterMessages),
        (chunk) =>
          /\[Trace - \d\d:\d\d:\d\d\] (?:Sending|Received) [^\n]+\{/.test(
            chunk,
          ),
      );
      const lenAfterCompact = (await outputText()).length;
      await setTrace('verbose');
      await js('window.ironLeanTest.position(1, 10);');
      await eventually(
        'verbose trace appends multiline formatted JSON',
        async () => (await outputText()).slice(lenAfterCompact),
        (chunk) => chunk.includes('[Trace - ') && /\n\{\n {2}"/.test(chunk),
      );
      if (screenshotDirectory) {
        await dispatch('view-lean-output');
        await eventually(
          'Lean output visible for trace screenshot',
          () => js('return !document.querySelector("#lean-output").hidden;'),
          Boolean,
        );
        for (const [dark, name] of [
          [false, 'server-trace-output-light'],
          [true, 'server-trace-output-dark'],
        ]) {
          await js('void window.ironLeanTest.appearance(arguments[0]);', dark);
          await delay(80);
          await js(`window.ironLeanTest.renderEditor();
            const pane = document.querySelector('#lean-output');
            pane.scrollTop = pane.scrollHeight;`);
          await capture(name);
        }
        await js('void window.ironLeanTest.appearance(false);');
        await dispatch('view-lean-output');
      }
      await setTrace('off');
      await delay(150);
      const snapshotOff = await outputText();
      await js('window.ironLeanTest.position(2, 10);');
      await delay(300);
      assert.equal(
        (await outputText()).slice(snapshotOff.length).includes('[Trace - '),
        false,
        'Returning traceServer to off stops emitting trace lines',
      );

      // 4. Active-tracing retired-session isolation, stopped-session no-notice, and pre-4.2 unavailability
      await setTrace('messages');
      assert.equal(
        await js('return window.ironLeanTest.probeLastConnectionTrace();'),
        true,
        'Active connection emits traces when traceServer is messages',
      );
      await dispatch('lean-stop');
      await eventually('Lean stopped', menu, (m) => !m['lean-stop']);
      const outputAfterStop = await outputText();
      assert.equal(
        await js('return window.ironLeanTest.probeLastConnectionTrace();'),
        false,
        'Retired connection emits zero traces after stop even with traceServer active',
      );
      assert.equal(await outputText(), outputAfterStop);
      await openSettings();
      await js('document.querySelector("#server-trace").value = "messages";');
      await apply();
      assert.equal(
        await configBanner(),
        '',
        'Changing server prefs while stopped shows no restart notice',
      );

      await js('window.ironLeanTest.leanVersion = "4.1.0";');
      await start();
      await eventually(
        'Pre-4.2 server logs explicit unavailability notice to output',
        async () => ({
          ready: (await menu())['lean-stop'],
          text: await outputText(),
        }),
        ({ ready, text }) =>
          ready && text.includes('Lean 4.1.0 is older than 4.2.0'),
      );
      await openSettings();
      assert.deepEqual(
        await js(`const cb = document.querySelector('#server-auto-build-deps');
          const note = document.querySelector('#server-auto-build-note');
          note.scrollIntoView({ block: 'nearest' });
          return {
            disabled: cb.disabled,
            describedBy: cb.getAttribute('aria-describedby'),
            noteHidden: note.hidden,
            noteText: note.textContent,
          };`),
        {
          disabled: true,
          describedBy: 'server-auto-build-note',
          noteHidden: false,
          noteText:
            'Unavailable on Lean 4.1.0 (requires Lean 4.2.0 or newer; older servers always build dependencies).',
        },
      );
      if (screenshotDirectory) {
        for (const [dark, name] of [
          [false, 'server-settings-pre42-light'],
          [true, 'server-settings-pre42-dark'],
        ]) {
          await js('void window.ironLeanTest.appearance(arguments[0]);', dark);
          await delay(80);
          await js(`window.ironLeanTest.renderEditor();
            document.querySelector('#server-env-path').scrollIntoView({ block: 'nearest' });`);
          await capture(name);
        }
        await js('void window.ironLeanTest.appearance(false);');
      }
      // Saving a distinct sibling field while checkbox is disabled preserves stored automaticallyBuildDependencies: true.
      await js('document.querySelector("#server-trace").value = "compact";');
      await apply();
      assert.deepEqual(
        {
          autoBuild: JSON.parse(await readFile(prefsFile, 'utf8')).server
            .automaticallyBuildDependencies,
          trace: JSON.parse(await readFile(prefsFile, 'utf8')).server
            .traceServer,
        },
        { autoBuild: true, trace: 'compact' },
        'Disabled checkbox on Lean < 4.2 preserves stored automaticallyBuildDependencies while saving sibling fields',
      );
      await dispatch('lean-stop');
      await eventually(
        'Lean stopped after pre-4.2 check',
        menu,
        (m) => !m['lean-stop'],
      );
      await openSettings();
      assert.equal(
        await js(
          'return !document.querySelector("#server-auto-build-deps").disabled && document.querySelector("#server-auto-build-note").hidden;',
        ),
        true,
        'Stopping Lean re-enables automaticallyBuildDependencies checkbox',
      );
      // Restore traceServer: messages for --server-preferences-reload.
      await js('document.querySelector("#server-trace").value = "messages";');
      await apply();
      console.log(
        `Native Lean server preferences passed (${serverPreferencesMode}).`,
      );
    }
  } else if (infoviewTypographyMode) {
    const reload = infoviewTypographyMode === '--infoview-typography-reload';
    const malformed =
      infoviewTypographyMode === '--infoview-typography-malformed';
    const hostKeys = ['autoOpen', 'fontFamily', 'fontSize', 'lineSpacing'];
    const settingsOpen = () =>
      js('return document.querySelector("#unicode-settings").open;');
    const openSettings = async () => {
      await dispatch('app-settings');
      await eventually('Settings opens', settingsOpen, Boolean);
    };
    const apply = async () => {
      await js(
        'document.querySelector("#unicode-settings button[value=apply]").click();',
      );
      await eventually(
        'Applying closes Settings',
        settingsOpen,
        (open) => !open,
      );
    };
    const checked = () => js('return window.ironLeanTest.menuChecked();');
    const paneHidden = () =>
      js('return document.querySelector("#proof-pane").hidden;');
    const defaults = () => js('return window.ironLeanTest.infoviewConfig();');
    const codeMetrics = (selector) =>
      js(
        `const node = document.querySelector(arguments[0]);
      if (!node) return null;
      const style = getComputedStyle(node);
      return { fontFamily: style.fontFamily, fontSize: style.fontSize, lineHeight: style.lineHeight };`,
        selector,
      );
    const hasNoHostKeys = (config) =>
      hostKeys.every((key) => !Object.hasOwn(config, key));
    const hasGoals = ({ panel }) =>
      /hp\s*:\s*P/.test(panel) && /hq\s*:\s*Q/.test(panel);

    if (malformed) {
      await eventually(
        'Malformed 2E.2 preferences fall back to visible InfoView and checked menu',
        async () => ({
          hidden: await paneHidden(),
          viewChecked: (await checked())['view-lean-infoview'],
          output: await js(
            'return document.querySelector("#output").textContent;',
          ),
        }),
        ({ hidden, viewChecked, output }) =>
          !hidden &&
          viewChecked &&
          /Invalid InfoView preferences/i.test(output),
      );
      assert.equal(
        await readFile(prefsFile, 'utf8'),
        malformedTypographyRecord,
      );
      await js('window.ironLeanTest.position(2, 14);');
      await start();
      await eventually(
        'Live goals render with fallback defaults',
        state,
        hasGoals,
      );
      const fallbackMetrics = await codeMetrics('#infoview .font-code');
      assert.equal(fallbackMetrics.fontSize, '13px');
      assert.equal(fallbackMetrics.lineHeight, '20px');
      await dispatch('view-lean-infoview');
      await eventually(
        'InfoView hides before Reset Unsupported Preferences',
        paneHidden,
        Boolean,
      );
      await openSettings();
      await js(
        'document.querySelector("#unicode-settings button[value=reset]").click();',
      );
      await eventually(
        'Reset Unsupported Preferences closes Settings',
        settingsOpen,
        (open) => !open,
      );
      assert.equal(
        await paneHidden(),
        true,
        'Reset Unsupported Preferences keeps #proof-pane hidden in the current session',
      );
      assert.deepEqual(
        JSON.parse(await readFile(prefsFile, 'utf8')).infoview,
        {},
      );
      console.log(
        `Native InfoView auto-open and typography preferences passed (${infoviewTypographyMode}).`,
      );
    } else if (reload) {
      await eventually(
        'Relaunch with autoOpen: false starts with #proof-pane hidden and View → Lean InfoView unchecked',
        async () => ({
          hidden: await paneHidden(),
          enabled: (await menu())['view-lean-infoview'],
          viewChecked: (await checked())['view-lean-infoview'],
        }),
        ({ hidden, enabled, viewChecked }) => hidden && enabled && !viewChecked,
      );
      await js(
        'window.ironLeanTest.mountedInfoview = document.querySelector("#infoview"); window.ironLeanTest.position(2, 14);',
      );
      await start();
      await eventually(
        'Lean goals sync while InfoView stays hidden',
        state,
        hasGoals,
      );
      assert.equal(
        await paneHidden(),
        true,
        'Opening/starting Lean does not auto-reveal hidden InfoView',
      );
      assert.equal(
        hasNoHostKeys(await defaults()),
        true,
        'infoviewConfig omits all four host-only keys after first sendCursor',
      );
      await dispatch('lean-toggle-expected-type');
      await dispatch('lean-toggle-live-updates');
      await delay(150);
      assert.equal(
        await paneHidden(),
        true,
        'Toggle Expected Type and Toggle Live Updates do not reveal hidden InfoView',
      );
      await dispatch('lean-toggle-live-updates');

      await dispatch('lean-show-goal');
      await eventually(
        'Lean → Show Goal reveals the same mounted renderer and checks View → Lean InfoView',
        async () => ({
          hidden: await paneHidden(),
          viewChecked: (await checked())['view-lean-infoview'],
          sameNode: await js(
            'return document.querySelector("#infoview") === window.ironLeanTest.mountedInfoview;',
          ),
          metrics: await codeMetrics('#infoview .font-code'),
        }),
        ({ hidden, viewChecked, sameNode, metrics }) =>
          !hidden &&
          viewChecked &&
          sameNode &&
          metrics?.fontSize === '16px' &&
          metrics?.lineHeight === '29px',
      );
      const reloadMetrics = await codeMetrics('#infoview .font-code');
      assert.match(
        reloadMetrics.fontFamily,
        /system-ui|sans-serif|-apple-system/i,
      );

      // Verify View → Lean InfoView, Lean → Toggle Pin, and Lean → Toggle All Messages all reveal on demand
      await dispatch('view-lean-infoview');
      await eventually('Hide before Toggle Pin', paneHidden, Boolean);
      await dispatch('lean-toggle-pin');
      await eventually(
        'Lean → Toggle Pin reveals InfoView and checks View → Lean InfoView',
        async () => ({
          hidden: await paneHidden(),
          viewChecked: (await checked())['view-lean-infoview'],
        }),
        ({ hidden, viewChecked }) => !hidden && viewChecked,
      );
      await dispatch('lean-toggle-pin');
      await dispatch('view-lean-infoview');
      await eventually('Hide before Toggle All Messages', paneHidden, Boolean);
      await dispatch('lean-toggle-all-messages');
      await eventually(
        'Lean → Toggle All Messages reveals InfoView and checks View → Lean InfoView',
        async () => ({
          hidden: await paneHidden(),
          viewChecked: (await checked())['view-lean-infoview'],
        }),
        ({ hidden, viewChecked }) => !hidden && viewChecked,
      );

      // Gear save preserves all four 2E.2 fields
      await js(
        'document.querySelector("#infoview .codicon-settings-gear").click();',
      );
      await eventually(
        'Gear menu opens',
        () => js('return !!document.querySelector(".saveConfigButton");'),
        Boolean,
      );
      await js(`Array.from(document.querySelectorAll('.tooltip-menu-text'))
        .find(node => node.textContent === 'Hide goal names').closest('a').click();`);
      await pointerAt('.saveConfigButton', true);
      await eventually(
        'Gear saves showGoalNames: false',
        defaults,
        (config) => config.showGoalNames === false,
      );
      const afterGear = JSON.parse(await readFile(prefsFile, 'utf8')).infoview;
      assert.equal(afterGear.autoOpen, false);
      assert.equal(afterGear.fontFamily, 'sans');
      assert.equal(afterGear.fontSize, 16);
      assert.equal(afterGear.lineSpacing, 'relaxed');
      assert.equal(afterGear.showGoalNames, false);

      // Changing autoOpen false -> true and restoring defaults via Apply while hidden keeps pane hidden
      await dispatch('view-lean-infoview');
      await eventually(
        'Hide InfoView before valid Apply back to defaults',
        paneHidden,
        Boolean,
      );
      await openSettings();
      await js(`document.querySelector('#infoview-auto-open').checked = true;
        document.querySelector('#infoview-font-family').value = 'monospace';
        document.querySelector('#infoview-font-size').value = '13';
        document.querySelector('#infoview-line-spacing').value = 'default';`);
      await apply();
      assert.equal(
        await paneHidden(),
        true,
        'Apply with autoOpen: true keeps #proof-pane hidden in the current session',
      );
      await dispatch('view-lean-infoview');
      await eventually(
        'Reveal InfoView after restoring defaults',
        paneHidden,
        (h) => !h,
      );
      const restored = await codeMetrics('#infoview .font-code');
      assert.equal(restored.fontSize, '13px');
      assert.equal(restored.lineHeight, '20px');
      assert.match(restored.fontFamily, /SF Mono|Menlo|monospace/i);
      console.log(
        `Native InfoView auto-open and typography preferences passed (${infoviewTypographyMode}).`,
      );
    } else {
      await js('window.ironLeanTest.position(2, 14);');
      await start();
      await eventually('Live Lean 4.36 goals are available', state, hasGoals);

      // Sparse persistence: unrelated Unicode-only save writes zero default 2E.2 keys into infoview
      await openSettings();
      await js(`document.querySelector('#unicode-leader').value = ';';
        document.querySelector('#unicode-eager').checked = false;`);
      await apply();
      assert.deepEqual(
        JSON.parse(await readFile(prefsFile, 'utf8')).infoview,
        {},
        'Unrelated Unicode save writes no default 2E.2 keys into infoview',
      );

      const sessionBefore = await js(
        'return window.ironLeanTest.serverSession();',
      );
      const baselineCode = await codeMetrics('#infoview .font-code');
      assert.equal(baselineCode.fontSize, '13px');
      assert.equal(baselineCode.lineHeight, '20px');
      const baselineMonacoSize = await js(
        'return getComputedStyle(document.querySelector("#editor .view-lines")).fontSize;',
      );
      const baselineTranslationsFont = await js(
        'return getComputedStyle(document.querySelector("#unicode-translations")).fontFamily;',
      );

      // Unfinished Unicode abbreviation before Settings
      await type(' -- ;alpha');
      const canConvert = async () =>
        (await menu())['lean-convert-abbreviation'];
      await eventually(
        'Unfinished abbreviation is convertible before Settings',
        canConvert,
        Boolean,
      );

      await openSettings();
      // Verify all four new labeled controls and pinned heading/actions at 840x600
      await js('void window.ironLeanTest.resize(840, 600);');
      await eventually(
        'Window is compact for Settings review',
        () => js('return innerWidth <= 840 && innerHeight <= 601;'),
        Boolean,
      );
      assert.equal(
        await js(`document.querySelector('#infoview-line-spacing').scrollIntoView({ block: 'nearest' });
          const modal = document.querySelector('#unicode-settings');
          const bounds = modal.getBoundingClientRect();
          const title = document.querySelector('#unicode-settings-heading').getBoundingClientRect();
          const applyBtn = modal.querySelector('[value=apply]').getBoundingClientRect();
          const labels = ['#infoview-auto-open', '#infoview-font-family', '#infoview-font-size', '#infoview-line-spacing']
            .map(sel => document.querySelector(sel)?.closest('label')?.textContent?.trim());
          return bounds.top <= title.top && applyBtn.bottom <= bounds.bottom && labels.every(Boolean);`),
        true,
      );
      if (screenshotDirectory) {
        for (const [dark, name] of [
          [false, 'infoview-typography-settings-light'],
          [true, 'infoview-typography-settings-dark'],
        ]) {
          await js('void window.ironLeanTest.appearance(arguments[0]);', dark);
          await delay(80);
          await js(
            'window.ironLeanTest.renderEditor(); document.querySelector("#infoview-line-spacing").scrollIntoView({ block: "nearest" });',
          );
          await capture(name);
        }
        await js('void window.ironLeanTest.appearance(false);');
      }

      // Invalid fontSize values keep Settings open without writing
      const recordBeforeInvalid = await readFile(prefsFile, 'utf8');
      for (const bad of ['9', '25', '13.5', '']) {
        await js(
          `document.querySelector('#infoview-font-size').value = arguments[0];
          document.querySelector('#unicode-settings button[value=apply]').click();`,
          bad,
        );
        assert.equal(
          await settingsOpen(),
          true,
          `Invalid fontSize "${bad}" keeps Settings open`,
        );
        assert.equal(await readFile(prefsFile, 'utf8'), recordBeforeInvalid);
      }

      // Cancel discards invalid draft (exercising formnovalidate) and edited draft
      await js(
        'document.querySelector("#unicode-settings button[value=cancel]").click();',
      );
      await eventually(
        'Cancel closes Settings with invalid draft',
        settingsOpen,
        (open) => !open,
      );
      await openSettings();
      assert.equal(
        await js('return document.querySelector("#infoview-font-size").value;'),
        '13',
        'Cancel discarded invalid draft fontSize',
      );
      await js(`document.querySelector('#infoview-font-size').value = '19';
        document.querySelector('#unicode-settings button[value=cancel]').click();`);
      await eventually(
        'Cancel closes Settings with edited draft',
        settingsOpen,
        (open) => !open,
      );
      await openSettings();
      assert.equal(
        await js('return document.querySelector("#infoview-font-size").value;'),
        '13',
        'Cancel discarded edited draft fontSize',
      );

      // Guarded disk-conflict write failure keeps Settings open and leaves live typography & disk untouched
      await js(`document.querySelector('#infoview-auto-open').checked = false;
        document.querySelector('#infoview-font-family').value = 'sans';
        document.querySelector('#infoview-font-size').value = '16';
        document.querySelector('#infoview-line-spacing').value = 'relaxed';`);
      const oldRecord = await readFile(prefsFile, 'utf8');
      await writeFile(prefsFile, `${oldRecord}\n`);
      await js(
        'document.querySelector("#unicode-settings button[value=apply]").click();',
      );
      await eventually(
        'Disk conflict rejects Apply visibly',
        () =>
          js(
            'return document.querySelector("#unicode-settings-error").textContent;',
          ),
        (message) => /preferences changed on disk/i.test(message),
      );
      assert.equal(await settingsOpen(), true);
      assert.equal(
        (await codeMetrics('#infoview .font-code')).fontSize,
        '13px',
      );
      assert.equal(await readFile(prefsFile, 'utf8'), `${oldRecord}\n`);
      await writeFile(prefsFile, oldRecord);

      // Valid Apply: host-only changes emit zero redundant changedInfoviewConfig calls
      const configChangesBefore = await js(
        'return window.ironLeanTest.infoviewConfigChanges();',
      );
      await apply();
      assert.equal(
        await js('return window.ironLeanTest.infoviewConfigChanges();'),
        configChangesBefore,
        'Host-only Apply emits no redundant changedInfoviewConfig',
      );
      assert.equal(
        hasNoHostKeys(await defaults()),
        true,
        'infoviewConfig contains none of the four host-only keys',
      );
      assert.equal(
        await paneHidden(),
        false,
        '#proof-pane stays visible in the current session after setting autoOpen: false',
      );
      assert.equal(
        await js('return window.ironLeanTest.serverSession();'),
        sessionBefore,
        'Lean session stays unchanged',
      );
      assert.equal(
        await js(
          'return getComputedStyle(document.querySelector("#editor .view-lines")).fontSize;',
        ),
        baselineMonacoSize,
        'Monaco editor fontSize stays unchanged',
      );
      assert.equal(
        await js(
          'return getComputedStyle(document.querySelector("#unicode-translations")).fontFamily;',
        ),
        baselineTranslationsFont,
        '#unicode-translations fontFamily stays unchanged',
      );
      await eventually(
        'Unfinished abbreviation stays convertible after Apply',
        canConvert,
        Boolean,
      );
      await dispatch('lean-convert-abbreviation');
      await eventually(
        'Unfinished abbreviation converts to alpha',
        () => js('return window.ironLeanTest.text();'),
        (value) => value.includes(' -- α'),
      );
      await js(
        'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(2, 14);',
        source,
      );
      await eventually('Original goal returns', state, hasGoals);

      const appliedCode = await codeMetrics('#infoview .font-code');
      assert.equal(appliedCode.fontSize, '16px');
      assert.equal(appliedCode.lineHeight, '29px');
      assert.notEqual(appliedCode.fontFamily, baselineCode.fontFamily);
      assert.match(
        appliedCode.fontFamily,
        /system-ui|sans-serif|-apple-system/i,
      );

      // Open a pinned .tooltip and verify newly opened tooltip inherits typography
      await js(`const term = [...document.querySelectorAll('#infoview [data-is-goal] [data-has-tooltip-on-hover]')]
        .find(node => node.textContent.includes('∧')) ?? document.querySelector('#infoview [data-is-goal] [data-has-tooltip-on-hover]');
        term.click();`);
      await eventually(
        'Tooltip opens with .font-code',
        () => codeMetrics('.tooltip .font-code'),
        (metrics) =>
          metrics?.fontSize === '16px' && metrics?.lineHeight === '29px',
      );
      const tooltipMetrics = await codeMetrics('.tooltip .font-code');
      assert.equal(tooltipMetrics.fontFamily, appliedCode.fontFamily);

      if (screenshotDirectory) {
        for (const [dark, name] of [
          [false, 'infoview-typography-light'],
          [true, 'infoview-typography-dark'],
        ]) {
          await js('void window.ironLeanTest.appearance(arguments[0]);', dark);
          await delay(80);
          await js('window.ironLeanTest.renderEditor();');
          await capture(name);
        }
      }

      // Update the SAME open .tooltip live via keyboard-equivalent Apply (no outside pointerdown) and spot-check 24px
      await js(
        'window.ironLeanTest.openTooltip = document.querySelector(".tooltip");',
      );
      await openSettings();
      await js(`document.querySelector('#infoview-font-family').value = 'serif';
        document.querySelector('#infoview-font-size').value = '24';
        document.querySelector('#infoview-line-spacing').value = 'compact';
        const form = document.querySelector('#unicode-settings form');
        form.requestSubmit(form.querySelector('button[value=apply]'));`);
      await eventually(
        'Keyboard Apply closes Settings',
        settingsOpen,
        (open) => !open,
      );
      await eventually(
        'Open tooltip updates live to 24px / 32px / serif without remounting',
        async () => ({
          sameTooltip: await js(
            'return document.querySelector(".tooltip") === window.ironLeanTest.openTooltip;',
          ),
          tip: await codeMetrics('.tooltip .font-code'),
          pane: await codeMetrics('#infoview .font-code'),
          statusVisible:
            await js(`const rect = document.querySelector('#status-bar').getBoundingClientRect();
            return rect.bottom <= window.innerHeight + 1 && rect.height > 0;`),
        }),
        ({ sameTooltip, tip, pane, statusVisible }) =>
          sameTooltip &&
          tip?.fontSize === '24px' &&
          tip?.lineHeight === '32px' &&
          /serif|Georgia/i.test(tip?.fontFamily ?? '') &&
          pane?.fontSize === '24px' &&
          pane?.lineHeight === '32px' &&
          /serif|Georgia/i.test(pane?.fontFamily ?? '') &&
          statusVisible,
      );
      if (screenshotDirectory) {
        await js('window.ironLeanTest.renderEditor();');
        await capture('infoview-typography-24px-dark');
      }

      // Restore 16px / relaxed / sans / autoOpen: false for the reload test
      await openSettings();
      await js(`document.querySelector('#infoview-auto-open').checked = false;
        document.querySelector('#infoview-font-family').value = 'sans';
        document.querySelector('#infoview-font-size').value = '16';
        document.querySelector('#infoview-line-spacing').value = 'relaxed';`);
      await apply();
      console.log(
        `Native InfoView auto-open and typography preferences passed (${infoviewTypographyMode}).`,
      );
    }
  } else if (infoviewTraceContextOnly) {
    const proof = [
      'abbrev MyAlias := Nat',
      'def helperVal : MyAlias := 1',
      'example (a : MyAlias) : a + helperVal = helperVal + a := by',
      '  omega',
      'set_option trace.Meta.synthInstance true in',
      '#check (1 : Nat) + 2',
      'example : True := by sorry',
      '',
    ].join('\n');
    await js(
      'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(6, 10);',
      proof,
    );
    await start();
    await eventually(
      'The live trace diagnostic renders in cursor-local Messages',
      () =>
        js(`const messages = [...document.querySelectorAll('#infoview details')]
          .find(node => node.querySelector(':scope > summary')?.textContent.trim().startsWith('Messages '));
        return Boolean(messages?.querySelector('[data-id="show-trace-search"]'));`),
      Boolean,
    );
    const localMessages = () =>
      `[...document.querySelectorAll('#infoview details')].find(node => node.querySelector(':scope > summary')?.textContent.trim().startsWith('Messages '))`;
    const menuItems = () =>
      js(`const popup = document.querySelector('#infoview-context-menu');
      if (popup.hidden) return null;
      return [...popup.querySelectorAll('button[role="menuitem"]')].map(item => ({ entry: item.dataset.entry, label: item.textContent }));`);
    const rightClick = (targetExpr, useTextNode = false) =>
      js(
        `const raw = ${targetExpr};
      raw.scrollIntoView?.({ block: 'nearest' });
      const target = arguments[0] && raw.firstChild?.nodeType === Node.TEXT_NODE ? raw.firstChild : raw;
      const rect = raw.getBoundingClientRect();
      const init = {
        bubbles: true, cancelable: true, composed: true, button: 2,
        clientX: Math.floor(rect.left + rect.width / 2), clientY: Math.floor(rect.top + rect.height / 2),
      };
      target.dispatchEvent(new PointerEvent('pointerdown', init));
      target.dispatchEvent(new MouseEvent('contextmenu', init));`,
        useTextNode,
      );
    const sendKey = (value) =>
      webdriver(`/session/${session}/actions`, {
        actions: [
          {
            type: 'key',
            id: 'keyboard',
            actions: [
              { type: 'keyDown', value },
              { type: 'keyUp', value },
            ],
          },
        ],
      });

    // 1. Lazy trace expansion
    const collapsedBefore = await js(
      `const root = ${localMessages()};
      const line = [...root.querySelectorAll('.trace-line')].find(node => node.textContent.includes('▶'));
      line?.click();
      return Boolean(line);`,
    );
    assert.equal(collapsedBefore, true);
    await eventually(
      'Clicking a collapsed trace node lazily loads its children',
      () =>
        js(`const root = ${localMessages()};
        return [...root.querySelectorAll('.trace-line')].some(node => node.textContent.includes('▼') && node.textContent.includes('HAdd'));`),
      Boolean,
    );

    // 2. Show Search, Shadow DOM input exclusion, search highlight + warning/info contrast in both appearances
    await js(
      `${localMessages()}.querySelector('[data-id="show-trace-search"]').click();`,
    );
    await eventually(
      'Trace search input opens',
      () =>
        js(
          `return Boolean(${localMessages()}.querySelector('.trace-search'));`,
        ),
      Boolean,
    );
    await js(`const input = ${localMessages()}.querySelector('.trace-search').shadowRoot.querySelector('input');
      input.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true, button: 2, clientX: 500, clientY: 200 }));`);
    assert.equal(await menuItems(), null);

    const runSearch = async (query) => {
      await js(
        `const field = ${localMessages()}.querySelector('.trace-search');
        const input = field.shadowRoot.querySelector('input');
        input.value = arguments[0];
        input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));`,
        query,
      );
      await eventually(
        'Trace search field receives the typed query',
        () =>
          js(
            `return ${localMessages()}.querySelector('.trace-search')?.value;`,
          ),
        (value) => value === query,
      );
      await js(
        `${localMessages()}.querySelector('.trace-search .codicon-search').click();`,
      );
    };
    await runSearch('instAddNat');
    const matchInfo = () =>
      js(`const root = ${localMessages()};
      const spans = [...root.querySelectorAll('.highlighted-text')].filter(node => node.textContent.includes('instAddNat'));
      const info = root.querySelector('.information');
      const warn = document.querySelector('#infoview .warning');
      return spans.length ? {
        count: spans.length,
        bg: getComputedStyle(spans[0]).backgroundColor,
        info: info ? getComputedStyle(info).color : null,
        warn: warn ? getComputedStyle(warn).color : null,
      } : null;`);
    await js(`const allMessages = [...document.querySelectorAll('#infoview details')]
      .find(node => node.querySelector(':scope > summary')?.textContent.trim().startsWith('All Messages'));
      if (allMessages && !allMessages.open) allMessages.querySelector(':scope > summary')?.click();`);
    await eventually(
      'Trace search expands and highlights embedded expression matches alongside diagnostic severities',
      matchInfo,
      (value) =>
        value?.count >= 1 && Boolean(value.info) && Boolean(value.warn),
    );
    await js('void window.ironLeanTest.resize(840, 600);');
    await eventually(
      'Window is compact for trace search review',
      () => js('return innerWidth <= 840 && innerHeight <= 601;'),
      Boolean,
    );
    for (const [dark, expectedBg, expectedInfo, expectedWarn] of [
      [false, 'rgb(246, 216, 142)', 'rgb(0, 100, 0)', 'rgb(137, 85, 3)'],
      [true, 'rgb(97, 50, 20)', 'rgb(137, 209, 133)', 'rgb(204, 167, 0)'],
    ]) {
      await js('void window.ironLeanTest.appearance(arguments[0]);', dark);
      await eventually(
        'Trace match highlight, information, and warning use the active Modern colors',
        matchInfo,
        (value) =>
          value?.bg === expectedBg &&
          value?.info === expectedInfo &&
          value?.warn === expectedWarn,
      );
      if (screenshotDirectory) {
        await js(`window.ironLeanTest.renderEditor();
          ${localMessages()}.querySelector('.trace-search')?.scrollIntoView({ block: 'start' });`);
        await capture(dark ? 'infoview-trace-dark' : 'infoview-trace-light');
      }
    }

    // 3. Context-menu hideTraceSearch hides field only; showTraceSearch reopens; toolbar buttons reset; Copy Message
    await js(`const test = window.ironLeanTest;
      test.copied = [];
      test.clipboardWrite = (text) => {
        if (test.failClipboard) return Promise.reject(new Error('Clipboard access denied'));
        test.copied.push(text);
        return Promise.resolve();
      };`);
    await rightClick(`${localMessages()}.querySelector('.trace-line')`);
    await eventually(
      'Trace context menu exposes Hide Search and Copy Message',
      menuItems,
      (items) =>
        items?.some(({ entry }) => entry === 'hideTraceSearch') &&
        items.some(({ entry }) => entry === 'copyMessage'),
    );
    await js(
      'document.querySelector(\'#infoview-context-menu [data-entry="copyMessage"]\').click();',
    );
    await eventually(
      'Copy Message writes the trace diagnostic text',
      () => js('return window.ironLeanTest.copied.at(-1) ?? "";'),
      (value) => value.includes('HAdd') && value.includes('instAddNat'),
    );
    await rightClick(`${localMessages()}.querySelector('.trace-line')`);
    await eventually('Context menu reopens on trace', menuItems, Boolean);
    await js(
      'document.querySelector(\'#infoview-context-menu [data-entry="hideTraceSearch"]\').click();',
    );
    await eventually(
      'Context-menu Hide Search hides only the search box and preserves highlights',
      () =>
        js(`const root = ${localMessages()};
        return !root.querySelector('.trace-search') && root.querySelectorAll('.highlighted-text').length > 0;`),
      Boolean,
    );
    await delay(100);
    await rightClick(`${localMessages()}.querySelector('.trace-line')`);
    await eventually(
      'Trace context menu exposes Show Search',
      menuItems,
      (items) => items?.some(({ entry }) => entry === 'showTraceSearch'),
    );
    await js(
      'document.querySelector(\'#infoview-context-menu [data-entry="showTraceSearch"]\').click();',
    );
    await eventually(
      'Show Search restores the trace search input',
      () =>
        js(
          `return Boolean(${localMessages()}.querySelector('.trace-search'));`,
        ),
      Boolean,
    );
    await js(
      `${localMessages()}.querySelector('.trace-search .codicon-collapse-all').click();`,
    );
    await eventually(
      'Collapse all clears highlights and query',
      () =>
        js(`const root = ${localMessages()};
        return root.querySelector('.trace-search')?.value === '' && root.querySelectorAll('.highlighted-text').length === 0;`),
      Boolean,
    );
    await runSearch('instAddNat');
    await eventually(
      'Highlights return before toolbar Hide search',
      matchInfo,
      Boolean,
    );
    await js(
      `${localMessages()}.querySelector('[data-id="hide-trace-search"]').click();`,
    );
    await eventually(
      'Toolbar Hide search closes the box and resets the trace',
      () =>
        js(`const root = ${localMessages()};
        return !root.querySelector('.trace-search') && root.querySelectorAll('.highlighted-text').length === 0;`),
      Boolean,
    );

    // 4. Stale highlightMatches reply across an edit is rejected and does not overwrite the new trace
    await js(
      `${localMessages()}.querySelector('[data-id="show-trace-search"]').click();`,
    );
    await eventually(
      'Trace search opens for stale-reply test',
      () =>
        js(
          `return Boolean(${localMessages()}.querySelector('.trace-search'));`,
        ),
      Boolean,
    );
    await js(`const test = window.ironLeanTest;
      test.highlightMatchesReply = (reply) => new Promise(resolve => {
        test.highlightMatchesReply = undefined;
        test.releaseTraceSearch = () => resolve(reply);
      });`);
    await runSearch('instAddNat');
    await eventually(
      'A real Lean highlightMatches reply is held',
      () => js('return !!window.ironLeanTest.releaseTraceSearch;'),
      Boolean,
    );
    await js(
      'window.ironLeanTest.replaceFirst("#check (1 : Nat) + 2", "#check (1 : Nat) + 3", true);',
    );
    await eventually(
      'The edited trace re-elaborates and renders (1 + 3) in cursor-local Messages',
      () =>
        js(`const root = ${localMessages()};
        return Boolean(root?.querySelector('[data-id="show-trace-search"]')) && (root?.textContent ?? '').includes('1 + 3');`),
      Boolean,
    );
    await js('window.ironLeanTest.releaseTraceSearch();');
    await delay(200);
    assert.deepEqual(
      await js(`const root = ${localMessages()};
        return {
          hasNewTrace: Boolean(root?.querySelector('[data-id="show-trace-search"]')) && (root?.textContent ?? '').includes('1 + 3'),
          highlights: root?.querySelectorAll('.highlighted-text').length ?? -1,
        };`),
      { hasNewTrace: true, highlights: 0 },
    );

    // Track unhandled rejections across all selection, context-menu, and clipboard steps.
    await js(`window.ironLeanTest.unhandledRejections = [];
      window.addEventListener('unhandledrejection', (event) => {
        window.ironLeanTest.unhandledRejections.push(String(event.reason));
      });`);

    // 5. Selection UI (Shift+Click select/unselect on hypothesis and subexpression + keyboard + unselect + unselectAll)
    await js('window.ironLeanTest.position(4, 3);');
    await eventually(
      'Tactic state shows goal with helperVal and a',
      state,
      ({ panel }) =>
        panel.includes('helperVal') && /a\s*:\s*MyAlias/.test(panel),
    );
    const hypSelector = '#infoview .goal-hyp > span';
    const helperSpan = `([...document.querySelectorAll('#infoview [data-is-goal] span[data-vscode-context]')].filter(node => node.textContent.trim() === 'helperVal').at(-1))`;
    const shiftClick = (targetExpr) =>
      js(
        `${targetExpr}.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }));`,
      );
    const selectedInfo = () =>
      js(`const nodes = [...document.querySelectorAll('#infoview .highlight-selected')];
      return nodes.map(node => ({ text: node.textContent.trim(), bg: getComputedStyle(node).backgroundColor }));`);
    await shiftClick(`document.querySelector(${JSON.stringify(hypSelector)})`);
    for (const [dark, expectedBg] of [
      [true, 'rgb(30, 77, 122)'],
      [false, 'rgb(201, 226, 250)'],
    ]) {
      await js('void window.ironLeanTest.appearance(arguments[0]);', dark);
      await eventually(
        'Shift+Click selection uses the active Modern highlight color',
        selectedInfo,
        (items) =>
          items.length === 1 &&
          items[0].text === 'a' &&
          items[0].bg === expectedBg,
      );
    }
    // Shift+Click unselects hypothesis, and Shift+Click selects & unselects subexpression helperVal.
    await shiftClick(`document.querySelector(${JSON.stringify(hypSelector)})`);
    await eventually(
      'Shift+Click unselects the selected hypothesis',
      selectedInfo,
      (items) => items.length === 0,
    );
    await shiftClick(helperSpan);
    await eventually(
      'Shift+Click selects the subexpression helperVal',
      selectedInfo,
      (items) => items.length === 1 && items[0].text === 'helperVal',
    );
    await shiftClick(helperSpan);
    await eventually(
      'Shift+Click unselects the subexpression helperVal',
      selectedInfo,
      (items) => items.length === 0,
    );
    // Select hypothesis `a` again for nested subexpression tests.
    await shiftClick(`document.querySelector(${JSON.stringify(hypSelector)})`);
    await eventually(
      'Hypothesis a is selected',
      selectedInfo,
      (items) => items.length === 1 && items[0].text === 'a',
    );

    // Nested subexpression: verify menu contents, keyboard navigation (ArrowDown/End/Home/Escape + focus restore)
    await js('window.ironLeanTest.focusEditor();');
    await eventually(
      'Editor holds focus before opening context menu',
      () =>
        js(
          'return document.querySelector("#editor").contains(document.activeElement);',
        ),
      Boolean,
    );
    await rightClick(helperSpan);
    await eventually(
      'Context menu on unselected subexpression offers Select, Go to Definition, Copy State, Copy',
      menuItems,
      (items) =>
        items?.some(({ entry }) => entry === 'copy') &&
        items.some(({ entry }) => entry === 'goToDefinition') &&
        items.some(({ entry }) => entry === 'select') &&
        !items.some(({ entry }) => entry === 'unselect') &&
        items.some(({ entry }) => entry === 'unselectAll') &&
        items.some(({ entry }) => entry === 'copyState'),
    );
    if (screenshotDirectory) {
      await js('window.ironLeanTest.renderEditor();');
      await capture('infoview-context-menu-light');
    }
    await js(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));`,
    );
    assert.equal(
      await js('return document.activeElement?.dataset.entry;'),
      'goToDefinition',
    );
    const openItems = await menuItems();
    await js(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));`,
    );
    assert.equal(
      await js('return document.activeElement?.dataset.entry;'),
      openItems.at(-1).entry,
    );
    await js(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));`,
    );
    assert.equal(
      await js('return document.activeElement?.dataset.entry;'),
      'copy',
    );
    await js(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));`,
    );
    assert.equal(await menuItems(), null);
    assert.equal(
      await js('return window.getSelection()?.toString() ?? "";'),
      '',
    );
    assert.equal(
      await js(
        'return document.querySelector("#editor").contains(document.activeElement);',
      ),
      true,
      'Escape restores focus to the editor',
    );

    // Select helperVal via keyboard ArrowDown + real Enter key
    await rightClick(helperSpan);
    await eventually('Context menu reopens on helperVal', menuItems, Boolean);
    await js(`const menu = document.querySelector('#infoview-context-menu');
      while (document.activeElement?.dataset.entry !== 'select') {
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      }`);
    assert.equal(
      await js('return document.activeElement?.dataset.entry;'),
      'select',
    );
    await sendKey('\uE007');
    await eventually(
      'Keyboard Enter on Select highlights helperVal alongside hypothesis a',
      selectedInfo,
      (items) =>
        items.some(({ text }) => text === 'helperVal') && items.length === 2,
    );

    // Right-click selected nested helperVal -> inner unselectableLocationId clears outer selectableLocationId
    if (screenshotDirectory) {
      await js('window.ironLeanTest.renderEditor();');
      await capture('infoview-selection-light');
    }
    if (screenshotDirectory) {
      await js('void window.ironLeanTest.appearance(true);');
      await eventually(
        'Dark appearance active with selection highlights',
        () =>
          js(
            'return document.documentElement.classList.contains("vscode-dark");',
          ),
        Boolean,
      );
      await delay(100);
      await js('window.ironLeanTest.renderEditor();');
      await capture('infoview-selection-dark');
    }
    await rightClick(helperSpan);
    await eventually(
      'Selected nested subexpression exposes Unselect and omits Select',
      menuItems,
      (items) =>
        items?.some(({ entry }) => entry === 'unselect') &&
        !items.some(({ entry }) => entry === 'select'),
    );
    if (screenshotDirectory) {
      await js('window.ironLeanTest.renderEditor();');
      await capture('infoview-context-menu-dark');
    }
    // Context-menu Unselect clears only helperVal while keeping hypothesis a selected
    await js(
      'document.querySelector(\'#infoview-context-menu [data-entry="unselect"]\').click();',
    );
    await eventually(
      'Context menu Unselect clears only helperVal and leaves hypothesis a selected',
      selectedInfo,
      (items) => items.length === 1 && items[0].text === 'a',
    );
    // Re-select helperVal and test Unselect All
    await rightClick(helperSpan);
    await eventually('Context menu reopens on helperVal', menuItems, Boolean);
    await js(
      'document.querySelector(\'#infoview-context-menu [data-entry="select"]\').click();',
    );
    await eventually(
      'Both a and helperVal are selected before Unselect All',
      selectedInfo,
      (items) => items.length === 2,
    );
    await rightClick(helperSpan);
    await eventually('Context menu opens for Unselect All', menuItems, Boolean);
    await js(
      'document.querySelector(\'#infoview-context-menu [data-entry="unselectAll"]\').click();',
    );
    await eventually(
      'Unselect All clears all selected locations',
      selectedInfo,
      (items) => items.length === 0,
    );

    // 6. Copy State, plain Copy (auto-selection & real user selection), outside selection ignored, clipboard failure
    await rightClick(helperSpan);
    await eventually('Context menu opens for Copy State', menuItems, Boolean);
    await js(
      'document.querySelector(\'#infoview-context-menu [data-entry="copyState"]\').click();',
    );
    await eventually(
      'Copy State writes the formatted tactic state',
      () => js('return window.ironLeanTest.copied.at(-1) ?? "";'),
      (value) => value.includes('a : MyAlias') && value.includes('helperVal'),
    );

    // Plain Copy on auto-selected term copies the term and clears auto-selection
    await rightClick(helperSpan);
    await eventually(
      'Plain Copy offered on auto-selected term',
      menuItems,
      (items) => items?.[0]?.entry === 'copy',
    );
    await js(
      'document.querySelector(\'#infoview-context-menu [data-entry="copy"]\').click();',
    );
    await eventually(
      'Plain Copy writes auto-selected term text',
      () => js('return window.ironLeanTest.copied.at(-1) ?? "";'),
      (value) => value.trim() === 'helperVal',
    );
    assert.equal(
      await js('return window.getSelection()?.toString() ?? "";'),
      '',
      'Plain Copy clears _InteractiveCodeTagAutoSelection',
    );

    // Selection outside InfoView must not be offered as plain Copy
    await js(`const range = document.createRange();
      range.selectNodeContents(document.querySelector('#status'));
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);`);
    await rightClick(`document.querySelector('#infoview .goal-goals')`);
    await eventually(
      'Selection outside InfoView is not offered as plain Copy',
      menuItems,
      (items) => Boolean(items) && !items.some(({ entry }) => entry === 'copy'),
    );
    await js(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));`,
    );
    assert.equal(await menuItems(), null);

    // Real user selection survives menu dismiss; plain Copy copies it and reports failures visibly
    await js(`const range = document.createRange();
      const target = document.querySelector('#infoview .goal-goals');
      range.selectNodeContents(target);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);`);
    await rightClick(`document.querySelector('#infoview .goal-goals')`);
    await eventually(
      'Plain Copy is offered for user-selected text',
      menuItems,
      (items) => items?.[0]?.entry === 'copy',
    );
    await js(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));`,
    );
    assert.equal(await menuItems(), null);
    assert.match(
      await js('return window.getSelection()?.toString() ?? "";'),
      /1 goal/,
    );
    await rightClick(`document.querySelector('#infoview .goal-goals')`);
    await eventually('Context menu reopens for plain Copy', menuItems, Boolean);
    await js(
      'document.querySelector(\'#infoview-context-menu [data-entry="copy"]\').click();',
    );
    await eventually(
      'Plain Copy copies the user-selected text',
      () => js('return window.ironLeanTest.copied.at(-1) ?? "";'),
      (value) => value.includes('1 goal'),
    );
    assert.match(
      await js('return window.getSelection()?.toString() ?? "";'),
      /1 goal/,
      'Plain Copy preserves real user selection',
    );

    // Injected clipboard rejection on BOTH plain Copy and Copy State reports visibly with no unhandled rejection
    await js('window.ironLeanTest.failClipboard = true;');
    await rightClick(`document.querySelector('#infoview .goal-goals')`);
    await eventually(
      'Context menu opens for plain Copy clipboard failure test',
      menuItems,
      (items) => items?.[0]?.entry === 'copy',
    );
    await js(
      'document.querySelector(\'#infoview-context-menu [data-entry="copy"]\').click();',
    );
    await eventually(
      'Plain Copy clipboard failure reports through the operation notification',
      operationError,
      (value) => value.includes('Clipboard access denied'),
    );
    await js('document.querySelector("#dismiss-operation-error").click();');
    await eventually(
      'Operation notification dismisses before Copy State failure check',
      () =>
        js('return document.querySelector("#operation-notification").hidden;'),
      Boolean,
    );
    await rightClick(helperSpan);
    await eventually(
      'Context menu opens for Copy State clipboard failure test',
      menuItems,
      Boolean,
    );
    await js(
      'document.querySelector(\'#infoview-context-menu [data-entry="copyState"]\').click();',
    );
    await eventually(
      'Copy State clipboard failure reports through the operation notification',
      operationError,
      (value) => value.includes('Clipboard access denied'),
    );
    await js(`window.ironLeanTest.failClipboard = false;
      document.querySelector('#dismiss-operation-error').click();`);

    // 7. Go to Definition inside a pinned .tooltip portal (Text-node pointerdown+contextmenu, WebDriver click)
    await js(`window.getSelection()?.removeAllRanges();
      const target = ${helperSpan};
      target.scrollIntoView({ block: 'center' });
      target.click();`);
    await eventually(
      'Pinned tooltip shows helperVal type and MyAlias interactive term',
      () =>
        js(`const content = document.querySelector('.tooltip .tooltip-code-content');
        if (!content) return null;
        return {
          text: content.textContent,
          terms: [...content.querySelectorAll('span[data-vscode-context]')].map(n => n.textContent.trim()),
        };`),
      (info) => Boolean(info?.terms.includes('MyAlias')),
    );
    await rightClick(
      `[...document.querySelectorAll('.tooltip .tooltip-code-content span[data-vscode-context]')].find(node => node.textContent.trim() === 'MyAlias')`,
      true,
    );
    await eventually(
      'Right-click on a Text node inside a .tooltip portal term opens context menu with Go to Definition',
      menuItems,
      (items) => items?.some(({ entry }) => entry === 'goToDefinition'),
    );
    await pointerAt(
      '#infoview-context-menu [data-entry="goToDefinition"]',
      true,
    );
    await eventually(
      'Go to Definition from a .tooltip portal jumps to line 1',
      () => js('return window.ironLeanTest.cursor().lineNumber;'),
      (line) => line === 1,
    );

    // 8. Dismissal on caret move, edit, transition block (with auto-selection cleanup), hide, and stop
    await js('window.ironLeanTest.position(4, 3);');
    await eventually('Return to tactic state', state, ({ panel }) =>
      panel.includes('helperVal'),
    );
    await shiftClick(`document.querySelector(${JSON.stringify(hypSelector)})`);
    await eventually(
      'Selection active before caret move',
      selectedInfo,
      (items) => items.length === 1,
    );
    await rightClick(helperSpan);
    await eventually(
      'Context menu opens before caret move',
      menuItems,
      Boolean,
    );
    await js('window.ironLeanTest.position(3, 10);');
    await eventually(
      'Moving the caret dismisses the context menu and clears selection',
      async () => ({
        menu: await menuItems(),
        selected: await selectedInfo(),
      }),
      ({ menu: currentMenu, selected: currentSelected }) =>
        currentMenu === null && currentSelected.length === 0,
    );

    await js('window.ironLeanTest.position(4, 3);');
    await eventually(
      'Back at tactic state for edit and lifecycle dismissal',
      state,
      ({ panel }) => panel.includes('helperVal'),
    );
    await rightClick(helperSpan);
    await eventually(
      'Context menu opens before document edit',
      menuItems,
      Boolean,
    );
    await js('window.ironLeanTest.replaceFirst("  omega", "  omega ", true);');
    await eventually(
      'Editing the document dismisses the context menu',
      menuItems,
      (items) => items === null,
    );
    await eventually(
      'Tactic state remains available after minor edit',
      state,
      ({ panel }) => panel.includes('helperVal'),
    );

    await dispatch('app-settings');
    await eventually(
      'Settings holds transition',
      () => js('return document.querySelector("#unicode-settings").open;'),
      Boolean,
    );
    await rightClick(helperSpan);
    assert.equal(await menuItems(), null);
    assert.equal(
      await js('return window.getSelection()?.toString() ?? "";'),
      '',
      'Blocked contextmenu during transition leaves no leaked auto-selection',
    );
    await js(
      'document.querySelector("#unicode-settings button[value=cancel]").click();',
    );
    await eventually(
      'Settings closes',
      () => js('return !document.querySelector("#unicode-settings").open;'),
      Boolean,
    );

    await rightClick(helperSpan);
    await eventually('Context menu opens before hide', menuItems, Boolean);
    await dispatch('view-lean-infoview');
    await eventually(
      'Hiding InfoView dismisses the context menu',
      menuItems,
      (items) => items === null,
    );
    await dispatch('view-lean-infoview');
    await eventually(
      'InfoView returns',
      () => js('return !document.querySelector("#proof-pane").hidden;'),
      Boolean,
    );

    await rightClick(helperSpan);
    await eventually('Context menu opens before stop', menuItems, Boolean);
    await dispatch('lean-stop');
    await eventually(
      'Stopping Lean dismisses the context menu',
      menuItems,
      (items) => items === null,
    );

    assert.deepEqual(
      await js('return window.ironLeanTest.unhandledRejections;'),
      [],
      'No unhandled rejections during selection, context menu, and clipboard actions',
    );

    console.log(
      'Native InfoView trace search, selection UI, and context menu passed.',
    );
  } else if (infoviewColorsOnly) {
    const proof =
      'example : Nat → Nat → True ∧ True := by\n  intro readable _\n  constructor\n  · trivial\n  · trivial\n';
    await js(
      'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(3, 14);',
      proof,
    );
    await start();
    const colors = () =>
      js(`const pane = document.querySelector('#infoview');
      const read = selector => {
        const node = pane.querySelector(selector);
        return node ? getComputedStyle(node).color : null;
      };
      return ['.goal-goals', '.goal-vdash', '.goal-case', '.goal-hyp span:not(.goal-inaccessible)', '.goal-inaccessible', '[data-is-goal] > .font-code', 'summary:has(> .goal-case)'].map(read);`);
    await eventually(
      'The live tactic state renders all five roles and a target',
      colors,
      (values) => values.every(Boolean),
    );
    await dispatch('lean-toggle-pin');
    await eventually(
      'The pinned proof renders its named cases before switching appearance',
      () =>
        js(`return [...document.querySelectorAll('#infoview details')].some((node) =>
        node.querySelector(':scope > summary')?.textContent.includes('(pinned)') && !!node.querySelector('.goal-case'));`),
      Boolean,
    );
    await js('void window.ironLeanTest.resize(840, 600);');
    await eventually(
      'The window is compact for visual review',
      () => js('return innerWidth <= 840 && innerHeight <= 601;'),
      Boolean,
    );
    await js(`const pane = document.querySelector('#infoview');
      pane.scrollTop = 32;
      window.ironLeanTest.coloredProof = pane.querySelector('.goal-case');`);
    const snapshot = () =>
      js(`const pane = document.querySelector('#infoview');
      return { sameProof: window.ironLeanTest.coloredProof === pane.querySelector('.goal-case'),
        scroll: pane.scrollTop, caret: window.ironLeanTest.cursor(), session: window.ironLeanTest.serverSession(),
        pin: [...pane.querySelectorAll('summary')].find((item) => item.textContent.includes('(pinned)'))?.firstChild?.textContent };`);
    const rgb = (color) => color.match(/\d+/g).map(Number);
    const luminance = (channels) =>
      channels
        .map((value) => {
          const s = value / 255;
          return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        })
        .reduce(
          (sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i],
          0,
        );
    const term = '#infoview [data-is-goal] [data-has-tooltip-on-hover]';
    for (const [dark, blue, amber, green, foreground, canvas, widget] of [
      [
        false,
        '0, 95, 184',
        '137, 85, 3',
        '31, 122, 31',
        '59, 59, 59',
        '255, 255, 255',
        '248, 248, 248',
      ],
      [
        true,
        '77, 170, 252',
        '204, 167, 0',
        '161, 223, 144',
        '204, 204, 204',
        '31, 31, 31',
        '32, 32, 32',
      ],
    ]) {
      await js('document.querySelector("#infoview").scrollTop = 32;');
      const before = await snapshot();
      assert.ok(before.scroll > 0);
      assert.equal(before.sameProof, true);
      assert.ok(before.pin && before.session);
      const roleColors = [
        blue,
        blue,
        green,
        amber,
        foreground,
        foreground,
        foreground,
      ].map((channels) => `rgb(${channels})`);
      await js('void window.ironLeanTest.appearance(arguments[0]);', dark);
      await eventually(
        'The existing proof renders the expected Modern colors',
        colors,
        (values) => JSON.stringify(values) === JSON.stringify(roleColors),
      );
      assert.deepEqual(await snapshot(), before);
      const [paint, opacity] =
        await js(`return [getComputedStyle(document.querySelector('#infoview')).backgroundColor,
        Number(getComputedStyle(document.querySelector('#infoview .goal-inaccessible')).opacity)];`);
      assert.equal(paint, `rgb(${canvas})`);
      const background = rgb(paint);
      const base = luminance(background);
      for (const [index, color] of roleColors.slice(0, 5).entries()) {
        const alpha = index === 4 ? opacity : 1;
        const ink = luminance(
          rgb(color).map(
            (value, i) => value * alpha + background[i] * (1 - alpha),
          ),
        );
        assert.ok(
          (Math.max(ink, base) + 0.05) / (Math.min(ink, base) + 0.05) >= 4.5,
        );
      }
      if (screenshotDirectory) await js('window.ironLeanTest.renderEditor();');
      await capture(dark ? 'infoview-colors-dark' : 'infoview-colors-light');
      await js(
        `const node = document.querySelector(arguments[0]);
        node.scrollIntoView({block: 'nearest'});
        node.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));`,
        term,
      );
      const hover = () =>
        js(`const content = document.querySelector('.tooltip-code-content');
        return content && [getComputedStyle(content).color, getComputedStyle(content.closest('.tooltip')).backgroundColor];`);
      await eventually(
        'Term hover uses the Modern widget palette',
        hover,
        (value) =>
          value?.[0] === `rgb(${foreground})` && value[1] === `rgb(${widget})`,
      );
      await js(
        `document.querySelector(arguments[0]).dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' }));`,
        term,
      );
      await eventually(
        'The tooltip closes before the next appearance',
        hover,
        (value) => value === null,
      );
    }
    console.log(
      'Native InfoView proof colors, contrast, pinned continuity and term hovers passed.',
    );
  } else if (infoviewPinEditsOnly) {
    const goalAt = (line) =>
      eventually(
        `The pin keeps its proof at line ${line}`,
        state,
        ({ panel }) =>
          panel.includes(`Proof.lean:${line}:13 (pinned)`) &&
          /⊢\s*P ∧ Q/.test(panel),
      );
    const latestChange = () =>
      js('return window.ironLeanTest.pinEditMessages.at(-1) ?? null;');
    const replace = (before, after) =>
      js(
        'window.ironLeanTest.replaceFirst(arguments[0], arguments[1], true);',
        before,
        after,
      );
    const undo = () => js('window.ironLeanTest.editorCommand("undo");');
    await js('window.ironLeanTest.position(2, 14);');
    await start();
    await eventually('The live tactic state is ready', state, hasGoals);
    await dispatch('lean-toggle-pin');
    await goalAt(2);
    await js(`const test = window.ironLeanTest;
      test.pinEditMessages = [];
      test.documentNotification = (method, params) => test.pinEditMessages.push({ method, params });`);
    await replace('example', '-- 😀\n-- spacer\nexample');
    await goalAt(4);
    if (screenshotDirectory) await js('window.ironLeanTest.renderEditor();');
    await capture('infoview-pin-moved');
    assert.deepEqual((await latestChange()).params.contentChanges, [
      {
        range: {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 7 },
        },
        text: '-- 😀\n-- spacer\nexample',
      },
    ]);
    await undo();
    await goalAt(2);
    await js('window.ironLeanTest.editorCommand("redo");');
    await goalAt(4);
    await undo();
    await goalAt(2);
    await js(
      'window.ironLeanTest.position(2, 14); window.ironLeanTest.type(" ");',
    );
    await goalAt(2);
    await undo();
    await goalAt(2);
    await replace('hq', 'hq ');
    await eventually(
      'A replacement ending at the pin removes it',
      state,
      ({ panel }) => !panel.includes('(pinned)'),
    );
    await undo();
    await js('window.ironLeanTest.position(2, 14);');
    await eventually('The proof is current again', state, hasGoals);
    await dispatch('lean-toggle-pin');
    await goalAt(2);
    await replace('intro', '/-😀-/ intro');
    await eventually(
      'A same-line supplementary insert retires the pin',
      state,
      ({ panel }) => !panel.includes('(pinned)'),
    );
    assert.deepEqual((await latestChange()).params.contentChanges, [
      { text: source.replace('intro', '/-😀-/ intro') },
    ]);
    await js('window.ironLeanTest.position(2, 21);');
    await eventually(
      'The supplementary edit has fresh goals at the exact UTF-16 position',
      state,
      ({ panel, status }) =>
        panel.includes('Proof.lean:2:20') &&
        status.includes('Proof state available'),
    );
    assert.equal(await clickFile('Bom.lean'), true);
    await eventually(
      'The wire open uses Monaco’s BOM-free text',
      latestChange,
      (entry) =>
        entry?.method === 'textDocument/didOpen' &&
        entry.params.textDocument.uri.endsWith('/Bom.lean') &&
        entry.params.textDocument.text.startsWith('example'),
    );
    await replace('example', 'theorem bomExample');
    await js('window.ironLeanTest.position(2, 3);');
    await eventually(
      'Lean checks the first incremental edit of the BOM-bearing file',
      state,
      ({ panel, status }) =>
        panel.includes('Bom.lean:2:') &&
        status.includes('Proof state available'),
    );
    assert.deepEqual(await js('return window.ironLeanTest.markers();'), []);
    assert.equal(
      await readFile(join(project, 'Bom.lean'), 'utf8'),
      '\uFEFFexample : True := by\n  trivial\n',
    );
    console.log(
      'Native incremental wire changes, exact pin ranges, surrogate fallback, and BOM baseline passed.',
    );
  } else if (infoviewPinsOnly) {
    const pinned = () =>
      js(`return [...document.querySelectorAll('#infoview details')]
      .filter(node => node.querySelector(':scope > summary')?.textContent.includes('(pinned)'))
      .map(node => ({ title: node.querySelector('summary').textContent, text: node.textContent }));`);
    const pins = (label, matches) => eventually(label, pinned, matches);
    const hasPin = (items, file, target) =>
      items.some(
        ({ title, text }) => title.startsWith(file) && text.includes(target),
      );
    const toggle = () => dispatch('lean-toggle-pin');
    const activeTab = () => js('return window.ironLeanTest.tab()?.relative;');
    await js('window.ironLeanTest.position(2, 14);');
    await start();
    await eventually('The live tactic state is ready', state, hasGoals);
    await toggle();
    await pins('The original goal is pinned', (items) =>
      hasPin(items, 'Proof.lean:2:', 'P ∧ Q'),
    );
    await js(
      `document.querySelector('#infoview [data-id="reveal-file-location"]').click();`,
    );
    await js('return window.ironLeanTest.menu();');
    assert.match(await status(), /Proof state available/);
    assert.equal((await menu())['lean-copy-proof-comment'], true);
    await js('window.ironLeanTest.position(4, 7);');
    await eventually(
      'The cursor and pin show separate positions',
      state,
      ({ panel }) =>
        panel.includes('Proof.lean:4:') && panel.includes('Proof.lean:2:'),
    );
    await pins('The original goal survives a caret move', (items) =>
      hasPin(items, 'Proof.lean:2:', 'P ∧ Q'),
    );
    assert.equal(await clickFile('Second.lean'), true);
    await eventually(
      'The second file is active',
      activeTab,
      (name) => name === 'Second.lean',
    );
    await js('window.ironLeanTest.position(2, 3);');
    await eventually(
      'The second file has a live goal',
      state,
      ({ panel }) => panel.includes('Second.lean:2:') && /⊢\s*True/.test(panel),
    );
    await toggle();
    await pins(
      'Both tabs have independently rendered pins',
      (items) =>
        hasPin(items, 'Proof.lean:2:', 'P ∧ Q') &&
        hasPin(items, 'Second.lean:2:', 'True'),
    );
    if (screenshotDirectory) await js('window.ironLeanTest.renderEditor();');
    await capture('infoview-pins');
    await js(
      `document.querySelector('#infoview [data-id="reveal-file-location"]').click();`,
    );
    await eventually(
      'Go to Pinned Location selects the first file',
      activeTab,
      (name) => name === 'Proof.lean',
    );
    assert.deepEqual(await js('return window.ironLeanTest.cursor();'), {
      lineNumber: 2,
      column: 14,
    });
    await js(
      `window.ironLeanTest.replaceFirst('P ∧ Q', 'Q ∧ P /-😀-/', true);`,
    );
    await pins(
      'An edit removes only the interior pin in that file',
      (items) => items.length === 1 && hasPin(items, 'Second.lean:2:', 'True'),
    );
    await js('window.ironLeanTest.editorCommand("undo");');
    await eventually('Undo restores the original live proof', state, hasGoals);
    assert.equal((await pinned()).length, 1);
    await js(
      `document.querySelector('#infoview [data-id="reveal-file-location"]').click();`,
    );
    await eventually(
      'The remaining pin points to the second tab',
      activeTab,
      (name) => name === 'Second.lean',
    );
    await js(
      `document.querySelector('#infoview [data-id="reveal-file-location"]').parentElement.querySelector('[data-id="toggle-pinned"]').click();`,
    );
    await pins(
      'The bundled unpin button removes the pin',
      (items) => items.length === 0,
    );
    await toggle();
    await pins('The second file is pinned again', (items) =>
      hasPin(items, 'Second.lean:2:', 'True'),
    );
    await dispatch('lean-restart-file');
    await pins('Restart File removes its pin', (items) => items.length === 0);
    await eventually(
      'The restarted file has a live goal',
      state,
      ({ panel, status }) =>
        panel.includes('Second.lean:2:') &&
        status.includes('Proof state available'),
    );
    await toggle();
    await pins('The reopened worker can host a new pin', (items) =>
      hasPin(items, 'Second.lean:2:', 'True'),
    );
    assert.equal(await clickFile('Proof.lean'), true);
    await eventually('The first proof has live goals again', state, hasGoals);
    await toggle();
    await pins(
      'Both tabs are pinned before close',
      (items) => items.length === 2,
    );
    await dispatch('file-close-editor');
    await eventually(
      'Closing Proof selects the remaining tab',
      activeTab,
      (name) => name === 'Second.lean',
    );
    await pins(
      'Close removes only the retired tab’s pin',
      (items) => items.length === 1 && hasPin(items, 'Second.lean:2:', 'True'),
    );
    await dispatch('lean-stop');
    await pins('Stopping Lean clears all pins', (items) => items.length === 0);
    console.log(
      'Native InfoView pins, background goals, navigation, edit and restart retirement passed.',
    );
  } else if (infoviewPauseEditsOnly) {
    const notes = () =>
      js(`const section = [...document.querySelectorAll('#infoview details')]
      .find(node => node.querySelector(':scope > summary')?.textContent.startsWith('All Messages'));
      return section?.textContent ?? '';`);
    const markers = () => js('return window.ironLeanTest.markers();');
    const paused = () =>
      js(`return {
      proof: document.querySelector('#infoview [data-id="toggle-paused"]')?.title === 'Unpause state',
      messages: Boolean(document.querySelector('#infoview [data-id="unpause-all-messages"]')),
    };`);
    await js('window.ironLeanTest.position(2, 14);');
    await start();
    await eventually('The live tactic state is ready', state, hasGoals);
    await dispatch('lean-toggle-all-messages');
    await eventually(
      'All Messages shows the original diagnostic',
      notes,
      (value) => value.includes('UnknownBefore'),
    );
    await js(
      'document.querySelector(\'#infoview [data-id="pause-all-messages"]\').click();',
    );
    await dispatch('lean-toggle-live-updates');
    await eventually(
      'Both upstream views are paused',
      paused,
      ({ proof, messages }) => proof && messages,
    );
    const change = (before, after) =>
      js(
        'window.ironLeanTest.replaceFirst(arguments[0], arguments[1], true);',
        before,
        after,
      );
    const undo = () => js('window.ironLeanTest.editorCommand("undo");');
    const markerIncludes = (name) =>
      eventually(`Live markers show ${name}`, markers, (items) =>
        items.some(({ message }) => message.includes(name)),
      );
    const goal = () =>
      js(`const mark = document.querySelector('#infoview .goal-vdash');
      return mark?.parentElement.textContent ?? '';`);
    const goalMatches = (target) =>
      eventually(`The InfoView displays ${target}`, goal, (value) =>
        value.includes(target),
      );
    const pauseProof = () => dispatch('lean-toggle-live-updates');
    const refresh = async () => {
      await js(
        `document.querySelector('#infoview [data-id="update"]').scrollIntoView({block: 'nearest'});`,
      );
      await pointerAt('#infoview [data-id="update"]', true);
    };
    await change('UnknownBefore', 'UnknownAfter');
    await eventually(
      'Live markers report the edited diagnostic',
      markers,
      (items) => items.some(({ message }) => message.includes('UnknownAfter')),
    );
    await eventually(
      'Both views stay paused across the edit',
      paused,
      ({ proof, messages }) => proof && messages,
    );
    assert.match(await notes(), /UnknownBefore/);
    await undo();
    await markerIncludes('UnknownBefore');
    assert.deepEqual(await paused(), { proof: true, messages: true });
    await js('window.ironLeanTest.editorCommand("redo");');
    await markerIncludes('UnknownAfter');
    assert.match(await notes(), /UnknownBefore/);
    assert.doesNotMatch(await notes(), /UnknownAfter/);
    await change('P ∧ Q', 'Q ∧ P');
    await markerIncludes('Type mismatch');
    await eventually(
      'The underlying live proof is current',
      menu,
      (items) => items['lean-copy-proof-comment'],
    );
    assert.match(await goal(), /P ∧ Q/);
    if (screenshotDirectory) await js('window.ironLeanTest.renderEditor();');
    await capture('infoview-pause-edited-proof');
    const text = () => js('return window.ironLeanTest.text();');
    const beforeCopy = await text();
    await dispatch('lean-copy-proof-comment');
    assert.equal(await text(), beforeCopy);
    await refresh();
    await goalMatches('Q ∧ P');
    await undo();
    await eventually(
      'The edited diagnostic stays live while the proof remains frozen',
      markers,
      (items) =>
        items.length === 1 && items[0].message.includes('UnknownAfter'),
    );
    assert.match(await goal(), /Q ∧ P/);
    await pauseProof();
    await goalMatches('P ∧ Q');
    assert.equal((await paused()).messages, true);
    await pauseProof();
    await eventually(
      'The proof is paused before switching tabs',
      paused,
      ({ proof }) => proof,
    );
    assert.equal(await clickFile('Clean.lean'), true);
    await eventually(
      'Lean-to-Lean tab switches preserve both existing pause states',
      paused,
      ({ proof, messages }) => proof && messages,
    );
    await js('window.ironLeanTest.position(2, 3);');
    await pauseProof();
    await goalMatches('⊢ Nat');
    assert.deepEqual(await markers(), []);
    const holdFrames = () =>
      js(`const test = window.ironLeanTest;
      test.releaseEditFrames = [];
      test.infoviewEditFrames = () => new Promise(resolve => test.releaseEditFrames.push(resolve));`);
    const releaseFrames = () =>
      js(`const test = window.ironLeanTest;
      test.infoviewEditFrames = undefined;
      test.releaseEditFrames.forEach(release => release());`);
    const documentReady = () =>
      eventually(
        'The editor is synchronized independently of the InfoView',
        menu,
        (items) => items['lean-toggle-live-updates'],
      );
    await holdFrames();
    await change('Nat', 'Int');
    await documentReady();
    await eventually(
      'The editor retains completed real progress while InfoView frames are held',
      () => js('return window.ironLeanTest.proofProgress();'),
      ({ last, wire, processing }) =>
        last?.textDocument.version === wire && processing.length === 0,
    );
    await releaseFrames();
    await goalMatches('⊢ Int');
    assert.deepEqual(await js('return window.ironLeanTest.cursor();'), {
      lineNumber: 2,
      column: 3,
    });
    assert.deepEqual(await markers(), []);
    await pauseProof();
    await eventually('The clean proof pauses', paused, ({ proof }) => proof);
    await undo();
    assert.match(await goal(), /⊢ Int/);
    await eventually(
      'The underlying clean proof checks at the unchanged caret',
      menu,
      (items) => items['lean-copy-proof-comment'],
    );
    await refresh();
    await goalMatches('⊢ Nat');
    assert.equal((await paused()).proof, true);
    await dispatch('lean-restart-file');
    await eventually(
      'Restart File retires both paused views',
      paused,
      ({ proof, messages }) => !proof && !messages,
    );
    await goalMatches('⊢ Nat');
    await js(`const test = window.ironLeanTest;
      test.releaseEditWrites = [];
      test.beforeDocumentSync = (version) => new Promise(resolve => test.releaseEditWrites.push({version: version.version, resolve}));`);
    await change('Nat', 'UInt32');
    await change('UInt32', 'Int');
    await eventually(
      'Both rapid edit acknowledgments are held',
      () => js('return window.ironLeanTest.releaseEditWrites.length;'),
      (count) => count === 2,
    );
    await js(
      `window.ironLeanTest.releaseEditWrites.sort((left, right) => left.version - right.version)[0].resolve();`,
    );
    assert.equal((await menu())['lean-toggle-live-updates'], false);
    assert.match(await goal(), /⊢ Nat/);
    await js(`window.ironLeanTest.beforeDocumentSync = undefined;
      window.ironLeanTest.releaseEditWrites[1].resolve();`);
    await goalMatches('⊢ Int');
    assert.deepEqual(await js('return window.ironLeanTest.cursor();'), {
      lineNumber: 2,
      column: 3,
    });
    await holdFrames();
    await undo();
    await undo();
    await documentReady();
    await pauseProof();
    await eventually(
      'The proof pauses again before closing',
      paused,
      ({ proof }) => proof,
    );
    await dispatch('file-close-editor');
    await eventually(
      'The previous Lean tab becomes active after closing',
      () => js('return window.ironLeanTest.tab()?.relative;'),
      (value) => value === 'Proof.lean',
    );
    await goalMatches('P ∧ Q');
    await releaseFrames();
    await eventually(
      'Closing the file restores both live controls on the replacement tab',
      () =>
        js(`return document.querySelector('#infoview [data-id="toggle-paused"]')?.title === 'Pause state' &&
        !!document.querySelector('#infoview [data-id="pause-all-messages"]');`),
      Boolean,
    );
    assert.equal(await readFile(join(project, 'Proof.lean'), 'utf8'), source);
    console.log(
      'Native InfoView pause through edits, same-caret refresh, undo and retirement passed.',
    );
  } else if (infoviewDisplayOnly) {
    const show = 'lean-show-goal';
    const all = 'lean-toggle-all-messages';
    const expected = 'lean-toggle-expected-type';
    const updates = 'lean-toggle-live-updates';
    const displayCommands = [show, all, expected, updates];
    const off = (items) => displayCommands.every((id) => !items[id]);
    const on = (items) => displayCommands.every((id) => items[id]);
    const hidden = () =>
      js('return document.querySelector("#proof-pane").hidden;');
    const moved = (line) =>
      js('window.ironLeanTest.position(arguments[0], 7);', line);
    const section = (name) =>
      js(
        `const summary = [...document.querySelectorAll('#infoview details > summary')]
      .find(node => node.textContent.trim().startsWith(arguments[0]));
      return summary ? summary.parentElement.open : null;`,
        name,
      );
    const paused = () =>
      js(
        `return document.querySelector('#infoview [data-id="toggle-paused"]')?.title === 'Unpause state';`,
      );
    const caption = () =>
      js(`return [...document.querySelectorAll('#infoview summary')]
      .find(node => /Proof[.]lean:[0-9]+:[0-9]+/.test(node.textContent))?.textContent ?? '';`);
    const waitCaption = (line) =>
      eventually(`The proof display shows line ${line}`, caption, (value) =>
        value.includes(`Proof.lean:${line}:`),
      );
    const hide = async () => {
      if (await hidden()) return;
      await dispatch('view-lean-infoview');
      await eventually('The InfoView is hidden', hidden, Boolean);
    };
    const stale = async (checkPresentation = false) => {
      await eventually('Display commands are disabled', menu, off);
      const presentation = () =>
        Promise.all([
          paused(),
          section('Expected type'),
          section('All Messages'),
        ]);
      const previous = checkPresentation ? await presentation() : undefined;
      await js(
        'return Promise.all(arguments[0].map(window.ironLeanTest.dispatchCommand));',
        displayCommands,
      );
      assert.equal(await hidden(), true);
      if (checkPresentation) assert.deepEqual(await presentation(), previous);
    };
    assert.ok(off(await menu()));
    await js('window.ironLeanTest.position(2, 14);');
    await start();
    await eventually('The live tactic state is ready', state, hasGoals);
    await eventually(
      'The native menu offers Show Goal and display actions',
      menu,
      on,
    );
    const session = await js('return window.ironLeanTest.serverSession();');
    await js(`window.ironLeanTest.focusEditor();
      window.ironLeanTest.displayRenderer = document.querySelector('#infoview').firstElementChild;`);
    await hide();
    if (process.argv.includes('--infoview-display-native-menu')) {
      execFileSync(
        '/usr/bin/swift',
        [
          fileURLToPath(new URL('./picker.swift', import.meta.url)),
          '--show-goal-menu',
          String(app.pid),
        ],
        { timeout: 15_000 },
      );
    } else {
      await dispatch(show);
    }
    await eventually(
      'Show Goal reveals the mounted pane',
      hidden,
      (value) => !value,
    );
    assert.equal(
      await js(
        'return document.querySelector("#editor").contains(document.activeElement);',
      ),
      true,
    );
    await hide();
    if (process.argv.includes('--infoview-display-shortcut')) {
      execFileSync(
        '/usr/bin/swift',
        [
          fileURLToPath(new URL('./ime.swift', import.meta.url)),
          String(app.pid),
          '--toggle-all-messages',
        ],
        { timeout: 15_000 },
      );
    } else {
      await dispatch(all);
    }
    await eventually(
      'Toggle All Messages reveals and expands its section',
      () => section('All Messages'),
      Boolean,
    );
    assert.equal(await hidden(), false);
    assert.equal(
      (await js('return window.ironLeanTest.menuChecked();'))[
        'view-lean-infoview'
      ],
      true,
    );

    assert.equal(await section('Expected type'), true);
    await hide();
    await dispatch(expected);
    await eventually(
      'Expected Type collapses even while the pane is hidden',
      () => section('Expected type'),
      (open) => open === false,
    );
    await dispatch(updates);
    await eventually('The cursor proof pauses while hidden', paused, Boolean);
    assert.equal(await hidden(), true);
    await dispatch(show);
    await eventually(
      'Show Goal reveals the same paused proof',
      hidden,
      (value) => !value,
    );
    assert.equal(await paused(), true);
    assert.equal(await section('Expected type'), false);
    if (screenshotDirectory) await js('window.ironLeanTest.renderEditor();');
    await capture('infoview-display-paused');
    assert.equal(
      await js(
        `return window.ironLeanTest.displayRenderer === document.querySelector('#infoview').firstElementChild;`,
      ),
      true,
    );
    await waitCaption(2);
    await moved(4);
    await eventually(
      'Lean has checked the new live caret while the display is paused',
      status,
      (value) => /Proof state available|No goals at the cursor/.test(value),
    );
    assert.match(await caption(), /Proof\.lean:2:/);
    await js(
      'document.querySelector(\'#infoview [data-id="update"]\').scrollIntoView({block: "nearest"});',
    );
    await pointerAt('#infoview [data-id="update"]', true);
    await waitCaption(4);
    await moved(5);
    assert.match(await caption(), /Proof\.lean:4:/);
    assert.equal(await paused(), true);
    await dispatch(updates);
    await waitCaption(5);
    assert.equal(await paused(), false);

    const expectedVisible = () =>
      js(`const summary = [...document.querySelectorAll('#infoview details > summary')]
      .find(node => node.textContent.trim().startsWith('Expected type'));
      return summary ? getComputedStyle(summary.parentElement.parentElement).display !== 'none' : null;`);
    await js('window.ironLeanTest.position(3, 3);');
    await waitCaption(3);
    await eventually(
      'The tactic state can have no visible expected type',
      expectedVisible,
      (value) => value === false,
    );
    await dispatch(expected);
    await eventually(
      'The mounted invisible section toggles locally',
      () => section('Expected type'),
      Boolean,
    );
    await js('window.ironLeanTest.position(2, 14);');
    await waitCaption(2);
    await eventually(
      'A visible term goal uses the locally expanded state',
      expectedVisible,
      Boolean,
    );
    assert.equal(await section('Expected type'), true);

    await js(
      'document.querySelector(\'#infoview [data-id="pause-all-messages"]\').scrollIntoView({block: "nearest"});',
    );
    await pointerAt('#infoview [data-id="pause-all-messages"]', true);
    const messagesPaused = () =>
      js(
        `return !!document.querySelector('#infoview [data-id="unpause-all-messages"]');`,
      );
    await eventually(
      'All Messages pauses independently',
      messagesPaused,
      Boolean,
    );
    await moved(4);
    await waitCaption(4);
    assert.equal(await paused(), false);
    assert.equal(await messagesPaused(), true);

    await hide();
    await dispatch('app-settings');
    const settingsOpen = () =>
      js('return document.querySelector("#unicode-settings").open;');
    await eventually('Settings holds the transition', settingsOpen, Boolean);
    await stale(true);
    await js(`document.querySelector('#infoview-expected-type').value = 'Hidden';
      document.querySelector('#unicode-settings button[value=apply]').click();`);
    await eventually(
      'Hidden disables only the Expected Type action',
      menu,
      (items) =>
        items[show] && items[all] && items[updates] && !items[expected],
    );
    await js(
      'return window.ironLeanTest.dispatchCommand(arguments[0]);',
      expected,
    );
    assert.equal(await hidden(), true);
    assert.equal(await section('Expected type'), null);

    await js(
      `const test = window.ironLeanTest;
      test.beforeDocumentSync = () => new Promise(resolve => { test.releaseDisplaySync = resolve; });
      test.position(arguments[0], 1); test.type('--display'); test.position(2, 14);`,
      source.split('\n').length,
    );
    await eventually(
      'A document write is in flight',
      () => js('return !!window.ironLeanTest.releaseDisplaySync;'),
      Boolean,
    );
    await stale();
    await js(
      'window.ironLeanTest.beforeDocumentSync = undefined; window.ironLeanTest.releaseDisplaySync();',
    );
    await eventually(
      'Show Goal is eligible after synchronization',
      menu,
      (items) => items[show],
    );

    assert.equal(await clickFile('Guide.md'), true);
    await eventually(
      'Markdown owns the editor',
      status,
      (value) => value === 'Editing Markdown',
    );
    await stale();
    assert.equal(await clickFile('Proof.lean'), true);
    await eventually(
      'The live caret is shown again after Markdown',
      state,
      hasGoals,
    );
    await dispatch(all);
    await eventually(
      'The first rendered invocation after Markdown opens All Messages',
      () => section('All Messages'),
      Boolean,
    );
    await hide();
    const standardLibrary = pathToFileURL(
      join(
        localElan,
        'toolchains',
        'leanprover--lean4---v4.36.0',
        'src',
        'lean',
        'Init',
        'Data',
        'Nat',
        'Basic.lean',
      ),
    ).href;
    await js(
      'return window.ironLeanTest.tryDefinition(arguments[0]);',
      standardLibrary,
    );
    await eventually(
      'A real Lean definition opens read-only',
      () => js('return window.ironLeanTest.tab()?.readOnly;'),
      Boolean,
    );
    await stale();
    assert.equal(
      await js('return window.ironLeanTest.serverSession();'),
      session,
    );
    await dispatch('lean-stop');
    await stale();
    assert.equal(await readFile(join(project, 'Proof.lean'), 'utf8'), source);
    console.log(
      'Native InfoView display commands, pane continuity, pause and refresh passed.',
    );
  } else if (restartLeanFileOnly) {
    const text = () => js('return window.ironLeanTest.text();');
    const version = () =>
      js('return window.ironLeanTest.proofProgress().wire;');
    const session = () => js('return window.ironLeanTest.serverSession();');
    const markers = () => js('return window.ironLeanTest.markers();');
    const proofLine =
      source.split('\n').findIndex((line) => line.includes('intro hp hq')) + 1;
    const traffic = () => js('return window.ironLeanTest.restartTraffic;');
    const forgetTraffic = () => js('window.ironLeanTest.restartTraffic = [];');
    const refused = async (target) => {
      await forgetTraffic();
      await js(
        `return Promise.all([
        window.ironLeanTest.dispatchCommand('lean-restart-file'),
        window.ironLeanTest.restartPanelFile(arguments[0]),
      ]);`,
        target,
      );
      assert.deepEqual(await traffic(), []);
    };
    await js('window.ironLeanTest.position(arguments[0], 14);', proofLine);
    await start();
    await eventually('The live tactic state is ready', state, hasGoals);
    await eventually(
      'Lean evaluates the original dependency',
      markers,
      (items) => items.some(({ message }) => message.trim() === '1'),
    );
    const running = await session();
    await js(`const test = window.ironLeanTest;
      test.restartTraffic = [];
      test.documentNotification = (method, params) => test.restartTraffic.push({ method, params });
      test.rejectInteractiveGoals = true;
      test.beforeDocumentOpen = () => new Promise(resolve => { test.releaseOpen = resolve; });`);
    assert.equal(await clickFile('Sources é/Scratch.lean'), true);
    await eventually(
      'The other source opens',
      text,
      (value) => value === restartBackgroundSource,
    );
    const otherUri = await js('return window.ironLeanTest.tab().uri;');
    await eventually(
      'The initial document write is still being acknowledged',
      () => js('return !!window.ironLeanTest.releaseOpen;'),
      Boolean,
    );
    assert.equal((await menu())['lean-restart-file'], false);
    await refused(otherUri);
    await js(
      'window.ironLeanTest.beforeDocumentOpen = undefined; window.ironLeanTest.releaseOpen();',
    );
    await eventually(
      'The menu enables Restart File even if interactive goals fail',
      menu,
      (items) => items['lean-restart-file'],
    );
    await js('window.ironLeanTest.rejectInteractiveGoals = false;');
    await eventually(
      'The other source has its own diagnostic',
      markers,
      (items) =>
        items.some(({ message }) =>
          message.includes('missingRestartFixtureName'),
        ),
    );
    await js(`const test = window.ironLeanTest;
      test.position(3, 1);
      test.type('-- saved background');
      test.beforeSave = () => new Promise(resolve => { test.releaseSave = resolve; });`);
    await dispatch('file-save');
    await eventually(
      'The background save is held',
      () => js('return !!window.ironLeanTest.releaseSave;'),
      Boolean,
    );
    assert.equal(await clickFile('Proof.lean'), true);
    const uri = await js('return window.ironLeanTest.tab().uri;');
    await refused(uri);
    await js(
      'window.ironLeanTest.beforeSave = undefined; window.ironLeanTest.releaseSave();',
    );
    await eventually(
      'The background save completes',
      () => readFile(join(project, 'Sources é/Scratch.lean'), 'utf8'),
      (value) => value.includes('-- saved background'),
    );
    await js(
      `const test = window.ironLeanTest;
      test.beforeDocumentSync = () => new Promise(resolve => { test.releaseSync = resolve; });
      test.position(arguments[0], 1);
      test.type('--restart');
      test.position(arguments[1], 14);`,
      source.split('\n').length,
      proofLine,
    );
    const dirty = await text();
    assert.notEqual(dirty, source);
    await eventually(
      'The current edit write is held',
      () => js('return !!window.ironLeanTest.releaseSync;'),
      Boolean,
    );
    await refused(uri);
    await js(
      'window.ironLeanTest.beforeDocumentSync = undefined; window.ironLeanTest.releaseSync();',
    );
    await eventually('The dirty proof is synchronized', state, hasGoals);
    await forgetTraffic();
    await js(
      'return window.ironLeanTest.restartPanelFile(arguments[0]);',
      otherUri,
    );
    assert.deepEqual(await traffic(), []);
    const verify = async (before) => {
      const observed = await eventually(
        'The active file closes and opens exactly once',
        traffic,
        (items) => items.length === 2,
      );
      assert.deepEqual(
        observed.map(({ method }) => method),
        ['textDocument/didClose', 'textDocument/didOpen'],
      );
      assert.equal(observed[0].params.textDocument.uri, uri);
      const opened = observed[1].params;
      assert.equal(opened.textDocument.uri, uri);
      assert.notEqual(uri, otherUri);
      assert.equal(opened.textDocument.text, dirty);
      assert.equal(opened.dependencyBuildMode, 'once');
      assert.ok(opened.textDocument.version > before);
      await eventually('Fresh goals return at the same caret', state, hasGoals);
      assert.equal(await session(), running);
      assert.equal(
        await js(
          'return document.querySelector("#editor").contains(document.activeElement);',
        ),
        true,
      );
      assert.deepEqual(await js('return window.ironLeanTest.cursor();'), {
        lineNumber: proofLine,
        column: 14,
      });
      assert.equal(await text(), dirty);
      assert.deepEqual(await traffic(), observed);
      assert.equal(await readFile(join(project, 'Proof.lean'), 'utf8'), source);
    };
    const first = await version();
    await eventually(
      'The native menu offers Restart File',
      menu,
      (items) => items['lean-restart-file'],
    );
    await js(
      `const test = window.ironLeanTest;
      test.rpcConnectReply = (reply) => new Promise(resolve => {
        test.rpcConnectReply = undefined;
        test.releaseConnect = () => resolve(reply);
      });
      test.connectOutcome = test.connectPanel(arguments[0]).then(() => 'accepted', error => error.message);`,
      uri,
    );
    await eventually(
      'A same-URI RPC Connect reply is held',
      () => js('return !!window.ironLeanTest.releaseConnect;'),
      Boolean,
    );
    await writeFile(
      join(project, 'RestartDependency.lean'),
      'def restartValue : Nat := 7\n',
    );
    await js('window.ironLeanTest.focusEditor();');
    if (process.argv.includes('--restart-lean-file-shortcut')) {
      execFileSync(
        '/usr/bin/swift',
        [
          fileURLToPath(new URL('./ime.swift', import.meta.url)),
          String(app.pid),
          '--restart-file',
        ],
        { timeout: 15_000 },
      );
    } else {
      await dispatch('lean-restart-file');
    }
    await verify(first);
    await js('window.ironLeanTest.releaseConnect();');
    assert.match(
      await js('return window.ironLeanTest.connectOutcome;'),
      /no longer active/,
    );
    await eventually(
      'Restart File evaluates the rebuilt dependency',
      markers,
      (items) => items.some(({ message }) => message.trim() === '7'),
    );
    await js(
      `window.ironLeanTest.deliverDiagnostics({ uri: arguments[0], version: arguments[1],
      diagnostics: [{ range: {start: {line: 2, character: 0}, end: {line: 2, character: 7}}, message: 'retired restart marker', severity: 1 }] });`,
      uri,
      first,
    );
    assert.ok(
      (await markers()).every(
        ({ message }) => message !== 'retired restart marker',
      ),
    );
    const second = await version();
    await forgetTraffic();
    const hintVisible = (label) =>
      js(
        `window.ironLeanTest.renderEditor();
      return document.querySelector('#editor .view-lines')?.textContent.includes(arguments[0]);`,
        label,
      );
    await js(`const test = window.ironLeanTest;
      test.restartHintLabel = 'retiredRestartHint';
      test.annotationRequest = (method, params, _signal, send) => method === 'textDocument/inlayHint'
        ? [{ position: params.range.start, label: test.restartHintLabel }] : send();
      test.refreshInlay();`);
    await eventually(
      'The current file renders an inlay before restart',
      () => hintVisible('retiredRestartHint'),
      Boolean,
    );
    if (screenshotDirectory) {
      await js('void window.ironLeanTest.resize(840, 600);');
      await eventually(
        'The window is compact for Restart File review',
        () => js('return innerWidth <= 840 && innerHeight <= 601;'),
        Boolean,
      );
    }
    await js(
      'document.querySelector("#infoview .restart-file-button").scrollIntoView({block: "nearest"});',
    );
    assert.equal(
      await js(`const button = document.querySelector('#infoview .restart-file-button').getBoundingClientRect();
      const pane = document.querySelector('#infoview').getBoundingClientRect();
      return button.top >= pane.top && button.bottom <= pane.bottom;`),
      true,
    );
    if (screenshotDirectory) await js('window.ironLeanTest.renderEditor();');
    await capture('restart-file-button');
    await js(`const test = window.ironLeanTest;
      test.restartHintLabel = 'freshRestartHint';
      test.restartSemanticReplies = 0;
      test.semanticReply = (reply) => { test.restartSemanticReplies++; return reply; };
      test.releaseOpen = undefined;
      test.beforeDocumentOpen = () => new Promise(resolve => { test.releaseOpen = resolve; });
      const pane = document.querySelector('#infoview');
      pane.tabIndex = -1;
      pane.focus();`);
    await pointerAt('#infoview .restart-file-button', true);
    await eventually(
      'The restarted didOpen is held after dispatch',
      () => js('return !!window.ironLeanTest.releaseOpen;'),
      Boolean,
    );
    await eventually(
      'Old inlays clear while the restart is held',
      () => hintVisible('retiredRestartHint'),
      (visible) => !visible,
    );
    const freshVersion = await version();
    await eventually(
      'Fresh worker progress is accepted while requests are gated',
      () => js('return window.ironLeanTest.proofProgress();'),
      ({ last, processing }) =>
        last?.textDocument.version === freshVersion && processing.length === 0,
    );
    assert.equal(
      await js('return window.ironLeanTest.restartSemanticReplies;'),
      0,
    );
    await js(
      'window.ironLeanTest.beforeDocumentOpen = undefined; window.ironLeanTest.releaseOpen();',
    );
    await verify(second);
    await eventually(
      'The fresh file renders new inlays',
      () => hintVisible('freshRestartHint'),
      Boolean,
    );
    await eventually(
      'Early progress yields a fresh semantic request after synchronization',
      () => js('return window.ironLeanTest.restartSemanticReplies;'),
      (count) => count > 0,
    );
    await js(
      'window.ironLeanTest.semanticReply = undefined; window.ironLeanTest.annotationRequest = undefined;',
    );
    assert.equal(await clickFile('Sources é/Scratch.lean'), true);
    await eventually(
      'Restart preserves diagnostics on the other tab',
      markers,
      (items) =>
        items.some(({ message }) =>
          message.includes('missingRestartFixtureName'),
        ),
    );
    assert.equal(await clickFile('Proof.lean'), true);
    await js(
      'window.ironLeanTest.editorCommand("undo"); window.ironLeanTest.editorCommand("undo");',
    );
    await eventually(
      'Undo restores the original file after worker restarts',
      text,
      (value) => value === source,
    );
    await js('window.ironLeanTest.position(arguments[0], 14);', proofLine);
    await eventually(
      'The file is synchronized again',
      menu,
      (items) => items['lean-restart-file'],
    );
    await forgetTraffic();
    await js(
      `window.ironLeanTest.beforeRestartFileOpen = () => new Promise(resolve => { window.ironLeanTest.releaseRestart = resolve; });`,
    );
    await dispatch('lean-restart-file');
    await eventually(
      'A held reopen times out into server recovery',
      status,
      (value) => value.includes('Could not restart Proof.lean'),
    );
    await js(
      'window.ironLeanTest.beforeRestartFileOpen = undefined; window.ironLeanTest.releaseRestart();',
    );
    assert.deepEqual(
      (await traffic()).map(({ method }) => method),
      ['textDocument/didClose'],
    );
    await start();
    await eventually(
      'Starting Lean restores fresh goals after the timed-out file operation',
      state,
      hasGoals,
    );
    assert.notEqual(await session(), running);
    console.log(
      'Native Restart File menu, InfoView button and live wire continuity passed.',
    );
  } else if (stopLeanOnly) {
    assert.equal(Boolean((await menu())['lean-stop']), false);
    await js('window.ironLeanTest.position(2, 14);');
    await start();
    await eventually('The live tactic state is ready', state, hasGoals);
    await eventually(
      'The native Lean menu enables Stop Lean',
      menu,
      (items) => items['lean-stop'],
    );
    const retired = leanProcesses();
    const session = await js('return window.ironLeanTest.serverSession();');
    const markers = () => js('return window.ironLeanTest.markers();');
    const text = () => js('return window.ironLeanTest.text();');
    const candidate = join(sandbox, 'Another stop-test project');
    await mkdir(candidate);
    for (const name of ['lean-toolchain', 'lakefile.toml', 'Proof.lean']) {
      await copyFile(join(fixture, name), join(candidate, name));
    }
    const failure = process.argv.includes('--stop-native-failure');
    if (failure) {
      await js(
        `window.ironLeanTest.beforeStopLean = () => { throw new Error('injected native teardown failure'); };`,
      );
      await dispatch('lean-stop');
      await eventually(
        'A native stop error asks to relaunch',
        operationError,
        (message) => /restart iron lean/i.test(message),
      );
      assert.match(await status(), /could not be stopped/i);
      await js(
        `return window.ironLeanTest.openProject(arguments[0]);`,
        candidate,
      );
      assert.equal(await text(), source);
      assert.doesNotMatch(
        await js('return document.querySelector("#project").textContent;'),
        /Another stop-test project/,
      );
      assert.equal(await clickFile('Sources é/Scratch.lean'), true);
      await eventually(
        'The original native workspace still admits its source',
        text,
        (value) => value === 'example : True := trivial\n',
      );
      await js('return window.ironLeanTest.dispatchCommand("lean-start");');
      assert.equal(
        await js('return window.ironLeanTest.serverSession() ?? null;'),
        null,
      );
      const stoppedMenu = await menu();
      assert.equal(stoppedMenu['lean-start'], false);
      for (const lakeCmd of [
        'project-build',
        'project-clean',
        'project-update-dependency',
        'project-fetch-cache',
        'project-fetch-file-cache',
        'project-fetch-all-open-file-caches',
        'project-fetch-open-file-caches',
      ]) {
        assert.equal(stoppedMenu[lakeCmd], false);
      }
      await js('void window.ironLeanTest.quit();');
      await eventually(
        'Closing remains available after the stop error',
        () => app.exitCode,
        (code) => code === 0,
      );
      await waitForLeanExit(retired.pids);
    } else {
      await js(
        `window.ironLeanTest.position(arguments[0], 1);
        window.ironLeanTest.type('#check unknownStopIdentifier');
        window.ironLeanTest.position(2, 14);`,
        source.split('\n').length,
      );
      const dirty = await text();
      assert.match(dirty, /#check unknownStopIdentifier/);
      await eventually(
        'Lean reports the unsaved identifier',
        markers,
        (items) =>
          items.some(({ message }) =>
            message.includes('unknownStopIdentifier'),
          ),
      );
      await dispatch('view-problems');
      const hasSemanticColor = () =>
        js(`window.ironLeanTest.renderEditor();
        const dark = document.documentElement.style.colorScheme === 'dark';
        const color = dark ? 'rgb(156, 220, 254)' : 'rgb(0, 16, 128)';
        return [...document.querySelectorAll('#editor .view-lines span')]
          .some(node => node.textContent === 'P' && getComputedStyle(node).color === color);`);
      await eventually(
        'The live buffer has semantic highlighting',
        hasSemanticColor,
        Boolean,
      );
      await js(`const test = window.ironLeanTest;
        test.releaseDiagnostics = test.captureDiagnostics({
          uri: test.tab().uri, version: test.proofProgress().wire,
          diagnostics: [{ range: { start: {line: 1, character: 2}, end: {line: 1, character: 7} }, severity: 1, message: 'Retired proof diagnostic' }],
        });
        test.beforeStopDisplay = () => { throw new Error('injected display cleanup failure'); };
        test.beforeStopLean = () => new Promise(resolve => { test.releaseStop = resolve; });
        test.stopExitWrite = () => new Promise(resolve => { test.releaseExit = resolve; });
        test.semanticReply = (reply) => new Promise(resolve => { test.releaseSemantic = () => resolve(reply); });
        test.refreshSemantic();
        const pane = document.querySelector('#infoview');
        pane.tabIndex = -1;
        pane.focus();`);
      await eventually(
        'A real Lean semantic reply is held before Stop',
        () => js('return !!window.ironLeanTest.releaseSemantic;'),
        Boolean,
      );
      assert.equal(await js('return document.activeElement.id;'), 'infoview');
      if (process.argv.includes('--stop-lean-native-menu')) {
        execFileSync(
          '/usr/bin/swift',
          [
            fileURLToPath(new URL('./picker.swift', import.meta.url)),
            '--stop-lean-menu',
            String(app.pid),
          ],
          { timeout: 15_000 },
        );
      } else {
        await dispatch('lean-stop');
      }
      await eventually(
        'Native teardown runs despite display cleanup failure and a stalled exit write',
        () =>
          js(
            'return !!window.ironLeanTest.releaseExit && !!window.ironLeanTest.releaseStop;',
          ),
        Boolean,
      );
      assert.equal(
        await js(
          'return document.querySelector("#editor").contains(document.activeElement);',
        ),
        true,
      );
      await eventually(
        'The running state no longer offers service commands',
        menu,
        (items) =>
          !items['lean-stop'] &&
          !items['lean-start'] &&
          !items['lean-restart'] &&
          items['file-save'],
      );
      assert.match(await operationError(), /injected display cleanup failure/);
      await eventually(
        'The retired semantic overlay clears',
        hasSemanticColor,
        (visible) => !visible,
      );
      await js(`window.ironLeanTest.releaseDiagnostics();
        window.ironLeanTest.releaseSemantic();
        window.ironLeanTest.semanticReply = undefined;
        window.ironLeanTest.releaseExit();
        return Promise.all(['lean-start', 'lean-restart', 'lean-stop'].map(window.ironLeanTest.dispatchCommand));`);
      assert.equal(
        await js('return window.ironLeanTest.serverSession() ?? null;'),
        null,
      );
      assert.deepEqual(await markers(), []);
      assert.equal(await hasSemanticColor(), false);
      assert.doesNotMatch((await state()).panel, /⊢\s*P\s*∧\s*Q/);

      await js(
        'void window.ironLeanTest.openProject(arguments[0]);',
        candidate,
      );
      const unsaved = () =>
        js('return document.querySelector("#unsaved").open;');
      await eventually(
        'Replacement asks about dirty source while Stop is held',
        unsaved,
        Boolean,
      );
      await js(`window.ironLeanTest.beforeStopDisplay = undefined;
        window.ironLeanTest.beforeStopLean = undefined;
        window.ironLeanTest.stopExitWrite = undefined;
        window.ironLeanTest.releaseStop();`);
      await eventually(
        'The stopped outcome is published before the replacement decision',
        status,
        (value) => value === 'Lean stopped.',
      );
      await js(
        'document.querySelector("#unsaved button[value=cancel]").click();',
      );
      await eventually(
        'Start becomes available after teardown and cancellation',
        menu,
        (items) => items['lean-start'] && !items['lean-stop'],
      );
      await waitForLeanExit(retired.pids);
      assert.equal(await status(), 'Lean stopped.');
      assert.equal(await text(), dirty);
      assert.deepEqual(await js('return window.ironLeanTest.cursor();'), {
        lineNumber: 2,
        column: 14,
      });
      assert.equal(await readFile(join(project, 'Proof.lean'), 'utf8'), source);
      await start();
      await eventually(
        'The next server sees the unsaved identifier',
        markers,
        (items) =>
          items.some(({ message }) =>
            message.includes('unknownStopIdentifier'),
          ),
      );
      assert.notEqual(
        await js('return window.ironLeanTest.serverSession();'),
        session,
      );
      assert.equal(
        await js('return document.querySelector("#trust-dialog").open;'),
        false,
      );
      await js(
        'window.ironLeanTest.editorCommand("undo"); window.ironLeanTest.editorCommand("undo");',
      );
      await eventually(
        'Undo restores the original text after stopping and starting Lean',
        text,
        (value) => value === source,
      );
    }
    console.log(
      `Native Stop Lean ${failure ? 'failure recovery' : 'lifecycle'} passed.`,
    );
  } else if (infoviewRenderingMode) {
    const reload = infoviewRenderingMode === '--infoview-rendering-reload';
    const section = (name, action) =>
      js(
        `const summary = [...document.querySelectorAll('#infoview details > summary')]
      .find(node => node.textContent.trim().startsWith(arguments[0]));
      if (!summary) return null;
      if (arguments[1] === 'toggle') {
        document.getSelection()?.removeAllRanges();
        summary.click();
      }
      return { open: summary.parentElement.open, text: summary.parentElement.textContent };`,
        name,
        action ?? null,
      );
    const expected = () => section('Expected type');
    const messages = () => section('All Messages');
    const showMessages = async () => {
      await section('All Messages', 'toggle');
      await eventually(
        'The All Messages header opens its local section',
        messages,
        (section) => section?.open,
      );
    };
    const settingsOpen = () =>
      js('return document.querySelector("#unicode-settings").open;');
    const openSettings = async () => {
      await dispatch('app-settings');
      await eventually('Settings opens', settingsOpen, Boolean);
    };
    const apply = async () => {
      await js(
        'document.querySelector("#unicode-settings button[value=apply]").click();',
      );
      await eventually(
        'Applying closes Settings',
        settingsOpen,
        (open) => !open,
      );
    };
    const captureSettings = async (name) => {
      if (!screenshotDirectory) return;
      await js('void window.ironLeanTest.resize(840, 600);');
      await eventually(
        'The window is compact for visual review',
        () => js('return innerWidth <= 840 && innerHeight <= 601;'),
        Boolean,
      );
      await js(`window.ironLeanTest.renderEditor();
        document.querySelector('#infoview-message-order').scrollIntoView({ block: 'nearest' });`);
      assert.equal(
        await js(`const modal = document.querySelector('#unicode-settings');
        const bounds = modal.getBoundingClientRect();
        const title = document.querySelector('#unicode-settings-heading').getBoundingClientRect();
        const apply = modal.querySelector('[value=apply]').getBoundingClientRect();
        return bounds.top <= title.top && apply.bottom <= bounds.bottom;`),
        true,
      );
      await capture(name);
    };
    const defaults = () => js('return window.ironLeanTest.infoviewConfig();');
    const term = '#infoview [data-is-goal] [data-has-tooltip-on-hover]';
    // The W3C driver emits pointermove without synthesizing boundary events.
    const termPointer = (type) =>
      js(
        `document.querySelector(arguments[0])
      .dispatchEvent(new PointerEvent(arguments[1], { bubbles: true, pointerType: 'mouse' }));`,
        term,
        type,
      );
    const tooltip = () =>
      js('return Boolean(document.querySelector(".tooltip-code-content"));');
    const laterLine =
      source.split('\n').findIndex((line) => line.includes('UnknownLater')) + 1;
    const verifyOrder = async (before, after) => {
      await js('window.ironLeanTest.position(arguments[0], 10);', laterLine);
      await eventually(
        `All Messages shows ${before} before ${after}`,
        messages,
        (state) => {
          const first = state?.text.indexOf(before) ?? -1;
          const second = state?.text.indexOf(after) ?? -1;
          return state?.open && first >= 0 && second > first;
        },
      );
    };

    await js('window.ironLeanTest.position(2, 14);');
    await start();
    await eventually('Real Lean goals are available', state, hasGoals);
    await eventually(
      'Expected type has the startup expansion',
      expected,
      (section) => section?.open === !reload,
    );
    await eventually(
      'All Messages has the startup expansion',
      messages,
      (section) => section?.open === reload,
    );
    if (reload) {
      await verifyOrder('UnknownEarly', 'UnknownLater');
      if (screenshotDirectory) {
        await openSettings();
        await captureSettings('infoview-rendering-settings-reload');
        await js(
          'document.querySelector("#unicode-settings button[value=cancel]").click();',
        );
      }
    } else {
      const session = await js('return window.ironLeanTest.serverSession();');
      await showMessages();
      await verifyOrder('UnknownLater', 'UnknownEarly');
      await js('window.ironLeanTest.position(2, 14);');
      await eventually('The original goal returns', state, hasGoals);
      await termPointer('pointerover');
      await eventually(
        'The default pointer hover displays an interactive tooltip',
        tooltip,
        Boolean,
      );
      await termPointer('pointerout');
      await eventually(
        'Moving away dismisses the tooltip',
        tooltip,
        (visible) => !visible,
      );
      await section('All Messages', 'toggle');
      await eventually(
        'All Messages is locally collapsed',
        messages,
        (section) => section?.open === false,
      );
      await js(
        `window.ironLeanTest.messagesBeforeConfig = document.querySelector('#infoview .codicon-sort-precedence');`,
      );
      await type(' -- ;alpha');
      const canConvert = async () =>
        (await menu())['lean-convert-abbreviation'];
      await eventually(
        'The unfinished abbreviation is convertible before Settings',
        canConvert,
        Boolean,
      );
      await openSettings();
      await captureSettings('infoview-rendering-settings');
      await js(`document.querySelector('#infoview-update-delay').value = '10001';
        document.querySelector('#unicode-settings button[value=apply]').click();`);
      assert.equal(await settingsOpen(), true);
      assert.equal(
        Object.keys(JSON.parse(await readFile(prefsFile, 'utf8')).infoview)
          .length,
        1,
      );
      await js(`document.querySelector('#infoview-update-delay').value = '125';
        document.querySelector('#infoview-expected-type').value = 'Hidden';
        document.querySelector('#infoview-hover-tooltips').checked = false;
        document.querySelector('#infoview-all-messages-collapsed').checked = false;
        document.querySelector('#infoview-message-order').value = 'Sort by message location';`);
      const oldRecord = await readFile(prefsFile, 'utf8');
      const oldConfig = await defaults();
      await writeFile(prefsFile, `${oldRecord}\n`);
      await js(
        'document.querySelector("#unicode-settings button[value=apply]").click();',
      );
      await eventually(
        'The changed file rejects an InfoView-only Apply',
        () =>
          js(
            'return document.querySelector("#unicode-settings-error").textContent;',
          ),
        (message) => /preferences changed on disk/i.test(message),
      );
      assert.equal(await settingsOpen(), true);
      assert.equal(
        await js(
          'return document.querySelector("#infoview-expected-type").value;',
        ),
        'Hidden',
      );
      assert.deepEqual(await defaults(), oldConfig);
      assert.equal(await readFile(prefsFile, 'utf8'), `${oldRecord}\n`);
      await writeFile(prefsFile, oldRecord);
      await apply();
      const config = await defaults();
      assert.equal(config.debounceTime, 125);
      assert.equal(config.showGoalNames, false);
      await eventually(
        'Hidden removes the Expected type section',
        expected,
        (section) => section === null,
      );
      assert.equal(
        (await messages()).open,
        false,
        'Mounted All Messages keeps its local expansion',
      );
      assert.equal(
        await js(`const sort = document.querySelector('#infoview .codicon-sort-precedence');
        return sort === window.ironLeanTest.messagesBeforeConfig && sort.title === 'Sort by message location';`),
        true,
        'Mounted All Messages keeps the local proximity order',
      );
      await eventually(
        'InfoView-only Apply preserves the convertible abbreviation',
        canConvert,
        Boolean,
      );
      await dispatch('lean-convert-abbreviation');
      await eventually(
        'The same abbreviation converts after Apply',
        () => js('return window.ironLeanTest.text();'),
        (value) => value.includes(' -- α'),
      );
      assert.equal(
        await js('return window.ironLeanTest.serverSession();'),
        session,
      );
      await js(
        'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(2, 14);',
        source,
      );
      await eventually('The original goal returns', state, hasGoals);
      await termPointer('pointerover');
      await delay(700);
      assert.equal(
        await tooltip(),
        false,
        'Disabled hover does not show a tooltip',
      );
      await pointerAt(term, true);
      await eventually(
        'Clicking the same term still shows its tooltip',
        tooltip,
        Boolean,
      );
      await pointerAt('#status-bar', true);
      await eventually(
        'Clicking outside dismisses the tooltip',
        tooltip,
        (visible) => !visible,
      );

      await openSettings();
      await js(
        'document.querySelector("#infoview-expected-type").value = "Collapsed by default";',
      );
      await apply();
      await eventually(
        'Restoring Expected type mounts it collapsed',
        expected,
        (section) => section?.open === false,
      );
      await openSettings();
      await js(
        'document.querySelector("#infoview-expected-type").value = "Expanded by default";',
      );
      await apply();
      assert.equal(
        (await expected()).open,
        false,
        'A mounted Expected type keeps its local choice',
      );
      await openSettings();
      await js(
        'document.querySelector("#infoview-expected-type").value = "Collapsed by default";',
      );
      await apply();
      await section('Expected type', 'toggle');
      await eventually(
        'The restored Expected type has a real term goal',
        expected,
        (section) => section?.open && /⊢\s*Q/.test(section.text),
      );
      await js('window.ironLeanTest.position(2, 14);');
      await eventually('The current goal returns', state, hasGoals);
      await js(
        'document.querySelector("#infoview .codicon-settings-gear").click();',
      );
      await eventually(
        'Gear options are visible with hover disabled',
        () => js('return !!document.querySelector(".saveConfigButton");'),
        Boolean,
      );
      await js(`Array.from(document.querySelectorAll('.tooltip-menu-text'))
        .find(node => node.textContent === 'Display target before assumptions').closest('a').click();`);
      await pointerAt('.saveConfigButton', true);
      await eventually(
        'Gear publishes its new setting',
        defaults,
        (config) => config.reverseTacticState,
      );
      const saved = JSON.parse(await readFile(prefsFile, 'utf8')).infoview;
      assert.equal(saved.expectedTypeVisibility, 'Collapsed by default');
      assert.equal(saved.messageOrder, 'Sort by message location');
      assert.equal(saved.autoOpenShowsGoal, false);
      assert.equal(saved.showTooltipOnHover, false);
      assert.equal(saved.debounceTime, 125);
    }
    console.log(
      `Native InfoView rendering settings passed (${infoviewRenderingMode}).`,
    );
  } else if (infoviewSettingsMode) {
    const text = () => js('return window.ironLeanTest.text();');
    const isReversed = () =>
      js(`const hyp = document.querySelector('#infoview .goal-hyp');
      const target = document.querySelector('#infoview .goal-vdash');
      return hyp && target ? Boolean(target.compareDocumentPosition(hyp) & Node.DOCUMENT_POSITION_FOLLOWING) : null;`);
    const toggleOption = (label = 'Display target before assumptions') =>
      js(
        `Array.from(document.querySelectorAll('.tooltip-menu-text'))
      .find(node => node.textContent === arguments[0]).closest('a').click();`,
        label,
      );
    const save = () =>
      js('document.querySelector(".saveConfigButton").click();');
    const buttonEnabled = () =>
      js(`const button = document.querySelector('.saveConfigButton');
      return button ? getComputedStyle(button).pointerEvents !== 'none' : null;`);
    const openGear = async () => {
      await js(
        'document.querySelector("#infoview .codicon-settings-gear").click();',
      );
      await eventually(
        'The bundled gear menu is visible',
        () => js('return !!document.querySelector(".saveConfigButton");'),
        Boolean,
      );
    };
    const dialogOpen = () =>
      js('return document.querySelector("#unicode-settings").open;');
    const settings = async () => {
      await eventually(
        'Settings becomes available',
        menu,
        (items) => items['app-settings'],
      );
      await dispatch('app-settings');
      await eventually('Settings opens', dialogOpen, Boolean);
    };
    const readRecord = () => readFile(prefsFile, 'utf8');
    await js('window.ironLeanTest.position(2, 14);');
    await start();
    await eventually('The live tactic state is ready', state, hasGoals);
    const reload = infoviewSettingsMode === '--infoview-settings-reload';
    await eventually(
      'The live goal uses the expected default order',
      isReversed,
      (value) => value === reload,
    );
    await openGear();
    assert.equal(await buttonEnabled(), false);
    if (screenshotDirectory) {
      await js('window.ironLeanTest.renderEditor();');
      await capture(
        reload ? 'infoview-default-reloaded' : 'infoview-default-gear',
      );
    }
    if (infoviewSettingsMode === '--infoview-settings-invalid') {
      await toggleOption();
      await save();
      await eventually(
        'Malformed defaults require explicit reset',
        operationError,
        (value) => /reset unsupported preferences/i.test(value),
      );
      assert.equal(await readRecord(), invalidInfoviewRecord);
      await settings();
      await js(
        'document.querySelector("#unicode-settings button[value=reset]").click();',
      );
      await eventually('Reset closes Settings', dialogOpen, (open) => !open);
      assert.deepEqual(JSON.parse(await readRecord()).infoview, {});
    } else if (!reload) {
      const session = await js('return window.ironLeanTest.serverSession();');
      await toggleOption();
      await eventually(
        'Preview puts the target first',
        isReversed,
        (value) => value === true,
      );
      await eventually(
        'The changed preview enables the Save row',
        buttonEnabled,
        Boolean,
      );
      await capture('infoview-default-preview');
      assert.equal(await readRecord(), legacyInfoviewRecord);

      await settings();
      await save();
      await eventually(
        'The open Settings draft blocks the gear save',
        operationError,
        (value) => /finish the open settings change/i.test(value),
      );
      assert.equal(await readRecord(), legacyInfoviewRecord);
      await js(
        'document.querySelector("#unicode-settings button[value=cancel]").click();',
      );
      await eventually('Cancel closes Settings', dialogOpen, (open) => !open);

      await js(`window.ironLeanTest.beforePreferencesWrite = () => new Promise(resolve => {
        window.ironLeanTest.releasePreferences = resolve;
      });`);
      await pointerAt('.saveConfigButton', true);
      await eventually(
        'The gear write is held',
        () => js('return !!window.ironLeanTest.releasePreferences;'),
        Boolean,
      );
      const epoch = () => js('return window.ironLeanTest.transitionEpoch();');
      const beforeSettings = await epoch();
      await dispatch('app-settings');
      await eventually(
        'The held gear save blocks Settings',
        operationError,
        (value) => /wait for infoview defaults/i.test(value),
      );
      assert.equal(await dialogOpen(), false);
      assert.equal(await epoch(), beforeSettings);
      assert.equal(await readRecord(), legacyInfoviewRecord);

      await type(' -- ;alpha');
      const draft = await text();
      assert.match(draft, / -- ;alpha/);
      const canConvert = async () =>
        (await menu())['lean-convert-abbreviation'];
      await eventually(
        'The unfinished abbreviation is convertible',
        canConvert,
        Boolean,
      );
      await js(
        'window.ironLeanTest.beforePreferencesWrite = undefined; window.ironLeanTest.releasePreferences();',
      );
      const defaults = () => js('return window.ironLeanTest.infoviewConfig();');
      await eventually(
        'The committed default is published',
        defaults,
        (config) => config.reverseTacticState,
      );
      const saved = JSON.parse(await readRecord());
      assert.equal(saved.infoview.reverseTacticState, true);
      assert.deepEqual(saved.unicode, JSON.parse(legacyInfoviewRecord).unicode);
      assert.equal(await text(), draft);
      assert.equal(
        await js('return window.ironLeanTest.serverSession();'),
        session,
      );
      assert.equal(await canConvert(), true);
      await dispatch('lean-convert-abbreviation');
      await eventually(
        'The same abbreviation converts after saving',
        text,
        (value) => value.includes(' -- α'),
      );
      assert.equal(await readFile(join(project, 'Proof.lean'), 'utf8'), source);
      await js(
        'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(2, 14);',
        source,
      );
      await eventually(
        'The original goal returns',
        isReversed,
        (value) => value === true,
      );

      if ((await buttonEnabled()) === null) await openGear();
      await toggleOption('Hide goal names');
      await settings();
      await js(`window.ironLeanTest.releasePreferences = undefined;
        window.ironLeanTest.beforePreferencesWrite = () => new Promise(resolve => {
          window.ironLeanTest.releasePreferences = resolve;
        });
        document.querySelector('#accomplished-style').value = 'tada';
        document.querySelector('#unicode-settings button[value=apply]').click();`);
      await eventually(
        'The Settings write is held',
        () => js('return !!window.ironLeanTest.releasePreferences;'),
        Boolean,
      );
      await save();
      await eventually(
        'A pending Settings write blocks a gear save',
        operationError,
        (value) => /finish the open settings change/i.test(value),
      );
      assert.deepEqual(JSON.parse(await readRecord()), saved);
      await js(
        'window.ironLeanTest.beforePreferencesWrite = undefined; window.ironLeanTest.releasePreferences();',
      );
      await eventually(
        'Applying native Settings closes the dialog',
        dialogOpen,
        (open) => !open,
      );
      const settingsRecord = JSON.parse(await readRecord());
      assert.equal(settingsRecord.proof.accomplished, 'tada');
      assert.deepEqual(settingsRecord.infoview, saved.infoview);

      await save();
      await eventually(
        'The gear can save after Settings commits',
        defaults,
        (config) => !config.showGoalNames,
      );
      const updated = await readRecord();
      assert.deepEqual(JSON.parse(updated).proof, settingsRecord.proof);
      assert.deepEqual(JSON.parse(updated).unicode, settingsRecord.unicode);

      if ((await buttonEnabled()) === null) await openGear();
      await toggleOption();
      await eventually(
        'The new preview puts the assumptions first',
        isReversed,
        (value) => value === false,
      );
      await writeFile(prefsFile, `${updated}\n`);
      await save();
      await eventually(
        'A changed preference record rejects the write',
        operationError,
        (value) => /preferences changed on disk/i.test(value),
      );
      assert.equal(await readRecord(), `${updated}\n`);
      assert.equal(await isReversed(), false);
      assert.equal(await buttonEnabled(), true);
      assert.equal((await defaults()).reverseTacticState, true);
      await writeFile(prefsFile, updated);
    }
    console.log(
      `Native InfoView display defaults passed (${infoviewSettingsMode}).`,
    );
  } else if (toggleInfoviewOnly) {
    const command = 'view-lean-infoview';
    await eventually(
      'The native View menu offers Lean InfoView under deferred trust',
      menu,
      (items) => items[command],
    );
    const pane = () =>
      js(
        `return { hidden: document.querySelector('#proof-pane').hidden, width: document.querySelector('#editor').clientWidth, focus: document.activeElement.id };`,
      );
    const checked = () => js('return window.ironLeanTest.menuChecked();');
    await dispatch(command);
    await eventually(
      'Deferred trust still allows hiding the same pane',
      pane,
      ({ hidden }) => hidden,
    );
    await dispatch(command);
    await eventually(
      'Showing restores the pane',
      pane,
      ({ hidden }) => !hidden,
    );
    await js('window.ironLeanTest.position(2, 14);');
    await start();
    await eventually('Live goals are visible before hiding', state, hasGoals);
    if (process.argv.includes('--toggle-infoview-native-menu')) {
      const selectNativeItem = () =>
        execFileSync(
          '/usr/bin/swift',
          [
            fileURLToPath(new URL('./picker.swift', import.meta.url)),
            '--toggle-infoview-menu',
            String(app.pid),
          ],
          { timeout: 15_000 },
        );
      await js('window.ironLeanTest.focusEditor();');
      selectNativeItem();
      await eventually(
        'Selecting the actual macOS View item hides the pane and preserves the editor focus',
        () =>
          js(
            'return document.querySelector("#proof-pane").hidden && document.querySelector("#editor").contains(document.activeElement);',
          ),
        Boolean,
      );
      selectNativeItem();
      await eventually(
        'Selecting the actual item again restores the pane',
        pane,
        ({ hidden }) => !hidden,
      );
    }
    const session = await js('return window.ironLeanTest.serverSession();');
    await js(
      'window.ironLeanTest.infoViewIdentity = document.querySelector("#infoview").firstElementChild;',
    );
    await dispatch('view-problems');
    await eventually(
      'InfoView and Problems can both be checked',
      checked,
      (items) =>
        items[command] && items['view-problems'] && !items['view-lean-output'],
    );
    const before = await pane();
    await dispatch(command);
    await eventually(
      'Hiding InfoView gives the editor more width and does not steal focus',
      pane,
      (current) =>
        current.hidden &&
        current.width > before.width + 140 &&
        current.focus === before.focus,
    );
    await eventually(
      'Hiding InfoView preserves the Problems check',
      checked,
      (items) => !items[command] && items['view-problems'],
    );
    assert.equal(
      await js('return document.querySelector("#lean-problems").hidden;'),
      false,
    );
    await js('window.ironLeanTest.position(3, 7);');
    await dispatch(command);
    await eventually(
      'The same mounted pane returns with the latest caret location',
      () =>
        js(
          `return { visible: !document.querySelector('#proof-pane').hidden, same: document.querySelector('#infoview').firstElementChild === window.ironLeanTest.infoViewIdentity, text: document.querySelector('#infoview').textContent };`,
        ),
      ({ visible, same, text }) =>
        visible && same && text.includes('Proof.lean:3:'),
    );
    assert.equal(
      await js('return window.ironLeanTest.serverSession();'),
      session,
    );
    await dispatch('view-lean-output');
    await eventually(
      'InfoView and Lean Output can both be checked',
      checked,
      (items) =>
        items[command] && !items['view-problems'] && items['view-lean-output'],
    );
    await js(
      `const pane = document.querySelector('#proof-pane'); pane.tabIndex = -1; pane.focus();`,
    );
    await dispatch(command);
    await eventually(
      'Hiding a focused pane returns focus to Monaco',
      () =>
        js(
          'return document.querySelector("#proof-pane").hidden && document.querySelector("#editor").contains(document.activeElement);',
        ),
      Boolean,
    );
    assert.equal(
      await js('return document.querySelector("#lean-output").hidden;'),
      false,
    );
    if (screenshotDirectory) {
      await js('void window.ironLeanTest.resize(840, 600);');
      for (const dark of [true, false]) {
        await js('void window.ironLeanTest.appearance(arguments[0]);', dark);
        await eventually(
          'Compact window uses the requested appearance',
          () =>
            js(
              'return { width: innerWidth, height: innerHeight, color: getComputedStyle(document.querySelector("#status-bar")).backgroundColor };',
            ),
          ({ width, height, color }) =>
            width <= 841 &&
            height <= 601 &&
            color === (dark ? 'rgb(24, 24, 24)' : 'rgb(248, 248, 248)'),
        );
        await js('window.ironLeanTest.renderEditor();');
        await capture(dark ? 'infoview-hidden-dark' : 'infoview-hidden-light');
        await dispatch(command);
        await eventually(
          'The compact pane returns',
          pane,
          ({ hidden }) => !hidden,
        );
        await js('window.ironLeanTest.renderEditor();');
        await capture(
          dark ? 'infoview-visible-dark' : 'infoview-visible-light',
        );
        await dispatch(command);
        await eventually(
          'The compact pane hides again',
          pane,
          ({ hidden }) => hidden,
        );
      }
    }
    console.log(
      'Native InfoView toggle, independent checks, editor geometry and continuity passed.',
    );
  } else if (copyProofCommentOnly) {
    const text = () => js('return window.ironLeanTest.text();');
    const command = 'lean-copy-proof-comment';
    const ready = () =>
      eventually(
        'The current interactive goals enable Copy Contents to Comment',
        menu,
        (items) => items[command],
      );
    assert.equal((await menu())[command], false);
    await js('window.ironLeanTest.position(2, 14);');
    await start();
    await ready();
    await dispatch(command);
    const inserted = await eventually(
      'The native InfoView command inserts the actual goal and context',
      text,
      (value) =>
        / {2}\/-\n[\s\S]*hp\s*:\s*P[\s\S]*hq\s*:\s*Q[\s\S]*⊢\s*P\s*∧\s*Q[\s\S]* {2}-\/\n {2}intro/.test(
          value,
        ),
    );
    const payload = inserted
      .slice(inserted.indexOf('  /-'), inserted.indexOf('  -/') + 4)
      .split('\n')
      .map((line) => line.slice(2))
      .join('\n');
    await js('void window.ironLeanTest.editorAction("undo");');
    await eventually(
      'One undo removes the entire proof comment',
      text,
      (value) => value === source,
    );
    await js('void window.ironLeanTest.editorAction("redo");');
    await eventually(
      'One redo reapplies the proof comment',
      text,
      (value) => value === inserted,
    );
    await js(
      'void window.ironLeanTest.editorAction("undo"); window.ironLeanTest.position(2, 14);',
    );
    await ready();

    await js(
      `window.ironLeanTest.proofCommentDispatch = () => window.ironLeanTest.probeProofComment('/-\\n⊢ Old Goal\\n-/').then(value => { window.ironLeanTest.oldProofAccepted = value; });`,
    );
    await dispatch(command);
    await eventually(
      'A stale rendered payload is not accepted',
      () => js('return window.ironLeanTest.oldProofAccepted === false;'),
      Boolean,
    );
    assert.equal(await text(), source);
    await js(
      `window.ironLeanTest.proofCommentDispatch = () => { window.ironLeanTest.emptyProofDispatch = true; };`,
    );
    await dispatch(command);
    await eventually(
      'An empty dispatch finishes',
      () => js('return window.ironLeanTest.emptyProofDispatch;'),
      Boolean,
    );
    assert.equal(
      await js(
        'return window.ironLeanTest.probeProofComment(arguments[0]);',
        payload,
      ),
      false,
    );
    assert.equal(
      await js(
        'return window.ironLeanTest.probeProofComment(arguments[0], "here");',
        payload,
      ),
      false,
    );
    assert.equal(await text(), source);
    await js(`window.ironLeanTest.proofCommentDispatch = undefined;
      window.ironLeanTest.beforeCopyProofComment = () => new Promise(resolve => { window.ironLeanTest.releaseProofComment = resolve; });`);
    await dispatch(command);
    await eventually(
      'The captured proof comment is held',
      () => js('return !!window.ironLeanTest.releaseProofComment;'),
      Boolean,
    );
    assert.equal(await clickFile('Sources é/Scratch.lean'), true);
    await eventually(
      'Another editor is active',
      () => js('return window.ironLeanTest.tab().relative;'),
      (value) => value.endsWith('Scratch.lean'),
    );
    await js(
      'window.ironLeanTest.beforeCopyProofComment = undefined; window.ironLeanTest.releaseProofComment();',
    );
    assert.equal(await text(), 'example : True := trivial\n');
    assert.equal(await clickFile('Proof.lean'), true);
    assert.equal(await text(), source);
    await js('return window.ironLeanTest.stop();');
    await eventually(
      'Stopping Lean disables the proof comment command',
      menu,
      (items) => !items[command],
    );
    console.log(
      'Native InfoView Copy Contents to Comment and one-shot guards passed.',
    );
  } else if (docMarkupOnly) {
    const text =
      '/-!\n# Documentation heading\n**bold** and *slanted* and `term`\n> -/\n/--\n```lean\nan intentionally unclosed fence\n-/\ndef afterDoc := 12\n';
    await js('window.ironLeanTest.replace(arguments[0]);', text);
    for (const [dark, headingColor, keywordColor] of [
      [true, 'rgb(86, 156, 214)', 'rgb(86, 156, 214)'],
      [false, 'rgb(128, 0, 0)', 'rgb(0, 0, 255)'],
    ]) {
      await js('void window.ironLeanTest.appearance(arguments[0]);', dark);
      await eventually(
        'The stock editor paints doc markup and preserves the following Lean declaration',
        () =>
          js(`window.ironLeanTest.renderEditor();
        const leaves = Array.from(document.querySelectorAll('#editor .view-lines span')).filter(node => !node.children.length);
        const style = fragment => { const node = leaves.find(item => item.textContent.replace(/\\u00a0/g, ' ').includes(fragment));
          return node ? {color:getComputedStyle(node).color, weight:getComputedStyle(node).fontWeight, fontStyle:getComputedStyle(node).fontStyle} : null; };
        return { heading: style('# Documentation heading'), bold: style('**bold**'), italic: style('*slanted*'), keyword: style('def') };`),
        ({ heading, bold, italic, keyword }) =>
          heading?.color === headingColor &&
          Number.parseInt(bold?.weight, 10) >= 600 &&
          italic?.fontStyle === 'italic' &&
          keyword?.color === keywordColor,
      );
      await capture(dark ? 'doc-markup-dark' : 'doc-markup-light');
    }
    assert.equal(await js('return window.ironLeanTest.text();'), text);
    assert.doesNotMatch((await state()).output, /lake serve/);
    console.log(
      'Native Lean doc markup, both appearances, and following-code boundaries passed.',
    );
  } else if (diagnosticDecorationsOnly) {
    const text =
      'example : True := by\n  skip\n\nexample : True := by\n  sorry\n\nexample : True := by\n  trivial\n';
    await js('window.ironLeanTest.replace(arguments[0]);', text);
    await start();
    const glyphs = () => js('return window.ironLeanTest.gutterGlyphs();');
    const has = (items, kind, line) =>
      items.some(
        (item) =>
          item.className.split(' ').includes(`lean-glyph-${kind}`) &&
          (line === undefined || item.line === line),
      );
    await eventually(
      'Real Lean sends error and warning icons and a separate proof glyph',
      glyphs,
      (items) =>
        has(items, 'error') &&
        has(items, 'warning') &&
        has(items, 'accomplished'),
    );
    if (screenshotDirectory)
      for (const dark of [true, false]) {
        await js(
          'void window.ironLeanTest.resize(840, 600); void window.ironLeanTest.appearance(arguments[0]);',
          dark,
        );
        await eventually(
          'Compact workbench uses the requested theme',
          () =>
            js(
              'return { width: innerWidth, height: innerHeight, color: getComputedStyle(document.querySelector("#status-bar")).backgroundColor };',
            ),
          ({ width, height, color }) =>
            width <= 841 &&
            height <= 601 &&
            color === (dark ? 'rgb(24, 24, 24)' : 'rgb(248, 248, 248)'),
        );
        await js('window.ironLeanTest.renderEditor();');
        await capture(
          dark ? 'diagnostic-decorations-dark' : 'diagnostic-decorations-light',
        );
      }
    const preferences = async (show, delay) => {
      await eventually(
        'Settings becomes available',
        menu,
        (items) => items['app-settings'],
      );
      await dispatch('app-settings');
      await eventually(
        'Settings opens',
        () => js('return document.querySelector("#unicode-settings").open;'),
        Boolean,
      );
      await js(
        `document.querySelector('#show-diagnostic-gutter').checked = arguments[0];
        document.querySelector('#proof-edit-delay').value = arguments[1];
        document.querySelector('#unicode-settings button[value=apply]').click();`,
        show,
        delay,
      );
      await eventually(
        'Settings apply closes the dialog',
        () => js('return !document.querySelector("#unicode-settings").open;'),
        Boolean,
      );
    };
    await js(`window.ironLeanTest.ignoreLiveDiagnostics = true;
      window.ironLeanTest.ignoreLiveProgress = true;
      window.ironLeanTest.deliverOverlap = () => {
        const doc = { uri: window.ironLeanTest.tab().uri, version: window.ironLeanTest.proofProgress().wire };
        const range = line => ({ start:{line,character:0}, end:{line,character:1} });
        const diagnostics = [
          {range:range(0),severity:1,message:'Fatal overlap'},
          {range:range(1),severity:1,message:'Error with goals',leanTags:[1]},
          {range:range(1),severity:2,message:'Lower priority warning'},
          {range:range(3),severity:2,message:'Warning overlap'},
          {range:range(4),severity:1,message:'Silent status',isSilent:true,leanTags:[2]},
        ];
        window.ironLeanTest.deliverDiagnostics({...doc,diagnostics});
        window.ironLeanTest.deliverProgress({textDocument:doc,processing:[{range:range(0),kind:2},... [1,3,4].map(line => ({range:range(line)}))]});
      };
      window.ironLeanTest.deliverOverlap();`);
    await eventually(
      'Fatal, error, warning, checking and proof lanes render independently',
      glyphs,
      (items) =>
        has(items, 'fatal', 1) &&
        !has(items, 'error', 1) &&
        has(items, 'error', 2) &&
        !has(items, 'warning', 2) &&
        has(items, 'warning', 4) &&
        has(items, 'checking', 5) &&
        !has(items, 'error', 5) &&
        has(items, 'unsolved', 2),
    );
    await preferences(false, 1600);
    await eventually(
      'Hiding diagnostics reveals checking but leaves proof/fatal icons',
      glyphs,
      (items) =>
        has(items, 'checking', 2) &&
        has(items, 'unsolved', 2) &&
        has(items, 'fatal', 1) &&
        !has(items, 'error') &&
        !has(items, 'warning'),
    );
    assert.ok(
      (await js('return window.ironLeanTest.markers();')).some(
        ({ message }) => message === 'Error with goals',
      ),
    );
    await dispatch('view-problems');
    await eventually(
      'Problems still exposes the hidden-gutter error',
      () => js('return document.querySelector("#problem-rows").textContent;'),
      (value) => value.includes('Error with goals'),
    );
    await preferences(true, 1600);
    await eventually(
      'Enabling the gutter repaints existing markers',
      glyphs,
      (items) => has(items, 'error', 2),
    );

    const edit = (value) =>
      js('window.ironLeanTest.replace(arguments[0]);', value);
    const early = await js(
      `window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.deliverOverlap();
      return window.ironLeanTest.lastEditAt();`,
      `${text}-- early snapshot\n`,
    );
    assert.equal(has(await glyphs(), 'error', 2), true);
    assert.equal(has(await glyphs(), 'unsolved'), false);
    await eventually(
      'An early reply appears after the delay without another notification',
      glyphs,
      (items) => has(items, 'unsolved', 2),
    );
    assert.ok((await js('return performance.now();')) - early >= 1_590);
    await edit(`${text}-- late snapshot\n`);
    await delay(1650);
    await js('window.ironLeanTest.deliverOverlap();');
    assert.equal(has(await glyphs(), 'unsolved', 2), true);

    await preferences(true, 3000);
    await edit(`${text}-- held through a tab switch\n`);
    await js('window.ironLeanTest.deliverOverlap();');
    assert.equal(has(await glyphs(), 'unsolved'), false);
    assert.equal(await clickFile('Sources é/Scratch.lean'), true);
    await eventually(
      'The other tab becomes active',
      () => js('return window.ironLeanTest.tab().relative;'),
      (value) => value.endsWith('Scratch.lean'),
    );
    await delay(1150);
    assert.equal(has(await glyphs(), 'unsolved'), false);
    assert.equal(await clickFile('Proof.lean'), true);
    const returned = await js('return performance.now();');
    assert.ok(
      returned - (await js('return window.ironLeanTest.lastEditAt();')) < 3000,
    );
    assert.equal(has(await glyphs(), 'unsolved'), false);
    await eventually(
      'The returning tab reveals the still-current proof at its old deadline',
      glyphs,
      (items) => has(items, 'unsolved', 2),
    );
    assert.ok((await js('return performance.now();')) - returned < 2800);
    await preferences(true, 6000);
    await edit(`${text}-- invalidate old glyph\n`);
    await js('window.ironLeanTest.deliverOverlap();');
    await edit(`${text}-- latest version only\n`);
    await preferences(true, 0);
    assert.equal(has(await glyphs(), 'unsolved'), false);
    await js('window.ironLeanTest.deliverOverlap();');
    assert.equal(has(await glyphs(), 'unsolved', 2), true);
    assert.equal(
      JSON.parse(await readFile(prefsFile, 'utf8')).proof.editDelayMs,
      0,
    );
    await dispatch('app-settings');
    await eventually(
      'Settings reopens for cancellation',
      () => js('return document.querySelector("#unicode-settings").open;'),
      Boolean,
    );
    await js(
      'document.querySelector("#proof-edit-delay").value = ""; document.querySelector("#unicode-settings button[value=cancel]").click();',
    );
    await eventually(
      'Cancel discards even an invalid draft',
      () => js('return !document.querySelector("#unicode-settings").open;'),
      Boolean,
    );
    assert.equal(
      JSON.parse(await readFile(prefsFile, 'utf8')).proof.editDelayMs,
      0,
    );
    const colorDialog = () =>
      js('return document.querySelector("#unicode-settings").open;');
    const showColors = async () => {
      await dispatch('app-settings');
      await eventually('Color settings open', colorDialog, Boolean);
    };
    const enterColors = (light, dark) =>
      js(
        `document.querySelector('#unsolved-light-color').value = arguments[0];
      document.querySelector('#unsolved-dark-color').value = arguments[1];
      document.querySelector('#unicode-settings button[value=apply]').click();`,
        light,
        dark,
      );
    const color = () =>
      js(`window.ironLeanTest.renderEditor(); const icon = document.querySelector('#editor .lean-glyph-unsolved');
      return icon && getComputedStyle(icon).color;`);
    const expectColor = async (dark, value) => {
      await js('void window.ironLeanTest.appearance(arguments[0]);', dark);
      await eventually(
        'The live unsolved glyph uses the expected active palette color',
        color,
        (actual) => actual === value,
      );
    };
    await showColors();
    await capture('proof-decoration-settings');
    await enterColors(
      customProofColors.light.toLowerCase(),
      customProofColors.dark,
    );
    await eventually(
      'Custom colors are saved and visible after apply',
      colorDialog,
      (open) => !open,
    );
    await expectColor(false, 'rgb(96, 76, 180)');
    await capture('custom-proof-color-light');
    await expectColor(true, 'rgb(245, 173, 66)');
    await capture('custom-proof-color-dark');
    const colorRecord = await readFile(prefsFile, 'utf8');
    await showColors();
    await enterColors('red', customProofColors.dark);
    await eventually(
      'Invalid hex color shows an in-dialog error',
      () =>
        js(
          'return document.querySelector("#unicode-settings-error").textContent;',
        ),
      (value) => value.includes('#RRGGBB'),
    );
    assert.equal(await readFile(prefsFile, 'utf8'), colorRecord);
    assert.equal(await color(), 'rgb(245, 173, 66)');
    await enterColors('', '');
    await eventually(
      'Clearing overrides restores theme colors',
      colorDialog,
      (open) => !open,
    );
    await expectColor(true, 'rgb(77, 170, 252)');
    await expectColor(false, 'rgb(0, 95, 184)');
    console.log(
      'Native diagnostic gutter, proof delay, version guards and preferences passed.',
    );
  } else if (proofSettingsMode) {
    const dialogOpen = () =>
      js('return document.querySelector("#unicode-settings").open;');
    const openSettings = async () => {
      await eventually(
        'The Settings command is available',
        menu,
        (items) => items['app-settings'],
      );
      await dispatch('app-settings');
      await eventually('Editor settings opens', dialogOpen, Boolean);
    };
    const controls = () =>
      js(`const unsolved = document.querySelector('#show-unsolved');
      const style = document.querySelector('#accomplished-style');
      return { leader: document.querySelector('#unicode-leader').value, unsolved: unsolved.checked, style: style.value,
        light: document.querySelector('#unsolved-light-color').value, dark: document.querySelector('#unsolved-dark-color').value,
        unsolvedLabel: unsolved.labels[0].textContent.trim(), styleLabel: style.labels[0].textContent.trim() };`);
    await openSettings();
    if (process.argv.includes('--proof-settings-ax')) {
      execFileSync(
        '/usr/bin/swift',
        [
          fileURLToPath(new URL('./picker.swift', import.meta.url)),
          '--proof-settings-ax',
          String(app.pid),
        ],
        { stdio: 'inherit', timeout: 15_000 },
      );
    }
    if (proofSettingsMode === '--proof-decorations-invalid') {
      assert.equal(await readFile(prefsFile, 'utf8'), invalidProofSettings);
      assert.equal(
        await js(
          'return document.querySelector("#unicode-settings button[value=apply]").disabled;',
        ),
        true,
      );
      await js(
        'document.querySelector("#proof-edit-delay").value = ""; document.querySelector("#unicode-settings button[value=reset]").click();',
      );
      await eventually(
        'Explicit reset restores the whole record',
        dialogOpen,
        (open) => !open,
      );
      const restored = JSON.parse(await readFile(prefsFile, 'utf8'));
      assert.deepEqual(restored.unicode, defaultUnicodePreferences());
      assert.deepEqual(restored.proof, {
        showUnsolved: true,
        accomplished: 'double-checkmark',
        showDiagnosticGutter: true,
        editDelayMs: 750,
        unsolvedLightColor: null,
        unsolvedDarkColor: null,
      });
    } else {
      const current = await controls();
      assert.equal(current.leader, ';');
      assert.match(current.unsolvedLabel, /Show unsolved goals/);
      assert.match(current.styleLabel, /Goals accomplished/);
      if (proofSettingsMode === '--proof-decorations-reload') {
        assert.equal(current.style, 'circled-checkmark');
        assert.equal(current.unsolved, true);
        assert.equal(current.light, customProofColors.light);
        assert.equal(current.dark, customProofColors.dark);
        await js(
          'document.querySelector("#unicode-settings button[value=cancel]").click();',
        );
      } else {
        assert.equal(current.style, 'double-checkmark');
        assert.equal(current.unsolved, true);
        await js(
          'document.querySelector("#unicode-settings button[value=cancel]").click();',
        );
        const proofText =
          'example : True := by\n  skip\n\nexample : True := by\n  trivial\n';
        await js('window.ironLeanTest.replace(arguments[0]);', proofText);
        await start();
        const glyphs = () =>
          js(`window.ironLeanTest.renderEditor();
          return Array.from(document.querySelectorAll('#editor [class*="lean-glyph-"]')).map(node => node.className).join(' ');`);
        await eventually(
          'Real Lean 4.36 supplies both default proof glyphs',
          glyphs,
          (value) =>
            value.includes('lean-glyph-unsolved') &&
            value.includes('codicon-check-all'),
        );
        const session = await js('return window.ironLeanTest.serverSession();');
        const choose = (style, show) =>
          js(
            `document.querySelector('#accomplished-style').value = arguments[0];
          document.querySelector('#show-unsolved').checked = arguments[1];
          document.querySelector('#unicode-settings button[value=apply]').click();`,
            style,
            show,
          );
        const apply = async (style, show) => {
          await openSettings();
          await choose(style, show);
          await eventually(
            'Proof preferences are applied',
            dialogOpen,
            (open) => !open,
          );
        };
        for (const [style, icon] of [
          ['off', null],
          ['circled-checkmark', 'codicon-pass'],
          ['octopus', 'lean-glyph-octopus'],
          ['tada', 'lean-glyph-tada'],
          ['double-checkmark', 'codicon-check-all'],
        ]) {
          await apply(style, false);
          await eventually(
            `Proof glyph uses ${style} without showing unsolved`,
            glyphs,
            (value) =>
              !value.includes('lean-glyph-unsolved') &&
              (icon
                ? value.includes(icon)
                : !value.includes('lean-glyph-accomplished')),
          );
          if (icon)
            assert.equal(
              await js('return window.ironLeanTest.accomplishedHover();'),
              'Proof goals accomplished',
            );
          if (style === 'octopus' || style === 'circled-checkmark') {
            for (const dark of [true, false]) {
              await js(
                'void window.ironLeanTest.appearance(arguments[0]);',
                dark,
              );
              await eventually(
                'The requested appearance is active',
                () =>
                  js(
                    'return getComputedStyle(document.querySelector("#status-bar")).backgroundColor;',
                  ),
                (color) =>
                  color === (dark ? 'rgb(24, 24, 24)' : 'rgb(248, 248, 248)'),
              );
              await glyphs();
              await capture(`proof-${style}-${dark ? 'dark' : 'light'}`);
            }
          }
        }
        await dispatch('view-problems');
        await eventually(
          'Problems still exposes the unsolved goal',
          () =>
            js('return document.querySelector("#problem-rows").textContent;'),
          (value) => value.includes('unsolved goals'),
        );
        await js(`window.ironLeanTest.ignoreLiveDiagnostics = true;
          const range = {start: {line: 0,character: 0}, end: {line: 0,character: 1}};
          window.ironLeanTest.deliverDiagnostics({uri: window.ironLeanTest.tab().uri, version: window.ironLeanTest.proofProgress().wire,
          diagnostics: [{range, message:'unsolved goals', severity:1, leanTags:[1]}, {range, message:'Goals accomplished!', isSilent:true, leanTags:[2]}]});`);
        await eventually(
          'Hiding unsolved does not reveal a same-line accomplishment',
          glyphs,
          (value) => !/lean-glyph-(unsolved|accomplished)/.test(value),
        );
        await apply('circled-checkmark', true);
        await eventually(
          'Restoring preferences repaints the retained winning proof tag',
          glyphs,
          (value) =>
            value.includes('lean-glyph-unsolved') &&
            !value.includes('lean-glyph-accomplished'),
        );
        assert.equal(await clickFile('Sources é/Scratch.lean'), true);
        await eventually(
          'A different tab becomes active',
          () => js('return window.ironLeanTest.tab().relative;'),
          (value) => value.endsWith('Scratch.lean'),
        );
        assert.equal(await clickFile('Proof.lean'), true);
        await eventually(
          'Returning to the proof retains its filtered glyphs',
          glyphs,
          (value) =>
            value.includes('lean-glyph-unsolved') &&
            !value.includes('lean-glyph-accomplished'),
        );
        assert.equal(
          await js('return window.ironLeanTest.serverSession();'),
          session,
        );
        await openSettings();
        await js(
          `document.querySelector('#unsolved-light-color').value = arguments[0];
          document.querySelector('#unsolved-dark-color').value = arguments[1];
          document.querySelector('#unicode-settings button[value=apply]').click();`,
          customProofColors.light,
          customProofColors.dark,
        );
        await eventually(
          'Saved colors and proof style settle together',
          dialogOpen,
          (open) => !open,
        );
        const saved = await readFile(prefsFile, 'utf8');
        assert.deepEqual(JSON.parse(saved).proof, {
          showUnsolved: true,
          accomplished: 'circled-checkmark',
          showDiagnosticGutter: true,
          editDelayMs: 750,
          unsolvedLightColor: customProofColors.light,
          unsolvedDarkColor: customProofColors.dark,
        });
        assert.equal(JSON.parse(saved).unicode.leader, ';');
        await openSettings();
        const permission = (await stat(prefsHome)).mode & 0o777;
        await chmod(prefsHome, 0o500);
        try {
          await js(
            `document.querySelector('#unsolved-light-color').value = ''; document.querySelector('#unsolved-dark-color').value = '';`,
          );
          await choose('off', false);
          await eventually(
            'A failed write leaves a visible settings error',
            () =>
              js(
                'return !document.querySelector("#unicode-settings-error").hidden;',
              ),
            Boolean,
          );
          assert.equal(await readFile(prefsFile, 'utf8'), saved);
          assert.match(await glyphs(), /lean-glyph-unsolved/);
        } finally {
          await chmod(prefsHome, permission);
        }
        await js(
          'document.querySelector("#unicode-settings button[value=cancel]").click();',
        );
      }
    }
    console.log(`Native ${proofSettingsMode} acceptance passed.`);
  } else if (stickyOnly) {
    const body = [
      'def indentationHeader : Nat := by',
      ...Array(60).fill('  skip'),
      '  exact 1',
      '',
    ];
    const namespaceLine = body.length + 1;
    const text = [
      ...body,
      'namespace StickyNamespace',
      ...Array.from({ length: 60 }, (_, i) => `def item${i} := ${i}`),
      'end StickyNamespace',
      '',
      ...Array.from({ length: 65 }, (_, i) => `def outside${i} := ${i}`),
      '',
    ].join('\n');
    await js(
      'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(1, 2);',
      text,
    );
    const scroll = (line) =>
      js('window.ironLeanTest.scrollEditorTo(arguments[0]);', line);
    const headers = () =>
      js(
        `return Array.from(document.querySelectorAll('#editor .sticky-line-content')).map(node => node.textContent).join(' ');`,
      );
    await scroll(25);
    await eventually(
      'The stock indentation header pins without trust',
      headers,
      (value) => value.includes('indentationHeader'),
    );
    assert.equal(await js('return window.ironLeanTest.cursor().column;'), 2);
    assert.equal(
      await js(
        'return document.querySelector("#editor .sticky-line-number-inner")?.textContent.trim();',
      ),
      '1',
    );
    await scroll(namespaceLine + 25);
    await eventually(
      'An unindented namespace has no sticky header without Lean',
      headers,
      (value) => !value.includes('StickyNamespace'),
    );
    await start();
    await eventually(
      'The same unedited tab gains a sticky header from real Lean ranges',
      headers,
      (value) => value.includes('StickyNamespace'),
    );
    assert.equal(await js('return window.ironLeanTest.text();'), text);
    assert.equal(await js('return window.ironLeanTest.cursor().column;'), 2);
    if (screenshotDirectory) {
      for (const dark of [true, false]) {
        await js('void window.ironLeanTest.appearance(arguments[0]);', dark);
        await eventually(
          'The requested appearance is active',
          () =>
            js(
              'return getComputedStyle(document.querySelector("#status-bar")).backgroundColor;',
            ),
          (color) =>
            color === (dark ? 'rgb(24, 24, 24)' : 'rgb(248, 248, 248)'),
        );
        await capture(dark ? 'sticky-scroll-dark' : 'sticky-scroll-light');
      }
    }
    await js('document.querySelector("#editor .sticky-line-content").click();');
    await eventually(
      'Clicking the header navigates to its source line',
      () => js('return window.ironLeanTest.cursor().lineNumber;'),
      (value) => value === namespaceLine,
    );
    await scroll(namespaceLine + 25);
    await eventually('The namespace header is pinned again', headers, (value) =>
      value.includes('StickyNamespace'),
    );
    await js('return window.ironLeanTest.stop();');
    await eventually(
      'Stopping Lean clears the old syntax header without a document edit',
      headers,
      (value) => !value.includes('StickyNamespace'),
    );
    await scroll(25);
    await eventually(
      'Indentation sticky scroll remains available after stop',
      headers,
      (value) => value.includes('indentationHeader'),
    );
    assert.equal(await clickFile('Guide.md'), true);
    await eventually(
      'Markdown selection clears the previous file’s header',
      () =>
        js(
          `return { tab: window.ironLeanTest.tab().relative, headers: document.querySelector('#editor .sticky-widget-lines')?.textContent ?? '' };`,
        ),
      ({ tab, headers }) =>
        tab === 'Guide.md' && !headers.includes('indentationHeader'),
    );
    console.log(
      'Native Monaco sticky scroll, Lean folding, navigation, and lifecycle passed.',
    );
  } else if (markdownOnly) {
    await start();
    await eventually(
      'Lean still attaches with Markdown tabs open',
      () => js('return window.ironLeanTest.readyForLanguage();'),
      Boolean,
    );
    const session = await js('return window.ironLeanTest.serverSession();');
    for (const name of ['Guide.md', 'ProofNotes.lean4markdown']) {
      const uri = pathToFileURL(await realpath(join(project, name))).href;
      assert.equal(
        await js(
          'return window.ironLeanTest.tryDefinition(arguments[0]);',
          uri,
        ),
        false,
      );
      assert.equal(
        await js('return window.ironLeanTest.tab().relative;'),
        'Proof.lean',
      );
      const leanUri = pathToFileURL(
        await realpath(join(project, 'Sources é/Scratch.lean')),
      ).href;
      const jumpRange = {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 7 },
      };
      await js('window.ironLeanTest.definitionReply = arguments[0];', [
        { uri, range: jumpRange },
        { uri: leanUri, range: jumpRange },
      ]);
      await js(
        'void window.ironLeanTest.editorAction("editor.action.revealDefinition");',
      );
      await eventually(
        'The stock definition action skips Markdown and opens the Lean target',
        () => js('return window.ironLeanTest.tab().relative;'),
        (value) => value === 'Sources é/Scratch.lean',
      );
      assert.equal(await clickFile('Proof.lean'), true);
      await eventually(
        'The origin after definition is synchronized',
        () =>
          js(
            'return window.ironLeanTest.tab().relative === "Proof.lean" && window.ironLeanTest.readyForLanguage();',
          ),
        Boolean,
      );
      await js(
        `document.querySelector('#dismiss-operation-error').click();
        window.ironLeanTest.codeActionReply = (_method, params) => {
        const change = { range: { start: {line: 0,character: 0}, end: {line: 0,character: 0} }, newText: 'x' };
        return [{ title: 'Mixed target test', kind: 'quickfix', edit: { changes: { [params.textDocument.uri]: [change], [arguments[0]]: [change] } } }];
      };`,
        uri,
      );
      await js(
        'void window.ironLeanTest.editorAction("editor.action.quickFix");',
      );
      await eventually(
        'The mixed action appears in Monaco',
        () =>
          js(`const item = Array.from(document.querySelectorAll('.action-widget .monaco-list-row.action')).find(row => row.textContent.includes('Mixed target test'));
        if (!item) return false; item.click(); return true;`),
        Boolean,
      );
      await eventually(
        'The mixed edit is refused before preview',
        operationError,
        (value) =>
          value.includes('Lean source files') ||
          value.includes('read-only or has changed'),
      );
      assert.equal(await js('return window.ironLeanTest.text();'), source);
      assert.equal(
        await js(
          'return document.querySelector("#workspace-edit-preview").open;',
        ),
        false,
      );
    }
    assert.equal(await clickFile('Notes.markdown'), true);
    await eventually(
      'Markdown can be selected with an active Lean session',
      () => js('return window.ironLeanTest.tab().relative;'),
      (value) => value === 'Notes.markdown',
    );
    assert.equal((await menu())['lean-restart'], true);
    assert.equal(
      await js('return document.querySelector("#infoview").hidden;'),
      true,
    );
    await js('window.ironLeanTest.replace("# Edited");');
    await dispatch('file-close-editor');
    await eventually(
      'Markdown can close during checking',
      () => js('return document.querySelector("#unsaved").open;'),
      Boolean,
    );
    await js(
      'document.querySelector("#unsaved button[value=discard]").click();',
    );
    await eventually(
      'The proof session survives the Markdown round trip',
      () => js('return window.ironLeanTest.readyForLanguage();'),
      Boolean,
    );
    assert.equal(
      await js('return window.ironLeanTest.serverSession();'),
      session,
    );
    const traffic = await js('return window.ironLeanTest.documentTraffic;');
    assert.ok(traffic.some(({ method }) => method === 'textDocument/didOpen'));
    assert.ok(traffic.every(({ uri }) => uri.endsWith('.lean')));
    console.log(
      'Native Markdown editing, Lean fences, guarded saves, and proof boundaries passed.',
    );
  } else if (trustModalOnly) {
    assert.equal(await trustOpen(), false);
    assert.equal(
      await js('return window.ironLeanTest.trustState();'),
      'deferred',
    );
    assert.equal(
      await js(
        'return document.querySelector("#editor").contains(document.activeElement);',
      ),
      true,
    );
    await js(
      'window.ironLeanTest.replace(arguments[0]);',
      '-- editable without trusting\n',
    );
    await dispatch('file-save');
    await eventually(
      'An untrusted file can still be saved',
      () => readFile(join(project, 'Proof.lean'), 'utf8'),
      (value) => value === '-- editable without trusting\n',
    );
    assert.equal(await clickFile('Sources é/Scratch.lean'), true);
    await eventually(
      'A different editable file opens without prompting again',
      () => js('return window.ironLeanTest.tab().relative;'),
      (value) => value.endsWith('Scratch.lean'),
    );
    assert.equal(await trustOpen(), false);
    assert.doesNotMatch((await state()).output, /lake serve/);
    await start();
    await eventually(
      'Approving the reopened modal starts Lean once',
      () => js('return window.ironLeanTest.readyForLanguage();'),
      Boolean,
    );
    assert.equal(
      await js('return window.ironLeanTest.trustState();'),
      'trusted',
    );
    const replacement = join(sandbox, 'Another Lake project');
    await mkdir(replacement);
    for (const name of ['lean-toolchain', 'lakefile.toml', 'Proof.lean'])
      await copyFile(join(fixture, name), join(replacement, name));
    await writeFile(
      join(replacement, 'Other.lean'),
      'example : True := trivial\n',
    );
    await js(
      'return window.ironLeanTest.openProject(arguments[0]);',
      replacement,
    );
    assert.equal(await trustOpen(), false);
    await js(`window.ironLeanTest.beforeFileActivation = (relative) => new Promise((resolve, reject) => {
      if (relative === 'Proof.lean') window.ironLeanTest.releaseFirstTrustRead = resolve;
      else window.ironLeanTest.failSecondTrustRead = () => reject(new Error('The newer file read failed.'));
    });`);
    assert.equal(await clickFile('Proof.lean'), true);
    await eventually(
      'The first read is held before selecting a tab',
      () => js('return !!window.ironLeanTest.releaseFirstTrustRead;'),
      Boolean,
    );
    assert.equal(await clickFile('Other.lean'), true);
    await eventually(
      'A newer activation also waits',
      () => js('return !!window.ironLeanTest.failSecondTrustRead;'),
      Boolean,
    );
    await js('window.ironLeanTest.releaseFirstTrustRead();');
    await eventually(
      'The first editable file is admitted in the background',
      () =>
        js(
          'return !!document.querySelector(`#tabs button[aria-label="Proof.lean"]`);',
        ),
      Boolean,
    );
    assert.equal(await trustOpen(), false);
    await js(
      'window.ironLeanTest.beforeFileActivation = undefined; window.ironLeanTest.failSecondTrustRead();',
    );
    await eventually(
      'A replacement project asks for trust even after the newer read fails',
      trustOpen,
      Boolean,
    );
    assert.equal(
      await js('return window.ironLeanTest.tab().relative;'),
      'Proof.lean',
    );
    assert.equal(
      await js('return window.ironLeanTest.trustState();'),
      'offered',
    );
    await js('document.querySelector("#defer-trust").click();');
    console.log(
      'Native first-file trust modal, deferral, explicit approval, and replacement passed.',
    );
  } else if (saveDefaultsOnly) {
    const proof = join(project, 'Proof.lean');
    const scratch = join(project, 'Sources é/Scratch.lean');
    const text = () => js('return window.ironLeanTest.text();');
    const replace = (value) =>
      js('window.ironLeanTest.replace(arguments[0]);', value);
    const act = (id) =>
      js('void window.ironLeanTest.editorAction(arguments[0]);', id);
    const holdSave = () =>
      js(`window.ironLeanTest.releaseSave = undefined;
      window.ironLeanTest.beforeSave = () => new Promise(resolve => { window.ironLeanTest.releaseSave = resolve; });`);
    const held = () =>
      eventually(
        'The first native write is held',
        () => js('return !!window.ironLeanTest.releaseSave;'),
        Boolean,
      );
    const release = () =>
      js(
        'window.ironLeanTest.beforeSave = undefined; window.ironLeanTest.releaseSave();',
      );
    const diskText = (file, expected) =>
      eventually(
        `The guarded write updates ${file.slice(file.lastIndexOf('/') + 1)}`,
        () => readFile(file, 'utf8'),
        (value) => value === expected,
      );
    assert.equal(source, 'def baseline : Nat := 1\r\n');
    assert.equal((await fileMenu())[1], false);
    const original = 'def kept : Nat := 0\r\ndef saved : Nat := 1  \r\n \r\n';
    const normalized = 'def kept : Nat := 0\ndef saved : Nat := 1\n';
    await replace(original);
    await holdSave();
    await dispatch('file-save');
    await held();
    await js('window.ironLeanTest.position(2, 23);');
    assert.equal(await clickFile('Sources é/Scratch.lean'), true);
    await eventually(
      'The other tab is active while Proof saves',
      () => js('return window.ironLeanTest.tab().relative;'),
      (value) => value.endsWith('Scratch.lean'),
    );
    await release();
    await diskText(proof, normalized);
    assert.equal(await clickFile('Proof.lean'), true);
    await eventually(
      'Save updates the unchanged background buffer',
      text,
      (value) => value === normalized,
    );
    await eventually(
      'The restored caret is mapped to the trimmed line',
      () => js('return window.ironLeanTest.cursor();'),
      (value) => value.lineNumber === 2 && value.column === 21,
    );
    await act('undo');
    await eventually(
      'Undo restores both CRLF and original whitespace',
      text,
      (value) => value === original,
    );
    assert.equal((await fileMenu())[1], true);
    await act('redo');
    await eventually(
      'Redo restores the saved LF snapshot',
      text,
      (value) => value === normalized,
    );

    await replace('def saved : Nat := 2  ');
    await holdSave();
    await dispatch('file-save');
    await held();
    const newer = 'def saved : Nat := 3  ';
    await replace(newer);
    await release();
    await diskText(proof, 'def saved : Nat := 2\n');
    assert.equal(await text(), newer);
    assert.equal((await fileMenu())[1], true);
    assert.equal(await clickFile('Sources é/Scratch.lean'), true);
    await replace('def savedScratch : Nat := 4  ');
    await dispatch('file-save-all');
    await diskText(proof, 'def saved : Nat := 3\n');
    await diskText(scratch, 'def savedScratch : Nat := 4\n');

    await replace('def savedScratch : Nat := 5  ');
    assert.equal(await clickFile('Proof.lean'), true);
    await replace('def saved : Nat := 8  ');
    await holdSave();
    await dispatch('file-save-all');
    await held();
    await replace('def saved : Nat := 9  ');
    await release();
    await diskText(proof, 'def saved : Nat := 8\n');
    await eventually(
      'Save All refuses to continue after a newer edit',
      status,
      (value) => value.includes('Newer edits remain unsaved'),
    );
    assert.equal(
      await readFile(scratch, 'utf8'),
      'def savedScratch : Nat := 4\n',
    );
    assert.equal(await text(), 'def saved : Nat := 9  ');
    await replace('def saved : Nat := 6  ');
    await holdSave();
    await dispatch('file-save-all');
    await held();
    await dispatch('file-close-editor');
    await eventually(
      'Close owns the transition while the first write is still held',
      menu,
      (items) => !items['file-open-project'],
    );
    await release();
    await diskText(proof, 'def saved : Nat := 6\n');
    await eventually(
      'Close returns to the unsaved second tab',
      () => js('return window.ironLeanTest.tab().relative;'),
      (value) => value.endsWith('Scratch.lean'),
    );
    assert.equal(
      await readFile(scratch, 'utf8'),
      'def savedScratch : Nat := 4\n',
    );
    assert.equal(await text(), 'def savedScratch : Nat := 5  ');
    await replace('def savedScratch : Nat := 4  \n');
    await writeFile(scratch, 'def external : Nat := 7\n');
    await dispatch('file-save');
    await eventually(
      'A changed disk revision rejects a would-be normalized no-op',
      operationError,
      (value) => value.includes('Could not save'),
    );
    assert.equal(await text(), 'def savedScratch : Nat := 4  \n');
    assert.equal(await readFile(scratch, 'utf8'), 'def external : Nat := 7\n');
    console.log(
      'Native Lean save whitespace, caret, undo, guard, and transition tests passed.',
    );
  } else if (editorDefaultsOnly) {
    const text = () => js('return window.ironLeanTest.text();');
    const act = (id) =>
      js('void window.ironLeanTest.editorAction(arguments[0]);', id);
    const replace = (value, column = 1) =>
      js(
        'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(1, arguments[1]);',
        value,
        column,
      );
    await replace("!foo'", 3);
    const options = await js('return window.ironLeanTest.leanEditorOptions();');
    assert.equal(options.tabSize, 2);
    assert.equal(options.insertSpaces, true);
    assert.equal(options.quickSuggestionsDelay, 200);
    assert.ok(
      options.wordSeparators.includes('⟨⟩') &&
        !options.wordSeparators.includes("'"),
    );
    assert.equal(options.word, "foo'");
    assert.equal(await clickFile('Sources é/Scratch.lean'), true);
    await eventually(
      'The existing four-space source opens untouched',
      text,
      (value) => value === 'example : True := by\n    trivial\n',
    );
    assert.equal(
      (await js('return window.ironLeanTest.leanEditorOptions();')).tabSize,
      2,
    );
    assert.equal(await clickFile('Proof.lean'), true);
    await replace('trivial');
    await act('editor.action.commentLine');
    await eventually(
      'The stock line comment uses Lean syntax',
      text,
      (value) => value === '-- trivial',
    );
    await act('editor.action.commentLine');
    await eventually(
      'The line comment toggles cleanly',
      text,
      (value) => value === 'trivial',
    );
    await js('window.ironLeanTest.selectColumns(1, 8);');
    await act('editor.action.blockComment');
    await eventually(
      'The stock block comment uses Lean delimiters',
      text,
      (value) => value.startsWith('/-') && value.endsWith('-/'),
    );
    await act('editor.action.blockComment');
    await eventually(
      'The block comment toggles cleanly',
      text,
      (value) => value === 'trivial',
    );
    for (const [open, close] of [
      ['(', ')'],
      ['⟨', '⟩'],
    ]) {
      await replace('');
      await type(open);
      assert.equal(await text(), open + close);
    }
    for (const prefix of ['', 's!', 'f!', 'm!']) {
      await replace(prefix, prefix.length + 1);
      await type('"');
      assert.equal(await text(), `${prefix}""`);
      assert.equal(
        (await js('return window.ironLeanTest.cursor();')).column,
        prefix.length + 2,
      );
      await type('"');
      assert.equal(await text(), `${prefix}""`);
      assert.equal(
        (await js('return window.ironLeanTest.cursor();')).column,
        prefix.length + 3,
      );
    }
    await replace('value');
    await js('window.ironLeanTest.selectColumns(1, 6);');
    await type('"');
    assert.equal(await text(), '"value"');
    await replace('  · exact h', 12);
    await js('window.ironLeanTest.type("\\n");');
    await eventually(
      'Enter below a Lean tactic bullet indents by two spaces',
      text,
      (value) => value === '  · exact h\n    ',
    );
    await replace('');
    await type('\\^{A}');
    await eventually(
      'Braces inside an abbreviation convert as literal input',
      text,
      (value) => value === 'Â',
    );
    await act('undo');
    await eventually(
      'Undo restores the literal braced abbreviation',
      text,
      (value) => value === '\\^{A}',
    );
    await replace('');
    await type('(');
    assert.equal(await text(), '()');

    async function preferences(leader, enabled = true) {
      await dispatch('app-settings');
      await eventually(
        'Unicode settings open',
        () => js('return document.querySelector("#unicode-settings").open;'),
        Boolean,
      );
      await js(
        `document.querySelector('#unicode-leader').value = arguments[0];
        document.querySelector('#unicode-enabled').checked = arguments[1];
        document.querySelector('#unicode-translations').value = '{"zeditor":"⊕"}';
        document.querySelector('#unicode-settings button[value=apply]').click();`,
        leader,
        enabled,
      );
      await eventually(
        'Saved Unicode settings are active',
        () => js('return !document.querySelector("#unicode-settings").open;'),
        Boolean,
      );
    }
    await preferences('(');
    await replace('');
    await type('(');
    assert.equal(await text(), '(');
    await type('zeditor');
    await eventually(
      'An opener can be the Unicode leader',
      text,
      (value) => value === '⊕',
    );
    await act('undo');
    await eventually(
      'Undo restores the opener leader',
      text,
      (value) => value === '(zeditor',
    );
    await preferences(')');
    await replace('');
    await type('(');
    assert.equal(await text(), '()');
    await type(')zeditor');
    await eventually(
      'A closer leader is inserted instead of overtyped',
      text,
      (value) => value === '(⊕)',
    );
    await act('undo');
    await eventually(
      'Undo keeps both the closer leader and original closer',
      text,
      (value) => value === '()zeditor)',
    );
    await replace('  (\n    \n  )');
    await js('window.ironLeanTest.position(3, 3);');
    await type(')zeditor');
    await eventually(
      'The configured leader remains literal before an indented closer',
      text,
      (value) => value === '  (\n    \n  ⊕)',
    );
    await preferences(')', false);
    await replace('');
    await type('()');
    assert.equal(await text(), '()');
    assert.equal(await js('return window.ironLeanTest.cursor().column;'), 3);
    console.log(
      'Native Lean typing defaults, comments, and Unicode pairing passed.',
    );
  } else if (rpcBurstOnly) {
    await start();
    const ready = () =>
      js(
        'return window.ironLeanTest.readyForLanguage() && window.ironLeanTest.leanAvailable();',
      );
    const sequence = Array.from({ length: 600 }, (_, index) => index);
    await eventually('The first connection is ready', ready, Boolean);
    await js('window.ironLeanTest.queueRpcBurst(600);');
    const first = await eventually(
      'A queued response settles behind 600 notifications before its deadline',
      () => js('return window.ironLeanTest.rpcBurst;'),
      ({ ok, error }) => ok || error,
    );
    assert.equal(first.error, undefined);
    assert.equal(first.deliveredAtSettlement, sequence.length);
    assert.deepEqual(first.sequence, sequence);
    await js(`window.ironLeanTest.queueRpcBurst(600, true);
      window.ironLeanTest.retiredBurst = window.ironLeanTest.rpcBurst;
      return window.ironLeanTest.stop();`);
    await start();
    await eventually(
      'A new connection is ready on the reused scheduler',
      ready,
      Boolean,
    );
    await js('window.ironLeanTest.queueRpcBurst(600);');
    const current = await eventually(
      'The new connection delivers its own queue in order',
      () => js('return window.ironLeanTest.rpcBurst;'),
      ({ ok, error }) => ok || error,
    );
    assert.notEqual(current.session, first.session);
    assert.equal(current.error, undefined);
    assert.equal(current.deliveredAtSettlement, sequence.length);
    assert.deepEqual(current.sequence, sequence);
    const retired = await js('return window.ironLeanTest.retiredBurst;');
    assert.deepEqual(retired.sequence, []);
    assert.equal(retired.ok, undefined);
    assert.match(retired.error, /disposed/i);
    console.log('Native JSON-RPC ordered burst and retirement passed.');
  } else if (foldingOnly) {
    // The gutter retry test counts this consumer's requests. Sticky Scroll
    // exercises its own shared-provider requests in --sticky-scroll.
    await js('window.ironLeanTest.useFoldingGutterOnly();');
    const text =
      'import Init.Prelude\nimport Init.Data.Nat.Basic\n\n/-! Folding fixture.\nA module comment.\n-/\nnamespace FoldingFixture\n\nexample : True := by\n  trivial\n\nend FoldingFixture\n';
    const regions = () => js('return window.ironLeanTest.foldingRegions();');
    const complete = (delta = 0) =>
      js(
        `window.ironLeanTest.deliverProgress({
      textDocument: { uri: window.ironLeanTest.tab().uri, version: window.ironLeanTest.proofProgress().wire + arguments[0] },
      processing: [],
    });`,
        delta,
      );
    const act = (id) =>
      js('void window.ironLeanTest.editorAction(arguments[0]);', id);
    await js(
      `window.ironLeanTest.foldingCalls = 0;
       window.ironLeanTest.foldingReplies = [];
       if (arguments[1]) window.ironLeanTest.foldingWire = [];
      window.ironLeanTest.ignoreLiveProgress = !arguments[1];
      window.ironLeanTest.annotationRequest = (method, params, signal, send) => {
        // Keep the live folding probe limited to the folding RPC.
        if (method !== 'textDocument/foldingRange') return arguments[1] ? [] : send();
        if (arguments[1]) {
          return send().then(reply => {
            window.ironLeanTest.foldingReplies.push(reply); return reply;
          }, error => {
            window.ironLeanTest.foldingReplies.push(String(error)); throw error;
          });
        }
        if (!params.textDocument.uri.endsWith('/Proof.lean')) return [];
        const call = ++window.ironLeanTest.foldingCalls;
        if (window.ironLeanTest.holdNextFold) {
          window.ironLeanTest.holdNextFold = false;
          return new Promise(resolve => { window.ironLeanTest.releaseOldFold = resolve; });
        }
        if (call <= 2 || window.ironLeanTest.timeoutNextFold) return new Promise((_, reject) => signal.addEventListener('abort', () => {
          window.ironLeanTest.timeoutNextFold = false;
          if (signal.reason.name === 'TimeoutError') window.ironLeanTest.foldingTimeouts = (window.ironLeanTest.foldingTimeouts ?? 0) + 1;
          reject(signal.reason);
        }, { once: true }));
        return [{ startLine: 0, endLine: 1, kind: 'imports' }, { startLine: 3, endLine: 5, kind: 'comment' },
          { startLine: 6, endLine: 11, kind: 'region' }, { startLine: 8, endLine: 9, kind: 'region' }];
      };
      window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(1, 1);`,
      text,
      liveFolding,
    );
    await start();
    if (!liveFolding) {
      await eventually(
        'The first request times out while the worker is still checking',
        () => js('return window.ironLeanTest.foldingTimeouts;'),
        (count) => count === 1,
      );
      await complete(-1);
      await delay(2_500);
      assert.equal(await js('return window.ironLeanTest.foldingCalls;'), 1);
      await complete();
      await eventually(
        'The original request and its one retry both time out',
        () => js('return window.ironLeanTest.foldingTimeouts;'),
        (count) => count === 2,
      );
      await eventually(
        'Both timeouts leave indentation folding available',
        regions,
        (items) =>
          items.some(({ kind, start }) => !kind && start === 9) &&
          !items.some(({ kind }) => kind === 'imports'),
      );
      await delay(2_500);
      assert.equal(await js('return window.ironLeanTest.foldingCalls;'), 2);
      await js('window.ironLeanTest.replace(arguments[0]);', text);
    }
    await eventually(
      'The stock folding model receives the non-indented imports and comment ranges',
      async () => ({
        items: await regions(),
        replies: await js('return window.ironLeanTest.foldingReplies;'),
        wire: await js('return window.ironLeanTest.foldingWire;'),
        ...(await state()),
      }),
      ({ items }) =>
        items.some(
          ({ kind, start, end }) =>
            kind === 'imports' && start === 1 && end === 2,
        ) && items.some(({ kind, start }) => kind === 'comment' && start === 4),
    );
    if (liveFolding) {
      assert.equal(
        await js(`const tester = window.ironLeanTest;
        const first = tester.foldingWire.find(({sent}) => sent);
        return Array.isArray(tester.foldingReplies[0]) && tester.foldingWire.some(({received}) => received?.id === first?.sent.id && Array.isArray(received.result));`),
        true,
      );
    }
    await act('editor.fold');
    await eventually(
      'The non-indented import span collapses',
      regions,
      (items) =>
        items.some(({ kind, collapsed }) => kind === 'imports' && collapsed),
    );
    await js('window.ironLeanTest.renderEditor();');
    await capture('lean-folding-imports');
    assert.equal(await js('return window.ironLeanTest.text();'), text);
    const caret = await js('return window.ironLeanTest.cursor();');
    assert.equal(await clickFile('Sources é/Scratch.lean'), true);
    await eventually(
      'A different tab is active',
      () => js('return window.ironLeanTest.tab().relative;'),
      (value) => value.endsWith('Scratch.lean'),
    );
    assert.equal(await clickFile('Proof.lean'), true);
    await eventually(
      'Returning to Proof preserves the collapsed imports',
      regions,
      (items) =>
        items.some(({ kind, collapsed }) => kind === 'imports' && collapsed),
    );
    assert.deepEqual(await js('return window.ironLeanTest.cursor();'), caret);
    await act('editor.unfold');
    await eventually(
      'The imports expand without changing text',
      regions,
      (items) =>
        items.some(({ kind, collapsed }) => kind === 'imports' && !collapsed),
    );
    if (!liveFolding) {
      const before = await js('return window.ironLeanTest.foldingCalls;');
      await js(
        `window.ironLeanTest.beforeDocumentSync = () => new Promise(resolve => { window.ironLeanTest.releaseFoldSync = resolve; });
        window.ironLeanTest.replace(arguments[0]);`,
        `${text}-- new version\n`,
      );
      await eventually(
        'The edited document write is held',
        () => js('return !!window.ironLeanTest.releaseFoldSync;'),
        Boolean,
      );
      await delay(2_500);
      await complete();
      await delay(2_500);
      assert.equal(
        await js('return window.ironLeanTest.foldingCalls;'),
        before,
      );
      await js(
        'window.ironLeanTest.beforeDocumentSync = undefined; window.ironLeanTest.releaseFoldSync();',
      );
      await eventually(
        'The synchronized edited document requests new ranges',
        () => js('return window.ironLeanTest.foldingCalls;'),
        (calls) => calls > before,
      );
      await js(
        `window.ironLeanTest.holdNextFold = true;
        window.ironLeanTest.replace(arguments[0]);`,
        `${text}-- old fold reply\n`,
      );
      await eventually(
        'The previous-version fold reply is held',
        () => js('return !!window.ironLeanTest.releaseOldFold;'),
        Boolean,
      );
      await js(
        `window.ironLeanTest.replace(arguments[0]);
        window.ironLeanTest.releaseOldFold([{ startLine: 0, endLine: 10, kind: 'imports' }]);`,
        `${text}-- newest fold version\n`,
      );
      await eventually(
        'Only the current import range can be installed after the old reply',
        regions,
        (items) =>
          items.some(
            ({ kind, start, end }) =>
              kind === 'imports' && start === 1 && end === 2,
          ) && !items.some(({ kind, end }) => kind === 'imports' && end === 11),
      );
      await js(
        `window.ironLeanTest.timeoutNextFold = true;
        window.ironLeanTest.replace(arguments[0]);`,
        `${text}-- tab-return version\n`,
      );
      await eventually(
        'The first query for the tab-return version times out',
        () => js('return window.ironLeanTest.foldingTimeouts;'),
        (count) => count === 3,
      );
      assert.equal(await clickFile('Sources é/Scratch.lean'), true);
      await eventually(
        'Scratch is selected before returning to Proof',
        () => js('return window.ironLeanTest.tab().relative;'),
        (value) => value.endsWith('Scratch.lean'),
      );
      assert.equal(await clickFile('Proof.lean'), true);
      await eventually(
        'The normal tab-return query installs the imports',
        regions,
        (items) =>
          items.some(
            ({ kind, start, end }) =>
              kind === 'imports' && start === 1 && end === 2,
          ),
      );
      const afterReturn = await js('return window.ironLeanTest.foldingCalls;');
      await complete();
      await delay(2_500);
      assert.equal(
        await js('return window.ironLeanTest.foldingCalls;'),
        afterReturn,
      );
    }
    await js('return window.ironLeanTest.stop();');
    await js(
      'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(1, 1);',
      'def indentFixture : Nat := by\n  exact 1\n',
    );
    await eventually(
      'A new indentation fold is available after stop',
      regions,
      (items) =>
        items.some(({ start, end, kind }) => start === 1 && end >= 2 && !kind),
    );
    await act('editor.fold');
    await eventually(
      'The standalone indentation fold collapses',
      regions,
      (items) => items.some(({ start, collapsed }) => start === 1 && collapsed),
    );
    console.log(
      'Native Lean folding, retry, tab state, and indentation fallback passed.',
    );
  } else if (annotationsOnly) {
    const text =
      'def identityTest (x : α) := x\ndef shadowTest (a : Nat) : Nat := (fun a => a + 1) a\ndef tally (left right : Nat) : Nat := left + right\n#check tally 1 \n';
    const signature = () =>
      js(
        `return Array.from(document.querySelectorAll('.parameter-hints-widget.visible')).map(node => node.textContent).join(' ');`,
      );
    const rendered = () =>
      js(
        `window.ironLeanTest.renderEditor();
        return document.querySelector('#editor .view-lines')?.textContent ?? '';`,
      );
    const act = (id) =>
      js('void window.ironLeanTest.editorAction(arguments[0]);', id);
    await js(
      `window.ironLeanTest.annotationLog = [];
      window.ironLeanTest.annotationRequest = async (method, params, _signal, send) => {
        const entry = { method, params }; window.ironLeanTest.annotationLog.push(entry);
        if (method === 'textDocument/signatureHelp' && params.context.triggerKind === 2) {
          entry.reply = window.ironLeanTest.annotationLog.find(item => item.method === method && item.reply)?.reply;
          return entry.reply;
        }
        if (!arguments[1]) {
          if (method === 'textDocument/signatureHelp') entry.reply = { activeSignature: 0, signatures: [{ label: '(right : Nat) → Nat' }] };
          if (method === 'textDocument/inlayHint') entry.reply = [{ kind: 2, position: { line: 0, character: 16 }, label: ' {α}' }];
          if (method === 'textDocument/documentHighlight') {
            entry.reply = params.position.line === 1 ? [16, 51].map(character => ({kind: 1, range: {start: { line: 1, character }, end: { line: 1, character: character + 1 }}})) : [];
          }
          return entry.reply;
        }
        entry.reply = await send(); return entry.reply;
      };
       window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(4, 15);`,
      text,
      liveAnnotations,
    );
    await start();
    await eventually(
      'The live provider is ready',
      () =>
        js(
          'return window.ironLeanTest.readyForLanguage() && window.ironLeanTest.leanAvailable();',
        ),
      Boolean,
    );
    await act('editor.action.triggerParameterHints');
    await eventually(
      'Lean’s signature is visible in the stock widget',
      async () => ({
        widget: await signature(),
        requests: await js(
          'return window.ironLeanTest.annotationLog.slice(-12);',
        ),
        ...(await state()),
      }),
      ({ widget }) => widget.includes('right'),
    );
    await rendered();
    await capture('lean-signature-help');
    await js('void window.ironLeanTest.editorCommand("closeParameterHints");');
    await eventually(
      'The explicitly invoked widget closes',
      signature,
      (value) => !value,
    );
    const checkTypedSpace = async () => {
      await js(`window.ironLeanTest.position(4, 15);
      window.ironLeanTest.beforeDocumentSync = () => new Promise(resolve => { window.ironLeanTest.releaseHintSync = resolve; });
      window.ironLeanTest.type(' ');`);
      await eventually(
        'The typed space’s didChange acknowledgement is held',
        () => js('return !!window.ironLeanTest.releaseHintSync;'),
        Boolean,
      );
      await delay(250);
      assert.equal(
        await js(
          'return window.ironLeanTest.annotationLog.some(({method, params}) => method === "textDocument/signatureHelp" && params.context.triggerKind === 2);',
        ),
        false,
      );
      await js(
        'window.ironLeanTest.beforeDocumentSync = undefined; window.ironLeanTest.releaseHintSync();',
      );
      await eventually(
        'The typed space shows the signature after synchronization',
        async () => ({
          widget: await signature(),
          requests: await js(
            'return window.ironLeanTest.annotationLog.filter(({method}) => method === "textDocument/signatureHelp");',
          ),
          status: await status(),
        }),
        ({ widget }) => widget.includes('right'),
      );
      await eventually(
        'The request uses Lean’s advertised trigger character',
        () =>
          js(
            'return window.ironLeanTest.annotationLog.some(({method, params}) => method === "textDocument/signatureHelp" && params.context.triggerCharacter === " ");',
          ),
        Boolean,
      );
    };
    await eventually(
      'The inferred implicit argument is rendered as an inlay',
      async () => ({
        text: await rendered(),
        layout: await js('return window.ironLeanTest.renderEditor();'),
        requests: await js(
          'return window.ironLeanTest.annotationLog.filter(({method}) => method === "textDocument/inlayHint").slice(-3);',
        ),
        status: await status(),
      }),
      ({ text }) => text.includes('{α}'),
    );
    await js('window.ironLeanTest.position(2, 17);');
    await eventually(
      'Lean returns occurrences for the outer binder only',
      () =>
        js(
          `return window.ironLeanTest.annotationLog.filter(({method, params}) => method === 'textDocument/documentHighlight' && params.position.line === 1).at(-1)?.reply;`,
        ),
      (reply) => Array.isArray(reply) && reply.length === 2,
    );
    await eventually(
      'Monaco renders both Lean occurrences',
      () =>
        js(
          'window.ironLeanTest.renderEditor(); return document.querySelectorAll("#editor .wordHighlightText").length;',
        ),
      (count) => count === 2,
    );
    if (screenshotDirectory) {
      for (const dark of [true, false]) {
        await js('void window.ironLeanTest.appearance(arguments[0]);', dark);
        await eventually(
          'The stock editor uses the requested appearance',
          () =>
            js(
              'return getComputedStyle(document.querySelector("#status-bar")).backgroundColor;',
            ),
          (color) =>
            color === (dark ? 'rgb(24, 24, 24)' : 'rgb(248, 248, 248)'),
        );
        await rendered();
        const hintColor =
          await js(`const label = Array.from(document.querySelectorAll('#editor .view-lines span')).find(node => !node.children.length && node.textContent.includes('{α}'));
          return label && getComputedStyle(label).color;`);
        assert.equal(
          hintColor,
          dark ? 'rgb(204, 204, 204)' : 'rgb(59, 59, 59)',
        );
        await capture(
          dark ? 'lean-annotations-dark' : 'lean-annotations-light',
        );
      }
    }
    await checkTypedSpace();
    await js(
      'window.ironLeanTest.retiredHintRefresh = window.ironLeanTest.captureInlayRefresh();',
    );
    await js('return window.ironLeanTest.stop();');
    await eventually(
      'Stopping Lean clears old hints and occurrence decorations',
      () =>
        js(
          `window.ironLeanTest.renderEditor(); return !document.querySelector('#editor .wordHighlightText') && !document.querySelector('#editor .view-lines').textContent.includes('{α}');`,
        ),
      Boolean,
    );
    await js(`window.ironLeanTest.hintQueries = 0;
      window.ironLeanTest.annotationRequest = (method, _params, _signal, send) => {
        if (method !== 'textDocument/inlayHint') return send();
        const query = ++window.ironLeanTest.hintQueries;
        if (query === 1 || window.ironLeanTest.holdRefreshQuery) {
          window.ironLeanTest.holdRefreshQuery = false;
          return new Promise(resolve => { window.ironLeanTest.releaseHintQuery = resolve; });
        }
        return [{ position: { line: 0, character: 16 }, label: window.ironLeanTest.refreshLabel, kind: 2 }];
      };
      window.ironLeanTest.refreshLabel = 'FRESH_HINT';`);
    await start();
    await eventually(
      'The first range in the new session is pending',
      () => js('return !!window.ironLeanTest.releaseHintQuery;'),
      Boolean,
    );
    assert.doesNotMatch(await rendered(), /\{α\}/);
    await js(`window.ironLeanTest.retiredHintRefresh();
      window.ironLeanTest.liveHintRefresh = window.ironLeanTest.captureInlayRefresh();
      window.ironLeanTest.liveHintRefresh();
      window.ironLeanTest.releaseHintQuery([]);`);
    await eventually(
      'A refresh during the first empty query renders the new hint',
      rendered,
      (value) => value.includes('FRESH_HINT'),
    );
    await js(`window.ironLeanTest.holdRefreshQuery = true;
      window.ironLeanTest.releaseHintQuery = undefined;
      window.ironLeanTest.liveHintRefresh();`);
    await eventually(
      'A later batch is pending without its listener',
      () => js('return !!window.ironLeanTest.releaseHintQuery;'),
      Boolean,
    );
    await js(`window.ironLeanTest.refreshLabel = 'NEWEST_HINT';
      window.ironLeanTest.liveHintRefresh();
      window.ironLeanTest.releaseHintQuery([]);`);
    await eventually(
      'A refresh during a later batch is also delivered',
      rendered,
      (value) => value.includes('NEWEST_HINT') && !value.includes('FRESH_HINT'),
    );
    assert.equal(
      await js(`const before = window.ironLeanTest.acceptedInlayRefreshes;
      window.ironLeanTest.retiredHintRefresh();
      return window.ironLeanTest.acceptedInlayRefreshes === before;`),
      true,
    );
    await js(`window.ironLeanTest.restoreHintRanges = window.ironLeanTest.splitVisibleHintRanges();
      window.ironLeanTest.heldNewRanges = [];
      window.ironLeanTest.annotationRequest = (method, params, _signal, send) => {
        if (method !== 'textDocument/inlayHint') return send();
        if (window.ironLeanTest.editedInlayBatch) return new Promise(resolve => window.ironLeanTest.heldNewRanges.push(resolve));
        if (params.range.start.line === 0) return [{ position: { line: 0, character: 16 }, label: 'RETIRED_BATCH' }];
        return new Promise(resolve => { window.ironLeanTest.finishOldRange = resolve; });
      };
      window.ironLeanTest.liveHintRefresh();`);
    await eventually(
      'The first range replied while the other range is held',
      () => js('return !!window.ironLeanTest.finishOldRange;'),
      Boolean,
    );
    await js(`window.ironLeanTest.editedInlayBatch = true;
      window.ironLeanTest.replace(window.ironLeanTest.text() + '\\n-- edit during a batch\\n');
      window.ironLeanTest.finishOldRange([]);`);
    await eventually(
      'The replacement batch starts and remains pending',
      () => js('return window.ironLeanTest.heldNewRanges.length;'),
      (count) => count >= 2,
    );
    assert.doesNotMatch(await rendered(), /RETIRED_BATCH/);
    await js(`window.ironLeanTest.restoreHintRanges();
      for (const resolve of window.ironLeanTest.heldNewRanges) resolve([]);`);
    await js('return window.ironLeanTest.stop();');
    await eventually(
      'The second stop clears its own hint',
      rendered,
      (value) => !value.includes('NEWEST_HINT'),
    );
    console.log(
      'Native Lean signature help, inlay hints and occurrences passed.',
    );
  } else if (renameOnly) {
    assert.equal(await clickFile('Guide.md'), true);
    await eventually(
      'The Markdown tab is open alongside the rename fixture',
      () => js('return window.ironLeanTest.tab().relative;'),
      (value) => value === 'Guide.md',
    );
    assert.equal(await clickFile('Proof.lean'), true);
    const key = (mode) =>
      execFileSync('/usr/bin/swift', [
        fileURLToPath(new URL('./ime.swift', import.meta.url)),
        String(app.pid),
        mode,
      ]);
    const act = (id) =>
      js('void window.ironLeanTest.editorAction(arguments[0]);', id);
    const text = () => js('return window.ironLeanTest.text();');
    const local = `${source}-- unsaved comment\n`;
    const localLine =
      local.split('\n').findIndex((line) => line.startsWith('def same')) + 1;
    const renameInput = () =>
      js(`const field = document.querySelector('.rename-box .rename-input');
      return { value: field?.value, focused: field === document.activeElement, message: document.querySelector('.monaco-editor .message')?.textContent, log: window.ironLeanTest.renameLog };`);
    const startRename = async (line, column, expected) => {
      await eventually(
        'The rename origin is ready',
        () =>
          js(
            'return window.ironLeanTest.readyForLanguage() && window.ironLeanTest.leanAvailable();',
          ),
        Boolean,
      );
      await js(
        'window.ironLeanTest.position(arguments[0], arguments[1]);',
        line,
        column,
      );
      await act('editor.action.rename');
      await eventually(
        'Lean prepares the name in Monaco’s stock F2 widget',
        renameInput,
        ({ value, focused }) => value === expected && focused,
      );
    };
    const accept = (name) =>
      eventually(
        'The stock rename input accepts the new name',
        () =>
          js(
            `const input = document.querySelector('.rename-box .rename-input');
        if (!input || !input.getClientRects().length || getComputedStyle(input).visibility === 'hidden') return false;
        input.focus(); input.value = arguments[0]; input.dispatchEvent(new Event('input', { bubbles: true }));
        void window.ironLeanTest.editorCommand('acceptRenameInput'); return true;`,
            name,
          ),
        Boolean,
      );
    await js(`window.ironLeanTest.renameLog = [];
      window.ironLeanTest.renameRequest = async (method, params, signal, send) => {
        const entry = { method, params };
        window.ironLeanTest.renameLog.push(entry);
        if (method === 'textDocument/rename' && window.ironLeanTest.closedRenameResponse) return window.ironLeanTest.closedRenameResponse;
        if (method === '$/lean/waitForILeans' && window.ironLeanTest.renameLog.length === 1) {
          entry.dropped = true;
          return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
        }
        if (method === 'textDocument/prepareRename' && window.ironLeanTest.holdRenamePrepare) {
          const reply = await send();
          return new Promise(resolve => { window.ironLeanTest.releaseRenamePrepare = () => resolve(reply); });
        }
        if (method === 'textDocument/rename' && window.ironLeanTest.holdRenameResponse) {
          const reply = await send();
          return new Promise(resolve => { window.ironLeanTest.releaseRenameResponse = () => resolve(reply); });
        }
        try { entry.reply = await send(); return entry.reply; }
        catch (error) { entry.error = String(error); throw error; }
      };`);
    await start();
    await eventually(
      'The first source is ready',
      () =>
        js(
          `const progress = window.ironLeanTest.proofProgress();
          return { progress, ready: window.ironLeanTest.readyForLanguage() && window.ironLeanTest.leanAvailable(),
            status: document.querySelector('#status').textContent };`,
        ),
      ({ progress, ready }) =>
        ready &&
        progress.last?.textDocument.version === progress.wire &&
        progress.last.processing.length === 0,
    );
    await js(
      `window.ironLeanTest.beforeDocumentSync = () => new Promise(resolve => { window.ironLeanTest.releaseRenameSync = resolve; });
      window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(arguments[1], 13);`,
      local,
      localLine,
    );
    await eventually(
      'The selected buffer write is held',
      () => js('return !!window.ironLeanTest.releaseRenameSync;'),
      Boolean,
    );
    if (process.argv.includes('--rename-keyboard')) {
      await js('window.ironLeanTest.focusEditor();');
      key('--f2');
    } else await act('editor.action.rename');
    await js(
      'window.ironLeanTest.beforeDocumentSync = undefined; window.ironLeanTest.releaseRenameSync();',
    );
    await eventually(
      'F2 waits for the selected buffer write instead of rejecting it',
      renameInput,
      ({ value, focused }) => value === 'value' && focused,
    );
    await capture('rename-inline');
    assert.equal(
      await js(`const [first, second] = window.ironLeanTest.renameLog;
      return first.dropped === true && second.method === first.method && second.params.version === first.params.version;`),
      true,
    );
    if (process.argv.includes('--rename-keyboard')) key('--escape');
    else
      await js('void window.ironLeanTest.editorCommand("cancelRenameInput");');
    await eventually(
      'Escape leaves the rename widget',
      renameInput,
      ({ focused }) => !focused,
    );
    assert.equal(await text(), local);
    await startRename(localLine, 13, 'value');
    await accept('count');
    await eventually(
      'Lean renames both occurrences of a local binder',
      text,
      (value) => value === local.replaceAll('value', 'count'),
    );
    await act('undo');
    await eventually(
      'One undo restores the local binder',
      text,
      (value) => value === local,
    );
    await js('window.ironLeanTest.replace(arguments[0]);', source);

    assert.equal(await clickFile('RenameUse.lean'), true);
    const use = 'import Proof\n\n#check renameTarget\n';
    await eventually(
      'The other project source opens',
      text,
      (value) => value === use,
    );
    await js(
      'window.ironLeanTest.replace(arguments[0]);',
      `-- shifted\n${use}`,
    );
    assert.equal(await clickFile('Proof.lean'), true);
    const targetLine =
      source
        .split('\n')
        .findIndex((line) => line.startsWith('def renameTarget')) + 1;
    await eventually(
      'The declaration source is ready',
      () => js('return window.ironLeanTest.readyForLanguage();'),
      Boolean,
    );
    await js(
      `window.ironLeanTest.holdRenamePrepare = true; window.ironLeanTest.position(arguments[0], 8);`,
      targetLine,
    );
    await act('editor.action.rename');
    await eventually(
      'Lean’s prepared name is held',
      () => js('return !!window.ironLeanTest.releaseRenamePrepare;'),
      Boolean,
    );
    await js(
      `window.ironLeanTest.replaceOpenFile('RenameUse.lean', arguments[0]);
      window.ironLeanTest.holdRenamePrepare = false; window.ironLeanTest.releaseRenamePrepare();`,
      `-- shifted again\n${use}`,
    );
    await eventually(
      'A stale prepare is rejected without a fallback widget',
      renameInput,
      ({ focused, message }) =>
        !focused && message?.includes('Start Rename Symbol again'),
    );
    await js(
      'window.ironLeanTest.replaceOpenFile("RenameUse.lean", arguments[0]);',
      `-- shifted\n${use}`,
    );
    await js('window.ironLeanTest.holdRenameResponse = true;');
    await startRename(targetLine, 8, 'renameTarget');
    await accept('renamedTarget');
    await eventually(
      'The server rename reply is held before handoff',
      () => js('return !!window.ironLeanTest.releaseRenameResponse;'),
      Boolean,
    );
    await js(
      `window.ironLeanTest.replaceOpenFile('RenameUse.lean', arguments[0]);
      window.ironLeanTest.holdRenameResponse = false; window.ironLeanTest.releaseRenameResponse();`,
      `-- changed while resolving\n${use}`,
    );
    assert.equal(
      await js(
        'return document.querySelector("#workspace-edit-preview").open;',
      ),
      false,
    );
    assert.equal(await text(), source);
    assert.equal(await clickFile('RenameUse.lean'), true);
    assert.equal(await text(), `-- changed while resolving\n${use}`);
    await js(
      'window.ironLeanTest.replace(arguments[0]);',
      `-- shifted\n${use}`,
    );
    assert.equal(await clickFile('Proof.lean'), true);
    const closedFile = join(project, 'Sources é/Scratch.lean');
    const closedUri = pathToFileURL(await realpath(closedFile)).href;
    for (const closedText of [
      '#check renameTargetSuffix\n',
      '#check « renameTarget »\n',
      '#check «\n renameTarget\n »\n',
    ]) {
      await writeFile(closedFile, closedText);
      const line = closedText
        .split('\n')
        .findIndex((line) => line.includes('renameTarget'));
      const character = closedText.split('\n')[line].indexOf('renameTarget');
      await js('window.ironLeanTest.closedRenameResponse = arguments[0];', {
        changes: {
          [closedUri]: [
            {
              range: {
                start: { line, character },
                end: { line, character: character + 'renameTarget'.length },
              },
              newText: 'renamedTarget',
            },
          ],
        },
      });
      await startRename(targetLine, 8, 'renameTarget');
      await accept('renamedTarget');
      await eventually(
        'A stale closed range cannot replace part of an identifier',
        operationError,
        (value) => value.includes('original identifier cannot be verified'),
      );
      assert.equal(await readFile(closedFile, 'utf8'), closedText);
      await js('document.querySelector("#dismiss-operation-error").click();');
    }
    assert.equal(await text(), source);
    await js(`document.querySelector('#dismiss-operation-error').click();
      window.ironLeanTest.closedRenameResponse = undefined;`);
    await startRename(targetLine, 8, 'renameTarget');
    await accept('renamedTarget');
    await eventually(
      'Rename opens the shared multi-file preview',
      () =>
        js('return document.querySelector("#workspace-edit-preview").open;'),
      Boolean,
    );
    await capture('rename-preview');
    await js(
      'document.querySelector("#workspace-edit-preview button[value=cancel]").click();',
    );
    await eventually(
      'Cancelling rename restores focus and leaves the declaration unchanged',
      () =>
        js(
          'return !document.querySelector("#workspace-edit-preview").open && document.querySelector("#editor").contains(document.activeElement);',
        ),
      Boolean,
    );
    assert.equal(await text(), source);
    await startRename(targetLine, 8, 'renameTarget');
    await accept('renamedTarget');
    await eventually(
      'The second rename reaches the shared preview',
      () =>
        js('return document.querySelector("#workspace-edit-preview").open;'),
      Boolean,
    );
    const changed = `${source}-- changed after preview\n`;
    await js('window.ironLeanTest.replace(arguments[0]);', changed);
    await js(
      'document.querySelector("#workspace-edit-preview button[value=apply]").click();',
    );
    await eventually(
      'The app-owned rename is invalidated after handoff',
      operationError,
      (value) => value.includes('workspace edit targets have changed'),
    );
    assert.equal(await text(), changed);
    await js('window.ironLeanTest.replace(arguments[0]);', source);
    await startRename(targetLine, 8, 'renameTarget');
    await accept('renamedTarget');
    await eventually(
      'The fresh rename can be confirmed',
      () =>
        js('return document.querySelector("#workspace-edit-preview").open;'),
      Boolean,
    );
    await js(
      'document.querySelector("#workspace-edit-preview button[value=apply]").click();',
    );
    await eventually(
      'The declaration is renamed',
      text,
      (value) => value === source.replace('renameTarget', 'renamedTarget'),
    );
    assert.equal(await clickFile('RenameUse.lean'), true);
    await eventually(
      'The shifted reference is renamed',
      text,
      (value) =>
        value === `-- shifted\n${use.replace('renameTarget', 'renamedTarget')}`,
    );
    assert.equal(await readFile(join(project, 'RenameUse.lean'), 'utf8'), use);
    assert.equal(await readFile(join(project, 'Proof.lean'), 'utf8'), source);
    console.log('Native Monaco F2 binder and project rename passed.');
  } else if (workspaceEditsOnly) {
    const scratch = join(project, 'Sources é/Scratch.lean');
    const scratchText = await readFile(scratch, 'utf8');
    const proof = 'example : True := by\n  skip\n\n-- 😀 keep  \n';
    const text = () => js('return window.ironLeanTest.text();');
    await js(
      'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(1, 1);',
      proof,
    );
    await js(
      'window.ironLeanTest.replaceFirst("example", arguments[0], true);',
      '-- retained redo\nexample',
    );
    const redoText = await text();
    await js('void window.ironLeanTest.editorAction("undo");');
    const before = await text();
    assert.equal(before, proof);
    assert.notEqual(before, redoText);
    await start();
    await eventually(
      'The Lean editor is ready',
      () =>
        js(
          'return window.ironLeanTest.readyForLanguage() && window.ironLeanTest.leanAvailable();',
        ),
      Boolean,
    );
    await js(
      `window.ironLeanTest.codeActionReply = (_method, params) => {
        if (params.context.triggerKind === 1) window.ironLeanTest.workspaceInvocation = params;
        const [scratch, extra] = arguments;
        const uri = params.textDocument.uri;
        const targets = [uri, scratch];
        if (window.ironLeanTest.addExtraTarget) targets.push(extra);
        const edits = targets.map((target, index) => [{
          range: { start: { line: 0, character: 0 }, end: { line: index === 0 ? 1 : 0, character: 0 } },
          newText: index === 0 ? '-- previewed change\\nexample : True := by\\n' : '-- previewed change\\n'.repeat(index === 2 ? 40 : 1),
        }]);
        const edit = window.ironLeanTest.versionedOrigin ? { documentChanges: targets.map((target, index) => ({
          textDocument: { uri: target, version: index === 0 ? window.ironLeanTest.proofProgress().wire : null }, edits: edits[index],
        })) } : { changes: Object.fromEntries(targets.map((target, index) => [target, edits[index]])) };
        return [{ title: 'Edit multiple sources', kind: 'quickfix', edit }];
      };`,
      pathToFileURL(await realpath(scratch)).href,
      pathToFileURL(await realpath(join(project, 'Extra.lean'))).href,
    );
    const selectWorkspaceAction = async () => {
      await eventually(
        'The origin is synchronized',
        () =>
          js(
            'return window.ironLeanTest.readyForLanguage() && window.ironLeanTest.leanAvailable();',
          ),
        Boolean,
      );
      await js(
        'window.ironLeanTest.workspaceInvocation = undefined; window.ironLeanTest.position(1, 1); return window.ironLeanTest.editorAction("editor.action.quickFix");',
      );
      await eventually(
        'Monaco offers the workspace edit',
        () =>
          js(
            `const rows = Array.from(document.querySelectorAll('.action-widget .monaco-list-row.action'));
            const item = rows.find(row => row.textContent.includes('Edit multiple sources'));
            if (!item) return { request: window.ironLeanTest.workspaceInvocation, tab: window.ironLeanTest.tab(), rows: rows.map(row => row.textContent), status: document.querySelector('#status').textContent };
            item.click(); return true;`,
          ),
        (value) => value === true,
      );
    };
    const preview = async () => {
      await selectWorkspaceAction();
      await eventually(
        'The workspace edit opens a preview',
        () =>
          js('return document.querySelector("#workspace-edit-preview")?.open;'),
        Boolean,
      );
    };
    const choose = (value) =>
      js(
        'Array.from(document.querySelectorAll("#workspace-edit-preview button")).find(button => button.value === arguments[0]).click();',
        value,
      );
    const scratchTab = () =>
      js(
        'return !!document.querySelector(`#tabs button[aria-label="Sources é/Scratch.lean"]`);',
      );
    await preview();
    assert.match(
      await js(
        'return document.querySelector("#workspace-edit-preview").textContent;',
      ),
      /Scratch\.lean/,
    );
    if (screenshotDirectory) {
      await js('void window.ironLeanTest.resize(840, 600);');
      for (const dark of [true, false]) {
        await js('void window.ironLeanTest.appearance(arguments[0]);', dark);
        await eventually(
          'The preview uses the requested compact appearance',
          () =>
            js(
              `return { width: innerWidth, height: innerHeight, color: getComputedStyle(document.querySelector('#status-bar')).backgroundColor };`,
            ),
          ({ width, height, color }) =>
            width <= 841 &&
            height <= 601 &&
            color === (dark ? 'rgb(24, 24, 24)' : 'rgb(248, 248, 248)'),
        );
        assert.equal(
          await js(
            `const files = document.querySelector('#workspace-edit-files'); return files.scrollHeight <= files.clientHeight && document.querySelector('#workspace-edit-scroll').hidden;`,
          ),
          true,
        );
        await capture(dark ? 'workspace-edit-dark' : 'workspace-edit-light');
      }
    }
    await choose('cancel');
    await eventually(
      'Cancellation restores editor focus',
      () =>
        js(
          'return document.querySelector("#editor").contains(document.activeElement);',
        ),
      Boolean,
    );
    assert.equal(await text(), before);
    assert.equal(await scratchTab(), false);

    await writeFile(scratch, `\ufeff${scratchText}`);
    await selectWorkspaceAction();
    await eventually(
      'A closed BOM target is refused before preview',
      operationError,
      (value) => value.includes('BOM'),
    );
    assert.equal(await scratchTab(), false);
    assert.equal(await text(), before);
    await writeFile(scratch, scratchText);

    await preview();
    await writeFile(scratch, `${scratchText}-- new disk text\n`);
    await choose('apply');
    await eventually(
      'The changed disk snapshot is rejected',
      operationError,
      (value) => value.includes('changed'),
    );
    assert.equal(await text(), before);
    assert.equal(await scratchTab(), false);
    await writeFile(scratch, scratchText);

    await js(`window.ironLeanTest.addExtraTarget = true;
      window.ironLeanTest.beforeWorkspaceModel = (index) => { if (index === 1) throw new Error('Second model creation failed'); };`);
    await dispatch('view-detach-infoview');
    await eventually(
      'InfoView is detached before opening the large preview',
      () => js('return window.ironLeanTest.infoviewPresentation();'),
      (mode) => mode === 'detached',
    );
    await preview();
    await eventually(
      'The focused large preview shows its overflow hint without resizing',
      () =>
        js(
          `const files = document.querySelector('#workspace-edit-files'); return files.scrollHeight > files.clientHeight && !document.querySelector('#workspace-edit-scroll').hidden;`,
        ),
      Boolean,
    );
    await choose('apply');
    await eventually(
      'A later model creation failure leaves no staged tabs',
      operationError,
      (value) => value.includes('Second model creation failed'),
    );
    assert.equal(await text(), before);
    assert.equal(await scratchTab(), false);
    await dispatch('view-detach-infoview');
    await eventually(
      'InfoView returns to the workbench after preview',
      () => js('return window.ironLeanTest.infoviewPresentation();'),
      (mode) => mode === 'docked-visible',
    );
    await js(
      'window.ironLeanTest.addExtraTarget = false; window.ironLeanTest.beforeWorkspaceModel = undefined;',
    );

    await js(`window.ironLeanTest.ignoreLiveDiagnostics = true;
    window.ironLeanTest.deliverDiagnostics({
      uri: window.ironLeanTest.tab().uri, version: window.ironLeanTest.proofProgress().wire,
      diagnostics: [{ range: { start: { line: 0, character: 18 }, end: { line: 1, character: 0 } },
        message: 'unsolved goals', severity: 1, leanTags: [1] }],
    });`);
    const proofDecorations = () =>
      js('return window.ironLeanTest.proofDecorations();');
    const originalDecorations = await eventually(
      'The unsolved goal has a glyph and an error squiggle',
      proofDecorations,
      (items) =>
        items.some(({ kind }) => kind === 'goal') &&
        items.some(({ kind }) => kind === 'error'),
    );
    const originalWireVersion = await js(
      'return window.ironLeanTest.proofProgress().wire;',
    );
    await js('window.ironLeanTest.position(2, 3);');
    await dispatch('lean-toggle-pin');
    await eventually(
      'The original goal is pinned before rollback',
      state,
      ({ panel }) => panel.includes('Proof.lean:2:2 (pinned)'),
    );
    await preview();
    await js(
      `const test = window.ironLeanTest;
      test.workspaceNotifications = [];
      test.documentNotification = (method, params) => test.workspaceNotifications.push({ method, params });
      test.beforeWorkspaceEdit = (index) => { if (index === 1) throw new Error('Injected edit failure'); };`,
    );
    await choose('apply');
    await eventually(
      'An editing failure rolls back the first edit',
      operationError,
      (value) => value.includes('Injected edit failure'),
    );
    assert.equal(await text(), before);
    assert.equal(await scratchTab(), false);
    assert.deepEqual(
      await js('return window.ironLeanTest.workspaceNotifications;'),
      [],
    );
    await eventually(
      'Rollback restores the original diagnostic positions',
      proofDecorations,
      (items) => JSON.stringify(items) === JSON.stringify(originalDecorations),
    );
    assert.equal(
      await js('return window.ironLeanTest.proofProgress().wire;'),
      originalWireVersion,
    );
    await js(
      'window.ironLeanTest.beforeWorkspaceEdit = undefined; window.ironLeanTest.ignoreLiveDiagnostics = false;',
    );
    await js('void window.ironLeanTest.editorAction("redo");');
    await eventually(
      'Rollback preserves the earlier redo entry',
      text,
      (value) => value === redoText,
    );
    const redoChanges = await js(
      `return window.ironLeanTest.workspaceNotifications.filter(({ method }) => method === 'textDocument/didChange');`,
    );
    assert.equal(redoChanges.length, 1);
    assert.ok(
      redoChanges[0].params.contentChanges.every(({ range }) => range),
      'The first edit after rollback must stay incremental',
    );
    await eventually(
      'The first edit after rollback moves the unaffected pin',
      state,
      ({ panel }) => panel.includes('Proof.lean:3:2 (pinned)'),
    );
    await js(
      'window.ironLeanTest.versionedOrigin = true; return window.ironLeanTest.editorAction("undo");',
    );
    await eventually(
      'The origin undo restores the base for the versioned action',
      text,
      (value) => value === before,
    );
    await eventually(
      'The versioned base is fully checked before invoking Quick Fix',
      () =>
        js(
          `return { uri: window.ironLeanTest.tab()?.uri, ...window.ironLeanTest.proofProgress() };`,
        ),
      ({ uri, wire, last }) =>
        last?.textDocument?.uri === uri &&
        last.textDocument.version === wire &&
        last.processing?.length === 0,
    );

    await preview();
    await js('window.ironLeanTest.workspaceNotifications.length = 0;');
    await choose('apply');
    await eventually(
      'The confirmed edit reaches the origin',
      text,
      (value) =>
        value ===
        `-- previewed change\nexample : True := by\n${before.split('\n').slice(1).join('\n')}`,
    );
    const changes = await js(
      `return window.ironLeanTest.workspaceNotifications.filter(({ method }) => method === 'textDocument/didChange');`,
    );
    assert.equal(changes.length, 1);
    assert.ok(changes[0].params.textDocument.uri.endsWith('/Proof.lean'));
    assert.deepEqual(changes[0].params.contentChanges, [
      { text: await text() },
    ]);
    assert.equal(await scratchTab(), true);
    assert.equal(await clickFile('Sources é/Scratch.lean'), true);
    await eventually(
      'The verified workspace-edit tab opens',
      text,
      (value) => value === `-- previewed change\n${scratchText}`,
    );
    assert.equal(
      (await js('return window.ironLeanTest.leanEditorOptions();')).tabSize,
      2,
    );
    assert.equal(
      (await js('return window.ironLeanTest.leanEditorOptions();'))
        .insertSpaces,
      true,
    );
    assert.equal(await readFile(scratch, 'utf8'), scratchText);
    assert.equal(await readFile(join(project, 'Proof.lean'), 'utf8'), source);
    await js('void window.ironLeanTest.editorAction("undo");');
    await eventually(
      'Undo restores the newly opened target’s disk baseline',
      text,
      (value) => value === scratchText,
    );
    await js('void window.ironLeanTest.editorAction("redo");');
    await eventually(
      'Redo restores the closed target edit',
      text,
      (value) => value === `-- previewed change\n${scratchText}`,
    );
    await js('void window.ironLeanTest.editorAction("undo");');
    await eventually(
      'The Scratch tab is clean again',
      text,
      (value) => value === scratchText,
    );
    await dispatch('file-close-editor');
    await eventually(
      'Scratch is closed with its redo retained',
      scratchTab,
      (value) => !value,
    );
    await writeFile(scratch, `${scratchText}-- a different disk snapshot\n`);
    await selectWorkspaceAction();
    await eventually(
      'Closed retained history requires ordinary opening first',
      operationError,
      (value) => value.includes('retained undo history'),
    );
    assert.equal(await scratchTab(), false);
    await writeFile(scratch, scratchText);
    assert.equal(await clickFile('Sources é/Scratch.lean'), true);
    await eventually(
      'Scratch reopens at its disk baseline',
      text,
      (value) => value === scratchText,
    );
    await js('void window.ironLeanTest.editorAction("redo");');
    await eventually(
      'Refusal preserves the closed buffer’s redo',
      text,
      (value) => value === `-- previewed change\n${scratchText}`,
    );
    await js(`void window.ironLeanTest.editorAction('undo');
      window.ironLeanTest.codeActionReply = (_method, params) => [{
        title: 'Edit multiple sources', kind: 'quickfix', edit: { changes: { [params.textDocument.uri]: [{
          range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, newText: 'ex',
        }, {
          range: { start: { line: 0, character: 1 }, end: { line: 0, character: 2 } }, newText: '',
        }] } },
      }];`);
    await selectWorkspaceAction();
    await eventually(
      'The no-op action is refused before editing',
      operationError,
      (value) => value.includes('any text changes'),
    );
    assert.equal(await text(), scratchText);
    await js('void window.ironLeanTest.editorAction("redo");');
    await eventually(
      'The no-op action preserves redo in the open buffer',
      text,
      (value) => value === `-- previewed change\n${scratchText}`,
    );
    await js('window.ironLeanTest.codeActionReply = undefined;');
    assert.equal(await clickFile('Organize.lean'), true);
    await eventually(
      'Lean reports both unimported definitions',
      () =>
        js(
          'return window.ironLeanTest.markers().filter(marker => marker.message.includes("Unknown identifier")).length;',
        ),
      (count) => count === 2,
    );
    await js(
      'void window.ironLeanTest.editorAction("editor.action.organizeImports");',
    );
    await eventually(
      'Real Organize Imports resolves and applies both ordered insertions',
      text,
      (value) =>
        value ===
        `import ImportsFixture.Blue\nimport ImportsFixture.Red\n${organizeSource}`,
    );
    assert.equal(
      await readFile(join(project, 'Organize.lean'), 'utf8'),
      organizeSource,
    );
    console.log(
      'Native multi-file preview, stale disk guard, rollback, and undo/redo passed.',
    );
  } else if (codeActionsOnly) {
    const text = 'example : True := by\n  exact?\n-- 😀 keep this text\n';
    const fixed = text.replace('exact?', 'exact True.intro');
    const readText = () => js('return window.ironLeanTest.text();');
    const act = (id) =>
      js('void window.ironLeanTest.editorAction(arguments[0]);', id);
    const exactPosition = () => js('window.ironLeanTest.position(2, 5);');
    const quickFix = async (label) => {
      await eventually(
        'The current buffer is synchronized',
        () =>
          js(
            'return window.ironLeanTest.readyForLanguage() && window.ironLeanTest.leanAvailable();',
          ),
        Boolean,
      );
      await act('editor.action.quickFix');
      await eventually(
        `Monaco offers ${label}`,
        () =>
          js(
            `const item = Array.from(document.querySelectorAll('.action-widget .monaco-list-row.action')).find(row => row.textContent.includes(arguments[0]));
        if (!item) return false;
        item.click();
        return true;`,
            label,
          ),
        Boolean,
      );
    };
    await js('window.ironLeanTest.replace(arguments[0]);', text);
    await exactPosition();
    await start();
    const tryThisDiagnostic = () =>
      js(
        'return window.ironLeanTest.markers().some(marker => marker.message.includes("Try this:"));',
      );
    await eventually(
      'Lean suggests the exact proof',
      tryThisDiagnostic,
      Boolean,
    );
    await quickFix('Try this: exact True.intro');
    await eventually(
      'The actual Lean quick fix edits the buffer',
      readText,
      (value) => value === fixed,
    );
    await act('undo');
    await eventually(
      'One undo restores the entire edit',
      readText,
      (value) => value === text,
    );
    await act('redo');
    await eventually(
      'One redo reapplies the edit',
      readText,
      (value) => value === fixed,
    );
    await act('undo');
    await exactPosition();
    await eventually(
      'The diagnostic returns after undo',
      tryThisDiagnostic,
      Boolean,
    );

    await js(`window.ironLeanTest.codeActionReply = (method, params) => {
      if (method === 'textDocument/codeAction') {
        if (params.context.triggerKind === 1) window.ironLeanTest.actionContext = params.context;
        return [{ title: 'Resolve test action', kind: 'quickfix', data: { id: 21, uri: params.textDocument.uri } }];
      }
      window.ironLeanTest.resolvedAction = params.data.id;
      const range = { start: { line: 1, character: 2 }, end: { line: 1, character: 8 } };
      return { edit: { changes: { [params.data.uri]: [{ range, newText: 'trivial' }] } } };
    };`);
    await quickFix('Resolve test action');
    await eventually(
      'A resolve-only action can apply an unversioned edit to its current buffer',
      readText,
      (value) => value === text.replace('exact?', 'trivial'),
    );
    assert.equal(await js('return window.ironLeanTest.resolvedAction;'), 21);
    const actionContext = await js('return window.ironLeanTest.actionContext;');
    assert.equal(actionContext.triggerKind, 1);
    assert.ok(
      actionContext.diagnostics.some(
        (item) =>
          item.source === 'Lean 4' && item.message.includes('Try this:'),
      ),
    );

    await js(`window.ironLeanTest.codeActionReply = (method, params) => {
      if (method === 'textDocument/codeAction') return [{ title: 'Stale test action', kind: 'quickfix', data: params.textDocument.uri }];
      return new Promise(resolve => {
        window.ironLeanTest.releaseResolve = () => resolve({ edit: { changes: { [params.data]: [{ range: {
          start: { line: 1, character: 2 }, end: { line: 1, character: 9 },
        }, newText: 'sorry' }] } } });
      });
    };`);
    await exactPosition();
    await quickFix('Stale test action');
    await eventually(
      'The resolution is held',
      () => js('return !!window.ironLeanTest.releaseResolve;'),
      Boolean,
    );
    const newer = `${text.replace('exact?', 'trivial')}-- newer\n`;
    await js(
      'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.releaseResolve();',
      newer,
    );
    await eventually(
      'A stale code action is reported',
      operationError,
      (value) => value.includes('no longer current'),
    );
    assert.equal(await readText(), newer);

    await js(`window.ironLeanTest.codeActionReply = () => [
      { title: 'Foreign test action', kind: 'quickfix', edit: { changes: { 'file:///Foreign.lean': [] } } },
      { title: 'Remote command only', kind: 'quickfix', command: { title: 'Remote', command: 'remote' } },
    ];`);
    await exactPosition();
    await quickFix('Foreign test action');
    await eventually(
      'Foreign edits produce a visible refusal',
      operationError,
      (value) => value.includes('outside the current project'),
    );
    assert.equal(await readText(), newer);
    await js('void window.ironLeanTest.resize(840, 600);');
    await eventually(
      'The workbench is at the minimum size',
      () => js('return { width: innerWidth, height: innerHeight };'),
      ({ width, height }) => width <= 841 && height <= 601,
    );
    await dispatch('view-problems');
    await eventually(
      'Problems is open before the refused edit',
      () => js('return !document.querySelector("#lean-problems").hidden;'),
      Boolean,
    );
    const layout = () =>
      js(`const editor = document.querySelector('#editor').getBoundingClientRect();
      return { top: editor.top, height: editor.height, problems: !document.querySelector('#lean-problems').hidden };`);
    const beforeError = await layout();
    await js(`window.ironLeanTest.codeActionReply = (_method, params) => [
      { title: 'Malformed test action', kind: 'quickfix', edit: { changes: { [params.textDocument.uri]: [{
        range: { start: { line: 250, character: 0 }, end: { line: 250, character: 1 } }, newText: 'x',
      }] } } },
      { title: 'Mixed test action', kind: 'quickfix', command: { title: 'Remote', command: 'remote' }, edit: { changes: { [params.textDocument.uri]: [{
        range: { start: { line: 1, character: 2 }, end: { line: 1, character: 9 } }, newText: 'sorry',
      }] } } },
    ];`);
    await quickFix('Malformed test action');
    await eventually(
      'An invalid current-file edit is refused',
      operationError,
      (value) => value.includes('invalid edit range'),
    );
    const notification = () =>
      js(`const toast = document.querySelector('#operation-notification');
      if (!toast || toast.hidden) return null;
      const bounds = toast.getBoundingClientRect();
      const status = document.querySelector('#status-bar').getBoundingClientRect();
      return { aboveStatus: bounds.bottom < status.top && status.top - bounds.bottom <= 16,
        rightAligned: status.right - bounds.right >= 0 && status.right - bounds.right <= 16,
        announcement: document.querySelector('#operation-announcement[role="alert"]').textContent };`);
    const editError = 'Lean returned an invalid edit range or replacement.';
    assert.equal(await operationError(), editError);
    assert.deepEqual(await notification(), {
      aboveStatus: true,
      rightAligned: true,
      announcement: editError,
    });
    assert.deepEqual(await layout(), beforeError);
    await js(
      `window.ironLeanTest.announcementNode = document.querySelector('#operation-announcement').firstChild;`,
    );
    await quickFix('Malformed test action');
    await eventually(
      'The duplicate action menu closes',
      () =>
        js(
          'return !document.querySelector(".action-widget .monaco-list-row.action");',
        ),
      Boolean,
    );
    assert.equal(
      await js(
        `return document.querySelector('#operation-announcement').firstChild === window.ironLeanTest.announcementNode;`,
      ),
      true,
    );
    for (const dark of [true, false]) {
      await js('void window.ironLeanTest.appearance(arguments[0]);', dark);
      await eventually(
        'Notification appearance is applied',
        () =>
          js(
            'return getComputedStyle(document.querySelector("#status-bar")).backgroundColor;',
          ),
        (color) => color === (dark ? 'rgb(24, 24, 24)' : 'rgb(248, 248, 248)'),
      );
      await capture(dark ? 'notification-dark' : 'notification-light');
    }
    assert.equal(await readText(), newer);
    await quickFix('Mixed test action');
    await eventually(
      'An edit that also requires a server command is refused',
      operationError,
      (value) => value.includes('server commands'),
    );
    assert.match((await notification()).announcement, /server commands/);
    const dismissNotification = async () => {
      await js(`const button = document.querySelector('#dismiss-operation-error');
        button.focus();
        button.click();`);
      assert.equal(await notification(), null);
      assert.equal(
        await js(
          'return document.querySelector("#editor").contains(document.activeElement);',
        ),
        true,
      );
    };
    await dismissNotification();
    assert.equal(
      await js(
        'return document.querySelector("#operation-announcement").textContent;',
      ),
      '',
    );
    await quickFix('Mixed test action');
    await eventually(
      'The same failure announces again after dismissal',
      notification,
      (value) => value?.announcement.includes('server commands'),
    );
    await dismissNotification();
    assert.equal(await readText(), newer);
    assert.equal(await readFile(join(project, 'Proof.lean'), 'utf8'), source);
    const longError = `Could not apply /Workspace with spaces/Proof.lean.\n${'A diagnostic detail from the action.\n'.repeat(20)}`;
    await js(
      `window.ironLeanTest.codeActionReply = (method) => {
      if (method === 'textDocument/codeAction') return [{ title: 'Long test action', kind: 'quickfix', data: true }];
      return new Promise((_, reject) => {
        window.ironLeanTest.releaseLongAction = () => reject(new Error(arguments[0]));
      });
    };`,
      longError,
    );
    await quickFix('Long test action');
    await eventually(
      'The long error is held',
      () => js('return !!window.ironLeanTest.releaseLongAction;'),
      Boolean,
    );
    await js(
      'window.ironLeanTest.focusEditor(); window.ironLeanTest.releaseLongAction();',
    );
    await eventually(
      'A long notification keeps its full plain text',
      operationError,
      (value) => value === longError,
    );
    assert.equal(
      await js(
        'return document.querySelector("#editor").contains(document.activeElement);',
      ),
      true,
    );
    assert.equal(
      await js(`const text = document.querySelector('#operation-error');
      text.focus();
      return text === document.activeElement && text.tabIndex === 0 && text.scrollHeight > text.clientHeight;`),
      true,
    );
    if (process.argv.includes('--notification-keyboard')) {
      execFileSync('/usr/bin/swift', [
        fileURLToPath(new URL('./ime.swift', import.meta.url)),
        String(app.pid),
        '--page-down',
      ]);
      await eventually(
        'Page Down scrolls the focused notification text',
        () =>
          js('return document.querySelector("#operation-error").scrollTop;'),
        (top) => top > 0,
      );
    }
    await dismissNotification();
    await js(
      'window.ironLeanTest.replace(arguments[0]);',
      'example : Nat := "bad"\n',
    );
    await eventually(
      'An ordinary source error appears in Problems',
      () =>
        js('return document.querySelectorAll("#problem-rows button").length;'),
      (count) => count === 1,
    );
    assert.equal(await notification(), null);
    assert.equal(
      await js('return window.ironLeanTest.hasCodeActionProvider();'),
      true,
    );
    await js('return window.ironLeanTest.stop();');
    assert.equal(
      await js('return window.ironLeanTest.hasCodeActionProvider();'),
      false,
    );
    await dispatch('file-close-editor');
    await eventually(
      'Close protects the edited buffer',
      () => js('return document.querySelector("#unsaved").open;'),
      Boolean,
    );
    await js(
      'document.querySelector("#unsaved button[value=discard]").click();',
    );
    await eventually(
      'The test buffer closes',
      () => js('return !window.ironLeanTest.tab();'),
      Boolean,
    );
    const nestedProject = join(sandbox, 'Nested source workspace');
    await mkdir(join(nestedProject, 'Sources'), { recursive: true });
    for (const file of ['lean-toolchain', 'lakefile.toml']) {
      await copyFile(join(fixture, file), join(nestedProject, file));
    }
    await writeFile(
      join(nestedProject, 'Sources', 'Nested.lean'),
      'example : True := trivial\n',
    );
    await js(
      'return window.ironLeanTest.openProject(arguments[0]);',
      nestedProject,
    );
    await js(`document.querySelector('#files details').open = true;
      window.ironLeanTest.beforeFileActivation = () => {
        document.querySelector('#files details').open = false;
        throw new Error('The nested file could not be opened.');
      };`);
    assert.equal(await clickFile('Sources/Nested.lean'), true);
    await eventually(
      'A read failure in a collapsed tree is reported',
      operationError,
      (value) => value === 'The nested file could not be opened.',
    );
    await js(`const button = document.querySelector('#dismiss-operation-error');
      button.focus();
      button.click();`);
    assert.equal(await notification(), null);
    assert.equal(
      await js('return document.activeElement.id;'),
      'problems-button',
    );
    await js('void window.ironLeanTest.quit(); return true;').catch((error) => {
      if (error?.cause?.code !== 'UND_ERR_SOCKET') throw error;
    });
    await eventually(
      'The code action test closes',
      () => app.exitCode,
      (code) => code === 0,
    );
    console.log(
      'Native Monaco code actions, resolve, undo/redo, and edit guards passed.',
    );
  } else if (diagnosticsOnly) {
    const text =
      'example : True := by\n  skip\n\nexample : True := by\n  trivial\n';
    const glyphs = () =>
      js(
        `window.ironLeanTest.renderEditor(); return Array.from(document.querySelectorAll('#editor [class*="lean-glyph-"]')).map(node => node.className).join(' ');`,
      );
    const problemsOpen = () =>
      js('return !document.querySelector("#lean-problems").hidden;');
    const rows = () =>
      js('return document.querySelectorAll("#problem-rows button").length;');
    const position = (line, character) => ({ line, character });
    const range = (line, start, end) => ({
      start: position(line, start),
      end: position(line, end),
    });
    const source = () =>
      js(
        'return { uri: window.ironLeanTest.tab().uri, version: window.ironLeanTest.proofProgress().wire };',
      );
    const publish = (identity, diagnostics) =>
      js('window.ironLeanTest.deliverDiagnostics(arguments[0]);', {
        ...identity,
        diagnostics,
      });
    const publishProgress = (identity, processing) =>
      js('window.ironLeanTest.deliverProgress(arguments[0]);', {
        textDocument: identity,
        processing,
      });
    await js(
      'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(5, 6);',
      text,
    );
    await start();
    await eventually(
      'The actual Lean proof diagnostics populate both glyphs',
      async () => ({
        value: await glyphs(),
        status: await status(),
        progress: await js('return window.ironLeanTest.proofProgress();'),
        output: (await state()).output.slice(-800),
      }),
      ({ value }) =>
        value.includes('lean-glyph-unsolved') &&
        value.includes('lean-glyph-accomplished'),
    );
    await eventually(
      'A silent accomplishment is visible in cursor-local InfoView',
      state,
      ({ panel }) => panel.includes('Goals accomplished'),
    );
    await js(`const summary = Array.from(document.querySelectorAll('#infoview summary')).find(node => node.textContent.trim().startsWith('All Messages'));
      if (summary && !summary.parentElement.open) summary.click();`);
    await eventually(
      'All Messages omits the silent accomplishment',
      () =>
        js(`const summary = Array.from(document.querySelectorAll('#infoview summary')).find(node => node.textContent.trim().startsWith('All Messages'));
      return summary?.parentElement.textContent;`),
      (value) =>
        value?.includes('unsolved goals') &&
        !value.includes('Goals accomplished'),
    );
    const proofIdentity = await source();
    await js(`window.ironLeanTest.beforeFileActivation = () => new Promise(resolve => {
      window.ironLeanTest.releaseFileActivation = resolve;
    });`);
    assert.equal(await clickFile('Sources é/Scratch.lean'), true);
    await eventually(
      'The Explorer read is held before activating a tab',
      () => js('return !!window.ironLeanTest.releaseFileActivation;'),
      Boolean,
    );
    await dispatch('view-problems');
    await eventually('Problems has focus', problemsOpen, Boolean);
    await js(`document.querySelector('#problem-rows button').click();
      window.ironLeanTest.beforeFileActivation = undefined;
      window.ironLeanTest.releaseFileActivation();`);
    await eventually(
      'The older Explorer read adds a background tab',
      () =>
        js(
          `return Array.from(document.querySelectorAll('#tabs button')).some(node => node.getAttribute('aria-label') === 'Sources é/Scratch.lean');`,
        ),
      Boolean,
    );
    assert.equal(
      (await js('return window.ironLeanTest.tab();')).relative,
      'Proof.lean',
    );
    await dispatch('view-problems');
    assert.equal(await clickFile('Sources é/Scratch.lean'), true);
    await eventually(
      'A second file is selected',
      () => js('return window.ironLeanTest.tab();'),
      (tab) => tab?.relative.endsWith('Scratch.lean'),
    );
    await dispatch('view-problems');
    await eventually(
      'The native command focuses the only non-silent Problem',
      () =>
        js(`return !document.querySelector('#lean-problems').hidden &&
      document.querySelectorAll('#problem-rows button').length === 1 && document.activeElement.matches('#problem-rows button');`),
      Boolean,
    );
    await js('document.activeElement.click();');
    await eventually(
      'Choosing a background problem focuses its editor',
      () =>
        js(
          `return window.ironLeanTest.tab().relative === 'Proof.lean' && document.querySelector('#editor').contains(document.activeElement);`,
        ),
      Boolean,
    );
    await eventually(
      'Returning to the proof restores its cached glyphs',
      glyphs,
      (value) =>
        value.includes('lean-glyph-unsolved') &&
        value.includes('lean-glyph-accomplished'),
    );
    await publishProgress(proofIdentity, [
      { range: range(0, 0, 1) },
      { range: range(0, 0, 1), kind: 2 },
    ]);
    await eventually(
      'Fatal state wins its lane while the proof glyph remains',
      glyphs,
      (value) =>
        value.includes('lean-glyph-fatal') &&
        value.includes('lean-glyph-unsolved') &&
        !value.includes('lean-glyph-checking'),
    );
    await publishProgress(proofIdentity, []);
    await eventually(
      'An empty progress update removes fatal state',
      glyphs,
      (value) =>
        !value.includes('lean-glyph-fatal') &&
        value.includes('lean-glyph-unsolved'),
    );
    await js('document.querySelector("#problem-rows button").focus();');
    await publish(proofIdentity, [
      { range: range(300, 0, 1), message: 'Malformed replacement' },
    ]);
    await eventually(
      'A rejected current snapshot clears markers and restores panel focus',
      () =>
        js(
          `return document.querySelectorAll('#problem-rows button').length === 0 && document.activeElement.id === 'problems-button';`,
        ),
      Boolean,
    );
    assert.equal((await js('return window.ironLeanTest.markers();')).length, 0);
    await eventually(
      'The rejected snapshot clears the rendered proof glyphs',
      glyphs,
      (value) => !/lean-glyph-unsolved|lean-glyph-accomplished/.test(value),
    );
    await publish(
      proofIdentity,
      Array.from({ length: 60 }, (_, index) => ({
        range: range(0, 0, 1),
        message: `Warning ${index}`,
        severity: 2,
      })),
    );
    await eventually(
      'The replacement snapshot contains all current warnings',
      rows,
      (count) => count === 60,
    );
    await js('void window.ironLeanTest.resize(840, 600);');
    for (const dark of [true, false]) {
      await js('void window.ironLeanTest.appearance(arguments[0]);', dark);
      await dispatch('view-lean-output');
      await eventually(
        'Output replaces Problems without stacking',
        () =>
          js(
            'return !document.querySelector("#lean-output").hidden && document.querySelector("#lean-problems").hidden;',
          ),
        Boolean,
      );
      await dispatch('view-problems');
      await eventually(
        'A long compact Problems list leaves editor and status visible',
        () =>
          js(`const panel = document.querySelector('#lean-problems');
        return document.querySelector('#lean-output').hidden && !panel.hidden && panel.clientHeight <= 150 &&
          panel.scrollHeight > panel.clientHeight && document.querySelector('#editor').clientHeight > 240 &&
          Math.abs(document.querySelector('#status-bar').getBoundingClientRect().bottom - innerHeight) < 1;`),
        Boolean,
      );
      await eventually(
        'The compact workbench has switched its appearance',
        () =>
          js(
            'return getComputedStyle(document.querySelector("#status-bar")).backgroundColor;',
          ),
        (value) => value === (dark ? 'rgb(24, 24, 24)' : 'rgb(248, 248, 248)'),
      );
      await capture(dark ? 'problems-dark' : 'problems-light');
    }
    assert.equal(await problemsOpen(), true);
    await dispatch('file-close-editor');
    await eventually(
      'Close protects the edited proof',
      () => js('return document.querySelector("#unsaved").open;'),
      Boolean,
    );
    await js(
      'document.querySelector("#unsaved button[value=discard]").click();',
    );
    await eventually(
      'The closed tab contributes no entries',
      rows,
      (count) => count === 0,
    );
    assert.equal(await clickFile('Proof.lean'), true);
    await eventually(
      'Reopening the URI has a new wire version',
      source,
      (identity) =>
        identity.uri === proofIdentity.uri &&
        identity.version !== proofIdentity.version,
    );
    await publish(proofIdentity, [
      { range: range(0, 0, 1), message: 'Diagnostic from a retired instance' },
    ]);
    assert.equal(await rows(), 0);
    assert.equal(await clickFile('Sources é/Scratch.lean'), true);
    const scratchIdentity = await source();
    assert.notEqual(scratchIdentity.uri, proofIdentity.uri);
    await publish(scratchIdentity, [
      { range: range(0, 0, 1), message: 'A problem in a clean tab' },
    ]);
    await eventually(
      'The clean tab contributes a Problem',
      rows,
      (count) => count === 1,
    );
    await js('document.querySelector("#problem-rows button").focus();');
    await dispatch('file-close-editor');
    await eventually(
      'Closing the clean tab moves focus to the Problems button',
      () =>
        js(
          `return document.activeElement.id === 'problems-button' && !document.activeElement.disabled;`,
        ),
      Boolean,
    );
    await js('return window.ironLeanTest.stop();');
    assert.doesNotMatch(await glyphs(), /lean-glyph-/);
    await js('void window.ironLeanTest.quit(); return true;').catch((error) => {
      if (error?.cause?.code !== 'UND_ERR_SOCKET') throw error;
    });
    await eventually(
      'The diagnostics test closes',
      () => app.exitCode,
      (code) => code === 0,
    );
    console.log(
      'Native Problems navigation, proof and progress glyphs, silent InfoView, and stale snapshots passed.',
    );
  } else if (semanticOnly) {
    await verifySemantic();
  } else if (unicodeSymbols) {
    const available = () =>
      js('return document.querySelector("#symbol-picker").open;');
    const text = () => js('return window.ironLeanTest.text();');
    const search = (value) =>
      js(
        `const search = document.querySelector('#symbol-picker input');
      search.value = arguments[0]; search.dispatchEvent(new Event('input', { bubbles: true }));`,
        value,
      );
    await js(
      'window.ironLeanTest.replace("one\\ntwo"); window.ironLeanTest.setCarets([{ lineNumber: 1, column: 1 }, { lineNumber: 2, column: 1 }]);',
    );
    await eventually(
      'Native Insert becomes available',
      menu,
      (items) => items['lean-insert-symbol'],
    );
    await dispatch('lean-insert-symbol');
    await eventually('Insert opens the shared picker', available, Boolean);
    await search('\\<>');
    await js(
      'document.querySelector("#symbol-picker button[value=primary]").click();',
    );
    await eventually(
      'The paired symbol is inserted at both carets',
      text,
      (value) => value === '⟨⟩one\n⟨⟩two',
    );
    assert.deepEqual(await js('return window.ironLeanTest.cursor();'), {
      lineNumber: 1,
      column: 2,
    });
    await js('window.ironLeanTest.editorAction("undo");');
    await eventually(
      'Both insertions undo in one edit',
      text,
      (value) => value === 'one\ntwo',
    );
    await js('window.ironLeanTest.replace("");');
    await type('\\alp');
    await dispatch('lean-insert-symbol');
    await eventually(
      'The picker can insert after a tracked abbreviation',
      available,
      Boolean,
    );
    await search('beta');
    await js(
      'document.querySelector("#symbol-picker button[value=primary]").click();',
    );
    await eventually(
      'The symbol edit leaves the existing abbreviation raw',
      text,
      (value) => value === '\\alpβ',
    );
    await js('window.ironLeanTest.editorAction("undo");');
    await eventually(
      'Undo reverses only the symbol insertion',
      text,
      (value) => value === '\\alp',
    );
    await js(
      'document.querySelector("#files button[aria-current=true]").focus();',
    );
    await dispatch('lean-find-symbol');
    await eventually('Find opens the same picker', available, Boolean);
    await search('alpha');
    await js(
      'document.querySelector("#symbol-picker button[value=alternate]").click();',
    );
    await eventually(
      'Insert restores the previous Explorer focus',
      () =>
        js(
          'return document.querySelector("#files").contains(document.activeElement);',
        ),
      Boolean,
    );
    await eventually(
      'The shared picker command is available again',
      menu,
      (items) => items['lean-insert-symbol'],
    );
    await dispatch('lean-insert-symbol');
    await eventually('The shared picker can reopen', available, Boolean);
    await search('alpha');
    await js(
      'window.ironLeanTest.replace("changed while a symbol was selected"); document.querySelector("#symbol-picker button[value=primary]").click();',
    );
    await eventually(
      'A stale target stays unchanged and Copy remains available',
      () =>
        js(
          `return document.querySelector('#symbol-error').textContent && !document.querySelector('#symbol-picker button[value=alternate]').disabled;`,
        ),
      Boolean,
    );
    assert.equal(await text(), 'changed while a symbol was selected');
    await js(
      'document.querySelector("#symbol-picker button[value=cancel]").click();',
    );
    await js(
      'window.ironLeanTest.replace("𝔽"); window.ironLeanTest.position(1, 1); window.ironLeanTest.editorAction("editor.action.showHover");',
    );
    await eventually(
      'Monaco symbol hover works before starting Lean',
      () =>
        js(
          'return Array.from(document.querySelectorAll(".monaco-hover")).map(node => node.textContent).join(" ");',
        ),
      (value) => value.includes('Type 𝔽 using'),
    );
    assert.doesNotMatch((await state()).output, /lake serve/);
    const hoverText = () =>
      js(
        'return Array.from(document.querySelectorAll(".monaco-hover")).map(node => node.textContent).join(" ");',
      );
    await js(
      'window.ironLeanTest.editorAction("editor.action.hideHover"); window.ironLeanTest.replace("🟣"); window.ironLeanTest.position(1, 1); window.ironLeanTest.editorAction("editor.action.showHover");',
    );
    await eventually(
      'Custom aliases are rendered literally before Lean',
      hoverText,
      (value) => value.includes('\\[literal]'),
    );
    await js(
      'window.ironLeanTest.editorAction("editor.action.hideHover"); window.ironLeanTest.replace("def α := (1 : Nat)"); window.ironLeanTest.position(1, 5);',
    );
    await start();
    await eventually(
      'The symbol hover fixture has a synchronized Lean document',
      () => js('return window.ironLeanTest.readyForLanguage();'),
      Boolean,
    );
    await js('window.ironLeanTest.editorAction("editor.action.showHover");');
    await eventually(
      'Unicode help coexists with Lean semantic hover',
      hoverText,
      (value) => value.includes('Type α using') && /α\s*:\s*Nat/.test(value),
    );
    await js('void window.ironLeanTest.quit();');
    await eventually(
      'Quit protects the edited buffer',
      () => js('return document.querySelector("#unsaved").open;'),
      Boolean,
    );
    await js(
      'document.querySelector("#unsaved button[value=discard]").click();',
    ).catch((error) => {
      if (error?.cause?.code !== 'UND_ERR_SOCKET') throw error;
    });
    await eventually(
      'The native symbol test closes',
      () => app.exitCode,
      (code) => code === 0,
    );
    console.log(
      'The shared Unicode picker, paired insertion, stale target, and pre-Lean hover passed.',
    );
  } else if (settingsMode) {
    const dialogOpen = () =>
      js('return document.querySelector("#unicode-settings").open;');
    await eventually(
      'The native app menu enables Settings',
      menu,
      (items) => items['app-settings'],
    );
    await dispatch('app-settings');
    await eventually(
      'The native Settings command opens the Unicode preferences',
      dialogOpen,
      Boolean,
    );
    if (settingsMode === '--unicode-settings-unsupported') {
      assert.equal(
        await js(
          'return document.querySelector("#unicode-settings button[value=apply]").disabled;',
        ),
        true,
      );
      assert.match(
        await js(
          'return document.querySelector("#unicode-settings-error").textContent;',
        ),
        /unsupported/i,
      );
      await js(
        'document.querySelector("#unicode-settings button[value=cancel]").click();',
      );
      assert.equal(
        await readFile(prefsFile, 'utf8'),
        '{"version":90,"untouched":true}',
      );
    } else if (settingsMode === '--unicode-settings-save') {
      await js(
        `document.querySelector('#unicode-leader').value = ';';
        document.querySelector('#unicode-translations').value = arguments[0];
        document.querySelector('#unicode-settings button[value=apply]').click();`,
        JSON.stringify({ alpha: '⊕', beta: 'A\r\n$CURSORB' }),
      );
      await eventually(
        'Applying preferences closes Settings',
        dialogOpen,
        (isOpen) => !isOpen,
      );
      const saved = await readFile(prefsFile, 'utf8');
      assert.equal(JSON.parse(saved).unicode.leader, ';');
      await eventually(
        'Settings becomes available again',
        menu,
        (items) => items['app-settings'],
      );
      await dispatch('app-settings');
      await eventually(
        'Settings opens with persisted values',
        dialogOpen,
        Boolean,
      );
      const directoryMode = (await stat(prefsHome)).mode & 0o777;
      await chmod(prefsHome, 0o500);
      try {
        await js(`document.querySelector('#unicode-leader').value = '!';
          document.querySelector('#unicode-settings button[value=apply]').click();`);
        await eventually(
          'The actual write failure leaves the settings dialog open',
          () =>
            js(
              'return document.querySelector("#unicode-settings").open && document.querySelector("#unicode-settings-error").textContent;',
            ),
          (error) =>
            typeof error === 'string' &&
            /permission denied|not permitted/i.test(error),
        );
      } finally {
        await chmod(prefsHome, directoryMode);
      }
      assert.equal(await readFile(prefsFile, 'utf8'), saved);
      await js(
        'document.querySelector("#unicode-settings button[value=cancel]").click();',
      );
    } else {
      assert.equal(
        await js('return document.querySelector("#unicode-leader").value;'),
        ';',
      );
      await js(
        'document.querySelector("#unicode-settings button[value=cancel]").click();',
      );
    }
    await eventually(
      'The preferences dialog has returned to the editor',
      dialogOpen,
      (isOpen) => !isOpen,
    );
    if (settingsMode === '--unicode-settings-save') {
      await js('window.ironLeanTest.replace("");');
      await type(';beta');
      if ((await js('return window.ironLeanTest.text();')) === ';beta')
        await dispatch('lean-convert-abbreviation');
      await eventually(
        'Multiline input normalizes to the document EOL',
        () => js('return window.ironLeanTest.text();'),
        (value) => value === 'A\nB',
      );
      assert.deepEqual(await js('return window.ironLeanTest.cursor();'), {
        lineNumber: 2,
        column: 1,
      });
    }
    await js('window.ironLeanTest.replace("");');
    await type(
      settingsMode === '--unicode-settings-unsupported'
        ? '\\alpha '
        : ';alpha ',
    );
    await eventually(
      'The editor applies the accepted Unicode settings before Lean starts',
      () => js('return window.ironLeanTest.text();'),
      (value) =>
        value ===
        (settingsMode === '--unicode-settings-unsupported' ? 'α ' : '⊕ '),
    );
    assert.doesNotMatch((await state()).output, /lake serve/);
    await js('void window.ironLeanTest.quit();');
    await eventually(
      'Quit protects the edited buffer',
      () => js('return document.querySelector("#unsaved").open;'),
      Boolean,
    );
    await js(
      'document.querySelector("#unsaved button[value=discard]").click();',
    ).catch((error) => {
      if (error?.cause?.code !== 'UND_ERR_SOCKET') throw error;
    });
    await eventually(
      'The native Settings test closes',
      () => app.exitCode,
      (code) => code === 0,
    );
    console.log(`Native ${settingsMode} acceptance passed.`);
  } else if (unicodeOnly) {
    const text = () => js('return window.ironLeanTest.text();');
    await js('window.ironLeanTest.replace("");');
    await type('\\forall ');
    await eventually(
      'The Monaco editor completes an actual Lean abbreviation',
      text,
      (value) => value === '∀ ',
    );
    await js('window.ironLeanTest.replace("");');
    await type('\\alp');
    assert.equal(await text(), '\\alp');
    await eventually(
      'A pending abbreviation is eligible for native Convert',
      menu,
      (items) => items['lean-convert-abbreviation'],
    );
    await dispatch('lean-convert-abbreviation');
    await eventually(
      'The native Convert action edits through Monaco',
      text,
      (value) => value === 'α',
    );
    await js('window.ironLeanTest.editorAction("undo");');
    await eventually(
      'Monaco Undo restores the raw abbreviation without reconversion',
      text,
      (value) => value === '\\alp',
    );
    await js('window.ironLeanTest.editorAction("redo");');
    await eventually(
      'Monaco Redo restores the conversion',
      text,
      (value) => value === 'α',
    );
    const caret = () => js('return window.ironLeanTest.cursor();');
    await js('window.ironLeanTest.replace("");');
    await type('\\<>');
    if ((await text()) === '\\<>') await dispatch('lean-convert-abbreviation');
    await eventually(
      'The paired abbreviation produces two symbols',
      text,
      (value) => value === '⟨⟩',
    );
    assert.deepEqual(await caret(), { lineNumber: 1, column: 2 });
    await js('window.ironLeanTest.editorAction("undo");');
    await eventually(
      'Undo restores paired source text',
      text,
      (value) => value === '\\<>',
    );
    assert.deepEqual(await caret(), { lineNumber: 1, column: 4 });
    await js('window.ironLeanTest.editorAction("redo");');
    await eventually(
      'Redo reapplies the paired symbols',
      text,
      (value) => value === '⟨⟩',
    );
    assert.deepEqual(await caret(), { lineNumber: 1, column: 2 });
    await js(
      'window.ironLeanTest.replace(" xyz"); window.ironLeanTest.position(1, 1);',
    );
    await type('\\alp');
    await js('window.ironLeanTest.selectColumns(9, 6);');
    await eventually(
      'Moving on completes the abbreviation before an unrelated selection',
      text,
      (value) => value === 'α xyz',
    );
    assert.deepEqual(await js('return window.ironLeanTest.selection();'), {
      anchor: 6,
      active: 3,
    });
    await js('window.ironLeanTest.replace("");');
    await type('\\alp');
    assert.equal(await clickFile('Sources é/Scratch.lean'), true);
    await eventually(
      'The alternate tab opened',
      () => js('return window.ironLeanTest.tab();'),
      (tab) => tab?.relative.endsWith('Scratch.lean'),
    );
    assert.equal(await clickFile('Proof.lean'), true);
    await eventually(
      'Returning to a tab preserves unfinished raw text',
      text,
      (value) => value === '\\alp',
    );
    if (unicodeIME || unicodeTab || unicodeFind) {
      const keyboard = (...args) =>
        execFileSync(
          '/usr/bin/swift',
          [
            fileURLToPath(new URL('./ime.swift', import.meta.url)),
            String(app.pid),
            ...args,
          ],
          { stdio: 'inherit' },
        );
      if (unicodeFind) {
        await js('window.ironLeanTest.replace("");');
        await type('\\alp');
        await dispatch('edit-find');
        const findHasFocus = () =>
          js(
            'return document.querySelector(".find-widget.visible")?.contains(document.activeElement);',
          );
        await eventually('Monaco Find owns focus', findHasFocus, Boolean);
        keyboard('--tab');
        assert.equal(await text(), '\\alp');
        await js('window.ironLeanTest.focusEditor();');
        assert.equal(
          await js('return !!document.querySelector(".find-widget.visible");'),
          true,
        );
        keyboard('--tab');
        await eventually(
          'An unfocused Find widget does not steal abbreviation Tab',
          text,
          (value) => value === 'α',
        );
      } else if (unicodeTab) {
        await js('window.ironLeanTest.replace("");');
        keyboard('--tab');
        await eventually('Idle Tab still indents with Monaco', text, (value) =>
          /^(?:\t| +)$/.test(value),
        );
        await js('window.ironLeanTest.replace("");');
        await type('\\alp');
        keyboard('--tab');
        await eventually(
          'Physical Tab converts an active abbreviation without inserting indentation',
          text,
          (value) => value === 'α',
        );
      } else {
        await js('window.ironLeanTest.replace("");');
        await type('\\alp');
        keyboard();
        await eventually(
          'Actual macOS Pinyin composition commits without rewriting the abbreviation',
          text,
          (value) => /^\\alp\p{Script=Han}+$/u.test(value),
        );
        const composition = await js(
          'return window.ironLeanTest.compositionEvents();',
        );
        assert.ok(composition.started > 0 && composition.ended > 0);
        console.log(
          'The real macOS Pinyin input source preserved the raw abbreviation through composition.',
        );
      }
    }
    assert.doesNotMatch((await state()).output, /lake serve/);
    await js('void window.ironLeanTest.quit();');
    await eventually(
      'Quit protects the edited buffer',
      () => js('return document.querySelector("#unsaved").open;'),
      Boolean,
    );
    await js(
      'document.querySelector("#unsaved button[value=discard]").click();',
    ).catch((error) => {
      if (error?.cause?.code !== 'UND_ERR_SOCKET') throw error;
    });
    await eventually(
      'The native window closes',
      () => app.exitCode,
      (code) => code === 0,
    );
    console.log(
      'Native Monaco Unicode input, menu conversion, undo, and redo passed before Lean startup.',
    );
  } else if (highlightOnly || highlightFallback) {
    const sample =
      '/- outer\n/- inner -/ still outer\n-/\ntheorem demo : True := by\n  trivial\ndef n := 42\n#eval "hello"';
    await js(
      'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(4, 4);',
      sample,
    );
    const caret = await js('return window.ironLeanTest.cursor();');
    const expected = {
      dark: [
        'rgb(86, 156, 214)',
        'rgb(220, 220, 170)',
        'rgb(106, 153, 85)',
        'rgb(181, 206, 168)',
        'rgb(206, 145, 120)',
      ],
      light: [
        'rgb(0, 0, 255)',
        'rgb(121, 94, 38)',
        'rgb(0, 128, 0)',
        'rgb(9, 134, 88)',
        'rgb(163, 21, 21)',
      ],
    };
    const assertColors = (mode) =>
      eventually(
        `Monaco renders the expected ${mode} Lean tokens`,
        () =>
          js(`const leaves = (root) => [...root.querySelectorAll('span')].filter(span => !span.children.length);
              const tokens = leaves(document.querySelector('.view-lines'));
              const colors = ['theorem', 'demo', 'still outer', '42'].map(fragment => {
                const leaf = tokens.find(span => span.textContent.replace(/\\u00a0/g, ' ').includes(fragment));
                return leaf && getComputedStyle(leaf).color;
              });
              const literal = '"hello"';
              const line = [...document.querySelectorAll('.view-line')].find(el => el.textContent.includes(literal));
              const start = line?.textContent.indexOf(literal);
              const quoteColors = line && leaves(line).flatMap(span => {
                const color = getComputedStyle(span).color;
                const bracketError = Boolean(span.closest('.unexpected-closing-bracket'));
                return span.textContent.split('').map(char => ({char, color, bracketError}));
              }).slice(start, start + literal.length);
              return { colors, quoteColors };`),
        ({ colors, quoteColors }) =>
          colors.every((color, index) => color === expected[mode][index]) &&
          quoteColors?.map(({ char }) => char).join('') === '"hello"' &&
          quoteColors.every(
            ({ color, bracketError }) =>
              color === expected[mode][4] && !bracketError,
          ),
      );
    if (highlightFallback) {
      await eventually(
        'An injected highlighting failure is reported',
        state,
        ({ output }) =>
          /syntax highlighting.*injected initialization failure/i.test(output),
      );
    } else
      await assertColors(
        initialMode ||
          (await js('return document.documentElement.style.colorScheme;')),
      );
    for (const mode of ['dark', 'light', 'dark']) {
      await js(
        'void window.ironLeanTest.appearance(arguments[0]);',
        mode === 'dark',
      );
      if (highlightFallback)
        await eventually(
          'Fallback changes the editor palette',
          () =>
            js(
              'return getComputedStyle(document.querySelector(".monaco-editor-background")).backgroundColor;',
            ),
          (color) =>
            color ===
            (mode === 'dark' ? 'rgb(31, 31, 31)' : 'rgb(255, 255, 255)'),
        );
      else await assertColors(mode);
      assert.equal(await js('return window.ironLeanTest.text();'), sample);
      assert.deepEqual(await js('return window.ironLeanTest.cursor();'), caret);
      await eventually(
        'The edited buffer remains saveable before Lean starts',
        fileMenu,
        (items) => items[1],
      );
    }
    assert.doesNotMatch((await state()).output, /lake serve/);
    await capture(highlightFallback ? 'syntax-fallback' : 'syntax-before-lean');
    await js('void window.ironLeanTest.quit();');
    await eventually(
      'Quit protects the edited buffer',
      () => js('return document.querySelector("#unsaved").open;'),
      Boolean,
    );
    await js(
      'document.querySelector("#unsaved button[value=discard]").click();',
    );
    await eventually(
      'The native window closes',
      () => app.exitCode,
      (code) => code === 0,
    );
    console.log(
      highlightFallback
        ? 'Native highlighting fallback stays editable.'
        : 'Native Lean syntax colors follow both Modern appearances before Lean starts.',
    );
  } else if (forcedStop) {
    await js('window.ironLeanTest.position(2, 14);');
    await start();
    await eventually(
      'The shutdown fixture has a live Lean worker',
      state,
      hasGoals,
    );
    const running = leanProcesses();
    await js('window.ironLeanTest.stallShutdown = true;');
    process.kill(running.lake, 'SIGSTOP');
    const closedAt = Date.now();
    await js('void window.ironLeanTest.quit(); return true;');
    await waitForLeanExit(running.pids);
    assert.ok(Date.now() - closedAt < 5_000, 'Forced stop meets its deadline');
    console.log(
      'Forced stop reaped Lake, the watchdog, and the fixture worker.',
    );
  } else if (mathlib) {
    await js('window.ironLeanTest.position(4, 3);');
    await start();
    await eventually(
      'The prepared Mathlib proof has live goals',
      state,
      ({ panel, status }) =>
        /⊢\s*Nat\.Prime n/.test(panel) &&
        status.includes('Proof state available'),
    );
    const changed = `${source.replace('exact h', 'exact n')}\n#check Nat.Prime\n`;
    await js(
      'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(4, 10);',
      changed,
    );
    await eventually(
      'The Mathlib proof shows its unsaved diagnostic',
      () => js('return window.ironLeanTest.markers();'),
      (markers) =>
        markers.some(
          (marker) =>
            marker.severity === 8 &&
            marker.startLineNumber === 4 &&
            /type mismatch|has type/i.test(marker.message),
        ),
    );
    const definitionLine =
      changed.split('\n').findIndex((line) => line.startsWith('#check')) + 1;
    await js(
      `window.ironLeanTest.position(arguments[0], 13); window.ironLeanTest.editorAction('editor.action.revealDefinition');`,
      definitionLine,
    );
    await eventually(
      'A Mathlib definition opens read-only from the dependency checkout',
      () => js('return window.ironLeanTest.tab();'),
      (tab) => tab?.readOnly && tab.uri.includes('/.lake/packages/mathlib/'),
    );
    const { pids } = leanProcesses();
    await js('void window.ironLeanTest.quit(); return true;');
    await eventually(
      'Quit protects the unsaved Mathlib proof',
      () => js('return document.querySelector("#unsaved").open;'),
      Boolean,
    );
    await js(
      'document.querySelector("#unsaved button[value=discard]").click();',
    );
    await waitForLeanExit(pids);
    assert.equal(await readFile(join(project, 'Proof.lean'), 'utf8'), source);
    console.log(
      'Prepared Mathlib proof, diagnostics, read-only dependency navigation, and shutdown passed.',
    );
  } else if (dependencyFailure) {
    const unsaved = `${source}\n-- An unsaved dependency test edit\n`;
    await js(
      'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(1, 1);',
      unsaved,
    );
    await start();
    await eventually(
      'The importing proof reports its broken dependency',
      state,
      ({ panel, output }) =>
        /(?:failed to build|build failed|BrokenDependency.*error)/i.test(
          `${panel}\n${output}`,
        ),
    );
    assert.equal(await js('return window.ironLeanTest.text();'), unsaved);
    await writeFile(
      dependencyFile,
      'theorem dependencyProof : True := trivial\n',
    );
    await js('window.ironLeanTest.position(4, 3);');
    await start();
    await eventually(
      'Repairing the dependency restores file checking',
      state,
      ({ panel, status }) =>
        /⊢\s*True/.test(panel) && status.includes('Proof state available'),
    );
    assert.equal(await js('return window.ironLeanTest.text();'), unsaved);
    assert.equal(await readFile(join(project, 'Proof.lean'), 'utf8'), source);
    const { pids } = leanProcesses();
    await js('void window.ironLeanTest.quit(); return true;');
    await eventually(
      'Quit protects the recovering proof',
      () => js('return document.querySelector("#unsaved").open;'),
      Boolean,
    );
    await js(
      'document.querySelector("#unsaved button[value=discard]").click();',
    );
    await waitForLeanExit(pids);
    console.log(
      'Valid Lake workspace recovered from a failed local dependency without losing edits.',
    );
  } else if (approvedInstall) {
    await js('window.ironLeanTest.position(2, 14);');
    await start();
    await eventually('The exact toolchain is offered', state, ({ status }) =>
      status.includes(`Toolchain required: ${override}`),
    );
    await js('document.querySelector("#install").click();');
    await eventually(
      'The consent dialog identifies the toolchain',
      () =>
        js(
          'return document.querySelector("#install-consent").open && document.querySelector("#install-question").textContent;',
        ),
      (text) => typeof text === 'string' && text.includes(override),
    );
    await js(
      'document.querySelector("#install-consent button[value=install]").click();',
    );
    await eventually(
      'The approved installer has started',
      () => readFile(join(elanHome, 'install-started'), 'utf8'),
      (command) => command === `toolchain install -- ${override}`,
    );
    const edited = `${source}\n-- Edited while the installer was running\n`;
    await js(
      'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(2, 14);',
      edited,
    );
    await eventually(
      'Editing and saving remain available, but replacing the project and closing are blocked',
      menu,
      (items) =>
        items['file-save'] &&
        !items['file-open-project'] &&
        !items['file-close-window'],
    );
    await dispatch('file-save');
    await eventually(
      'The approved installer does not block saving',
      () => readFile(join(project, 'Proof.lean'), 'utf8'),
      (text) => text === edited,
    );
    await js('void window.ironLeanTest.quit();');
    assert.equal(app.exitCode, null);
    await writeFile(join(elanHome, 'release-install'), '');
    await eventually(
      'Proof checking resumes without another Start command',
      state,
      hasGoals,
    );
    const { pids } = leanProcesses();
    await js('void window.ironLeanTest.quit();');
    await waitForLeanExit(pids);
    console.log(
      'The real consent dialog, held installation, and automatic Lean startup passed using a verified local release.',
    );
  } else if (missingToolchain) {
    const waitingForInstall = ({ status, startEnabled }) =>
      startEnabled && status.includes(`Toolchain required: ${override}`);
    await start();
    await eventually(
      'Preflight honors the elan override',
      state,
      waitingForInstall,
    );
    await js('document.querySelector("#install").click();');
    await eventually(
      'Installation asks for separate consent',
      () => js('return document.querySelector("#install-consent").open;'),
      Boolean,
    );
    await js(
      'document.querySelector("#install-consent button[value=cancel]").click();',
    );
    await start();
    await eventually(
      'Retry still requires explicit installation',
      state,
      waitingForInstall,
    );
    const installed = await readdir(join(elanHome, 'toolchains')).catch(
      (error) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      },
    );
    assert.deepEqual(installed, []);
    assert.equal((await state()).output, '');
    const newDeclaration = 'leanprover/lean4:v4.34.0';
    await writeFile(join(project, 'lean-toolchain'), `${newDeclaration}\n`);
    await start();
    await eventually(
      'Preflight refreshes the declared version on retry',
      state,
      ({ status, startEnabled }) =>
        startEnabled &&
        status.includes(`Toolchain required: ${override}`) &&
        status.includes(`project declares ${newDeclaration}`),
    );
    await dispatch('file-close-editor');
    await eventually(
      'Recovery remains after closing the last source editor',
      () =>
        js(
          'return !window.ironLeanTest.tab() && !!document.querySelector("#install");',
        ),
      Boolean,
    );
    await js('document.querySelector("#install").focus();');
    await dispatch('view-lean-infoview');
    await eventually(
      'A hidden focused recovery pane falls back to Problems',
      () =>
        js(
          'return document.querySelector("#proof-pane").hidden && document.activeElement.id === "problems-button";',
        ),
      Boolean,
    );
    assert.equal(
      (await menu())['lean-show-setup-error'],
      true,
      'Show Setup Error is enabled while missing toolchain is active',
    );
    await dispatch('lean-show-setup-error');
    await eventually(
      'Show Setup Error reveals the exact recovery action and toolchain and focuses #install without installation',
      async () => ({
        visible: await js(
          'return !document.querySelector("#proof-pane").hidden;',
        ),
        viewChecked: (await js('return window.ironLeanTest.menuChecked();'))[
          'view-lean-infoview'
        ],
        body: await js(
          'return document.querySelector("#lean-context").textContent;',
        ),
        action: await js(
          'return document.querySelector("#install")?.textContent;',
        ),
        activeId: await js('return document.activeElement?.id ?? "";'),
      }),
      ({ visible, viewChecked, body, action, activeId }) =>
        visible &&
        viewChecked &&
        body.includes(override) &&
        action === 'Install Toolchain…' &&
        activeId === 'install',
    );
    await dispatch('view-lean-infoview');
    await eventually(
      'Re-hiding recovery pane succeeds',
      () => js('return document.querySelector("#proof-pane").hidden;'),
      Boolean,
    );
    await dispatch('view-lean-infoview');
    await eventually(
      'Reopening shows the exact recovery action and toolchain without installation',
      () =>
        js(
          `return { visible: !document.querySelector('#proof-pane').hidden, body: document.querySelector('#lean-context').textContent, action: document.querySelector('#install')?.textContent };`,
        ),
      ({ visible, body, action }) =>
        visible && body.includes(override) && action === 'Install Toolchain…',
    );
    await js('void window.ironLeanTest.close(); return true;');
    await eventually(
      'The native window closes without a server',
      () => app.exitCode,
      (code) => code === 0,
    );
    console.log(
      'Native preflight smoke passed: override and no implicit installation.',
    );
  } else {
    assert.equal(await clickFile('Sources é/Scratch.lean'), true);
    await eventually(
      'The second source opens without restarting the trust prompt',
      () => js('return window.ironLeanTest.tab();'),
      (tab) => tab?.relative.endsWith('Scratch.lean'),
    );
    await js('document.querySelector("#files details[open]").open = false;');
    assert.equal(await clickFile('Proof.lean'), true);
    await js(
      `Array.from(document.querySelectorAll('#tabs button')).find(node => node.getAttribute('aria-label') === 'Sources é/Scratch.lean').click();`,
    );
    assert.equal(
      await js(`return document.querySelector('#files button[aria-current="true"]').dataset.file.endsWith('Scratch.lean') &&
      !!document.querySelector('#files details[open] .codicon-folder-opened') && document.querySelector('#editor').contains(document.activeElement);`),
      true,
    );
    assert.equal(await clickFile('Proof.lean'), true);
    assert.equal(await trustOpen(), false);
    assert.doesNotMatch((await state()).output, /lake serve/);
    await eventually(
      'Find is available for an untrusted source buffer',
      menu,
      (items) => items['edit-find'],
    );
    await dispatch('edit-find');
    await eventually(
      'Native Find displays Monaco’s widget',
      () =>
        js(
          'return !!document.querySelector(".find-widget.visible :is(input, textarea)");',
        ),
      Boolean,
    );
    await js(`const input = document.querySelector('.find-widget.visible :is(input, textarea)');
      input.value = 'hp'; input.dispatchEvent(new Event('input', { bubbles: true }));`);
    await eventually(
      'A search enables next and previous match',
      menu,
      (items) => items['edit-find-next'] && items['edit-find-previous'],
    );
    await dispatch('edit-find-next');
    await dispatch('edit-find-previous');
    await js('window.ironLeanTest.editorAction("closeFindWidget");');
    await js('window.ironLeanTest.position(2, 14);');
    await start();
    await eventually('Live goals show a local hypothesis', state, hasGoals);
    assert.equal(
      await js('return !document.querySelector("#infoview").hidden;'),
      true,
    );
    assert.equal(
      await js(
        'return document.querySelector("#cursor-position").textContent;',
      ),
      'Ln 2, Col 14',
    );
    assert.equal(
      await js(
        'return Math.abs(document.querySelector("#status-bar").getBoundingClientRect().bottom - innerHeight) < 1;',
      ),
      true,
    );
    const configuration = () =>
      js('return document.querySelector("#configuration").textContent;');
    assert.equal(
      await configuration(),
      '',
      'The first Lake manifest is not a stale configuration',
    );
    const configPath = join(project, 'lakefile.toml');
    await utimes(configPath, new Date(), new Date());
    await delay(250);
    assert.equal(
      await configuration(),
      '',
      'A same-content timestamp change does not request restart',
    );
    const replacement = join(project, 'replacement.toml');
    await writeFile(
      replacement,
      `${lakeConfig}\n# changed while Lean is running\n`,
    );
    await rename(replacement, configPath);
    await eventually(
      'An atomic Lake configuration replacement requests restart',
      configuration,
      (text) => text.includes('lakefile.toml'),
    );
    await writeFile(configPath, lakeConfig);
    await eventually(
      'Restoring the original configuration clears the notice',
      configuration,
      (text) => text === '',
    );

    const beforeExit = leanProcesses();
    process.kill(beforeExit.watchdog, 'SIGTERM');
    await eventually(
      'An unexpected exit leaves the editor available',
      status,
      (text) => text.includes('closed its output'),
    );
    assert.equal(await js('return window.ironLeanTest.text();'), source);
    await waitForLeanExit(beforeExit.pids);
    await js('window.ironLeanTest.stallInitialize = true;');
    await start();
    await eventually('Initialize timeout is recoverable', status, (text) =>
      /timeout|timed out/i.test(text),
    );
    assert.equal(await js('return window.ironLeanTest.text();'), source);
    await js(`window.ironLeanTest.stallInitialize = false;
      window.ironLeanTest.beforeInitialize = () => new Promise(resolve => { window.ironLeanTest.resumeInitialize = resolve; });`);
    await start();
    await eventually(
      'Restart is held during initialization',
      () => js('return !!window.ironLeanTest.resumeInitialize;'),
      Boolean,
    );
    await writeFile(
      configPath,
      `${lakeConfig}\n# changed before Lean became ready\n`,
    );
    await js(
      `window.ironLeanTest.beforeInitialize = undefined; window.ironLeanTest.resumeInitialize();`,
    );
    await eventually('Lean resumes after startup failures', state, hasGoals);
    await eventually(
      'The change during startup was not adopted',
      configuration,
      (text) => text.includes('lakefile.toml'),
    );
    await writeFile(configPath, lakeConfig);
    await eventually(
      'The original configuration matches again',
      configuration,
      (text) => text === '',
    );
    for (const [dark, canvas, dialog] of [
      [true, 'rgb(31, 31, 31)', 'rgb(32, 32, 32)'],
      [false, 'rgb(255, 255, 255)', 'rgb(248, 248, 248)'],
    ]) {
      await js('void window.ironLeanTest.appearance(arguments[0]);', dark);
      await eventually(
        'Modern appearance updates the workbench and Monaco together',
        () =>
          js(`return [
        getComputedStyle(document.querySelector('main')).backgroundColor,
        getComputedStyle(document.querySelector('.monaco-editor-background')).backgroundColor,
        getComputedStyle(document.querySelector('#infoview')).backgroundColor,
        getComputedStyle(document.querySelector('#unsaved')).backgroundColor,
      ];`),
        (colors) =>
          colors.slice(0, 3).every((color) => color === canvas) &&
          colors[3] === dialog,
      );
      assert.equal(await js('return window.ironLeanTest.text();'), source);
      await capture(dark ? 'healthy-dark' : 'healthy-light');
    }
    await js('void window.ironLeanTest.appearance(null);');
    const firstSession = await js(
      'return window.ironLeanTest.serverSession();',
    );
    const cursor = await js('return window.ironLeanTest.cursor();');
    await js('window.ironLeanTest.replaceFirst("P ∧ Q", "P ∨ Q");');
    assert.deepEqual(await js('return window.ironLeanTest.cursor();'), cursor);
    await eventually(
      'A same-caret edit refreshes the goal',
      state,
      ({ panel }) => /⊢\s*P\s*∨\s*Q/.test(panel),
    );
    const languageReady = () =>
      js('return window.ironLeanTest.readyForLanguage();');
    await js(
      `window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(1, 19);`,
      `set_option pp.univ true\n${source}`,
    );
    await eventually('Option text is synchronized', languageReady, Boolean);
    await js(
      'window.ironLeanTest.editorAction("editor.action.triggerSuggest");',
    );
    await eventually(
      'Monaco suggests Lean’s dotted option',
      () =>
        js(
          'return document.querySelector(".suggest-widget.visible")?.textContent ?? "";',
        ),
      (text) => text.includes('pp.universes') || text.includes('universes'),
    );
    await js('window.ironLeanTest.editorAction("acceptSelectedSuggestion");');
    await eventually(
      'Accepting the option preserves the prefix',
      () => js('return window.ironLeanTest.text();'),
      (text) => text.startsWith('set_option pp.universes true'),
    );

    await js(
      'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(1, 13);',
      `#check Nat.succ\n\n${source}`,
    );
    await eventually('Definition text is synchronized', languageReady, Boolean);
    await js('window.ironLeanTest.editorAction("editor.action.showHover");');
    await eventually(
      'Monaco renders Lean hover contents',
      () =>
        js(
          'return Array.from(document.querySelectorAll(".monaco-hover")).map(node => node.textContent).join(" ");',
        ),
      (text) => /Nat\.succ|Nat → Nat/.test(text),
    );
    await js(`window.ironLeanTest.beforeDefinitionOpen = () => new Promise(resolve => { window.ironLeanTest.releaseDefinition = resolve; });
      window.ironLeanTest.editorAction('editor.action.revealDefinition');`);
    await eventually(
      'Go to Definition reaches the guarded open',
      () => js('return !!window.ironLeanTest.releaseDefinition;'),
      Boolean,
    );
    await js(`window.ironLeanTest.position(1, 1);
      window.ironLeanTest.beforeDefinitionOpen = undefined;
      window.ironLeanTest.releaseDefinition();`);
    assert.equal(
      (await js('return window.ironLeanTest.tab();')).relative,
      'Proof.lean',
    );
    await js(
      `window.ironLeanTest.position(1, 13);
       window.ironLeanTest.definitionReads = [];
       window.ironLeanTest.beforeDefinitionOpen = () => new Promise(resolve => window.ironLeanTest.definitionReads.push(resolve));
       window.ironLeanTest.editorAction('editor.action.revealDefinition');`,
    );
    const heldReads = () =>
      js('return window.ironLeanTest.definitionReads.length;');
    await eventually(
      'The first same-caret definition is held',
      heldReads,
      (count) => count === 1,
    );
    await js(
      'window.ironLeanTest.editorAction("editor.action.revealDefinition");',
    );
    await eventually(
      'Another request supersedes it without moving the caret',
      heldReads,
      (count) => count === 2,
    );
    await js('window.ironLeanTest.definitionReads[0]();');
    assert.equal(
      (await js('return window.ironLeanTest.tab();')).relative,
      'Proof.lean',
    );
    await js(
      'window.ironLeanTest.beforeDefinitionOpen = undefined; window.ironLeanTest.definitionReads[1]();',
    );
    const definition = await eventually(
      'Go to Definition opens toolchain source read-only',
      () => js('return window.ironLeanTest.tab();'),
      (tab) => tab?.readOnly && tab.uri.endsWith('.lean'),
    );
    await eventually(
      'Read-only source does not enable Save',
      fileMenu,
      (items) => !items[1],
    );
    await eventually(
      'A read-only source can copy symbols but cannot insert',
      menu,
      (items) => items['lean-copy-symbol'] && !items['lean-insert-symbol'],
    );
    await js(
      `Array.from(document.querySelectorAll('#tabs button')).find(node => node.getAttribute('aria-label') === 'Close ' + arguments[0]).click();`,
      definition.relative,
    );
    await eventually(
      'Closing the source tab returns to the proof',
      () => js('return window.ironLeanTest.tab();'),
      (tab) => tab?.relative === 'Proof.lean',
    );
    await js(
      `window.ironLeanTest.replace(arguments[0]);
      window.ironLeanTest.position(1, 19);
      void window.ironLeanTest.definitionAtCursor().catch(() => undefined);`,
      `#check ("😀", Nat.succ)\n\n${source}`,
    );
    await eventually(
      'Definition sends an exact UTF-16 wire position',
      () => js('return window.ironLeanTest.definitionPosition;'),
      Boolean,
    ).then((position) => {
      assert.deepEqual(position, { line: 0, character: 18 });
    });
    await js(
      'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(4, 13);',
      source.replace('exact hp', 'exact hq'),
    );
    await eventually('Unsaved text produces a diagnostic', state, ({ panel }) =>
      /type mismatch|has type/i.test(panel),
    );
    await eventually(
      'Monaco marks the edited term',
      () => js('return window.ironLeanTest.markers();'),
      (markers) =>
        markers.some(
          (marker) =>
            marker.severity === 8 &&
            marker.startLineNumber === 4 &&
            marker.endLineNumber === 4 &&
            marker.startColumn < 13 &&
            marker.endColumn > 11,
        ),
    );

    const widgetSource = await readFile(
      new URL('../fixtures/WidgetProbe.lean', import.meta.url),
      'utf8',
    );
    const edited = `${widgetSource}\n${source}\n-- An unsaved comment\n`;
    await js(
      'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(arguments[1], 14);',
      edited,
      widgetSource.split('\n').length + 2,
    );
    await eventually(
      'Widget is rejected while goals render',
      state,
      (snapshot) =>
        hasGoals(snapshot) &&
        snapshot.panel.includes('Project widget JavaScript is disabled'),
    );
    assert.equal(
      await js(
        'return document.documentElement.dataset.ironLeanWidgetProbe ?? null;',
      ),
      null,
    );

    await writeFile(join(project, 'lakefile.toml'), 'name = [invalid');
    await start();
    await eventually(
      'Broken configuration is visible after restart',
      state,
      ({ status, startEnabled }) =>
        startEnabled && status.includes('Lake could not load'),
    );
    assert.equal(
      await js('return window.ironLeanTest.handshakeCompleted();'),
      true,
    );
    assert.equal(await js('return window.ironLeanTest.text();'), edited);
    await writeFile(join(project, 'lakefile.toml'), lakeConfig);
    await start();
    await eventually('Goals recover after repair and restart', state, hasGoals);
    assert.ok(
      (await js('return window.ironLeanTest.serverSession();')) > firstSession,
    );
    assert.equal(await js('return window.ironLeanTest.text();'), edited);
    assert.equal(await readFile(join(project, 'Proof.lean'), 'utf8'), source);
    assert.equal(await clickFile('Sources é/Scratch.lean'), true);
    await eventually(
      'The second file opened',
      () => js('return window.ironLeanTest.text();'),
      (text) => text.includes('True'),
    );
    await js(`window.ironLeanTest.replace('example : True := by trivial\\n');`);
    await eventually(
      'Editing enables the native Save item',
      fileMenu,
      (items) => items[1],
    );
    await js('void window.ironLeanTest.fileMenu("file-save");');
    await eventually(
      'Save writes the active tab',
      () => readFile(join(project, 'Sources é/Scratch.lean'), 'utf8'),
      (text) => text.includes('by trivial'),
    );
    assert.equal(await clickFile('Proof.lean'), true);
    await eventually(
      'The first tab retains its unsaved text',
      () => js('return window.ironLeanTest.text();'),
      (text) => text === edited,
    );
    assert.equal(
      await js('return document.querySelectorAll("#tabs > span").length;'),
      2,
    );
    await js(`const tab = Array.from(document.querySelectorAll('#tabs button')).find(node => node.getAttribute('aria-label') === 'Sources é/Scratch.lean');
      tab.focus(); tab.click();`);
    await eventually(
      'Activating a keyboard-focused tab transfers focus into Monaco',
      () =>
        js(
          `return document.querySelector('#editor').contains(document.activeElement);`,
        ),
      Boolean,
    );
    assert.equal(await clickFile('Proof.lean'), true);
    const candidate = join(sandbox, 'Another Lake workspace');
    await mkdir(candidate);
    for (const file of ['lean-toolchain', 'lakefile.toml', 'Proof.lean']) {
      await copyFile(join(fixture, file), join(candidate, file));
    }
    const sessionBeforeSwitch = await js(
      'return window.ironLeanTest.serverSession();',
    );
    await js('void window.ironLeanTest.openProject(arguments[0]);', sandbox);
    await eventually(
      'An invalid candidate is rejected',
      operationError,
      (text) => text.includes('Select a Lake project root'),
    );
    assert.equal(
      await js('return window.ironLeanTest.serverSession();'),
      sessionBeforeSwitch,
    );

    assert.equal(await clickFile('Sources é/Scratch.lean'), true);
    await js(`window.ironLeanTest.replace('-- staged snapshot');
      window.ironLeanTest.beforeSave = () => new Promise(resolve => { window.ironLeanTest.releaseSave = resolve; });`);
    await eventually(
      'Save is enabled for the staged snapshot',
      fileMenu,
      (items) => items[1],
    );
    await js('void window.ironLeanTest.fileMenu("file-save");');
    await eventually(
      'A save is in flight',
      () => js('return !!window.ironLeanTest.releaseSave;'),
      Boolean,
    );
    await js('void window.ironLeanTest.openProject(arguments[0]);', candidate);
    await eventually(
      'A switch waits for the save',
      fileMenu,
      (items) => !items[0] && !items[1],
    );
    await js(`void window.ironLeanTest.close();
      window.ironLeanTest.replace('-- newer unsaved edit');
      window.ironLeanTest.beforeSave = undefined;
      window.ironLeanTest.releaseSave();`);
    const decisionOpen = () =>
      js('return document.querySelector("#unsaved").open;');
    await eventually(
      'The original switch owns the confirmation',
      decisionOpen,
      Boolean,
    );
    await js(
      'document.querySelector("#unsaved button[value=cancel]").click();',
    );
    await eventually(
      'Cancelling restores the previous workbench',
      fileMenu,
      (items) => items[0] && items[1],
    );
    assert.equal(
      await readFile(join(project, 'Sources é/Scratch.lean'), 'utf8'),
      '-- staged snapshot\n',
    );
    assert.equal(
      await js('return window.ironLeanTest.text();'),
      '-- newer unsaved edit',
    );

    await writeFile(
      join(project, 'Sources é/Scratch.lean'),
      '-- external change',
    );
    await js('void window.ironLeanTest.openProject(arguments[0]);', candidate);
    await eventually(
      'The second switch can ask to save all',
      decisionOpen,
      Boolean,
    );
    await js('document.querySelector("#unsaved button[value=save]").click();');
    await eventually('Save All reports the conflict', operationError, (text) =>
      text.includes('Could not save Sources'),
    );
    assert.equal(
      await js('return window.ironLeanTest.serverSession();'),
      sessionBeforeSwitch,
    );
    assert.equal(await readFile(join(project, 'Proof.lean'), 'utf8'), edited);
    assert.equal(
      await readFile(join(project, 'Sources é/Scratch.lean'), 'utf8'),
      '-- external change',
    );
    const reviewDirectory = process.env.IRON_LEAN_UI_REVIEW_DIR;
    if (reviewDirectory) {
      assert.equal(await clickFile('Proof.lean'), true);
      await js(
        'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(2, 14);',
        source,
      );
      await eventually(
        'The visual fixture still has a live proof',
        state,
        hasGoals,
      );
      await js(
        `document.querySelector('#output-button').click();
        void window.ironLeanTest.openProject(arguments[0]);`,
        sandbox,
      );
      await eventually(
        'The visual fixture has an operation error',
        operationError,
        Boolean,
      );
      async function screenshot(name) {
        const png = await webdriver(`/session/${session}/screenshot`);
        await writeFile(
          join(reviewDirectory, `${name}.png`),
          Buffer.from(png, 'base64'),
        );
      }
      for (const [mode, dark] of [
        ['dark', true],
        ['light', false],
      ]) {
        await js('void window.ironLeanTest.appearance(arguments[0]);', dark);
        await js(
          'void window.ironLeanTest.openProject(arguments[0]);',
          sandbox,
        );
        await eventually(
          'The operation error is present in this appearance',
          operationError,
          Boolean,
        );
        for (const [width, height] of [
          [1200, 780],
          [840, 600],
        ]) {
          await js(
            'void window.ironLeanTest.resize(arguments[0], arguments[1]);',
            width,
            height,
          );
          await eventually(
            'The review window has resized and the status bar still sits at the bottom',
            () =>
              js(`return {
            width: innerWidth, height: innerHeight, scheme: document.documentElement.style.colorScheme,
            bottom: document.querySelector('#status-bar').getBoundingClientRect().bottom,
            caret: document.querySelector('#cursor-position').textContent,
            editor: document.querySelector('#editor').clientHeight,
            editorBottom: document.querySelector('#editor').getBoundingClientRect().bottom,
            sideRight: document.querySelector('#project').getBoundingClientRect().right,
            proofRight: document.querySelector('#infoview').getBoundingClientRect().right,
            proofBottom: document.querySelector('#infoview').getBoundingClientRect().bottom,
            locationColor: getComputedStyle(document.querySelector('#infoview details[data-vscode-context] > summary')).color,
            outputTop: document.querySelector('#lean-output').getBoundingClientRect().top,
            projectTruncated: document.querySelector('#project').scrollWidth > document.querySelector('#project').clientWidth,
          };`),
            (layout) =>
              Math.abs(layout.width - width) < 2 &&
              // The native title bar takes part of the window's requested height.
              Math.abs(layout.height - height) < 48 &&
              Math.abs(layout.bottom - layout.height) < 1 &&
              layout.scheme === mode &&
              layout.caret === 'Ln 2, Col 14' &&
              layout.editor > 250 &&
              layout.sideRight <= layout.width &&
              layout.proofRight <= layout.width &&
              layout.editorBottom <= layout.outputTop + 1 &&
              layout.proofBottom <= layout.outputTop + 1 &&
              layout.locationColor ===
                (dark ? 'rgb(204, 204, 204)' : 'rgb(59, 59, 59)') &&
              (width !== 840 || layout.projectTruncated),
          );
          await js(
            `document.querySelector(arguments[0]).focus();`,
            width === 840 ? '#tabs [aria-current="true"]' : '#files button',
          );
          await screenshot(`${mode}-${width}`);
        }
        await js('void window.ironLeanTest.quit();');
        await eventually('The review dialog is visible', decisionOpen, Boolean);
        await screenshot(`${mode}-unsaved`);
        await js(
          'document.querySelector("#unsaved button[value=cancel]").click();',
        );
        await eventually(
          'The review dialog returned to editing',
          decisionOpen,
          (isOpen) => !isOpen,
        );
      }
      await js(
        'void window.ironLeanTest.appearance(null); void window.ironLeanTest.resize(1200, 780);',
      );
    }
    const retired = leanProcesses();
    await js(
      `window.ironLeanTest.beforeStopLean = () => new Promise(resolve => { window.ironLeanTest.releaseStop = resolve; });`,
    );
    await start();
    await eventually(
      'The old server teardown is held independently',
      () => js('return !!window.ironLeanTest.releaseStop;'),
      Boolean,
    );
    await js('void window.ironLeanTest.openProject(arguments[0]);', candidate);
    await eventually(
      'The replacement can be committed after discarding',
      decisionOpen,
      Boolean,
    );
    await js(
      'document.querySelector("#unsaved button[value=discard]").click();',
    );
    assert.doesNotMatch(
      await js('return document.querySelector("#project").textContent;'),
      /Another Lake workspace/,
    );
    await js(
      `window.ironLeanTest.beforeStopLean = undefined; window.ironLeanTest.releaseStop();`,
    );
    await eventually(
      'The replacement became active',
      () => js('return document.querySelector("#project").textContent;'),
      (path) => path.endsWith('Another Lake workspace'),
    );
    await waitForLeanExit(retired.pids);
    assert.equal(await clickFile('Proof.lean'), true);
    await eventually(
      'The replacement proof opened',
      () => js('return window.ironLeanTest.text();'),
      (text) => text === source,
    );
    await js('window.ironLeanTest.position(2, 14);');
    await start();
    await eventually(
      'The replacement owns its own Lean service',
      state,
      hasGoals,
    );
    await writeFile(
      configPath,
      `${lakeConfig}\n# change in the retired project\n`,
    );
    await delay(250);
    assert.equal(
      await configuration(),
      '',
      'The previous project cannot set the new configuration notice',
    );
    await js(
      'window.ironLeanTest.replace(arguments[0]);',
      `${source}\n-- Pending edit in the replacement\n`,
    );
    const running = leanProcesses();
    await js('void window.ironLeanTest.quit(); return true;');
    await eventually(
      'Quit asks about the dirty tab',
      () => js('return document.querySelector("#unsaved").open;'),
      Boolean,
    );
    await js(
      'document.querySelector("#unsaved button[value=discard]").click();',
    );
    await waitForLeanExit(running.pids);
    console.log(
      'Native proof smoke passed: live goals, diagnostics, widget boundary, and workspace recovery.',
    );
  }
} finally {
  if (loogleServer) await loogleServer.close().catch(() => undefined);
  if (approvedInstall)
    await writeFile(join(elanHome, 'release-install'), '').catch(
      () => undefined,
    );
  if (session) {
    await webdriver(`/session/${session}/execute/sync`, {
      script: 'return window.ironLeanTest?.stop()',
      args: [],
    }).catch(() => undefined);
    await webdriver(`/session/${session}`, undefined, 'DELETE').catch(
      () => undefined,
    );
  }
  if (app.exitCode === null && app.signalCode === null) app.kill();
  await exited;
  await rm(sandbox, { recursive: true, force: true });
}
