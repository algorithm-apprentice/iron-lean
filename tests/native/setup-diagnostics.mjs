import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function verifySetupDiagnosticsPreProject({
  js,
  menu,
  dispatch,
  eventually,
  exportPath,
  urlLogPath,
  capture,
}) {
  // 1. Pre-project Help submenu and Command Palette expose all 7 commands.
  await eventually(
    'Pre-project Help commands initialize with Show Lean Output disabled until output exists',
    menu,
    (items) =>
      items['docs-show-setup-guide'] &&
      items['troubleshooting-show-guide'] &&
      items['troubleshooting-show-setup-information'] &&
      items['docs-show-manual'] &&
      items['docs-show-resources'] &&
      items['docs-show-abbreviations'] &&
      items['troubleshooting-show-output'] === false &&
      items['view-lean-output'] === false,
  );

  // Command Palette lists all 7 commands.
  await dispatch('view-command-palette');
  await eventually(
    'Command Palette opens',
    () => js('return document.querySelector("#workbench-picker").open;'),
    Boolean,
  );
  const paletteIds = await js(
    `return [...document.querySelectorAll('#workbench-picker-results option')].map(o => o.textContent);`,
  );
  const paletteText = paletteIds.join('\n');
  for (const label of [
    'Setup Guide',
    'Troubleshooting Guide',
    'Show Setup Information',
    'Show Lean Output',
    'Lean 4 Extension Manual',
    'Documentation Resources',
    'Unicode Input Abbreviations',
  ]) {
    assert.ok(
      paletteText.includes(label),
      `Command Palette should include ${label}`,
    );
  }
  await js('document.querySelector("#workbench-picker").close("cancel");');
  await eventually(
    'Command Palette closes',
    () => js('return !document.querySelector("#workbench-picker").open;'),
    Boolean,
  );

  // 2. docs-show-abbreviations opens #symbol-picker.
  await dispatch('docs-show-abbreviations');
  await eventually(
    'Unicode Input Abbreviations opens #symbol-picker',
    () => js('return document.querySelector("#symbol-picker").open;'),
    Boolean,
  );
  await js('document.querySelector("#symbol-picker").close("cancel");');
  await eventually(
    'Symbol picker closes',
    () => js('return !document.querySelector("#symbol-picker").open;'),
    Boolean,
  );

  // 3. docs-show-manual and Documentation Resources log exact hardcoded HTTPS URLs.
  await dispatch('docs-show-manual');
  await eventually(
    'docs-show-manual logs the pinned extension manual HTTPS URL',
    async () => (await readFile(urlLogPath, 'utf8').catch(() => '')).trim(),
    (content) =>
      content.includes(
        'https://github.com/leanprover/vscode-lean4/blob/9ac77ca57bf7b7ee5907269142a5bef979aa15bf/vscode-lean4/manual/manual.md',
      ),
  );

  // Compact 840x600 viewport check across Light & Dark Modern and all 4 tabs.
  await js('return window.ironLeanTest.resize(840, 600);');
  await dispatch('docs-show-resources');
  await eventually(
    'Documentation Resources tab opens inside #setup-help-dialog',
    () =>
      js(
        'return document.querySelector("#setup-help-dialog").open && !document.querySelector("#setup-tab-resources").hidden;',
      ),
    Boolean,
  );
  for (const resourceId of ['learn', 'leanManual', 'mathlibDocs', 'zulip']) {
    await js(
      `document.querySelector('#setup-resources-list [data-help-resource="' + arguments[0] + '"]').click();`,
      resourceId,
    );
  }
  await eventually(
    'All 5 curated HelpResource URLs are recorded via open_help_url',
    async () =>
      (await readFile(urlLogPath, 'utf8').catch(() => ''))
        .trim()
        .split('\n')
        .filter(Boolean),
    (urls) =>
      urls.includes('https://lean-lang.org/learn/') &&
      urls.includes('https://lean-lang.org/doc/reference/latest/') &&
      urls.includes('https://leanprover-community.github.io/mathlib4_docs/') &&
      urls.includes('https://leanprover.zulipchat.com/') &&
      urls.includes(
        'https://github.com/leanprover/vscode-lean4/blob/9ac77ca57bf7b7ee5907269142a5bef979aa15bf/vscode-lean4/manual/manual.md',
      ),
  );

  // Switch to Guide, Troubleshooting, and Info tabs in Dark & Light Modern at 840x600.
  for (const dark of [true, false]) {
    await js('return window.ironLeanTest.appearance(arguments[0]);', dark);
    for (const tab of ['guide', 'troubleshooting', 'info', 'resources']) {
      await js(
        `document.querySelector('#setup-help-dialog [data-setup-tab="' + arguments[0] + '"]').click();`,
        tab,
      );
      await eventually(
        `Setup tab ${tab} renders within 840x600`,
        () =>
          js(
            `const dlg = document.querySelector('#setup-help-dialog');
             const rect = dlg.getBoundingClientRect();
             const tabHidden = document.querySelector('#setup-tab-' + arguments[0]).hidden;
             const loaded = arguments[0] === 'resources' || document.querySelector('#setup-info-markdown').textContent.includes('Iron Lean Setup Information');
             return !tabHidden && loaded && rect.width <= 840 && rect.height <= 600;`,
            tab,
          ),
        Boolean,
      );
    }
  }
  await capture?.('setup-help-dialog-light');
  await js('return window.ironLeanTest.appearance(true);');

  // Verify live isolated ELAN_HOME report, Copy Markdown, and Export Report…
  await js(
    `document.querySelector('#setup-help-dialog [data-setup-tab="info"]').click();`,
  );
  const markdownText = await eventually(
    'Setup Information Markdown includes Lean 4.36.0 and cached warning',
    () =>
      js('return document.querySelector("#setup-info-markdown").textContent;'),
    (text) =>
      text.includes('# Iron Lean Setup Information') &&
      text.includes('4.36.0') &&
      text.includes('## Setup Warnings'),
  );

  await js(
    `window.ironLeanTest.copiedText = '';
     window.ironLeanTest.clipboardWrite = (text) => { window.ironLeanTest.copiedText = text; return Promise.resolve(); };`,
  );
  await js('document.querySelector("#setup-copy-markdown").click();');
  await eventually(
    'Copy Markdown writes the full setup report to clipboard',
    () => js('return window.ironLeanTest.copiedText;'),
    (copied) => copied === markdownText,
  );

  await js('document.querySelector("#setup-export-markdown").click();');
  await eventually(
    'Export Report writes the Markdown atomically to IRON_LEAN_TEST_EXPORT_PATH',
    async () => readFile(exportPath, 'utf8').catch(() => ''),
    (exported) => exported === markdownText,
  );

  // Close #setup-help-dialog.
  await js('document.querySelector("#setup-help-close").click();');
  await eventually(
    'Setup dialog closes',
    () => js('return !document.querySelector("#setup-help-dialog").open;'),
    Boolean,
  );

  // 4. Pre-project Lean Output & troubleshooting-show-output.
  await js(
    'window.ironLeanTest.emitOutput("Pre-project setup diagnostic line");',
  );
  await eventually(
    'Output commands enable once pre-project output exists',
    menu,
    (items) =>
      items['view-lean-output'] && items['troubleshooting-show-output'],
  );
  await dispatch('troubleshooting-show-output');
  await eventually(
    'troubleshooting-show-output opens and focuses Output',
    () =>
      js(
        'return !document.querySelector("#lean-output").hidden && document.activeElement?.id === "output-button";',
      ),
    Boolean,
  );
  // Repeating troubleshooting-show-output must NOT toggle it closed.
  await dispatch('troubleshooting-show-output');
  assert.equal(
    await js('return !document.querySelector("#lean-output").hidden;'),
    true,
    'troubleshooting-show-output must keep Output open when already visible',
  );
  await dispatch('view-lean-output');
  await eventually(
    'view-lean-output toggles Output closed',
    () => js('return document.querySelector("#lean-output").hidden;'),
    Boolean,
  );

  // 5. Settings dialog at compact 840x600: read-only always-ask, autofocusOutput, showSetupWarnings.
  await dispatch('app-settings');
  await eventually(
    'Lean Settings opens at compact 840x600',
    () =>
      js(
        `const dlg = document.querySelector('#unicode-settings');
         const rect = dlg.getBoundingClientRect();
         const alwaysAsk = document.querySelector('#diagnostics-always-ask-install');
         return dlg.open && rect.width <= 840 && rect.height <= 600 && alwaysAsk.checked && alwaysAsk.disabled;`,
      ),
    Boolean,
  );
  await js(`
    document.querySelector('#diagnostics-autofocus-output').checked = true;
    document.querySelector('#diagnostics-show-setup-warnings').checked = false;
    document.querySelector('#unicode-settings button[value="apply"]').click();
  `);
  await eventually(
    'Lean Settings applies and closes',
    () => js('return !document.querySelector("#unicode-settings").open;'),
    Boolean,
  );

  // autofocusOutput reveals Output when closed without stealing focus.
  await js('document.querySelector("#welcome-open").focus();');
  await js('window.ironLeanTest.emitOutput("Auto-revealed output line");');
  await eventually(
    'autofocusOutput reveals Lean Output when bottom panel is closed',
    () => js('return !document.querySelector("#lean-output").hidden;'),
    Boolean,
  );
  assert.equal(
    await js('return document.activeElement?.id;'),
    'welcome-open',
    'autofocusOutput must not steal keyboard focus',
  );

  // showSetupWarnings: false hides warnings in Troubleshooting UI while retaining them in Markdown.
  await dispatch('troubleshooting-show-guide');
  await eventually(
    'Troubleshooting hides warnings when showSetupWarnings is false while Markdown retains them',
    () =>
      js(
        `const dlg = document.querySelector('#setup-help-dialog');
         const md = document.querySelector('#setup-info-markdown').textContent;
         const warnings = document.querySelectorAll('#setup-issues .setup-warning').length;
         return dlg.open && md.includes('## Setup Warnings') && warnings === 0;`,
      ),
    Boolean,
  );
  await js('document.querySelector("#setup-help-close").click();');
  await eventually(
    'Setup dialog closes',
    () => js('return !document.querySelector("#setup-help-dialog").open;'),
    Boolean,
  );

  // Re-enable showSetupWarnings and confirm warning row reappears.
  await dispatch('app-settings');
  await eventually(
    'Settings opens',
    () => js('return document.querySelector("#unicode-settings").open;'),
    Boolean,
  );
  await js(`
    document.querySelector('#diagnostics-show-setup-warnings').checked = true;
    document.querySelector('#unicode-settings button[value="apply"]').click();
  `);
  await eventually(
    'Settings closes',
    () => js('return !document.querySelector("#unicode-settings").open;'),
    Boolean,
  );
  await dispatch('troubleshooting-show-guide');
  await eventually(
    'Troubleshooting shows warnings when showSetupWarnings is true',
    () =>
      js(
        `return document.querySelector('#setup-help-dialog').open && document.querySelectorAll('#setup-issues .setup-warning').length > 0;`,
      ),
    Boolean,
  );
  await js('document.querySelector("#setup-help-close").click();');
  await eventually(
    'Setup dialog closes',
    () => js('return !document.querySelector("#setup-help-dialog").open;'),
    Boolean,
  );
  await js('return window.ironLeanTest.resize(1100, 760);');
}

export async function verifySetupDiagnosticsProject({
  js,
  menu,
  dispatch,
  eventually,
  project,
  start,
  state,
  hasGoals,
}) {
  const helpCommands = [
    'docs-show-setup-guide',
    'troubleshooting-show-guide',
    'troubleshooting-show-setup-information',
    'troubleshooting-show-output',
    'docs-show-manual',
    'docs-show-resources',
    'docs-show-abbreviations',
  ];

  // 6. Trust and start Lean 4.36 in the opened Lake project.
  await js('window.ironLeanTest.position(2, 14);');
  await start();
  await eventually('Initial Lean session reaches live goals', state, hasGoals);

  // All 7 Help commands remain enabled with project open.
  const openMenu = await menu();
  for (const id of helpCommands) {
    assert.equal(
      openMenu[id],
      true,
      `Help command ${id} should be enabled with project open`,
    );
  }

  // autofocusOutput must NOT clobber an open Problems panel.
  await dispatch('view-problems');
  await eventually(
    'Problems panel opens',
    () => js('return !document.querySelector("#lean-problems").hidden;'),
    Boolean,
  );
  await js('window.ironLeanTest.emitOutput("Line while problems open");');
  assert.equal(
    await js(
      'return !document.querySelector("#lean-problems").hidden && document.querySelector("#lean-output").hidden;',
    ),
    true,
    'autofocusOutput must not clobber open Problems panel',
  );

  // 7. Enable server logging with .lake/logs -> restart notice -> real Lean 4.36 LSP_*.log!
  await dispatch('app-settings');
  await eventually(
    'Settings opens for server logging',
    () => js('return document.querySelector("#unicode-settings").open;'),
    Boolean,
  );
  await js(`
    document.querySelector('#diagnostics-logging-enabled').checked = true;
    document.querySelector('#diagnostics-logging-dir').value = '.lake/logs';
    document.querySelector('#unicode-settings button[value="apply"]').click();
  `);
  await eventually(
    'Settings closes after enabling logging',
    () => js('return !document.querySelector("#unicode-settings").open;'),
    Boolean,
  );

  await eventually(
    'Changing server logging raises the restart notice',
    () => js('return document.querySelector("#configuration").textContent;'),
    (text) => /server logging/i.test(text),
  );

  const beforeSession = await js('return window.ironLeanTest.serverSession();');
  await dispatch('lean-restart');
  await eventually(
    'Lean restarts with authorized logCfg and reaches live goals',
    async () => ({
      session: await js('return window.ironLeanTest.serverSession();'),
      text: await state(),
    }),
    ({ session, text }) => session !== beforeSession && hasGoals(text),
  );

  const logDir = join(project, '.lake', 'logs');
  const logFiles = await eventually(
    'Real Lean 4.36 writes LSP_*.log inside .lake/logs',
    async () =>
      (await readdir(logDir).catch(() => [])).filter(
        (name) => name.startsWith('LSP_') && name.endsWith('.log'),
      ),
    (files) => files.length > 0,
  );
  const logContent = await readFile(join(logDir, logFiles[0]), 'utf8');
  assert.ok(
    logContent.length > 0,
    'Lean 4.36 LSP log file should contain logged traffic',
  );

  // 8. Invalid absolute logging.dir (/System) logs warning in Output and still starts Lean without logCfg.
  await dispatch('app-settings');
  await eventually(
    'Settings opens for invalid log dir test',
    () => js('return document.querySelector("#unicode-settings").open;'),
    Boolean,
  );
  await js(`
    document.querySelector('#diagnostics-logging-dir').value = '/System';
    document.querySelector('#unicode-settings button[value="apply"]').click();
  `);
  await eventually(
    'Settings closes',
    () => js('return !document.querySelector("#unicode-settings").open;'),
    Boolean,
  );
  const sessionBeforeInvalid = await js(
    'return window.ironLeanTest.serverSession();',
  );
  await dispatch('lean-restart');
  await eventually(
    'Lean starts cleanly while warning about invalid logging.dir in Output',
    async () => ({
      session: await js('return window.ironLeanTest.serverSession();'),
      text: await state(),
      output: await js('return document.querySelector("#output").textContent;'),
    }),
    ({ session, text, output }) =>
      session !== sessionBeforeInvalid &&
      hasGoals(text) &&
      output.includes('Lean server logging disabled:'),
  );

  // 9. Unauthorized logCfg.logDir is rejected at the native LSP input boundary.
  await dispatch('app-settings');
  await eventually(
    'Settings opens to disable logging before wire-boundary test',
    () => js('return document.querySelector("#unicode-settings").open;'),
    Boolean,
  );
  await js(`
    document.querySelector('#diagnostics-logging-enabled').checked = false;
    document.querySelector('#diagnostics-logging-dir').value = '';
    document.querySelector('#unicode-settings button[value="apply"]').click();
  `);
  await eventually(
    'Settings closes',
    () => js('return !document.querySelector("#unicode-settings").open;'),
    Boolean,
  );
  const cleanSession = await js('return window.ironLeanTest.serverSession();');
  await dispatch('lean-restart');
  await eventually(
    'Lean restarts cleanly without logging enabled',
    async () => ({
      session: await js('return window.ironLeanTest.serverSession();'),
      text: await state(),
    }),
    ({ session, text }) => session !== cleanSession && hasGoals(text),
  );
  const directErr = await js(`
    const session = window.ironLeanTest.serverSession();
    return window.__TAURI_INTERNALS__.invoke('send_lean', {
      session,
      message: {
        jsonrpc: '2.0',
        id: 999999,
        method: 'initialize',
        params: { initializationOptions: { logCfg: { logDir: '/private/tmp/smuggled-logs' } } },
      },
    }).then(() => '', (error) => String(error));
  `);
  assert.match(
    directErr,
    /Unauthorized Lean server log directory/,
    'send_lean must reject unauthorized logCfg.logDir at the native boundary',
  );
  await js(
    `window.ironLeanTest.overrideLogCfg = { logDir: '/private/tmp/smuggled-logs' };`,
  );
  await dispatch('lean-restart');
  await eventually(
    'Initialize handshake fails when renderer sends unauthorized logCfg.logDir',
    () =>
      js(
        'return document.querySelector("#infoview").textContent + "\\n" + document.querySelector("#status").textContent;',
      ),
    (text) => /Lean server unavailable/i.test(text),
  );
  await js('window.ironLeanTest.overrideLogCfg = undefined;');
}
