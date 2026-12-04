import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const installed = 'leanprover/lean4:v4.36.0';
const missing = 'leanprover/lean4:v4.35.0';

const cacheExeSource = `def main (args : List String) : IO Unit := do
  if args.isEmpty then
    IO.println "Mathlib4 caching CLI"
    return
  let handle ← IO.FS.Handle.mk ".cache-invocations.log" IO.FS.Mode.append
  handle.putStrLn (" ".intercalate args)
  IO.println ("cache " ++ " ".intercalate args)
`;

function realGit() {
  const root = execFileSync('/usr/bin/xcode-select', ['-p'], {
    encoding: 'utf8',
  }).trim();
  return join(root, 'usr/bin/git');
}

function gitCommitAll(directory, message) {
  const git = realGit();
  const run = (...args) =>
    execFileSync(git, ['-C', directory, ...args], {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  try {
    run('rev-parse', '--git-dir');
  } catch {
    run('init', '--quiet', '--template=', '--initial-branch=main');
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
    message,
  );
  return run('rev-parse', 'HEAD');
}

function twoDepLakefile(name, depAUrl, depBUrl, withCache) {
  return `name = "${name}"
defaultTargets = ["Proof"]

[[require]]
name = "DepA"
git = "${depAUrl}"
rev = "main"

[[require]]
name = "DepB"
git = "${depBUrl}"
rev = "main"

[[lean_lib]]
name = "Proof"
${withCache ? '\n[[lean_exe]]\nname = "cache"\nroot = "Cache"\n' : ''}`;
}

export async function createUpdateDependencyFixture(
  project,
  sandbox,
  sysroot,
  installedDir,
  elanHome,
) {
  const source = await readFile(join(project, 'Proof.lean'), 'utf8');
  const sources = join(sandbox, 'Clone Sources');
  const depA = join(sources, 'DepA');
  const depB = join(sources, 'DepB');
  await Promise.all([
    mkdir(depA, { recursive: true }),
    mkdir(depB, { recursive: true }),
    mkdir(join(sandbox, 'Download Parent'), { recursive: true }),
    mkdir(join(installedDir, 'bin'), { recursive: true }),
  ]);

  await Promise.all([
    writeFile(join(depA, 'lean-toolchain'), `${installed}\n`),
    writeFile(
      join(depA, 'lakefile.toml'),
      'name = "DepA"\n\n[[lean_lib]]\nname = "DepA"\n',
    ),
    writeFile(join(depA, 'DepA.lean'), 'def depAVal : Nat := 1\n'),
    writeFile(join(depB, 'lean-toolchain'), `${installed}\n`),
    writeFile(
      join(depB, 'lakefile.toml'),
      'name = "DepB"\n\n[[lean_lib]]\nname = "DepB"\n',
    ),
    writeFile(join(depB, 'DepB.lean'), 'def depBVal : Nat := 1\n'),
  ]);
  const depARev1 = gitCommitAll(depA, 'DepA v1');
  const depBRev1 = gitCommitAll(depB, 'DepB v1');

  const realDepA = await realpath(depA);
  const realDepB = await realpath(depB);
  const depAUrl = pathToFileURL(realDepA).href;
  const depBUrl = pathToFileURL(realDepB).href;

  // Materialize initial lake-manifest.json for TwoDepCache, TwoDepPlain, and CloneTwoDep.
  const twoDepCache = join(sandbox, 'TwoDepCache');
  const twoDepPlain = join(sandbox, 'TwoDepPlain');
  const cloneTwoDep = join(sources, 'CloneTwoDep');
  for (const [dir, name, withCache] of [
    [twoDepCache, 'TwoDepCache', true],
    [twoDepPlain, 'TwoDepPlain', false],
    [cloneTwoDep, 'CloneTwoDep', true],
  ]) {
    await mkdir(dir, { recursive: true });
    await Promise.all([
      writeFile(join(dir, 'lean-toolchain'), `${installed}\n`),
      writeFile(
        join(dir, 'lakefile.toml'),
        twoDepLakefile(name, depAUrl, depBUrl, withCache),
      ),
      writeFile(join(dir, 'Proof.lean'), source),
      ...(withCache
        ? [writeFile(join(dir, 'Cache.lean'), cacheExeSource)]
        : []),
    ]);
    execFileSync(
      join(sysroot, 'bin/lake'),
      ['--keep-toolchain', 'resolve-deps'],
      {
        cwd: dir,
        env: {
          ...process.env,
          LEAN_SYSROOT: sysroot,
          GIT_TERMINAL_PROMPT: '0',
        },
        stdio: 'pipe',
      },
    );
  }
  // Remove .lake/packages from CloneTwoDep before git init so downloaded repo starts with committed lake-manifest.json only.
  await rm(join(cloneTwoDep, '.lake'), { recursive: true, force: true });
  gitCommitAll(cloneTwoDep, 'Initial CloneTwoDep');

  for (const entry of await readdir(sysroot)) {
    if (entry !== 'bin')
      await symlink(join(sysroot, entry), join(installedDir, entry));
  }
  for (const entry of await readdir(join(sysroot, 'bin'))) {
    if (entry !== 'lake')
      await symlink(
        join(sysroot, 'bin', entry),
        join(installedDir, 'bin', entry),
      );
  }
  const quote = (path) => `'${path.replaceAll("'", "'\"'\"'")}'`;
  await writeFile(
    join(installedDir, 'bin/lake'),
    `#!/bin/sh
printf '%s|%s|SYS=%s|NO_CACHE=%s\n' "$PWD" "$*" "$LEAN_SYSROOT" "$MATHLIB_NO_CACHE_ON_UPDATE" >> ${quote(join(sandbox, 'lake-commands.log'))}
if [ -f ${quote(join(sandbox, 'hold-lake'))} ] && [ "$1" != 'serve' ]; then
  /bin/sleep 60 &
  child=$!
  printf '%s %s' "$$" "$child" > ${quote(join(sandbox, 'lake-pids'))}
  printf 'Updating held dependency http://u:secret@example.com/dep\\n'
  for i in $(seq 1 400); do
    [ ! -f ${quote(join(sandbox, 'hold-lake'))} ] && break
    /bin/sleep 0.05
  done
  kill "$child" 2>/dev/null || true
  wait "$child" 2>/dev/null || true
  [ ! -f ${quote(join(sandbox, 'hold-lake'))} ] || exit 1
fi
exec ${quote(join(sysroot, 'bin/lake'))} "$@"
`,
    { mode: 0o700 },
  );

  await writeFile(
    join(elanHome, 'bin/elan'),
    `#!/bin/sh
printf '%s|%s\n' "$PWD" "$*" >> "$ELAN_HOME/commands"
if [ "$1" = 'toolchain' ] && [ "$2" = 'install' ]; then
  printf '%s' "$*" > "$ELAN_HOME/install-started"
  if [ -f ${quote(join(sandbox, 'allow-test-install'))} ] && [ "$*" = 'toolchain install -- leanprover/lean4:v4.35.0' ]; then
    ln -s ${quote(installedDir)} "$ELAN_HOME/toolchains/leanprover--lean4---v4.35.0"
    exit 0
  fi
  exit 1
fi
exec "$IRON_LEAN_REAL_ELAN" "$@"
`,
    { mode: 0o700 },
  );

  return { sources, depARev1, depBRev1 };
}

export async function verifyUpdateDependency({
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
  fixture,
}) {
  const sandbox = dirname(project);
  const sources = await realpath(join(sandbox, 'Clone Sources'));
  const depA = join(sources, 'DepA');
  const depB = join(sources, 'DepB');
  const twoDepCache = await realpath(join(sandbox, 'TwoDepCache'));
  const twoDepPlain = await realpath(join(sandbox, 'TwoDepPlain'));
  const downloadParent = await realpath(join(sandbox, 'Download Parent'));

  const click = (selector) =>
    js('document.querySelector(arguments[0]).click();', selector);
  const dialog = (id) => () =>
    js('return document.getElementById(arguments[0]).open;', id);
  const waitDialog = (id) => eventually(`Opens ${id}`, dialog(id), Boolean);
  const waitClosed = (id) =>
    eventually(`Closes ${id}`, dialog(id), (open) => !open);
  const waitMenu = (id) =>
    eventually(`Enables ${id}`, menu, (items) => items[id]);
  const session = () => js('return window.ironLeanTest.serverSession();');
  const text = () => js('return window.ironLeanTest.text();');
  const error = () =>
    js('return document.querySelector("#operation-error").textContent;');
  const clearError = () => click('#dismiss-operation-error');
  const activePath = () =>
    js('return document.querySelector("#project").title;');
  const lakeLog = () =>
    readFile(join(sandbox, 'lake-commands.log'), 'utf8').catch(() => '');
  const cacheLog = (dir) =>
    readFile(join(dir, '.cache-invocations.log'), 'utf8').catch(() => '');
  const readManifest = async (dir) =>
    JSON.parse(await readFile(join(dir, 'lake-manifest.json'), 'utf8'));
  const depRev = (manifest, name) =>
    manifest.packages.find((pkg) => pkg.name === name)?.rev;

  async function selectDependencyInPicker(name) {
    await waitDialog('workbench-picker');
    await eventually(
      `Dependency picker lists ${name}`,
      () =>
        js(
          'return Array.from(document.querySelectorAll("#workbench-picker-results option"), o => o.textContent);',
        ),
      (opts) => opts.some((opt) => opt.startsWith(`${name} —`)),
    );
    await js(
      `const sel = document.querySelector('#workbench-picker-results');
      const idx = Array.from(sel.options).findIndex((o) => o.textContent.startsWith(arguments[0] + ' —'));
      sel.selectedIndex = idx;
      sel.dispatchEvent(new Event('change'));`,
      name,
    );
    await click('#workbench-picker button[value=select]');
  }

  // 1. Menu & Command Palette registration, missing manifest & empty manifest refusal (zero Elan/Lake, trust untouched).
  assert.equal((await menu())['project-update-dependency'], true);
  await dispatch('view-command-palette');
  await waitDialog('workbench-picker');
  await js(`const q = document.querySelector('#workbench-picker input');
    q.value = 'Update Dependency'; q.dispatchEvent(new Event('input'));`);
  await eventually(
    'Command palette lists Update Dependency',
    () =>
      js(
        'return document.querySelector("#workbench-picker-results").textContent;',
      ),
    (value) => value.includes('Update Dependency…'),
  );
  await js('document.querySelector("#workbench-picker").close();');
  await waitMenu('project-update-dependency');

  const lakeBeforeMissing = (await lakeLog()).length;
  await dispatch('project-update-dependency');
  await eventually('Missing lake-manifest.json reports error', error, (msg) =>
    /lake-manifest\.json/i.test(msg),
  );
  assert.equal(await session(), null);
  assert.equal((await lakeLog()).slice(lakeBeforeMissing), '');
  await clearError();

  await writeFile(
    join(project, 'lake-manifest.json'),
    JSON.stringify({
      version: '1.3.0',
      packagesDir: '.lake/packages',
      packages: [],
    }),
  );
  await dispatch('project-update-dependency');
  await eventually(
    'Empty manifest reports no direct Git dependencies',
    error,
    (msg) => /no direct git dependencies/i.test(msg),
  );
  assert.equal((await lakeLog()).slice(lakeBeforeMissing), '');
  await clearError();

  // 2. Switch to TwoDepCache: verify picker Cancel, warning Cancel, and declining trust run zero Elan/Lake.
  await js('void window.ironLeanTest.openProject(arguments[0]);', twoDepCache);
  await eventually('TwoDepCache opens', activePath, (p) => p === twoDepCache);
  const elanBefore = (
    await readFile(join(elanHome, 'commands'), 'utf8').catch(() => '')
  ).length;
  const lakeBefore = (await lakeLog()).length;

  await dispatch('project-update-dependency');
  await waitDialog('workbench-picker');
  await click('#workbench-picker button[value=cancel]');
  await waitClosed('workbench-picker');
  await waitMenu('project-update-dependency');

  await dispatch('project-update-dependency');
  await selectDependencyInPicker('DepA');
  await waitDialog('lake-confirm');
  await click('#lake-confirm button[value=cancel]');
  await waitClosed('lake-confirm');
  await waitMenu('project-update-dependency');

  await dispatch('project-update-dependency');
  await selectDependencyInPicker('DepA');
  await waitDialog('lake-confirm');
  await click('#lake-confirm button[value=confirm]');
  await waitDialog('trust-dialog');
  await click('#defer-trust');
  await waitClosed('trust-dialog');
  await waitMenu('project-update-dependency');
  assert.equal(
    await js('return window.ironLeanTest.trustState();'),
    'deferred',
  );
  assert.equal(
    (await readFile(join(elanHome, 'commands'), 'utf8').catch(() => '')).slice(
      elanBefore,
    ),
    '',
  );
  assert.equal((await lakeLog()).slice(lakeBefore), '');

  // 3. Open Proof.lean, trust & start Lean, make dirty draft, advance BOTH DepA and DepB upstream on v4.36.0.
  assert.equal(await clickFile('Proof.lean'), true);
  await js('window.ironLeanTest.position(2, 14);');
  await start();
  await eventually('TwoDepCache Lean goals ready', state, hasGoals);
  const dirty = `${source}\n-- preserve across updateDependency\n`;
  await js(
    'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(2, 14);',
    dirty,
  );

  await writeFile(join(depA, 'DepA.lean'), 'def depAVal : Nat := 2\n');
  const depARev2 = gitCommitAll(depA, 'DepA v2 same toolchain');
  await writeFile(join(depB, 'DepB.lean'), 'def depBVal : Nat := 2\n');
  gitCommitAll(depB, 'DepB v2 same toolchain');

  const sessionBeforeSame = await session();
  const cacheBeforeSame = (await cacheLog(twoDepCache)).length;
  const lakeBeforeSame = (await lakeLog()).length;
  await dispatch('project-update-dependency');
  await selectDependencyInPicker('DepA');
  await waitDialog('lake-confirm');
  await click('#lake-confirm button[value=confirm]');
  await eventually(
    'Same-version Update Dependency updates only DepA, fetches cache, and restarts Lean with goals',
    async () => ({
      s: await session(),
      st: await state(),
      cache: (await cacheLog(twoDepCache)).slice(cacheBeforeSame).trim(),
      ready: (await menu())['project-update-dependency'],
    }),
    ({ s, st, cache, ready }) =>
      ready &&
      s !== null &&
      s !== sessionBeforeSame &&
      hasGoals(st) &&
      cache === 'get',
  );
  const afterSameManifest = await readManifest(twoDepCache);
  assert.equal(depRev(afterSameManifest, 'DepA'), depARev2);
  assert.equal(depRev(afterSameManifest, 'DepB'), fixture.depBRev1);
  assert.equal(
    await readFile(join(twoDepCache, 'lean-toolchain'), 'utf8'),
    `${installed}\n`,
  );
  assert.ok(
    (await lakeLog())
      .slice(lakeBeforeSame)
      .includes('|--keep-toolchain update DepA|'),
  );
  assert.equal(await text(), dirty);
  assert.equal(await error(), '');

  // 4. Different, missing Lean version (v4.35.0) declared by DepA rev3:
  await writeFile(join(depA, 'lean-toolchain'), `${missing}\n`);
  await writeFile(join(depA, 'DepA.lean'), 'def depAVal : Nat := 3\n');
  const depARev3 = gitCommitAll(depA, 'DepA v3 missing toolchain');

  // 4a. Cancel / Escape at three-button Differs prompt: keeps lean-toolchain, skips cache, restarts Lean.
  const sessionBeforeDiffCancel = await session();
  const cacheBeforeDiffCancel = (await cacheLog(twoDepCache)).length;
  await dispatch('project-update-dependency');
  await selectDependencyInPicker('DepA');
  await waitDialog('lake-confirm');
  await click('#lake-confirm button[value=confirm]');
  await eventually(
    'Three-button Differs prompt appears',
    () =>
      js(
        'return document.querySelector("#lake-confirm").open && !document.querySelector("#lake-confirm-secondary").hidden;',
      ),
    Boolean,
  );
  await js(
    'const d = document.querySelector("#lake-confirm"); d.dispatchEvent(new Event("cancel")); d.close();',
  );
  await eventually(
    'Lean restarts after Differs cancel without fetching cache',
    async () => ({
      s: await session(),
      ready: (await menu())['project-update-dependency'],
    }),
    ({ s, ready }) => ready && s !== null && s !== sessionBeforeDiffCancel,
  );
  assert.equal(depRev(await readManifest(twoDepCache), 'DepA'), depARev3);
  assert.equal(
    await readFile(join(twoDepCache, 'lean-toolchain'), 'utf8'),
    `${installed}\n`,
  );
  assert.equal((await cacheLog(twoDepCache)).slice(cacheBeforeDiffCancel), '');

  // 4b. Keep Current Version (secondary): preserves lean-toolchain, fetches cache under v4.36.0, restarts Lean.
  const sessionBeforeKeep = await session();
  const cacheBeforeKeep = (await cacheLog(twoDepCache)).length;
  await dispatch('project-update-dependency');
  await selectDependencyInPicker('DepA');
  await waitDialog('lake-confirm');
  await click('#lake-confirm button[value=confirm]');
  await eventually(
    'Differs prompt opens for Keep Current Version',
    () =>
      js(
        'return document.querySelector("#lake-confirm").open && !document.querySelector("#lake-confirm-secondary").hidden;',
      ),
    Boolean,
  );
  await click('#lake-confirm-secondary');
  await eventually(
    'Keep Current Version fetches cache and restarts Lean',
    async () => ({
      s: await session(),
      cache: (await cacheLog(twoDepCache)).slice(cacheBeforeKeep).trim(),
      ready: (await menu())['project-update-dependency'],
    }),
    ({ s, cache, ready }) =>
      ready && s !== null && s !== sessionBeforeKeep && cache === 'get',
  );
  assert.equal(
    await readFile(join(twoDepCache, 'lean-toolchain'), 'utf8'),
    `${installed}\n`,
  );

  // 4c. Concurrent disk edit to lean-toolchain before clicking Update Lean Version:
  // guarded set_project_toolchain rejects without clobbering disk or running cache.
  const cacheBeforeConcurrent = (await cacheLog(twoDepCache)).length;
  await dispatch('project-update-dependency');
  await selectDependencyInPicker('DepA');
  await waitDialog('lake-confirm');
  await click('#lake-confirm button[value=confirm]');
  await eventually(
    'Differs prompt opens for concurrent edit check',
    () =>
      js(
        'return document.querySelector("#lake-confirm").open && !document.querySelector("#lake-confirm-secondary").hidden;',
      ),
    Boolean,
  );
  await writeFile(join(twoDepCache, 'lean-toolchain'), `${installed}  \n`);
  await click('#lake-confirm button[value=confirm]');
  await eventually('Concurrent edit fails guarded write', error, (msg) =>
    /changed on disk/i.test(msg),
  );
  await waitMenu('project-update-dependency');
  assert.equal(await session(), null);
  assert.equal(
    await readFile(join(twoDepCache, 'lean-toolchain'), 'utf8'),
    `${installed}  \n`,
  );
  assert.equal((await cacheLog(twoDepCache)).slice(cacheBeforeConcurrent), '');
  await clearError();
  await writeFile(join(twoDepCache, 'lean-toolchain'), `${installed}\n`);
  await start();
  await eventually(
    'Restarts Lean after concurrent edit check',
    state,
    hasGoals,
  );

  // 4d. Update Lean Version -> decline #install-consent: writes v4.35.0, runs ZERO cache, keeps Lean stopped,
  // exposes InfoView Install Toolchain… card.
  const cacheBeforeDecline = (await cacheLog(twoDepCache)).length;
  await dispatch('project-update-dependency');
  await selectDependencyInPicker('DepA');
  await waitDialog('lake-confirm');
  await click('#lake-confirm button[value=confirm]');
  await eventually(
    'Differs prompt opens for Update Lean Version + decline install',
    () =>
      js(
        'return document.querySelector("#lake-confirm").open && !document.querySelector("#lake-confirm-secondary").hidden;',
      ),
    Boolean,
  );
  await click('#lake-confirm button[value=confirm]');
  await waitDialog('install-consent');
  await click('#install-consent button[value=cancel]');
  await waitClosed('install-consent');
  await waitMenu('project-update-dependency');
  assert.equal(
    await readFile(join(twoDepCache, 'lean-toolchain'), 'utf8'),
    `${missing}\n`,
  );
  assert.equal((await cacheLog(twoDepCache)).slice(cacheBeforeDecline), '');
  assert.equal(await session(), null);
  assert.ok(
    (
      await js('return document.querySelector("#lean-context").textContent;')
    ).includes('Install Toolchain…'),
  );

  // 4e. Reset lean-toolchain to v4.36.0 -> Update Lean Version -> approve #install-consent:
  // installs v4.35.0, runs cache get under v4.35.0, and restarts Lean on v4.35.0 with draft intact.
  await writeFile(join(twoDepCache, 'lean-toolchain'), `${installed}\n`);
  await start();
  await eventually(
    'Lean live on v4.36.0 before approved update',
    state,
    hasGoals,
  );
  const allowInstall = join(sandbox, 'allow-test-install');
  const cacheBeforeApprove = (await cacheLog(twoDepCache)).length;
  const lakeBeforeApprove = (await lakeLog()).length;
  await writeFile(allowInstall, '');
  try {
    await dispatch('project-update-dependency');
    await selectDependencyInPicker('DepA');
    await waitDialog('lake-confirm');
    await click('#lake-confirm button[value=confirm]');
    await eventually(
      'Differs prompt opens for Update Lean Version + approve install',
      () =>
        js(
          'return document.querySelector("#lake-confirm").open && !document.querySelector("#lake-confirm-secondary").hidden;',
        ),
      Boolean,
    );
    await click('#lake-confirm button[value=confirm]');
    await waitDialog('install-consent');
    await click('#install-consent button[value=install]');
    await eventually(
      'Approved toolchain update installs v4.35.0, fetches cache, and restarts Lean on v4.35.0',
      async () => ({
        st: await state(),
        cache: (await cacheLog(twoDepCache)).slice(cacheBeforeApprove).trim(),
        ready: (await menu())['project-update-dependency'],
      }),
      ({ st, cache, ready }) =>
        ready && cache === 'get' && hasGoals(st) && st.status.includes(missing),
    );
  } finally {
    await rm(allowInstall, { force: true });
  }
  assert.ok(
    (await lakeLog())
      .slice(lakeBeforeApprove)
      .includes('leanprover--lean4---v4.35.0'),
  );
  assert.equal(await text(), dirty);

  // 5. Held lake update cancellation kills wrapper + grandchild, preserves lean-toolchain and draft, restarts Lean.
  const holdLake = join(sandbox, 'hold-lake');
  const pidsFile = join(sandbox, 'lake-pids');
  await rm(pidsFile, { force: true });
  const sessionBeforeHold = await session();
  await writeFile(holdLake, '');
  let killedPids = [];
  try {
    await dispatch('project-update-dependency');
    await selectDependencyInPicker('DepA');
    await waitDialog('lake-confirm');
    await click('#lake-confirm button[value=confirm]');
    await waitDialog('lake-job-progress');
    const pidText = await eventually(
      'Held update records wrapper and grandchild PIDs',
      () => readFile(pidsFile, 'utf8'),
      (raw) => /^\d+ \d+$/.test(raw.trim()),
    );
    killedPids = pidText.trim().split(' ').map(Number);
    await click('#cancel-lake-job');
    await waitClosed('lake-job-progress');
  } finally {
    await rm(holdLake, { force: true });
  }
  await eventually(
    'Cancelling held update kills wrapper and grandchild',
    processes,
    (list) => !list.some(({ pid }) => killedPids.includes(pid)),
  );
  await eventually(
    'Lean restarts cleanly after cancelled update',
    async () => ({
      s: await session(),
      ready: (await menu())['project-update-dependency'],
    }),
    ({ s, ready }) => ready && s !== null && s !== sessionBeforeHold,
  );
  assert.equal(await text(), dirty);
  assert.equal(
    await readFile(join(twoDepCache, 'lean-toolchain'), 'utf8'),
    `${missing}\n`,
  );

  // 6. Unsupported dependency toolchain (Stop vs Continue) and Removed-from-Lakefile dependency.
  await writeFile(join(depA, 'lean-toolchain'), 'leanprover/lean4:stable\n');
  gitCommitAll(depA, 'DepA v4 unsupported toolchain');

  const sessionBeforeUnsupportedStop = await session();
  const cacheBeforeUnsupportedStop = (await cacheLog(twoDepCache)).length;
  await dispatch('project-update-dependency');
  await selectDependencyInPicker('DepA');
  await waitDialog('lake-confirm');
  await click('#lake-confirm button[value=confirm]');
  await eventually(
    'Unsupported toolchain prompt appears',
    () =>
      js(
        'return document.querySelector("#lake-confirm").open && document.querySelector("#lake-confirm-message").textContent;',
      ),
    (msg) => typeof msg === 'string' && msg.includes('leanprover/lean4:stable'),
  );
  await click('#lake-confirm button[value=cancel]');
  await waitClosed('lake-confirm');
  await eventually(
    'Lean restarts cleanly after Unsupported Stop',
    async () => ({
      s: await session(),
      ready: (await menu())['project-update-dependency'],
    }),
    ({ s, ready }) => ready && s !== null && s !== sessionBeforeUnsupportedStop,
  );
  assert.equal(
    (await cacheLog(twoDepCache)).slice(cacheBeforeUnsupportedStop),
    '',
  );

  await dispatch('project-update-dependency');
  await selectDependencyInPicker('DepA');
  await waitDialog('lake-confirm');
  await click('#lake-confirm button[value=confirm]');
  await eventually(
    'Unsupported toolchain prompt opens for Continue',
    () =>
      js(
        'return document.querySelector("#lake-confirm").open && document.querySelector("#lake-confirm-message").textContent;',
      ),
    (msg) => typeof msg === 'string' && msg.includes('leanprover/lean4:stable'),
  );
  await click('#lake-confirm button[value=confirm]');
  await eventually(
    'Unsupported Continue runs cache fetch and preserves lean-toolchain',
    async () => ({
      cache: (await cacheLog(twoDepCache))
        .slice(cacheBeforeUnsupportedStop)
        .trim(),
      ready: (await menu())['project-update-dependency'],
    }),
    ({ cache, ready }) => ready && cache === 'get',
  );
  assert.equal(
    await readFile(join(twoDepCache, 'lean-toolchain'), 'utf8'),
    `${missing}\n`,
  );

  // Removed-from-Lakefile dependency: remove DepB from lakefile.toml and update DepB.
  await writeFile(
    join(twoDepCache, 'lakefile.toml'),
    `name = "TwoDepCache"\ndefaultTargets = ["Proof"]\n\n[[require]]\nname = "DepA"\ngit = "${pathToFileURL(depA).href}"\nrev = "main"\n\n[[lean_lib]]\nname = "Proof"\n\n[[lean_exe]]\nname = "cache"\nroot = "Cache"\n`,
  );
  const cacheBeforeRemoved = (await cacheLog(twoDepCache)).length;
  await dispatch('project-update-dependency');
  await selectDependencyInPicker('DepB');
  await waitDialog('lake-confirm');
  await click('#lake-confirm button[value=confirm]');
  await eventually(
    'Removed dependency finishes cleanly and fetches cache',
    async () => ({
      cache: (await cacheLog(twoDepCache)).slice(cacheBeforeRemoved).trim(),
      out: (await state()).output,
      ready: (await menu())['project-update-dependency'],
    }),
    ({ cache, out, ready }) =>
      ready && cache === 'get' && /removed from lake-manifest\.json/i.test(out),
  );
  assert.equal(depRev(await readManifest(twoDepCache), 'DepB'), undefined);

  // 7. Non-Mathlib project (TwoDepPlain) completes cleanly on CacheUnavailable with zero error.
  await writeFile(join(depA, 'lean-toolchain'), `${installed}\n`);
  gitCommitAll(depA, 'DepA v5 back to v4.36.0');
  await js('void window.ironLeanTest.openProject(arguments[0]);', twoDepPlain);
  await waitDialog('unsaved');
  await click('#unsaved button[value=discard]');
  await eventually('TwoDepPlain opens', activePath, (p) => p === twoDepPlain);
  await dispatch('project-update-dependency');
  await selectDependencyInPicker('DepA');
  await waitDialog('lake-confirm');
  await click('#lake-confirm button[value=confirm]');
  await waitDialog('trust-dialog');
  await click('#trust-project');
  await waitMenu('project-update-dependency');
  assert.equal(await error(), '');

  // 8. Downloaded project pendingAcquireSetup clearing on completed Update Dependency.
  const cloneUrl = pathToFileURL(join(sources, 'CloneTwoDep')).href;
  await js(
    'window.ironLeanTest.downloadProjectParent = arguments[0];',
    downloadParent,
  );
  await dispatch('file-download-lean-project');
  await waitDialog('download-lean-project');
  await js(
    `const u = document.querySelector('#download-project-url');
    u.value = arguments[0]; u.dispatchEvent(new Event('input'));
    const n = document.querySelector('#download-project-name');
    n.value = 'ClonedTwoDep'; n.dispatchEvent(new Event('input'));`,
    cloneUrl,
  );
  await click('#download-lean-project button[value=download]');
  const clonedTarget = join(downloadParent, 'ClonedTwoDep');
  await eventually(
    'Downloaded CloneTwoDep opens',
    activePath,
    (p) => p === clonedTarget,
  );
  await dispatch('project-update-dependency');
  await selectDependencyInPicker('DepA');
  await waitDialog('lake-confirm');
  await click('#lake-confirm button[value=confirm]');
  await waitDialog('trust-dialog');
  await click('#trust-project');
  await eventually(
    'Update Dependency on downloaded repo fetches cache and completes',
    async () => ({
      cache: (await cacheLog(clonedTarget)).trim(),
      ready: (await menu())['project-update-dependency'],
    }),
    ({ cache, ready }) => ready && cache === 'get',
  );
  // Start Lean afterward must NOT redundantly re-run pendingAcquireSetup (cache log remains single 'get').
  assert.equal(await clickFile('Proof.lean'), true);
  await js('window.ironLeanTest.position(2, 14);');
  await start();
  await eventually(
    'ClonedTwoDep Lean goals ready without re-running setup',
    state,
    hasGoals,
  );
  assert.equal((await cacheLog(clonedTarget)).trim(), 'get');

  console.log(
    'Update Dependency manifest parsing, selective update, guarded toolchain sync, and cache workflows passed.',
  );
}
