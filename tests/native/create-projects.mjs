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
  symlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const command = 'file-new-lean-project';
const pin = 'leanprover/lean4:v4.36.0';

export async function createScaffoldFixture(sandbox, sysroot, installed) {
  const parent = join(sandbox, 'Creation Parent');
  await Promise.all([
    mkdir(parent),
    mkdir(join(installed, 'bin'), { recursive: true }),
  ]);
  for (const entry of await readdir(sysroot)) {
    if (entry !== 'bin')
      await symlink(join(sysroot, entry), join(installed, entry));
  }
  for (const entry of await readdir(join(sysroot, 'bin'))) {
    if (entry !== 'lake')
      await symlink(join(sysroot, 'bin', entry), join(installed, 'bin', entry));
  }
  const quote = (path) => `'${path.replaceAll("'", "'\"'\"'")}'`;
  await writeFile(
    join(installed, 'bin/lake'),
    `#!/bin/sh
if [ "$1" = '--offline' ] && [ "$2" = 'init' ]; then
  printf '%s' "$PWD" > ${quote(join(sandbox, 'scaffold-started'))}
  for i in $(seq 1 200); do
    [ ! -f ${quote(join(sandbox, 'hold-scaffold'))} ] && break
    sleep 0.05
  done
  [ ! -f ${quote(join(sandbox, 'hold-scaffold'))} ] || exit 1
fi
exec ${quote(join(sysroot, 'bin/lake'))} "$@"
`,
    { mode: 0o700 },
  );
  execFileSync('/usr/bin/git', ['init', '--quiet', '--template=', parent]);
}

export async function verifyProjectCreation({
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
}) {
  const sandbox = dirname(project);
  const parent = await realpath(join(sandbox, 'Creation Parent'));
  const click = (selector) =>
    js('document.querySelector(arguments[0]).click();', selector);
  const dialog = (id) => () =>
    js('return document.getElementById(arguments[0]).open;', id);
  const waitDialog = (id) => eventually(`Opens ${id}`, dialog(id), Boolean);
  const waitMenu = (id) =>
    eventually(`Enables ${id}`, menu, (items) => items[id]);
  const id = () => js('return window.ironLeanTest.projectId();');
  const session = () => js('return window.ironLeanTest.serverSession();');
  const text = () => js('return window.ironLeanTest.text();');
  const error = () =>
    js('return document.querySelector("#operation-error").textContent;');
  const clearError = () => click('#dismiss-operation-error');
  const activePath = () =>
    js('return document.querySelector("#project").title;');

  assert.equal(
    (await menu())[command],
    true,
    'File menu exposes New Lean Project',
  );
  await js('window.ironLeanTest.position(2, 14);');
  await start();
  await eventually('The original project has live goals', state, hasGoals);
  const originalId = await id();
  let originalSession = await session();
  const draft = `${source}\n-- Retain this original draft\n`;
  await js('window.ironLeanTest.replace(arguments[0]);', draft);
  const git = (root, ...args) =>
    execFileSync('/usr/bin/git', ['-C', root, ...args], {
      encoding: 'utf8',
    }).trim();
  const openForm = async (name, template = 'lean', customParent = parent) => {
    await js(
      'window.ironLeanTest.newProjectParent = arguments[0];',
      customParent,
    );
    await waitMenu(command);
    await dispatch(command);
    await waitDialog('new-lean-project');
    await eventually(
      'Lists the installed pin',
      () =>
        js(
          `return Array.from(document.querySelector('#new-project-version').options, option => option.value);`,
        ),
      (versions) => versions.includes(pin),
    );
    await js(
      `document.querySelector('#new-project-name').value = arguments[0];
      const template = document.querySelector('#new-project-template');
      template.value = arguments[1]; template.dispatchEvent(new Event('change'));
      document.querySelector('#new-project-version').value = arguments[2];`,
      name,
      template,
      pin,
    );
  };
  const confirm = async () => {
    await click('#new-lean-project button[value=create]');
    await waitDialog('unsaved');
    await click('#unsaved button[value=discard]');
  };
  const assertOriginal = async () => {
    assert.equal(await id(), originalId);
    assert.equal(await session(), originalSession);
    assert.equal(await text(), draft);
  };

  await openForm('Cancelled');
  await click('#new-lean-project button[value=create]');
  await waitDialog('unsaved');
  await click('#unsaved button[value=cancel]');
  await waitMenu(command);
  await assertOriginal();
  await assert.rejects(readdir(join(parent, 'Cancelled')), { code: 'ENOENT' });

  if (process.argv.includes('--create-project-picker-ax')) {
    await openForm('PickerCancelled', 'lean', null);
    await confirm();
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
    await assertOriginal();
    console.log(
      'The native new-project folder picker cancels without replacing the workbench.',
    );
  }

  const settings = join(elanHome, 'settings.toml');
  const savedSettings = await readFile(settings, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  const movingDefault =
    'default_toolchain = "leanprover-community/mathlib4:lean-toolchain"\nversion = "12"\n';
  await writeFile(settings, movingDefault);
  const commands = join(elanHome, 'commands');
  const before = (await readFile(commands, 'utf8')).length;
  const denied = await js(
    `return window.__TAURI_INTERNALS__.invoke('create_lean_project', arguments[0]).then(() => null, String);`,
    {
      request: {
        name: 'MissingVersion',
        template: 'lean',
        version: 'leanprover/lean4:v4.35.0',
      },
      parent,
      previous: originalId,
      envPathExtensions: [],
    },
  );
  assert.match(denied, /not installed|installed Lean/i);
  await assert.rejects(readdir(join(parent, 'MissingVersion')), {
    code: 'ENOENT',
  });

  const hold = join(sandbox, 'hold-scaffold');
  const witness = join(sandbox, 'scaffold-started');
  const conflict = join(parent, 'Conflict');
  await writeFile(hold, '');
  try {
    await openForm('Conflict');
    await confirm();
    await eventually(
      'Lake is held in the private scaffold',
      () => readFile(witness, 'utf8'),
      (path) => path.startsWith(`${parent}/.iron-lean-create-`),
    );
    await js('window.ironLeanTest.type("must not be lost");');
    await assertOriginal();
    assert.equal((await menu())['file-open-project'], false);
    await mkdir(conflict);
    await writeFile(join(conflict, 'Keep.txt'), 'existing');
  } finally {
    await rm(hold, { force: true });
  }
  await eventually(
    'The exclusive publish reports the conflict and recovery location',
    error,
    (value) =>
      /already exists/i.test(value) && value.includes('.iron-lean-create-'),
  );
  await waitMenu(command);
  await assertOriginal();
  assert.deepEqual(await readdir(conflict), ['Keep.txt']);
  await clearError();

  const relocated = join(dirname(parent), 'Relocated Creation Parent');
  await rm(witness);
  await writeFile(hold, '');
  let recovery;
  try {
    await openForm('MovedDuringScaffold');
    await confirm();
    const staged = await eventually(
      'The second scaffold has a held working directory',
      () => readFile(witness, 'utf8'),
      (path) => path.startsWith(`${parent}/.iron-lean-create-`),
    );
    await rename(parent, relocated);
    await mkdir(parent);
    recovery = join(relocated, relative(parent, staged));
  } finally {
    await rm(hold, { force: true });
  }
  await eventually(
    'Recovery points to the relocated held files',
    error,
    (value) => value.includes(`Generated files are at ${recovery}`),
  );
  await waitMenu(command);
  await assertOriginal();
  assert.deepEqual(await readdir(parent), []);
  await rmdir(parent);
  await rename(relocated, parent);
  await clearError();

  const interrupted = join(parent, 'CreatedNotOpened');
  await js(`window.ironLeanTest.beforeStopLean = () => new Promise(resolve => {
    window.ironLeanTest.releaseCreateShutdown = resolve;
  });`);
  await openForm('CreatedNotOpened');
  await confirm();
  await eventually(
    'The published project is awaiting the old session shutdown',
    () => js('return Boolean(window.ironLeanTest.releaseCreateShutdown);'),
    Boolean,
  );
  assert.equal(git(interrupted, 'log', '-1', '--format=%s'), 'Initial commit');
  await rm(join(interrupted, 'lean-toolchain'));
  await js(
    `delete window.ironLeanTest.beforeStopLean; window.ironLeanTest.releaseCreateShutdown();`,
  );
  await eventually(
    'A stale post-publication switch reports the attempted path as unverified',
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
  // The installation list, including verification for the accepted pin, is local.
  assert.ok(
    (await readFile(commands, 'utf8'))
      .slice(before)
      .trim()
      .split('\n')
      .every((line) => line.endsWith('|toolchain list')),
  );
  assert.equal(await readFile(settings, 'utf8'), movingDefault);
  if (savedSettings === undefined) await rm(settings);
  else await writeFile(settings, savedSettings);

  await start();
  await waitMenu('lean-restart');
  originalSession = await session();
  await assertOriginal();
  await openForm('FreshProof');
  await confirm();
  const created = join(parent, 'FreshProof');
  await eventually(
    'The starter becomes the current workspace',
    activePath,
    (value) => value === created,
  );
  await waitMenu(command);
  assert.equal(await session(), null);
  const verifyRepository = async (root) => {
    assert.equal(
      await readFile(join(root, 'lean-toolchain'), 'utf8'),
      `${pin}\n`,
    );
    assert.equal(git(root, 'status', '--porcelain'), '');
    assert.equal(git(root, 'log', '--format=%s'), 'Initial commit');
    assert.equal(git(root, 'log', '-1', '--format=%an'), 'Iron Lean');
    assert.equal(git(root, 'branch', '--show-current'), 'main');
    await assert.rejects(readdir(join(root, '.lake')), { code: 'ENOENT' });
  };
  await verifyRepository(created);
  assert.equal(git(parent, 'rev-list', '--all', '--count'), '0');
  assert.ok(
    (await readFile(join(created, 'Main.lean'), 'utf8')).includes('def main'),
  );
  assert.equal(await clickFile('FreshProof/Basic.lean'), true);
  await waitDialog('trust-dialog');
  await js(
    'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(2, 14);',
    source,
  );
  await start();
  await eventually(
    'The generated Basic file checks without an initial build',
    state,
    hasGoals,
  );

  await openForm('FreshMath', 'mathlib');
  await confirm();
  const mathlib = join(parent, 'FreshMath');
  await eventually(
    'The Mathlib starter opens independently',
    activePath,
    (value) => value === mathlib,
  );
  await waitMenu(command);
  await verifyRepository(mathlib);
  const lakefile = await readFile(join(mathlib, 'lakefile.toml'), 'utf8');
  assert.match(lakefile, /name = "mathlib"[\s\S]*rev = "v4\.36\.0"/);
  assert.equal(await session(), null);
  console.log(
    'Lean and Mathlib starters use an installed pin, an independent initial Git commit, and protected workspace replacement.',
  );
}
