import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function createSystemSetupFixture(sandbox, realElan, sysroot) {
  const testHome = join(sandbox, 'setup-home');
  const elanHome = join(sandbox, 'setup-elan');
  const devDir = join(sandbox, 'fake-clt-dev');
  await Promise.all([
    mkdir(testHome, { recursive: true }),
    mkdir(join(devDir, 'usr/bin'), { recursive: true }),
  ]);

  const cltPresentFlag = join(sandbox, 'clt-present');
  const cltInstallLog = join(sandbox, 'clt-install.log');
  const elanLog = join(sandbox, 'system-setup-elan.log');
  const elanVerFile = join(sandbox, 'elan-ver.txt');
  await writeFile(elanVerFile, '4.4.0');

  await writeFile(
    join(devDir, 'usr/bin/git'),
    "#!/bin/sh\nprintf 'git version 2.39.0 (stub)\\n'\n",
    { mode: 0o700 },
  );

  const xcodeSelectStub = join(sandbox, 'xcode-select-stub');
  await writeFile(
    xcodeSelectStub,
    `#!/bin/sh
if [ "$1" = '-p' ]; then
  if [ -f '${cltPresentFlag}' ]; then
    printf '%s\\n' '${devDir}'
    exit 0
  fi
  exit 2
fi
if [ "$1" = '--install' ]; then
  printf 'install-requested\\n' >> '${cltInstallLog}'
  printf 'xcode-select: note: install requested for command line developer tools\\n' >&2
  exit 0
fi
exit 1
`,
    { mode: 0o700 },
  );

  // Build valid single-entry elan-init.tar.gz whose elan-init installs a real-delegating stub elan into $ELAN_HOME!
  const archiveWork = join(sandbox, 'elan-archive-work');
  await mkdir(archiveWork, { recursive: true });
  await writeFile(
    join(archiveWork, 'elan-init'),
    `#!/bin/sh
printf 'elan-init %s\\n' "$*" >> '${elanLog}'
mkdir -p "$ELAN_HOME/bin" "$ELAN_HOME/toolchains"
ln -sfn '${sysroot}' "$ELAN_HOME/toolchains/leanprover--lean4---v4.36.0"
cat <<'EOS' > "$ELAN_HOME/bin/elan"
#!/bin/sh
printf 'elan %s\\n' "$*" >> '${elanLog}'
if [ "$1" = '--version' ]; then
  v=$(cat '${elanVerFile}')
  printf 'elan %s (stub)\\n' "$v"
  exit 0
fi
if [ "$1" = 'self' ] && [ "$2" = 'update' ]; then
  printf '4.4.1' > '${elanVerFile}'
  printf 'info: elan updated to 4.4.1\\n'
  exit 0
fi
if [ "$1" = 'self' ] && [ "$2" = 'uninstall' ] && [ "$3" = '-y' ]; then
  rm -rf "$ELAN_HOME"
  exit 0
fi
exec '${realElan}' "$@"
EOS
chmod 700 "$ELAN_HOME/bin/elan"
exit 0
`,
    { mode: 0o700 },
  );
  const elanArchive = join(sandbox, 'elan-init.tar.gz');
  execFileSync('/usr/bin/tar', ['-czf', elanArchive, 'elan-init'], {
    cwd: archiveWork,
  });

  return {
    testHome,
    elanHome,
    xcodeSelectStub,
    elanArchive,
    cltPresentFlag,
    cltInstallLog,
    elanLog,
    elanVerFile,
  };
}

export async function verifySystemSetupPreProject({
  js,
  menu,
  dispatch,
  eventually,
  fixture,
}) {
  const cmds = [
    'setup-install-lean',
    'setup-install-deps',
    'setup-install-elan',
    'setup-update-elan',
    'setup-uninstall-elan',
  ];

  // 1. Pre-project menu & Command Palette expose all 5 System Setup commands.
  await eventually(
    'Pre-project System Setup commands are enabled',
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
    'Install Lean',
    'Install Apple Command Line Tools',
    'Install Elan',
    'Update Elan',
    'Uninstall Elan',
  ]) {
    assert.ok(paletteText.includes(label), `Palette missing ${label}`);
  }
  await js('document.querySelector("#workbench-picker").close("cancel");');
  await eventually(
    'Command Palette closes',
    () => js('return !document.querySelector("#workbench-picker").open;'),
    Boolean,
  );

  // Check #setup-tab-guide exposes Install Lean… button cleanly at compact 840x600 Dark & Light Modern!
  await js('return window.ironLeanTest.resize(840, 600);');
  await dispatch('docs-show-setup-guide');
  for (const dark of [true, false]) {
    await js('return window.ironLeanTest.appearance(arguments[0]);', dark);
    await eventually(
      `Setup Guide with Install Lean fits 840x600 in ${dark ? 'Dark' : 'Light'} Modern`,
      () =>
        js(
          `const dlg = document.querySelector('#setup-help-dialog');
           const btn = dlg.querySelector('[data-setup-action="setup-install-lean"]');
           const r = dlg.getBoundingClientRect();
           return dlg.open && Boolean(btn) && !btn.disabled && r.width <= 840 && r.height <= 600;`,
        ),
      Boolean,
    );
  }
  await js('return window.ironLeanTest.appearance(true);');
  await js('document.querySelector("#setup-help-close").click();');
  await eventually(
    'Setup Guide closes',
    () => js('return !document.querySelector("#setup-help-dialog").open;'),
    Boolean,
  );

  // 2. Install Apple Command Line Tools… -> consent Cancel no-op, Confirm -> promptLaunched, then present -> alreadyInstalled!
  await dispatch('setup-install-deps');
  await eventually(
    'CLT consent dialog opens with Cancel autofocus',
    () =>
      js(
        `return document.querySelector('#lake-confirm').open &&
          document.activeElement?.id === 'lake-confirm-cancel' &&
          document.querySelector('#lake-confirm-message').textContent.includes('xcode-select --install');`,
      ),
    Boolean,
  );
  await js('document.querySelector("#lake-confirm-cancel").click();');
  await eventually(
    'CLT consent closes on Cancel',
    () => js('return !document.querySelector("#lake-confirm").open;'),
    Boolean,
  );
  assert.equal(
    await stat(fixture.cltInstallLog).then(
      () => true,
      () => false,
    ),
    false,
  );

  await dispatch('setup-install-deps');
  await eventually(
    'CLT consent reopens',
    () => js('return document.querySelector("#lake-confirm").open;'),
    Boolean,
  );
  await js('document.querySelector("#lake-confirm-accept").click();');
  await eventually(
    'CLT installer launched and reports guidance',
    () => js('return document.querySelector("#status").textContent;'),
    (text) => text.includes('macOS Command Line Tools installer opened'),
  );
  assert.ok(
    await stat(fixture.cltInstallLog).then(
      () => true,
      () => false,
    ),
  );

  // Mark CLT present -> setup-install-deps reports alreadyInstalled without prompting!
  await writeFile(fixture.cltPresentFlag, '1');
  await dispatch('setup-install-deps');
  await eventually(
    'CLT already installed reported without consent prompt',
    () =>
      js(
        `return !document.querySelector('#lake-confirm').open &&
          document.querySelector('#status').textContent.includes('already installed');`,
      ),
    Boolean,
  );

  // 3. Guided Install Lean… -> missing CLT (Skip for Now) -> missing Elan (Install Elan) -> select default v4.36.0!
  await rm(fixture.cltPresentFlag, { force: true });
  await dispatch('setup-install-lean');
  await eventually(
    'Guided Install Lean offers CLT install or Skip for Now',
    () =>
      js(
        `return document.querySelector('#lake-confirm').open &&
          !document.querySelector('#lake-confirm-secondary').hidden &&
          document.querySelector('#lake-confirm-secondary').textContent.includes('Skip');`,
      ),
    Boolean,
  );
  await js('document.querySelector("#lake-confirm-secondary").click();');

  await eventually(
    'Guided Install Lean advances to Install Elan consent disclosing exact ELAN_HOME and shell profiles',
    () =>
      js(
        `const msg = document.querySelector('#lake-confirm-message').textContent;
         return document.querySelector('#lake-confirm').open &&
           msg.includes(arguments[0]) &&
           msg.includes('--default-toolchain none') &&
           msg.includes('.zprofile');`,
        fixture.elanHome,
      ),
    Boolean,
  );
  await js('document.querySelector("#lake-confirm-accept").click();');

  // After stub elan-init installs Elan 4.4.0 + links v4.36.0, guided flow opens Select Default Lean Version!
  await eventually(
    'Guided Install Lean opens default toolchain picker after installing Elan',
    () =>
      js(
        `const dlg = document.querySelector('#workbench-picker');
         const opts = [...document.querySelectorAll('#workbench-picker-results option')].map(o => o.textContent);
         return dlg.open && opts.some(t => t.includes('v4.36.0'));`,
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
    'Guided Install Lean completes with default toolchain set to v4.36.0',
    () => js('return document.querySelector("#status").textContent;'),
    (text) =>
      text.includes('Default Lean version set to leanprover/lean4:v4.36.0'),
  );
  const elanLogText = await readFile(fixture.elanLog, 'utf8');
  assert.ok(elanLogText.includes('elan-init -y --default-toolchain none'));

  // 4. Update Elan… -> Cancel no-op, Confirm updates 4.4.0 -> 4.4.1!
  await dispatch('setup-update-elan');
  await eventually(
    'Update Elan consent opens with Cancel autofocus',
    () =>
      js(
        'return document.querySelector("#lake-confirm").open && document.activeElement?.id === "lake-confirm-cancel";',
      ),
    Boolean,
  );
  await js('document.querySelector("#lake-confirm-cancel").click();');
  await eventually(
    'Update Elan consent closes on Cancel',
    () => js('return !document.querySelector("#lake-confirm").open;'),
    Boolean,
  );

  await dispatch('setup-update-elan');
  await eventually(
    'Update Elan consent reopens',
    () => js('return document.querySelector("#lake-confirm").open;'),
    Boolean,
  );
  await js('document.querySelector("#lake-confirm-accept").click();');
  await eventually(
    'Update Elan succeeds and reports updated version 4.4.1',
    () => js('return document.querySelector("#status").textContent;'),
    (text) => text.includes('Updated Elan to 4.4.1'),
  );

  await js('return window.ironLeanTest.resize(1100, 760);');
}

export async function verifySystemSetupProject({
  js,
  menu,
  dispatch,
  eventually,
  start,
  state,
  hasGoals,
  fixture,
}) {
  await js('window.ironLeanTest.position(2, 14);');
  await start();
  await eventually('Lean 4.36 session reaches live goals', state, hasGoals);

  // All 5 System Setup commands remain enabled with project open.
  const openMenu = await menu();
  for (const id of [
    'setup-install-lean',
    'setup-install-deps',
    'setup-install-elan',
    'setup-update-elan',
    'setup-uninstall-elan',
  ]) {
    assert.equal(
      openMenu[id],
      true,
      `${id} should be enabled with project open`,
    );
  }

  // Update Elan & Uninstall Elan refused while Lean is running!
  await dispatch('setup-update-elan');
  await eventually(
    'Update Elan refused while Lean is running',
    () => js('return document.querySelector("#operation-error").textContent;'),
    (text) => /Stop Lean before updating Elan/i.test(text),
  );
  await js('document.querySelector("#dismiss-operation-error").click();');

  await dispatch('setup-uninstall-elan');
  await eventually(
    'Uninstall Elan refused while Lean is running',
    () => js('return document.querySelector("#operation-error").textContent;'),
    (text) => /Stop Lean before uninstalling Elan/i.test(text),
  );
  await js('document.querySelector("#dismiss-operation-error").click();');

  // Stop Lean, then Uninstall Elan… at compact 840x600 Dark & Light Modern!
  await dispatch('lean-stop');
  await eventually(
    'Lean stops cleanly',
    menu,
    (items) => items['lean-start'] === true && items['lean-stop'] === false,
  );

  await js('return window.ironLeanTest.resize(840, 600);');
  await dispatch('setup-uninstall-elan');
  for (const dark of [true, false]) {
    await js('return window.ironLeanTest.appearance(arguments[0]);', dark);
    await eventually(
      `Uninstall Elan confirmation shows exact ELAN_HOME and fits 840x600 in ${dark ? 'Dark' : 'Light'} Modern`,
      () =>
        js(
          `const dlg = document.querySelector('#lake-confirm');
           const r = dlg.getBoundingClientRect();
           const msg = document.querySelector('#lake-confirm-message').textContent;
           return dlg.open &&
             r.width <= 840 && r.height <= 600 &&
             msg.includes(arguments[0]) &&
             msg.includes('all installed Lean');`,
          fixture.elanHome,
        ),
      Boolean,
    );
  }
  await js('return window.ironLeanTest.appearance(true);');
  assert.equal(
    await js('return document.activeElement?.id;'),
    'lake-confirm-cancel',
  );
  // Cancel leaves ELAN_HOME intact!
  await js('document.querySelector("#lake-confirm-cancel").click();');
  await eventually(
    'Uninstall Elan confirmation closes on Cancel',
    () => js('return !document.querySelector("#lake-confirm").open;'),
    Boolean,
  );
  assert.ok(
    await stat(fixture.elanHome).then(
      () => true,
      () => false,
    ),
  );

  // Confirm removes disposable ELAN_HOME cleanly!
  await dispatch('setup-uninstall-elan');
  await eventually(
    'Uninstall Elan confirmation reopens',
    () => js('return document.querySelector("#lake-confirm").open;'),
    Boolean,
  );
  await js('document.querySelector("#lake-confirm-accept").click();');
  await eventually(
    'Uninstall Elan removes disposable ELAN_HOME and reports completion',
    () =>
      js(
        `return document.querySelector('#status').textContent.includes('Uninstalled Elan from') &&
          document.querySelector('#output').textContent.includes('Uninstalled Elan from');`,
      ),
    Boolean,
  );
  assert.equal(
    await stat(fixture.elanHome).then(
      () => true,
      () => false,
    ),
    false,
    'Disposable ELAN_HOME should be deleted after Uninstall Elan',
  );
}
