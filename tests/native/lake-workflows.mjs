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
const missingClone = 'leanprover/lean4:v4.34.0';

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

async function initGitRepo(directory) {
  const git = realGit();
  const run = (...args) =>
    execFileSync(git, ['-C', directory, ...args], { stdio: 'pipe' });
  run('init', '--quiet', '--template=', '--initial-branch=main');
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

async function writeCacheProject(dir, source, toolchain = installed) {
  await mkdir(join(dir, 'Sub'), { recursive: true });
  await Promise.all([
    writeFile(join(dir, 'lean-toolchain'), `${toolchain}\n`),
    writeFile(
      join(dir, 'lakefile.toml'),
      `name = "CacheFixture"\ndefaultTargets = ["Proof"]\n\n[[lean_lib]]\nname = "Proof"\n\n[[lean_exe]]\nname = "cache"\nroot = "Cache"\n`,
    ),
    writeFile(join(dir, 'Proof.lean'), source),
    writeFile(join(dir, 'Second.lean'), 'def second := 2\n'),
    writeFile(join(dir, 'Third.lean'), 'def third := 3\n'),
    writeFile(join(dir, '--unsafe.lean'), 'def dash := 0\n'),
    writeFile(join(dir, 'Sub/Foreign.lean'), 'def foreign := 9\n'),
    writeFile(join(dir, 'Guide.md'), '# Guide\n'),
    writeFile(join(dir, 'Cache.lean'), cacheExeSource),
  ]);
}

export async function createLakeWorkflowFixture(
  project,
  sandbox,
  sysroot,
  installedDir,
  elanHome,
) {
  const source = await readFile(join(project, 'Proof.lean'), 'utf8');
  await writeFile(join(project, 'Guide.md'), '# Notes\n');

  const cacheProject = join(sandbox, 'Cache Project');
  await writeCacheProject(cacheProject, source, installed);

  const missingPinProject = join(sandbox, 'Missing Pin Build');
  await mkdir(missingPinProject, { recursive: true });
  await Promise.all([
    writeFile(join(missingPinProject, 'lean-toolchain'), `${missing}\n`),
    writeFile(
      join(missingPinProject, 'lakefile.toml'),
      'name = "MissingPinBuild"\ndefaultTargets = ["Proof"]\n\n[[lean_lib]]\nname = "Proof"\n',
    ),
    writeFile(join(missingPinProject, 'Proof.lean'), source),
  ]);

  const sources = join(sandbox, 'Clone Sources');
  const cloneCacheRepo = join(sources, 'CloneCacheRepo');
  await writeCacheProject(cloneCacheRepo, source, installed);
  await initGitRepo(cloneCacheRepo);

  const cloneMissingCacheRepo = join(sources, 'CloneMissingCacheRepo');
  await writeCacheProject(cloneMissingCacheRepo, source, missingClone);
  await initGitRepo(cloneMissingCacheRepo);

  await Promise.all([
    mkdir(join(sandbox, 'Download Parent'), { recursive: true }),
    mkdir(join(sandbox, 'Creation Parent'), { recursive: true }),
    mkdir(join(installedDir, 'bin'), { recursive: true }),
  ]);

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
printf '%s|%s|NO_CACHE=%s\n' "$PWD" "$*" "$MATHLIB_NO_CACHE_ON_UPDATE" >> ${quote(join(sandbox, 'lake-commands.log'))}
if [ -f ${quote(join(sandbox, 'hold-lake'))} ] && [ "$1" != 'serve' ]; then
  /bin/sleep 60 &
  child=$!
  printf '%s %s' "$$" "$child" > ${quote(join(sandbox, 'lake-pids'))}
  printf 'Building held target http://u:secret@example.com/p\\n'
  for i in $(seq 1 400); do
    [ ! -f ${quote(join(sandbox, 'hold-lake'))} ] && break
    /bin/sleep 0.05
  done
  kill "$child" 2>/dev/null || true
  wait "$child" 2>/dev/null || true
  [ ! -f ${quote(join(sandbox, 'hold-lake'))} ] || exit 1
fi
if [ -f ${quote(join(sandbox, 'fail-build'))} ]; then
  for arg in "$@"; do
    if [ "$arg" = 'build' ]; then
      printf 'error: injected build failure\\n' >&2
      exit 1
    fi
  done
fi
if [ -f ${quote(join(sandbox, 'mock-mathlib-update'))} ]; then
  case "$PWD" in
    *'FreshMath')
      for arg in "$@"; do
        if [ "$arg" = 'update' ] || [ "$arg" = 'build' ] || [ "$arg" = 'cache' ]; then
          printf '%s|NO_CACHE=%s\n' "$*" "$MATHLIB_NO_CACHE_ON_UPDATE" >> ${quote(join(sandbox, 'created-mathlib.log'))}
          exit 0
        fi
        if [ "$arg" = 'serve' ]; then
          printf 'mock offline serve\n' >&2
          exit 1
        fi
      done
      ;;
  esac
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
  if [ -f ${quote(join(sandbox, 'allow-test-install'))} ] && [ "$*" = 'toolchain install -- leanprover/lean4:v4.34.0' ]; then
    ln -s ${quote(installedDir)} "$ELAN_HOME/toolchains/leanprover--lean4---v4.34.0"
    exit 0
  fi
  exit 1
fi
exec "$IRON_LEAN_REAL_ELAN" "$@"
`,
    { mode: 0o700 },
  );

  return { sources };
}

export async function verifyLakeWorkflows({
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
}) {
  const sandbox = dirname(project);
  const realProject = await realpath(project);
  const cacheProject = await realpath(join(sandbox, 'Cache Project'));
  const missingPinProject = await realpath(join(sandbox, 'Missing Pin Build'));
  const sources = await realpath(join(sandbox, 'Clone Sources'));
  const downloadParent = await realpath(join(sandbox, 'Download Parent'));
  const creationParent = await realpath(join(sandbox, 'Creation Parent'));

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
  const exists = (path) =>
    readdir(path).then(
      () => true,
      () => false,
    );
  const hasOlean = async (dir) => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isFile() && entry.name.endsWith('.olean')) return true;
      if (entry.isDirectory() && (await hasOlean(full))) return true;
    }
    return false;
  };
  const lakeCommandsSince = async (offset, dir) =>
    (await lakeLog())
      .slice(offset)
      .trim()
      .split('\n')
      .filter((line) => line.startsWith(`${dir}|`))
      .map((line) => line.split('|')[1]);

  // 1. All six commands appear in the Lean menu and Command Palette; file-scoped cache commands
  // require editable Lean tabs (disabled on Markdown-only or standalone files).
  const initialMenu = await menu();
  for (const id of [
    'project-build',
    'project-clean',
    'project-fetch-cache',
    'project-fetch-file-cache',
    'project-fetch-all-open-file-caches',
    'project-fetch-open-file-caches',
  ]) {
    assert.equal(initialMenu[id], true, `Lean menu exposes ${id}`);
  }
  await dispatch('view-command-palette');
  await waitDialog('workbench-picker');
  await js(`const q = document.querySelector('#workbench-picker input');
    q.value = 'Fetch Mathlib Cache'; q.dispatchEvent(new Event('input'));`);
  await eventually(
    'Command palette lists Mathlib cache commands',
    () =>
      js(
        'return document.querySelector("#workbench-picker-results").textContent;',
      ),
    (value) =>
      value.includes('Fetch Mathlib Cache') &&
      value.includes('Fetch Mathlib Cache for Current File'),
  );
  await js('document.querySelector("#workbench-picker").close();');
  await waitMenu('project-build');

  // Close Proof.lean and open Guide.md -> file-scoped cache commands disable.
  await dispatch('file-close-editor');
  assert.equal(await clickFile('Guide.md'), true);
  await eventually(
    'File-scoped cache commands disable on Markdown-only workbench',
    menu,
    (items) =>
      items['project-build'] &&
      items['project-fetch-cache'] &&
      !items['project-fetch-file-cache'] &&
      !items['project-fetch-all-open-file-caches'] &&
      !items['project-fetch-open-file-caches'],
  );

  // 2. Trust gate: declining trust on Build Project runs zero Elan/Lake commands and sets deferred.
  const elanBeforeTrust = (
    await readFile(join(elanHome, 'commands'), 'utf8').catch(() => '')
  ).length;
  const lakeBeforeTrust = (await lakeLog()).length;
  await dispatch('project-build');
  await waitDialog('trust-dialog');
  await click('#defer-trust');
  await waitClosed('trust-dialog');
  await waitMenu('project-build');
  assert.equal(
    await js('return window.ironLeanTest.trustState();'),
    'deferred',
  );
  assert.equal(await session(), null);
  assert.equal(
    (await readFile(join(elanHome, 'commands'), 'utf8').catch(() => '')).slice(
      elanBeforeTrust,
    ),
    '',
  );
  assert.equal((await lakeLog()).slice(lakeBeforeTrust), '');

  // 3. Build Project on non-Mathlib project while Lean is running with a dirty buffer.
  assert.equal(await clickFile('Proof.lean'), true);
  await eventually(
    'Selects Proof.lean',
    () => js('return window.ironLeanTest.tab()?.relative;'),
    (rel) => rel === 'Proof.lean',
  );
  await js('window.ironLeanTest.position(2, 14);');
  await start();
  await eventually('Initial Lean goals ready', state, hasGoals);
  const firstSession = await session();
  const dirty = `${source}\n-- keep dirty across build and clean\n`;
  await js(
    'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(2, 14);',
    dirty,
  );

  const lakeBeforeNonMathlibBuild = (await lakeLog()).length;
  await dispatch('project-build');
  await eventually(
    'Build Project finishes and restarts Lean with live goals and .olean artifacts',
    async () => ({
      s: await session(),
      st: await state(),
      built: await hasOlean(join(project, '.lake/build')),
    }),
    ({ s, st, built }) =>
      s !== null && s !== firstSession && built && hasGoals(st),
  );
  const nonMathlibBuildCmds = (
    await lakeCommandsSince(lakeBeforeNonMathlibBuild, realProject)
  ).filter((cmd) => !cmd.startsWith('serve '));
  assert.deepEqual(nonMathlibBuildCmds, [
    '--keep-toolchain resolve-deps',
    '--keep-toolchain exe cache',
    '--keep-toolchain build',
  ]);
  assert.equal(await text(), dirty);
  assert.equal(await error(), '');

  // 4. Explicit Fetch Mathlib Cache on non-Mathlib project reports error and restarts Lean.
  const sessionBeforeNonMathlib = await session();
  await dispatch('project-fetch-cache');
  await eventually(
    'Non-Mathlib cache fetch reports clear operation error',
    error,
    (msg) => /non-Mathlib projects/i.test(msg),
  );
  await eventually(
    'Lean restarts after non-Mathlib cache error',
    session,
    (s) => s !== null && s !== sessionBeforeNonMathlib,
  );
  await waitMenu('project-build');
  assert.equal(await text(), dirty);
  await clearError();

  // 5. Failed Build Project surfaces error via operation-error and restarts Lean.
  const failBuild = join(sandbox, 'fail-build');
  const sessionBeforeFail = await session();
  await writeFile(failBuild, '');
  try {
    await dispatch('project-build');
    await eventually('Failed build surfaces error banner', error, (msg) =>
      /injected build failure/i.test(msg),
    );
    await eventually(
      'Lean restarts after failed build',
      session,
      (s) => s !== null && s !== sessionBeforeFail,
    );
    await waitMenu('project-clean');
  } finally {
    await rm(failBuild, { force: true });
  }
  assert.equal(await text(), dirty);
  await clearError();

  // 6. Clean Project… on non-Mathlib project: cancel keeps .lake/build, Not Now leaves deleted,
  // Rebuild restores .lake/build.
  const sessionBeforeCancelClean = await session();
  await dispatch('project-clean');
  await waitDialog('lake-confirm');
  await click('#lake-confirm button[value=cancel]');
  await waitClosed('lake-confirm');
  await waitMenu('project-clean');
  assert.equal(await session(), sessionBeforeCancelClean);
  assert.equal(await exists(join(project, '.lake/build')), true);

  await dispatch('project-clean');
  await waitDialog('lake-confirm');
  await click('#lake-confirm button[value=confirm]');
  await eventually(
    'Post-clean offer opens after lake clean',
    () =>
      js(
        'return document.querySelector("#lake-confirm").open && document.querySelector("#lake-confirm-message").textContent;',
      ),
    (msg) => typeof msg === 'string' && /cleaned successfully/i.test(msg),
  );
  const lakeAfterClean = (await lakeLog()).length;
  await click('#lake-confirm button[value=cancel]');
  await waitClosed('lake-confirm');
  await eventually(
    'Lean restarts after clean Not Now',
    session,
    (s) => s !== null && s !== sessionBeforeCancelClean,
  );
  await waitMenu('project-clean');
  assert.equal(await exists(join(project, '.lake/build')), false);
  // Zero post-clean Lake job invocations after Not Now (only lake serve restart).
  const postCleanLines = (await lakeLog())
    .slice(lakeAfterClean)
    .trim()
    .split('\n')
    .filter((line) => line && !line.includes('|serve --'));
  assert.deepEqual(postCleanLines, []);

  // Clean -> Fetch Cache & Rebuild restores .lake/build on non-Mathlib project.
  await dispatch('project-clean');
  await waitDialog('lake-confirm');
  await click('#lake-confirm button[value=confirm]');
  await eventually(
    'Second post-clean offer opens',
    () =>
      js(
        'return document.querySelector("#lake-confirm").open && document.querySelector("#lake-confirm-message").textContent;',
      ),
    (msg) => typeof msg === 'string' && /cleaned successfully/i.test(msg),
  );
  await click('#lake-confirm button[value=confirm]');
  await eventually(
    'Post-clean rebuild restores .lake/build',
    () => exists(join(project, '.lake/build')),
    Boolean,
  );
  await waitMenu('project-build');
  assert.equal(await text(), dirty);

  // 7. Switch to real cache-enabled project (`[[lean_exe]] name = "cache"`).
  await js('void window.ironLeanTest.openProject(arguments[0]);', cacheProject);
  await waitDialog('unsaved');
  await click('#unsaved button[value=discard]');
  await eventually('CacheProject opens', activePath, (p) => p === cacheProject);
  assert.equal(await clickFile('Proof.lean'), true);
  await waitDialog('trust-dialog');
  await js('window.ironLeanTest.position(2, 14);');
  await start();
  await eventually('CacheProject Lean goals ready', state, hasGoals);
  const cacheDirty = `${source}\n-- cache project draft\n`;
  await js(
    'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(2, 14);',
    cacheDirty,
  );

  // Build Project runs resolve-deps -> probeCache -> cache get -> build, produces .olean,
  // and restarts Lean with live goals.
  const cacheSessionBeforeBuild = await session();
  const lakeBeforeCacheBuild = (await lakeLog()).length;
  await dispatch('project-build');
  await eventually(
    'CacheProject build invokes cache get, builds .olean artifacts, and restarts Lean with live goals',
    async () => ({
      log: await cacheLog(cacheProject),
      built: await hasOlean(join(cacheProject, '.lake/build')),
      s: await session(),
      st: await state(),
      ready: (await menu())['project-build'],
    }),
    ({ log, built, s, st, ready }) =>
      ready &&
      built &&
      s !== null &&
      s !== cacheSessionBeforeBuild &&
      hasGoals(st) &&
      log.trim().split('\n').includes('get'),
  );
  const cacheBuildCmds = (
    await lakeCommandsSince(lakeBeforeCacheBuild, cacheProject)
  ).filter((cmd) => !cmd.startsWith('serve '));
  assert.deepEqual(cacheBuildCmds, [
    '--keep-toolchain resolve-deps',
    '--keep-toolchain exe cache',
    '--keep-toolchain exe cache get',
    '--keep-toolchain build',
  ]);
  assert.equal(await text(), cacheDirty);

  // Clean Project… on CacheProject: Not Now deletes .lake/build with zero cache invocations;
  // Fetch Cache & Rebuild runs cache get + build!
  const cacheLogBeforeClean = (await cacheLog(cacheProject)).length;
  await dispatch('project-clean');
  await waitDialog('lake-confirm');
  await click('#lake-confirm button[value=confirm]');
  await eventually(
    'CacheProject post-clean offer appears',
    () =>
      js(
        'return document.querySelector("#lake-confirm").open && document.querySelector("#lake-confirm-message").textContent;',
      ),
    (msg) => typeof msg === 'string' && /cleaned successfully/i.test(msg),
  );
  await click('#lake-confirm button[value=cancel]');
  await waitClosed('lake-confirm');
  await waitMenu('project-clean');
  assert.equal(await exists(join(cacheProject, '.lake/build')), false);
  assert.equal((await cacheLog(cacheProject)).slice(cacheLogBeforeClean), '');

  await dispatch('project-clean');
  await waitDialog('lake-confirm');
  await click('#lake-confirm button[value=confirm]');
  await eventually(
    'CacheProject second post-clean offer appears',
    () =>
      js(
        'return document.querySelector("#lake-confirm").open && document.querySelector("#lake-confirm-message").textContent;',
      ),
    (msg) => typeof msg === 'string' && /cleaned successfully/i.test(msg),
  );
  await click('#lake-confirm button[value=confirm]');
  await eventually(
    'CacheProject post-clean Fetch Cache & Rebuild runs cache get and builds',
    async () => ({
      added: (await cacheLog(cacheProject)).slice(cacheLogBeforeClean),
      built: await exists(join(cacheProject, '.lake/build')),
      ready: (await menu())['project-build'],
    }),
    ({ added, built, ready }) => ready && built && added.includes('get'),
  );

  // 8. All four explicit Mathlib cache scopes.
  const expectCacheArgs = async (trigger, expectedLine) => {
    const before = (await cacheLog(cacheProject)).length;
    await trigger();
    await eventually(
      `Cache records "${expectedLine}"`,
      async () => ({
        added: (await cacheLog(cacheProject)).slice(before).trim(),
        ready: (await menu())['project-fetch-cache'],
      }),
      ({ added, ready }) =>
        ready && added.split('\n').some((line) => line === expectedLine),
    );
  };

  await expectCacheArgs(() => dispatch('project-fetch-cache'), 'get');
  await expectCacheArgs(
    () => dispatch('project-fetch-file-cache'),
    'get Proof.lean',
  );

  assert.equal(await clickFile('Second.lean'), true);
  assert.equal(await clickFile('Third.lean'), true);
  await eventually(
    'Third.lean is active',
    () => js('return window.ironLeanTest.tab()?.relative;'),
    (rel) => rel === 'Third.lean',
  );
  await expectCacheArgs(
    () => dispatch('project-fetch-all-open-file-caches'),
    'get Third.lean Proof.lean Second.lean',
  );

  // Multi-select open files picker: cancel does nothing, unchecking Second.lean fetches Third + Proof.
  const beforePickerCancel = (await cacheLog(cacheProject)).length;
  await dispatch('project-fetch-open-file-caches');
  await waitDialog('cache-files-picker');
  await click('#cache-files-picker button[value=cancel]');
  await waitClosed('cache-files-picker');
  await waitMenu('project-fetch-open-file-caches');
  assert.equal((await cacheLog(cacheProject)).slice(beforePickerCancel), '');

  await expectCacheArgs(async () => {
    await dispatch('project-fetch-open-file-caches');
    await waitDialog('cache-files-picker');
    await js(`for (const box of document.querySelectorAll('#cache-files-list input[type=checkbox]')) {
      if (box.dataset.relative === 'Second.lean') { box.checked = false; box.dispatchEvent(new Event('change')); }
    }`);
    await click('#cache-files-picker button[value=fetch]');
  }, 'get Third.lean Proof.lean');

  // 9. Option-injection (`--unsafe.lean`) and newly foreign nested file refused BEFORE stopping Lean or spawning Lake.
  assert.equal(await clickFile('--unsafe.lean'), true);
  await eventually(
    'Selects --unsafe.lean',
    () => js('return window.ironLeanTest.tab()?.relative;'),
    (rel) => rel === '--unsafe.lean',
  );
  const sessionBeforeDash = await session();
  const lakeBeforeDash = (await lakeLog()).length;
  await dispatch('project-fetch-file-cache');
  await eventually(
    'Dash-prefixed filename is refused before spawning Lake',
    error,
    (msg) => /leading|hyphen|-|cannot be passed/i.test(msg),
  );
  assert.equal(await session(), sessionBeforeDash);
  assert.equal((await lakeLog()).slice(lakeBeforeDash), '');
  await clearError();

  assert.equal(await clickFile('Sub/Foreign.lean'), true);
  await eventually(
    'Selects Sub/Foreign.lean and synchronizes it with Lean',
    async () => ({
      rel: await js('return window.ironLeanTest.tab()?.relative;'),
      uri: (await state()).proofProgress?.last?.textDocument?.uri ?? '',
    }),
    ({ rel, uri }) =>
      rel === 'Sub/Foreign.lean' && uri.endsWith('Sub/Foreign.lean'),
  );
  const nestedMarker = join(cacheProject, 'Sub/lean-toolchain');
  await writeFile(nestedMarker, `${installed}\n`);
  const sessionBeforeForeign = await session();
  const lakeBeforeForeign = (await lakeLog()).length;
  try {
    await dispatch('project-fetch-file-cache');
    await eventually(
      'Newly foreign nested file is refused before spawning Lake',
      error,
      (msg) => /boundary|nested|admitted/i.test(msg),
    );
    assert.equal(await session(), sessionBeforeForeign);
    assert.equal((await lakeLog()).slice(lakeBeforeForeign), '');
  } finally {
    await rm(nestedMarker, { force: true });
  }
  await clearError();

  // 10. Held Lake job cancellation with grandchild process + repeated Escape + credential redaction.
  assert.equal(await clickFile('Proof.lean'), true);
  await js('window.ironLeanTest.position(2, 14);');
  await eventually(
    'Lean is live with goals before held build',
    state,
    hasGoals,
  );
  const sessionBeforeHold = await session();
  assert.ok(sessionBeforeHold !== null);
  const holdLake = join(sandbox, 'hold-lake');
  const pidsFile = join(sandbox, 'lake-pids');
  await rm(pidsFile, { force: true });
  await writeFile(holdLake, '');
  let killedPids = [];
  try {
    await dispatch('project-build');
    await waitDialog('lake-job-progress');
    await eventually(
      'Progress modal displays sanitized redacted Lake progress',
      () =>
        js(
          'return document.querySelector("#lake-job-progress-status").textContent;',
        ),
      (line) =>
        line.includes('[redacted]@example.com') && !line.includes('secret'),
    );
    const pidText = await eventually(
      'Held Lake job records wrapper and grandchild PIDs',
      () => readFile(pidsFile, 'utf8'),
      (raw) => /^\d+ \d+$/.test(raw.trim()),
    );
    killedPids = pidText.trim().split(' ').map(Number);

    const disabled = await menu();
    assert.equal(disabled['file-close-window'], false);
    assert.equal(disabled['project-build'], false);

    const cancelCheck =
      await js(`const d = document.querySelector('#lake-job-progress');
      const e1 = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      d.dispatchEvent(e1);
      const c1 = new Event('cancel', { cancelable: true });
      d.dispatchEvent(c1);
      const e2 = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      d.dispatchEvent(e2);
      return {
        prevented: e1.defaultPrevented && c1.defaultPrevented && e2.defaultPrevented,
        open: d.open,
        status: document.querySelector('#lake-job-progress-status').textContent,
        disabled: document.querySelector('#cancel-lake-job').disabled,
      };`);
    assert.deepEqual(cancelCheck, {
      prevented: true,
      open: true,
      status: 'Cancelling…',
      disabled: true,
    });
    await waitClosed('lake-job-progress');
  } finally {
    await rm(holdLake, { force: true });
  }
  await eventually(
    'Cancelling Lake job kills wrapper and grandchild processes',
    processes,
    (list) => !list.some(({ pid }) => killedPids.includes(pid)),
  );
  await eventually(
    'Lean restarts cleanly after held-job cancellation with live goals',
    async () => ({
      s: await session(),
      st: await state(),
      ready: (await menu())['project-build'],
    }),
    ({ s, st, ready }) =>
      ready && s !== null && s !== sessionBeforeHold && hasGoals(st),
  );
  assert.equal(await error(), '');
  assert.equal(await text(), cacheDirty);

  // 11A. Missing toolchain while Lean is running preserves the live InfoView when consent is declined.
  const cachePinPath = join(cacheProject, 'lean-toolchain');
  const sessionBeforeLiveMissing = await session();
  await writeFile(cachePinPath, `${missing}\n`);
  try {
    await dispatch('project-build');
    await waitDialog('install-consent');
    await click('#install-consent button[value=cancel]');
    await waitClosed('install-consent');
    await waitMenu('project-build');
    assert.equal(await session(), sessionBeforeLiveMissing);
    assert.equal(hasGoals(await state()), true);
  } finally {
    await writeFile(cachePinPath, `${installed}\n`);
  }

  // 11B. Missing-toolchain installation consent inside a Lake command when Lean is stopped: decline then approve.
  await js(
    'void window.ironLeanTest.openProject(arguments[0]);',
    missingPinProject,
  );
  await waitDialog('unsaved');
  await click('#unsaved button[value=discard]');
  await eventually(
    'MissingPinBuild opens',
    activePath,
    (p) => p === missingPinProject,
  );
  const lakeBeforeMissing = (await lakeLog()).length;
  await dispatch('project-build');
  await waitDialog('trust-dialog');
  await click('#trust-project');
  await waitDialog('install-consent');
  await click('#install-consent button[value=cancel]');
  await waitClosed('install-consent');
  await waitMenu('project-build');
  assert.equal((await lakeLog()).slice(lakeBeforeMissing), '');

  const allowInstall = join(sandbox, 'allow-test-install');
  await writeFile(allowInstall, '');
  try {
    await dispatch('project-build');
    await waitDialog('install-consent');
    await click('#install-consent button[value=install]');
    await eventually(
      'Approved installation completes and builds MissingPinBuild',
      async () => ({
        built: await exists(join(missingPinProject, '.lake/build')),
        ready: (await menu())['project-build'],
      }),
      ({ built, ready }) => ready && built,
    );
  } finally {
    await rm(allowInstall, { force: true });
  }

  // 12A. Post-trust pendingAcquireSetup on a downloaded cache-enabled repository:
  // Clean grants trust while preserving pendingAcquireSetup, cancelling setup keeps it pending with drafts,
  // retrying Start Lean completes setup and clears pendingAcquireSetup.
  const cloneUrl = pathToFileURL(join(sources, 'CloneCacheRepo')).href;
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
    n.value = 'ClonedCache'; n.dispatchEvent(new Event('input'));`,
    cloneUrl,
  );
  await click('#download-lean-project button[value=download]');
  const clonedTarget = join(downloadParent, 'ClonedCache');
  await eventually(
    'Downloaded cache repo opens in Explorer',
    activePath,
    (p) => p === clonedTarget,
  );
  assert.equal(await cacheLog(clonedTarget), '');
  assert.equal(await clickFile('Proof.lean'), true);
  await waitDialog('trust-dialog');
  await click('#defer-trust');
  await waitClosed('trust-dialog');
  assert.equal(await cacheLog(clonedTarget), '');

  // Grant trust via Clean Project… (Not Now): trust becomes granted, pendingAcquireSetup stays pending.
  await dispatch('project-clean');
  await waitDialog('lake-confirm');
  await click('#lake-confirm button[value=confirm]');
  await waitDialog('trust-dialog');
  await click('#trust-project');
  await eventually(
    'ClonedCache post-clean prompt appears',
    () =>
      js(
        'return document.querySelector("#lake-confirm").open && document.querySelector("#lake-confirm-message").textContent;',
      ),
    (msg) => typeof msg === 'string' && /cleaned successfully/i.test(msg),
  );
  await click('#lake-confirm button[value=cancel]');
  await waitClosed('lake-confirm');
  await waitMenu('lean-start');
  assert.equal(await cacheLog(clonedTarget), '');
  assert.equal(await session(), null);

  // Cancel post-trust setup via hold-lake: pendingAcquireSetup, draft, and stopped Lean are preserved.
  const clonedDraft = `${source}\n-- cloned draft\n`;
  await js(
    'window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(2, 14);',
    clonedDraft,
  );
  await writeFile(holdLake, '');
  try {
    await dispatch('lean-start');
    await waitDialog('lake-job-progress');
    await click('#cancel-lake-job');
    await waitClosed('lake-job-progress');
  } finally {
    await rm(holdLake, { force: true });
  }
  await waitMenu('lean-start');
  assert.equal(await session(), null);
  assert.equal(await text(), clonedDraft);
  assert.equal(await cacheLog(clonedTarget), '');

  // Retry Start Lean: runs pendingAcquireSetup once, fetches cache, starts Lean with live goals.
  await dispatch('lean-start');
  await eventually(
    'Retrying Start Lean fetches cache and starts Lean with live goals',
    async () => ({
      log: await cacheLog(clonedTarget),
      st: await state(),
      ready: (await menu())['lean-restart'],
    }),
    ({ log, st, ready }) => ready && log.trim() === 'get' && hasGoals(st),
  );
  assert.equal(await text(), clonedDraft);
  // Subsequent restart must NOT re-run post-trust setup.
  const sessionAfterClone = await session();
  await dispatch('lean-restart');
  await eventually(
    'Restart Lean does not re-run pendingAcquireSetup',
    session,
    (s) => s !== null && s !== sessionAfterClone,
  );
  await waitMenu('file-download-lean-project');
  assert.equal((await cacheLog(clonedTarget)).trim(), 'get');

  // 12B. Downloaded cache-enabled repository declaring a missing toolchain:
  // trusting exposes InfoView Install Toolchain… card (no auto-opening #install-consent),
  // declining preserves pendingAcquireSetup, approving installs + runs setup + starts Lean.
  const cloneMissingUrl = pathToFileURL(
    join(sources, 'CloneMissingCacheRepo'),
  ).href;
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
    n.value = 'ClonedMissingCache'; n.dispatchEvent(new Event('input'));`,
    cloneMissingUrl,
  );
  await click('#download-lean-project button[value=download]');
  await waitDialog('unsaved');
  await click('#unsaved button[value=discard]');
  const clonedMissingTarget = join(downloadParent, 'ClonedMissingCache');
  await eventually(
    'Downloaded missing-pin cache repo opens in Explorer',
    activePath,
    (p) => p === clonedMissingTarget,
  );
  assert.equal(await clickFile('Proof.lean'), true);
  await waitDialog('trust-dialog');
  await js('window.ironLeanTest.position(2, 14);');
  await click('#trust-project');
  await eventually(
    'Trusting missing-pin downloaded repo exposes InfoView Install Toolchain card without auto-opening install-consent',
    () =>
      js(`return {
        consent: document.querySelector('#install-consent').open,
        card: document.querySelector('#lean-context').textContent,
        status: document.querySelector('#status').textContent,
      };`),
    ({ consent, card, status }) =>
      !consent &&
      card.includes('Install Toolchain…') &&
      status.includes(missingClone),
  );
  assert.equal(await cacheLog(clonedMissingTarget), '');

  // Decline install from InfoView card -> pendingAcquireSetup remains pending.
  await click('#lean-context button');
  await waitDialog('install-consent');
  await click('#install-consent button[value=cancel]');
  await waitClosed('install-consent');
  await waitMenu('lean-start');
  assert.equal(await cacheLog(clonedMissingTarget), '');

  // Approve install from InfoView card -> installs, runs setup (cache get), and starts Lean.
  await writeFile(allowInstall, '');
  try {
    await click('#lean-context button');
    await waitDialog('install-consent');
    await click('#install-consent button[value=install]');
    await eventually(
      'Approved post-trust install runs cache setup and starts Lean with live goals',
      async () => ({
        log: await cacheLog(clonedMissingTarget),
        st: await state(),
        ready: (await menu())['file-new-lean-project'],
      }),
      ({ log, st, ready }) => ready && log.trim() === 'get' && hasGoals(st),
    );
  } finally {
    await rm(allowInstall, { force: true });
  }

  // 13. Post-trust pendingAcquireSetup on a newly created Mathlib starter.
  const mockMathlib = join(sandbox, 'mock-mathlib-update');
  await writeFile(mockMathlib, '');
  try {
    await js(
      'window.ironLeanTest.newProjectParent = arguments[0];',
      creationParent,
    );
    await dispatch('file-new-lean-project');
    await waitDialog('new-lean-project');
    await eventually(
      'Lists installed Lean version for Mathlib starter',
      () =>
        js(
          'return Array.from(document.querySelector("#new-project-version").options, o => o.value);',
        ),
      (opts) => opts.includes(installed),
    );
    await js(
      `document.querySelector('#new-project-name').value = 'FreshMath';
      const t = document.querySelector('#new-project-template');
      t.value = 'mathlib'; t.dispatchEvent(new Event('change'));
      document.querySelector('#new-project-version').value = arguments[0];`,
      installed,
    );
    await click('#new-lean-project button[value=create]');
    const freshMath = join(creationParent, 'FreshMath');
    await eventually(
      'Created Mathlib starter opens',
      activePath,
      (p) => p === freshMath,
    );
    await assert.rejects(readFile(join(sandbox, 'created-mathlib.log')), {
      code: 'ENOENT',
    });
    assert.equal(await clickFile('FreshMath/Basic.lean'), true);
    await waitDialog('trust-dialog');
    await click('#trust-project');
    await eventually(
      'Trusting created Mathlib starter runs update (--keep-toolchain, NO_CACHE=1) -> cache -> cache get -> build',
      () => readFile(join(sandbox, 'created-mathlib.log'), 'utf8'),
      (log) =>
        log.includes('--keep-toolchain update|NO_CACHE=1') &&
        log.includes('--keep-toolchain exe cache|') &&
        log.includes('--keep-toolchain exe cache get|') &&
        log.includes('--keep-toolchain build|'),
    );
    await waitMenu('project-build');
  } finally {
    await rm(mockMathlib, { force: true });
  }

  console.log(
    'Project build, clean, Mathlib cache scopes, post-trust setup, and cancellation passed.',
  );
}
