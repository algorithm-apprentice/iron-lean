import assert from 'node:assert/strict';
import {
  mkdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';

export async function createElanManagerFixture(
  sandbox,
  elanHome,
  realElan,
  sysroot,
) {
  await Promise.all([
    mkdir(join(elanHome, 'bin'), { recursive: true }),
    mkdir(join(elanHome, 'toolchains'), { recursive: true }),
  ]);
  const tc436 = join(elanHome, 'toolchains', 'leanprover--lean4---v4.36.0');
  const tc435 = join(elanHome, 'toolchains', 'leanprover--lean4---v4.35.0');
  const customTarget = join(sandbox, 'custom-local-lean');
  await mkdir(join(customTarget, 'bin'), { recursive: true });
  await symlink(sysroot, tc436);
  // Real copyable empty directory for v4.35.0 so real `elan toolchain uninstall` can remove it!
  await mkdir(join(tc435, 'bin'), { recursive: true });
  await symlink(customTarget, join(elanHome, 'toolchains', 'my-local-lean'));
  await writeFile(
    join(elanHome, 'settings.toml'),
    'default_toolchain = "leanprover/lean4:v4.36.0"\nversion = "12"\n',
  );

  const logFile = join(elanHome, 'elan-manager.log');
  const offlineFlag = join(elanHome, 'offline-warn');
  const holdFlag = join(elanHome, 'hold-install');
  const grandchildPidFile = join(elanHome, 'grandchild.pid');

  await writeFile(
    join(elanHome, 'bin/elan'),
    `#!/bin/sh
printf '%s\\n' "$*" >> '${logFile}'
if [ "$1" = 'toolchain' ] && [ "$2" = 'install' ]; then
  if [ -f '${offlineFlag}' ]; then
    printf 'downloading...\\rprogress 42%%\\r' >&2
    printf 'warning: failed to query latest release, using existing version\\n' >&2
    exit 0
  fi
  if [ -f '${holdFlag}' ]; then
    sh -c 'sleep 30' &
    printf '%s\\n' "$!" > '${grandchildPidFile}'
    wait
    exit 0
  fi
  exit 0
fi
exec '${realElan}' "$@"
`,
    { mode: 0o700 },
  );

  return {
    tc436,
    tc435,
    customTarget,
    logFile,
    offlineFlag,
    holdFlag,
    grandchildPidFile,
  };
}

export async function verifyElanManagerPreProject({
  js,
  menu,
  dispatch,
  eventually,
  fixture,
  capture,
}) {
  const cmds = [
    'setup-select-default-toolchain',
    'setup-update-release-channel',
    'setup-uninstall-toolchains',
  ];

  // 1. Pre-project Lean menu & Command Palette expose all 3 global toolchain commands.
  await eventually(
    'Pre-project global Elan commands are enabled',
    menu,
    (items) => cmds.every((id) => items[id] === true),
  );
  await dispatch('view-command-palette');
  await eventually(
    'Command Palette opens',
    () => js('return document.querySelector("#workbench-picker").open;'),
    Boolean,
  );
  const paletteText = (
    await js(
      `return [...document.querySelectorAll('#workbench-picker-results option')].map(o => o.textContent);`,
    )
  ).join('\n');
  for (const label of [
    'Select Default Lean Version',
    'Update Release Channel',
    'Uninstall Lean Versions',
  ]) {
    assert.ok(paletteText.includes(label), `Palette missing ${label}`);
  }
  await js('document.querySelector("#workbench-picker").close("cancel");');
  await eventually(
    'Command Palette closes',
    () => js('return !document.querySelector("#workbench-picker").open;'),
    Boolean,
  );

  // 2. Select Default Lean Version… -> switch to already-installed v4.35.0 WITHOUT consent prompt!
  await dispatch('setup-select-default-toolchain');
  await eventually(
    'Default version picker loads installed versions',
    () =>
      js(
        `const dlg = document.querySelector('#workbench-picker');
         const opts = [...document.querySelectorAll('#workbench-picker-results option')].map(o => o.textContent);
         return dlg.open && opts.some(t => t.includes('v4.35.0'));`,
      ),
    Boolean,
  );
  await js(`
    const sel = document.querySelector('#workbench-picker-results');
    const idx = [...sel.options].findIndex(o => o.textContent.includes('v4.35.0'));
    sel.selectedIndex = idx;
    sel.dispatchEvent(new Event('change'));
    document.querySelector('#workbench-picker button[value="select"]').click();
  `);
  await eventually(
    'Installed exact switch updates default toolchain without consent prompt',
    () => js('return document.querySelector("#status").textContent;'),
    (text) =>
      text.includes('Default Lean version set to leanprover/lean4:v4.35.0'),
  );

  // 3. Select Default Lean Version… -> pick 'stable' channel -> consent prompt focused on Cancel!
  await dispatch('setup-select-default-toolchain');
  await eventually(
    'Default version picker opens for channel selection',
    () =>
      js(
        `const dlg = document.querySelector('#workbench-picker');
         const opts = [...document.querySelectorAll('#workbench-picker-results option')];
         return dlg.open && opts.length > 0 && opts[0].textContent.includes('stable');`,
      ),
    Boolean,
  );
  await js(`
    const sel = document.querySelector('#workbench-picker-results');
    sel.selectedIndex = 0;
    sel.dispatchEvent(new Event('change'));
    document.querySelector('#workbench-picker button[value="select"]').click();
  `);
  await eventually(
    'Channel selection opens consent dialog with Cancel focused and offline-preflight disclosure',
    () =>
      js(
        `const dlg = document.querySelector('#lake-confirm');
         return dlg.open &&
           document.activeElement?.id === 'lake-confirm-cancel' &&
           document.querySelector('#lake-confirm-message').textContent.includes('offline preflight');`,
      ),
    Boolean,
  );
  // Cancel leaves Elan untouched.
  const logBeforeCancel = await readFile(fixture.logFile, 'utf8');
  await js('document.querySelector("#lake-confirm-cancel").click();');
  await eventually(
    'Consent dialog closes on Cancel',
    () => js('return !document.querySelector("#lake-confirm").open;'),
    Boolean,
  );
  assert.equal(await readFile(fixture.logFile, 'utf8'), logBeforeCancel);

  // Confirm runs two-step `toolchain install -- stable` then `default -- stable`!
  await dispatch('setup-select-default-toolchain');
  await eventually(
    'Default version picker reopens',
    () =>
      js(
        'return document.querySelector("#workbench-picker").open && document.querySelectorAll("#workbench-picker-results option").length > 0;',
      ),
    Boolean,
  );
  await js(`
    const sel = document.querySelector('#workbench-picker-results');
    sel.selectedIndex = 0;
    sel.dispatchEvent(new Event('change'));
    document.querySelector('#workbench-picker button[value="select"]').click();
  `);
  await eventually(
    'Consent dialog reopens',
    () => js('return document.querySelector("#lake-confirm").open;'),
    Boolean,
  );
  await js('document.querySelector("#lake-confirm-accept").click();');
  await eventually(
    'Two-step channel install and default completes',
    () => js('return document.querySelector("#status").textContent;'),
    (text) => text.includes('Default Lean version set to stable'),
  );
  const logAfterStable = await readFile(fixture.logFile, 'utf8');
  assert.ok(logAfterStable.includes('toolchain install -- stable'));
  assert.ok(logAfterStable.includes('default -- stable'));

  // Also exercise selecting an uninstalled exact tag (v4.34.0) -> consent prompt -> Cancel leaves Elan untouched!
  await dispatch('setup-select-default-toolchain');
  await eventually(
    'Default version picker opens for uninstalled exact tag',
    () => js('return document.querySelector("#workbench-picker").open;'),
    Boolean,
  );
  await js(`
    const input = document.querySelector('#workbench-picker input');
    input.value = 'v4.34.0';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  `);
  await eventually(
    'Uninstalled exact tag v4.34.0 appears in picker',
    () =>
      js(
        `return [...document.querySelectorAll('#workbench-picker-results option')].some(o => o.textContent.includes('v4.34.0'));`,
      ),
    Boolean,
  );
  await js(`
    const sel = document.querySelector('#workbench-picker-results');
    sel.selectedIndex = 0;
    sel.dispatchEvent(new Event('change'));
    document.querySelector('#workbench-picker button[value="select"]').click();
  `);
  await eventually(
    'Uninstalled exact tag opens consent dialog with Cancel focused',
    () =>
      js(
        `return document.querySelector('#lake-confirm').open &&
          document.activeElement?.id === 'lake-confirm-cancel' &&
          document.querySelector('#lake-confirm-message').textContent.includes('v4.34.0');`,
      ),
    Boolean,
  );
  const logBeforeExactCancel = await readFile(fixture.logFile, 'utf8');
  await js('document.querySelector("#lake-confirm-cancel").click();');
  await eventually(
    'Exact tag consent closes on Cancel',
    () => js('return !document.querySelector("#lake-confirm").open;'),
    Boolean,
  );
  assert.equal(await readFile(fixture.logFile, 'utf8'), logBeforeExactCancel);

  // Switch default back to installed v4.36.0 so v4.35.0 is unused for the uninstall test!
  await dispatch('setup-select-default-toolchain');
  await eventually(
    'Picker opens to restore v4.36.0 default',
    () =>
      js(
        `return document.querySelector('#workbench-picker').open &&
          [...document.querySelectorAll('#workbench-picker-results option')].some(o => o.textContent.includes('v4.36.0'));`,
      ),
    Boolean,
  );
  await js(`
    const sel = document.querySelector('#workbench-picker-results');
    sel.selectedIndex = [...sel.options].findIndex(o => o.textContent.includes('v4.36.0'));
    sel.dispatchEvent(new Event('change'));
    document.querySelector('#workbench-picker button[value="select"]').click();
  `);
  await eventually(
    'Restored v4.36.0 default',
    () => js('return document.querySelector("#status").textContent;'),
    (text) =>
      text.includes('Default Lean version set to leanprover/lean4:v4.36.0'),
  );

  // 4. Update Release Channel… -> Cancel no-op, offline fallback warning, & live cancellation with PGID reaping!
  await dispatch('setup-update-release-channel');
  await eventually(
    'Release channel picker opens for Cancel test',
    () =>
      js(
        'return document.querySelector("#workbench-picker").open && document.querySelectorAll("#workbench-picker-results option").length === 3;',
      ),
    Boolean,
  );
  await js(`
    const sel = document.querySelector('#workbench-picker-results');
    sel.selectedIndex = 0;
    sel.dispatchEvent(new Event('change'));
    document.querySelector('#workbench-picker button[value="select"]').click();
  `);
  await eventually(
    'Channel update consent opens with Cancel focus',
    () =>
      js(
        'return document.querySelector("#lake-confirm").open && document.activeElement?.id === "lake-confirm-cancel";',
      ),
    Boolean,
  );
  const logBeforeChannelCancel = await readFile(fixture.logFile, 'utf8');
  await js('document.querySelector("#lake-confirm-cancel").click();');
  await eventually(
    'Channel update consent closes on Cancel',
    () => js('return !document.querySelector("#lake-confirm").open;'),
    Boolean,
  );
  assert.equal(await readFile(fixture.logFile, 'utf8'), logBeforeChannelCancel);

  await writeFile(fixture.offlineFlag, '1');
  await dispatch('setup-update-release-channel');
  await eventually(
    'Release channel picker opens',
    () =>
      js(
        'return document.querySelector("#workbench-picker").open && document.querySelectorAll("#workbench-picker-results option").length === 3;',
      ),
    Boolean,
  );
  await js(`
    const sel = document.querySelector('#workbench-picker-results');
    sel.selectedIndex = 0;
    sel.dispatchEvent(new Event('change'));
    document.querySelector('#workbench-picker button[value="select"]').click();
  `);
  await eventually(
    'Channel update consent opens with Cancel autofocus',
    () =>
      js(
        'return document.querySelector("#lake-confirm").open && document.activeElement?.id === "lake-confirm-cancel";',
      ),
    Boolean,
  );
  await js('document.querySelector("#lake-confirm-accept").click();');
  await eventually(
    'Offline fallback warning is surfaced truthfully in status',
    () => js('return document.querySelector("#status").textContent;'),
    (text) => text.includes('Could not reach the release server'),
  );
  await rm(fixture.offlineFlag, { force: true });

  // Live cancel with Escape during held install + competing command / close blocking + grandchild reaping!
  await writeFile(fixture.holdFlag, '1');
  await dispatch('setup-update-release-channel');
  await eventually(
    'Channel picker opens for cancel test',
    () =>
      js(
        'return document.querySelector("#workbench-picker").open && document.querySelectorAll("#workbench-picker-results option").length === 3;',
      ),
    Boolean,
  );
  await js(`
    const sel = document.querySelector('#workbench-picker-results');
    sel.selectedIndex = 1;
    sel.dispatchEvent(new Event('change'));
    document.querySelector('#workbench-picker button[value="select"]').click();
  `);
  await eventually(
    'Consent opens for cancel test',
    () => js('return document.querySelector("#lake-confirm").open;'),
    Boolean,
  );
  await js('document.querySelector("#lake-confirm-accept").click();');
  await eventually(
    'Progress modal opens and grandchild starts',
    async () => ({
      open: await js(
        'return document.querySelector("#lake-job-progress").open;',
      ),
      pid: (
        await readFile(fixture.grandchildPidFile, 'utf8').catch(() => '')
      ).trim(),
    }),
    ({ open, pid }) => open && /^\d+$/.test(pid),
  );
  const gpid = Number(
    (await readFile(fixture.grandchildPidFile, 'utf8')).trim(),
  );

  // Competing commands and window close are disabled while Elan job runs!
  const duringMenu = await menu();
  assert.equal(duringMenu['setup-select-default-toolchain'], false);
  assert.equal(duringMenu['file-close-window'], false);
  assert.equal(duringMenu['quit-iron-lean'], false);

  // Pressing Escape cancels cleanly without prematurely closing the modal.
  await js(`
    document.querySelector('#lake-job-progress').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    );
  `);
  await eventually(
    'Live cancellation completes and closes progress dialog',
    () =>
      js(
        `return !document.querySelector('#lake-job-progress').open &&
          document.querySelector('#status').textContent.includes('cancelled');`,
      ),
    Boolean,
  );
  // Verify grandchild PID was killed by process-group SIGKILL.
  await eventually(
    'Grandchild process was reaped on cancel',
    () => {
      try {
        process.kill(gpid, 0);
        return false;
      } catch {
        return true;
      }
    },
    Boolean,
  );
  await rm(fixture.holdFlag, { force: true });

  // 5. Uninstall Lean Versions… at compact 840x600 in Dark Modern & Light Modern!
  await js('return window.ironLeanTest.resize(840, 600);');
  await dispatch('setup-uninstall-toolchains');
  await eventually(
    'Uninstall dialog opens with In use, Unused, and Custom / Linked badges',
    () =>
      js(
        `const dlg = document.querySelector('#elan-uninstall-dialog');
         const text = dlg.textContent;
         const rect = dlg.getBoundingClientRect();
         return dlg.open &&
           rect.width <= 840 && rect.height <= 600 &&
           text.includes('In use') &&
           text.includes('Unused') &&
           text.includes('Custom / Linked');`,
      ),
    Boolean,
  );
  for (const dark of [true, false]) {
    await js('return window.ironLeanTest.appearance(arguments[0]);', dark);
    await eventually(
      `Uninstall dialog fits 840x600 in ${dark ? 'Dark' : 'Light'} Modern`,
      () =>
        js(
          `const r = document.querySelector('#elan-uninstall-dialog').getBoundingClientRect();
           return r.width <= 840 && r.height <= 600;`,
        ),
      Boolean,
    );
  }
  await capture?.('elan-uninstall-light');
  await js('return window.ironLeanTest.appearance(true);');

  // Select Unused checks ONLY v4.35.0 (never v4.36.0 default or my-local-lean custom!).
  await js('document.querySelector("#elan-select-unused").click();');
  const selectedAfterUnused = await js(
    `return [...document.querySelectorAll('#elan-uninstall-list input:checked')].map(i => i.value);`,
  );
  assert.deepEqual(selectedAfterUnused, ['leanprover/lean4:v4.35.0']);

  // Click Uninstall Selected… -> Cancel leaves v4.35.0 intact.
  await js('document.querySelector("#elan-uninstall-confirm").click();');
  await eventually(
    'Destructive confirmation opens with Cancel focused and fits 840x600',
    () =>
      js(
        `const dlg = document.querySelector('#lake-confirm');
         const r = dlg.getBoundingClientRect();
         return dlg.open &&
           r.width <= 840 && r.height <= 600 &&
           document.activeElement?.id === 'lake-confirm-cancel' &&
           document.querySelector('#lake-confirm-message').textContent.includes('v4.35.0');`,
      ),
    Boolean,
  );
  await js('document.querySelector("#lake-confirm-cancel").click();');
  await eventually(
    'Destructive confirmation closes on Cancel',
    () => js('return !document.querySelector("#lake-confirm").open;'),
    Boolean,
  );
  assert.ok(
    await stat(fixture.tc435).then(
      () => true,
      () => false,
    ),
  );

  // Repeat and Confirm -> removes ONLY v4.35.0!
  await dispatch('setup-uninstall-toolchains');
  await eventually(
    'Uninstall dialog reopens',
    () => js('return document.querySelector("#elan-uninstall-dialog").open;'),
    Boolean,
  );
  await js(`
    document.querySelector('#elan-select-unused').click();
    document.querySelector('#elan-uninstall-confirm').click();
  `);
  await eventually(
    'Destructive confirmation reopens',
    () => js('return document.querySelector("#lake-confirm").open;'),
    Boolean,
  );
  await js('document.querySelector("#lake-confirm-accept").click();');
  await eventually(
    'Selected unused toolchain is uninstalled cleanly',
    () =>
      js(
        `return document.querySelector('#status').textContent.includes('Removed 1 Lean version') &&
          document.querySelector('#output').textContent.includes('leanprover/lean4:v4.35.0');`,
      ),
    Boolean,
  );
  assert.equal(
    await stat(fixture.tc435).then(
      () => true,
      () => false,
    ),
    false,
    'v4.35.0 directory should be removed on disk',
  );
  assert.equal(
    await stat(fixture.tc436).then(
      () => true,
      () => false,
    ),
    true,
    'v4.36.0 should remain installed',
  );
  assert.equal(
    await stat(fixture.customTarget).then(
      () => true,
      () => false,
    ),
    true,
    'custom linked directory must remain untouched',
  );
  await js('return window.ironLeanTest.resize(1100, 760);');
}

export async function verifyElanManagerProject({
  js,
  menu,
  dispatch,
  eventually,
  start,
  state,
  hasGoals,
}) {
  await js('window.ironLeanTest.position(2, 14);');
  await start();
  await eventually('Lean 4.36 session reaches live goals', state, hasGoals);

  // All 3 commands remain enabled with project open.
  const openMenu = await menu();
  for (const id of [
    'setup-select-default-toolchain',
    'setup-update-release-channel',
    'setup-uninstall-toolchains',
  ]) {
    assert.equal(
      openMenu[id],
      true,
      `${id} should be enabled with project open`,
    );
  }

  // Active-session toolchain is marked in-use with disabled checkbox in #elan-uninstall-dialog!
  await dispatch('setup-uninstall-toolchains');
  await eventually(
    'Active session toolchain is marked in-use and disabled in Uninstall dialog',
    () =>
      js(
        `const dlg = document.querySelector('#elan-uninstall-dialog');
         const box = document.querySelector('#elan-uninstall-list input[value="leanprover/lean4:v4.36.0"]');
         return dlg.open && box?.disabled === true && dlg.textContent.includes('Active Iron Lean session');`,
      ),
    Boolean,
  );
  await js('document.querySelector("#elan-uninstall-cancel").click();');
  await eventually(
    'Uninstall dialog closes',
    () => js('return !document.querySelector("#elan-uninstall-dialog").open;'),
    Boolean,
  );

  // Native Rust boundary also refuses uninstalling the active session's toolchain directly!
  const directErr = await js(`
    return window.__TAURI_INTERNALS__.invoke('uninstall_toolchains', {
      job: 999,
      toolchains: ['leanprover/lean4:v4.36.0'],
      envPathExtensions: [],
      events: '__CHANNEL__:0',
    }).then(() => '', (err) => String(err));
  `);
  assert.match(
    directErr,
    /Stop Lean before uninstalling the active session/i,
    'uninstall_toolchains must natively refuse removing the active server toolchain',
  );
}
