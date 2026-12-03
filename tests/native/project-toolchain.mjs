import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const current = 'leanprover/lean4:v4.36.0';
const missing = 'leanprover/lean4:v4.35.0';
const command = 'project-select-toolchain';

export async function verifyProjectToolchain({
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
  wd,
}) {
  const pin = join(project, 'lean-toolchain');
  const disk = () => readFile(pin, 'utf8');
  const installed = () =>
    assert.rejects(readFile(join(elanHome, 'install-started')), {
      code: 'ENOENT',
    });
  const session = () => js('return window.ironLeanTest.serverSession();');
  const projectId = () => js('return window.ironLeanTest.projectId();');
  const readyMenu = () =>
    eventually(
      'Project toolchain selection is available',
      menu,
      (items) => items[command],
    );
  const picker = () =>
    js(`const dialog = document.querySelector('#workbench-picker');
    return { open: dialog.open, title: dialog.querySelector('h2').textContent,
      description: dialog.querySelector('#workbench-picker-description')?.textContent,
      choices: Array.from(dialog.querySelectorAll('option'), option => option.textContent) };`);
  async function show() {
    await readyMenu();
    await dispatch(command);
    return eventually(
      'The version picker opens',
      picker,
      ({ open, title }) => open && title === 'Select Project Lean Version',
    );
  }
  async function filter(version) {
    await js(
      `const input = document.querySelector('#workbench-picker input');
      input.value = arguments[0]; input.dispatchEvent(new Event('input'));`,
      version,
    );
    return eventually(`The picker offers ${version}`, picker, ({ choices }) =>
      choices[0]?.includes(version),
    );
  }
  const select = () =>
    js(
      'document.querySelector("#workbench-picker button[value=select]").click();',
    );
  const close = () =>
    js('document.querySelector("#workbench-picker").close();');
  async function choose(version, expected) {
    await show();
    await filter(version);
    await select();
    await eventually(
      'The guarded write settles',
      disk,
      (bytes) => bytes === `${expected}\n`,
    );
    await readyMenu();
  }

  await dispatch('file-close-editor');
  await eventually(
    'The admitted project can set a pin with no source tab',
    menu,
    (items) =>
      items[command] && !items['file-close-editor'] && !items['lean-start'],
  );
  const initial = await show();
  assert.ok(initial.description.includes(current));
  assert.ok(initial.description.includes(project.split('/').at(-1)));
  const choices = await eventually(
    'Elan lists the installed release offline',
    picker,
    ({ choices }) =>
      choices.some(
        (choice) => choice.includes(current) && choice.includes('Installed'),
      ),
  );
  assert.equal(choices.choices.length, 1);
  await close();
  await readyMenu();
  assert.equal(await disk(), `${current}\n`);
  assert.equal(await session(), null);
  assert.equal(
    await readFile(join(elanHome, 'commands'), 'utf8'),
    '/|toolchain list\n',
  );

  const failListing = join(elanHome, 'fail-listing');
  await writeFile(failListing, '');
  await show();
  await filter('v4.35.0');
  await js(`window.ironLeanTest.beforeProjectToolchainWrite = () => new Promise(resolve => {
    window.ironLeanTest.releaseToolchainWrite = resolve;
  });`);
  const owner = await projectId();
  await select();
  await eventually(
    'The accepted write retains ownership after the picker closes',
    () =>
      js(
        'return Boolean(window.ironLeanTest.releaseToolchainWrite) && !document.querySelector("#workbench-picker").open;',
      ),
    Boolean,
  );
  await wd('/actions', {
    actions: [
      {
        type: 'key',
        id: 'toolchain-keys',
        actions: [
          { type: 'keyDown', value: '\uE00C' },
          { type: 'keyUp', value: '\uE00C' },
        ],
      },
    ],
  });
  assert.equal((await menu())['file-open-project'], false);
  await js('void window.ironLeanTest.openProject(arguments[0]);', project);
  assert.equal(await projectId(), owner);
  assert.equal(await disk(), `${current}\n`);
  await js(
    'window.ironLeanTest.beforeProjectToolchainWrite = undefined; window.ironLeanTest.releaseToolchainWrite();',
  );
  await eventually(
    'Manual selection works with no installed list',
    disk,
    (text) => text === `${missing}\n`,
  );
  await readyMenu();
  assert.equal(await session(), null);
  assert.equal((await state()).status, `Project declares ${missing}.`);
  assert.equal((await menu())['lean-start'], false);
  await installed();
  await rm(failListing);
  await choose('v4.36.0', current);

  await show();
  await filter('v4.35.0');
  const external = `${current}\n\n`;
  await writeFile(pin, external);
  await select();
  await eventually(
    'An externally changed declaration is not overwritten',
    () => js('return document.querySelector("#operation-error").textContent;'),
    (error) => /lean-toolchain.*changed/.test(error),
  );
  assert.equal(await disk(), external);
  await readyMenu();
  const original = await js(
    'return window.__TAURI_INTERNALS__.invoke("read_project_toolchain", { id: window.ironLeanTest.projectId() });',
  );
  await js('void window.ironLeanTest.openProject(arguments[0]);', project);
  await eventually(
    'The same root is readmitted as a new project',
    projectId,
    (id) => id !== owner,
  );
  await readyMenu();
  const retired = await js(
    `return window.__TAURI_INTERNALS__.invoke('set_project_toolchain', {
    id: arguments[0], expected: arguments[1], version: arguments[2],
  }).then(() => null, String);`,
    owner,
    original,
    missing,
  );
  assert.match(retired, /project is no longer active/i);
  assert.equal(await disk(), external);

  assert.equal(await clickFile('Proof.lean'), true);
  await eventually(
    'The reopened project has an editable source',
    () => js('return window.ironLeanTest.tab()?.relative;'),
    (path) => path === 'Proof.lean',
  );
  await js('window.ironLeanTest.position(2, 14);');
  await start();
  await eventually('The installed pin checks the proof', state, hasGoals);
  const before = await session();
  const dirty = `${source}\n-- Unwritten toolchain-switch proof\n`;
  await js(
    'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(2, 14);',
    dirty,
  );
  await choose('v4.35.0', missing);
  await eventually(
    'The old running server reports its older configuration',
    () => js('return document.querySelector("#configuration").textContent;'),
    (text) => /lean-toolchain/.test(text),
  );
  assert.equal(await session(), before);
  assert.equal(await js('return window.ironLeanTest.text();'), dirty);
  assert.equal(await readFile(join(project, 'Proof.lean'), 'utf8'), source);
  await installed();

  await start();
  await eventually(
    'Explicit restart identifies the missing exact version',
    state,
    ({ status }) => status.includes(`Toolchain required: ${missing}`),
  );
  await js('document.querySelector("#install").click();');
  await eventually(
    'Installation asks again for the exact version',
    () =>
      js(
        'return document.querySelector("#install-consent").open && document.querySelector("#install-question").textContent;',
      ),
    (text) => typeof text === 'string' && text.includes(missing),
  );
  await js(
    'document.querySelector("#install-consent button[value=cancel]").click();',
  );
  await readyMenu();
  await installed();
  await choose('v4.36.0', current);
  await eventually(
    'Replacing a missing pin retires its install offer',
    () => js('return document.querySelector("#install") === null;'),
    Boolean,
  );
  assert.equal(await session(), null);
  await start();
  await eventually(
    'Explicit start checks the same unsaved proof on the restored version',
    state,
    hasGoals,
  );
  assert.equal(await js('return window.ironLeanTest.text();'), dirty);
  await installed();
  await js(
    `window.ironLeanTest.beforeStopLean = () => { throw Error('Fixture shutdown failure'); };`,
  );
  await dispatch('lean-stop');
  const shutdown = await eventually(
    'Failed native shutdown retains relaunch guidance',
    state,
    ({ status }) => status.includes('Restart Iron Lean'),
  );
  await choose('v4.35.0', missing);
  assert.equal((await state()).status, shutdown.status);
  assert.equal((await menu())['lean-start'], false);
  assert.equal(await js('return window.ironLeanTest.text();'), dirty);
  console.log(
    'The project version picker preserves ownership, unsaved proof text, and separate installation consent.',
  );
}
