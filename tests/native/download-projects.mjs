import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const command = 'file-download-lean-project';
const installed = 'leanprover/lean4:v4.36.0';
const missing = 'leanprover/lean4:v4.35.0';

function realGit() {
  const root = execFileSync('/usr/bin/xcode-select', ['-p'], {
    encoding: 'utf8',
  }).trim();
  return join(root, 'usr/bin/git');
}

async function initRepo(directory, files) {
  const git = realGit();
  await mkdir(directory, { recursive: true });
  const run = (...args) =>
    execFileSync(git, ['-C', directory, ...args], { stdio: 'pipe' });
  run('init', '--quiet', '--template=', '--initial-branch=main');
  for (const [path, contents] of Object.entries(files)) {
    const target = join(directory, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, contents);
  }
  run('add', '--all');
  run(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@localhost',
    'commit',
    '--quiet',
    '--no-gpg-sign',
    '-m',
    'Initial commit',
  );
}

export async function createDownloadFixture(sandbox, source) {
  const sources = join(sandbox, 'Clone Sources');
  const outside = join(sandbox, 'Outside Source');
  const parent = join(sandbox, 'Download Parent');
  await Promise.all([mkdir(sources), mkdir(parent)]);
  await initRepo(join(sources, 'InstalledRepo'), {
    'lean-toolchain': `${installed}\n`,
    'lakefile.toml': 'name = "InstalledRepo"\n',
    'Proof.lean': source,
  });
  await initRepo(join(sources, 'MissingPinRepo'), {
    'lean-toolchain': `${missing}\n`,
    'lakefile.lean': 'import Lake\nopen Lake DSL\npackage MissingPinRepo\n',
    'Proof.lean': source,
  });
  await initRepo(join(sources, 'NonLakeRepo'), {
    'README.md': '# Not a Lake project\n',
    'Main.lean': 'example : True := trivial\n',
  });
  await initRepo(outside, {
    'lean-toolchain': `${installed}\n`,
    'lakefile.toml': 'name = "OutsideRepo"\n',
    'Proof.lean': source,
  });

  const git = realGit();
  const wrapper = join(sandbox, 'test-git-wrapper');
  const quote = (path) => `'${path.replaceAll("'", "'\"'\"'")}'`;
  await writeFile(
    wrapper,
    `#!/bin/sh
if printf '%s\n' "$@" | grep -qx 'clone'; then
  printf 'Receiving objects:  42%% (1/2)\\r' >&2
  printf '%s' "$PWD" > ${quote(join(sandbox, 'clone-started'))}
  if [ -f ${quote(join(sandbox, 'hold-clone'))} ]; then
    /bin/sleep 60 &
    child=$!
    printf '%s %s' "$$" "$child" > ${quote(join(sandbox, 'clone-pids'))}
    for i in $(seq 1 400); do
      [ ! -f ${quote(join(sandbox, 'hold-clone'))} ] && break
      /bin/sleep 0.05
    done
    kill "$child" 2>/dev/null || true
    wait "$child" 2>/dev/null || true
    [ ! -f ${quote(join(sandbox, 'hold-clone'))} ] || exit 1
  fi
fi
exec ${quote(git)} "$@"
`,
    { mode: 0o700 },
  );
  return { sources, wrapper };
}

export async function verifyProjectDownload({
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
  appPid,
  processes,
  live,
}) {
  const sandbox = dirname(project);
  const parent = await realpath(join(sandbox, 'Download Parent'));
  const click = (selector) =>
    js('document.querySelector(arguments[0]).click();', selector);
  const dialog = (id) => () =>
    js('return document.getElementById(arguments[0]).open;', id);
  const waitDialog = (id) => eventually(`Opens ${id}`, dialog(id), Boolean);
  const waitClosed = (id) =>
    eventually(`Closes ${id}`, dialog(id), (open) => !open);
  const waitMenu = (id) =>
    eventually(`Enables ${id}`, menu, (items) => items[id]);
  const id = () => js('return window.ironLeanTest.projectId();');
  const session = () => js('return window.ironLeanTest.serverSession();');
  const text = () => js('return window.ironLeanTest.text();');
  const status = async () => (await state()).status;
  const error = () =>
    js('return document.querySelector("#operation-error").textContent;');
  const clearError = () => click('#dismiss-operation-error');
  const activePath = () =>
    js('return document.querySelector("#project").title;');

  assert.equal(
    (await menu())[command],
    true,
    'File menu exposes Download Lean Project',
  );
  await dispatch('view-command-palette');
  await waitDialog('workbench-picker');
  await js(`const query = document.querySelector('#workbench-picker input');
    query.value = 'Download Lean Project'; query.dispatchEvent(new Event('input'));`);
  await eventually(
    'Command palette lists Download Lean Project',
    () =>
      js(
        'return document.querySelector("#workbench-picker-results").textContent;',
      ),
    (value) => value.includes('Download Lean Project…'),
  );
  await js('document.querySelector("#workbench-picker").close();');
  await waitMenu(command);

  if (live) {
    await js(
      'window.ironLeanTest.downloadProjectParent = arguments[0];',
      parent,
    );
    await dispatch(command);
    await waitDialog('download-lean-project');
    await js(`const preset = document.querySelector('#download-project-preset');
      preset.value = 'mathematics-in-lean'; preset.dispatchEvent(new Event('change'));`);
    assert.equal(
      await js('return document.querySelector("#download-project-url").value;'),
      'https://github.com/leanprover-community/mathematics_in_lean',
    );
    assert.equal(
      await js(
        'return document.querySelector("#download-project-name").value;',
      ),
      'mathematics_in_lean',
    );
    await click('#download-lean-project button[value=download]');
    const target = join(parent, 'mathematics_in_lean');
    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      if ((await activePath()) === target) break;
      const err = await error();
      if (err) assert.fail(`Live HTTPS clone failed: ${err}`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.equal(await activePath(), target);
    assert.equal(await session(), null);
    assert.ok(
      (await readFile(join(target, 'lean-toolchain'), 'utf8')).trim().length >
        0,
    );
    console.log(
      'Live HTTPS preset download (mathematics_in_lean) succeeded without starting Lean or Lake.',
    );
    return;
  }

  const sources = await realpath(join(sandbox, 'Clone Sources'));
  const outside = await realpath(join(sandbox, 'Outside Source'));
  const installedUrl = pathToFileURL(join(sources, 'InstalledRepo')).href;
  const missingUrl = pathToFileURL(join(sources, 'MissingPinRepo')).href;
  const nonLakeUrl = pathToFileURL(join(sources, 'NonLakeRepo')).href;
  const outsideUrl = pathToFileURL(outside).href;

  await js('window.ironLeanTest.position(2, 14);');
  await start();
  await eventually('The original project has live goals', state, hasGoals);
  const originalId = await id();
  let originalSession = await session();
  const draft = `${source}\n-- Retain this original draft\n`;
  await js('window.ironLeanTest.replace(arguments[0]);', draft);
  const assertOriginal = async () => {
    assert.equal(await id(), originalId);
    assert.equal(await session(), originalSession);
    assert.equal(await text(), draft);
  };

  // 1. Preset auto-naming, trailing slash auto-naming, preserving manual name edits, and form cancel.
  await dispatch(command);
  await waitDialog('download-lean-project');
  await js(`const preset = document.querySelector('#download-project-preset');
    preset.value = 'mathlib'; preset.dispatchEvent(new Event('change'));`);
  assert.equal(
    await js('return document.querySelector("#download-project-url").value;'),
    'https://github.com/leanprover-community/mathlib4',
  );
  assert.equal(
    await js('return document.querySelector("#download-project-name").value;'),
    'mathlib4',
  );
  await js(`const url = document.querySelector('#download-project-url');
    url.value = 'https://github.com/org/sample-project.git/';
    url.dispatchEvent(new Event('input'));`);
  assert.equal(
    await js('return document.querySelector("#download-project-name").value;'),
    'sample-project',
  );
  await js(`const name = document.querySelector('#download-project-name');
    name.value = 'CustomFolder';
    name.dispatchEvent(new Event('input'));
    const url = document.querySelector('#download-project-url');
    url.value = 'https://github.com/org/another-repo.git';
    url.dispatchEvent(new Event('input'));`);
  assert.equal(
    await js('return document.querySelector("#download-project-name").value;'),
    'CustomFolder',
  );
  await click('#download-lean-project button[value=cancel]');
  await waitClosed('download-lean-project');
  await waitMenu(command);
  await assertOriginal();

  const openForm = async (url, name, customParent = parent) => {
    await js(
      'window.ironLeanTest.downloadProjectParent = arguments[0];',
      customParent,
    );
    await waitMenu(command);
    await dispatch(command);
    await waitDialog('download-lean-project');
    await js(
      `const url = document.querySelector('#download-project-url');
      url.value = arguments[0]; url.dispatchEvent(new Event('input'));
      const name = document.querySelector('#download-project-name');
      name.value = arguments[1]; name.dispatchEvent(new Event('input'));`,
      url,
      name,
    );
  };
  const confirmDiscard = async () => {
    await click('#download-lean-project button[value=download]');
    await waitDialog('unsaved');
    await click('#unsaved button[value=discard]');
  };

  // 2. Unsaved-changes Cancel keeps workspace, draft, and session intact.
  await openForm(installedUrl, 'UnsavedCancelled');
  await click('#download-lean-project button[value=download]');
  await waitDialog('unsaved');
  await click('#unsaved button[value=cancel]');
  await waitMenu(command);
  await assertOriginal();
  await assert.rejects(readdir(join(parent, 'UnsavedCancelled')), {
    code: 'ENOENT',
  });

  // 3. Real native folder picker cancellation does not flash progress dialog or touch disk.
  if (process.argv.includes('--download-project-picker-ax')) {
    await js(`window.ironLeanTest.sawProgress = false;
      const d = document.querySelector('#download-progress');
      new MutationObserver(() => { if (d.open) window.ironLeanTest.sawProgress = true; })
        .observe(d, { attributes: true, attributeFilter: ['open'] });`);
    await openForm(installedUrl, 'PickerCancelled', null);
    await confirmDiscard();
    execFileSync(
      '/usr/bin/swift',
      [
        fileURLToPath(new URL('./picker.swift', import.meta.url)),
        '--cancel-project-folder-picker',
        String(appPid),
      ],
      { stdio: 'inherit', timeout: 30_000 },
    );
    await waitMenu(command);
    assert.equal(await js('return window.ironLeanTest.sawProgress;'), false);
    await assertOriginal();
    console.log(
      'The native download folder picker cancels without flashing progress or replacing the workbench.',
    );
  }

  // 4. Reject non-HTTPS and out-of-sandbox file:// URLs authoritatively in Rust.
  for (const [badUrl, badName] of [
    ['http://github.com/leanprover-community/mathlib4', 'BadHttp'],
    [outsideUrl, 'OutsideFile'],
    [installedUrl, 'lakefile.lean'],
  ]) {
    const refused = await js(
      `return window.__TAURI_INTERNALS__.invoke('download_lean_project', arguments[0]).then(() => null, String);`,
      {
        job: 9000 + badName.length,
        request: { url: badUrl, name: badName },
        parent,
        previous: originalId,
        events: '__CHANNEL__:0',
      },
    );
    assert.ok(refused, `Refused ${badUrl} / ${badName}`);
    await assert.rejects(readdir(join(parent, badName)), { code: 'ENOENT' });
  }

  // 5. Hold clone with grandchild process: verify streamed progress, read-only freeze,
  // disabled Close Window / Quit, repeated Escape during Cancelling, process-group reaping,
  // clean stage removal, prior status restored without error alert, and live session preserved.
  const hold = join(sandbox, 'hold-clone');
  const witness = join(sandbox, 'clone-started');
  const pidsFile = join(sandbox, 'clone-pids');
  const statusBeforeCancel = await status();
  await writeFile(hold, '');
  let killedPids = [];
  let heldContainer;
  try {
    await openForm(installedUrl, 'CancelMe');
    await confirmDiscard();
    await waitDialog('download-progress');
    const staged = await eventually(
      'Held clone starts in private download stage',
      () => readFile(witness, 'utf8'),
      (path) => path.startsWith(`${parent}/.iron-lean-download-`),
    );
    heldContainer = dirname(staged);
    await eventually(
      'Progress modal displays streamed Git progress',
      () =>
        js(
          'return document.querySelector("#download-progress-status").textContent;',
        ),
      (line) => line.includes('Receiving objects: 42%'),
    );
    const pidText = await eventually(
      'Held clone records wrapper and grandchild PIDs',
      () => readFile(pidsFile, 'utf8'),
      (raw) => /^\d+ \d+$/.test(raw.trim()),
    );
    killedPids = pidText.trim().split(' ').map(Number);

    await js('window.ironLeanTest.type("must not change while cloning");');
    await assertOriginal();
    const disabled = await menu();
    assert.equal(disabled['file-close-window'], false);
    assert.equal(disabled['quit-iron-lean'], false);
    assert.equal(disabled['file-open-project'], false);

    // Press Escape twice; dialog must stay open showing Cancelling download… until process is reaped.
    const cancelCheck =
      await js(`const d = document.querySelector('#download-progress');
      const e1 = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      d.dispatchEvent(e1);
      const c1 = new Event('cancel', { cancelable: true });
      d.dispatchEvent(c1);
      const e2 = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      d.dispatchEvent(e2);
      return {
        prevented: e1.defaultPrevented && c1.defaultPrevented && e2.defaultPrevented,
        open: d.open,
        status: document.querySelector('#download-progress-status').textContent,
        disabled: document.querySelector('#cancel-download').disabled,
      };`);
    assert.deepEqual(cancelCheck, {
      prevented: true,
      open: true,
      status: 'Cancelling download…',
      disabled: true,
    });
    await waitClosed('download-progress');
  } finally {
    await rm(hold, { force: true });
  }
  await waitMenu(command);
  assert.equal(await error(), '');
  assert.equal(await status(), statusBeforeCancel);
  await assertOriginal();
  await eventually(
    'Cancelling kills and reaps the wrapper and grandchild process',
    processes,
    (list) => !list.some(({ pid }) => killedPids.includes(pid)),
  );
  await assert.rejects(readdir(heldContainer), { code: 'ENOENT' });
  await assert.rejects(readdir(join(parent, 'CancelMe')), { code: 'ENOENT' });

  // 6. Non-Lake cloned repo is rejected before publication with full stage cleanup.
  await openForm(nonLakeUrl, 'NotALakeProject');
  await confirmDiscard();
  await eventually(
    'Non-Lake repository is rejected before publication',
    error,
    (value) => /Lake project|lakefile/i.test(value),
  );
  await waitClosed('download-progress');
  await waitMenu(command);
  await assertOriginal();
  await assert.rejects(readdir(join(parent, 'NotALakeProject')), {
    code: 'ENOENT',
  });
  assert.equal(
    (await readdir(parent)).filter((name) =>
      name.startsWith('.iron-lean-download-'),
    ).length,
    0,
  );
  await clearError();

  // 7. Concurrent destination conflict leaves existing destination intact and reports verified stage.
  const conflict = join(parent, 'CloneConflict');
  await rm(witness, { force: true });
  await writeFile(hold, '');
  let conflictStage;
  try {
    await openForm(installedUrl, 'CloneConflict');
    await confirmDiscard();
    conflictStage = await eventually(
      'Conflict clone is held in stage',
      () => readFile(witness, 'utf8'),
      (path) => path.startsWith(`${parent}/.iron-lean-download-`),
    );
    await mkdir(conflict);
    await writeFile(join(conflict, 'Keep.txt'), 'preserve');
  } finally {
    await rm(hold, { force: true });
  }
  await eventually(
    'Concurrent conflict preserves destination and reports verified stage',
    error,
    (value) =>
      /already exists/i.test(value) &&
      value.includes(`Downloaded files are at ${conflictStage}`),
  );
  await waitMenu(command);
  await assertOriginal();
  assert.deepEqual(await readdir(conflict), ['Keep.txt']);
  await clearError();

  // 8. Relocated parent during clone reports the verified relocated path.
  const relocated = join(dirname(parent), 'Relocated Download Parent');
  await rm(witness, { force: true });
  await writeFile(hold, '');
  let expectedRecovery;
  try {
    await openForm(installedUrl, 'MovedParentClone');
    await confirmDiscard();
    const staged = await eventually(
      'Moved-parent clone is held in stage',
      () => readFile(witness, 'utf8'),
      (path) => path.startsWith(`${parent}/.iron-lean-download-`),
    );
    await rename(parent, relocated);
    await mkdir(parent);
    expectedRecovery = join(relocated, relative(parent, staged));
  } finally {
    await rm(hold, { force: true });
  }
  await eventually(
    'Moved parent reports the verified relocated clone path',
    error,
    (value) => value.includes(`Downloaded files are at ${expectedRecovery}`),
  );
  await waitMenu(command);
  await assertOriginal();
  await rmdir(parent);
  await rename(relocated, parent);
  await clearError();

  // 9. Post-publication switch failure keeps old draft with Lean stopped and reports path.
  const interrupted = join(parent, 'PublishedNotOpened');
  await js(`window.ironLeanTest.beforeStopLean = () => new Promise(resolve => {
    window.ironLeanTest.releaseDownloadShutdown = resolve;
  });`);
  await openForm(installedUrl, 'PublishedNotOpened');
  await confirmDiscard();
  await eventually(
    'Published clone waits for old session shutdown',
    () => js('return Boolean(window.ironLeanTest.releaseDownloadShutdown);'),
    Boolean,
  );
  // A late cancellation for the published job must never delete the published folder.
  await js(
    'return window.__TAURI_INTERNALS__.invoke("cancel_download_project", { job: window.ironLeanTest.lastDownloadJob });',
  );
  assert.ok((await readdir(interrupted)).includes('Proof.lean'));
  await rm(join(interrupted, 'lean-toolchain'));
  await js(
    `delete window.ironLeanTest.beforeStopLean; window.ironLeanTest.releaseDownloadShutdown();`,
  );
  await eventually(
    'Stale post-publication switch reports attempted unverified path',
    error,
    (value) =>
      value.includes(interrupted) &&
      /unverified/i.test(value) &&
      /lean-toolchain/i.test(value),
  );
  await waitMenu(command);
  assert.equal(await id(), originalId);
  assert.equal(await session(), null);
  assert.equal(await text(), draft);
  await clearError();

  // 10. Download a valid Lake repo declaring a missing toolchain: zero Elan commands during
  // download, fresh trust, and exact missing-version prompt without implicit install.
  const elanCommands = join(elanHome, 'commands');
  await start();
  await waitMenu('lean-restart');
  originalSession = await session();
  const elanBefore = (await readFile(elanCommands, 'utf8').catch(() => ''))
    .length;
  await openForm(missingUrl, 'MissingPinClone');
  await confirmDiscard();
  const missingTarget = join(parent, 'MissingPinClone');
  await eventually(
    'Missing-pin clone opens in Explorer',
    activePath,
    (value) => value === missingTarget,
  );
  await waitMenu(command);
  assert.equal(await session(), null);
  assert.equal(
    (await readFile(elanCommands, 'utf8').catch(() => '')).slice(elanBefore),
    '',
    'Download must not invoke Elan',
  );
  assert.equal(await clickFile('Proof.lean'), true);
  await waitDialog('trust-dialog');
  await start();
  await eventually(
    'Trusting the missing-pin clone reports the exact missing version',
    status,
    (value) => value.includes(`Toolchain required: ${missing}`),
  );
  await assert.rejects(readFile(join(elanHome, 'install-started')), {
    code: 'ENOENT',
  });

  // 11. Download a valid Lake repo declaring the installed toolchain: fresh trust -> live goals.
  const elanBeforeInstalled = (
    await readFile(elanCommands, 'utf8').catch(() => '')
  ).length;
  await openForm(installedUrl, 'InstalledClone');
  await click('#download-lean-project button[value=download]');
  const installedTarget = join(parent, 'InstalledClone');
  await eventually(
    'Installed-pin clone opens in Explorer',
    activePath,
    (value) => value === installedTarget,
  );
  await waitMenu(command);
  assert.equal(await session(), null);
  assert.equal(
    (await readFile(elanCommands, 'utf8').catch(() => '')).slice(
      elanBeforeInstalled,
    ),
    '',
    'Download must not invoke Elan',
  );
  assert.equal(await clickFile('Proof.lean'), true);
  await waitDialog('trust-dialog');
  await js('window.ironLeanTest.position(2, 14);');
  await start();
  await eventually(
    'Trusting the downloaded project produces live proof goals',
    state,
    hasGoals,
  );
  console.log(
    'Downloaded Lean projects validate URLs and Lake roots, cancel cleanly, preserve drafts, and require fresh trust.',
  );
}
