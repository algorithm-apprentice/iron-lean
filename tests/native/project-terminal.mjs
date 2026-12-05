import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  copyFile,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const terminalCommand = 'view-project-terminal';
const closeCommand = 'close-project-terminal';

export async function createTerminalFixture(
  project,
  sandbox,
  elanHome,
  sysroot,
) {
  const root = join(sandbox, 'Terminal workspace é');
  const replaced = join(sandbox, 'Replaced Terminal Root');
  const shellHome = join(sandbox, 'zsh');
  await Promise.all([
    mkdir(root),
    mkdir(join(root, 'relbin'), { recursive: true }),
    mkdir(replaced),
    mkdir(shellHome),
  ]);
  await Promise.all([
    ...['lean-toolchain', 'lakefile.toml', 'Proof.lean'].map((name) =>
      copyFile(join(project, name), join(root, name)),
    ),
    ...['lean-toolchain', 'lakefile.toml', 'Proof.lean'].map((name) =>
      copyFile(join(project, name), join(replaced, name)),
    ),
    writeFile(
      join(shellHome, '.zprofile'),
      'export IRON_LEAN_LOGIN_PROFILE=1\n',
    ),
    writeFile(
      join(shellHome, '.zshrc'),
      "PROMPT='iron-lean%% '\nunset HISTFILE\n",
    ),
    writeFile(
      join(elanHome, 'bin/lake'),
      `#!/bin/sh\nexec '${sysroot.replaceAll("'", "'\"'\"'")}/bin/lake' "$@"\n`,
      { mode: 0o700 },
    ),
    writeFile(join(sandbox, 'Loose.lean'), 'example : True := trivial\n'),
  ]);
  return { root, replaced, shellHome };
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
    return false;
  }
}

export async function verifyProjectTerminal({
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
  fixture,
  app,
  processes,
  physical,
}) {
  assert.equal(
    (await menu())[terminalCommand],
    true,
    'A Lake workspace exposes Project Terminal',
  );
  const { root, replaced } = fixture;
  const click = (selector) =>
    js('document.querySelector(arguments[0]).click();', selector);
  const dialog = (id) =>
    js('return document.getElementById(arguments[0]).open;', id);
  const show = (id) => eventually(`Opens ${id}`, () => dialog(id), Boolean);
  const status = () =>
    js('return document.querySelector("#status").textContent;');
  const opError = () =>
    js('return document.querySelector("#operation-error").textContent;');
  const snapshot = () => js('return window.ironLeanTest.terminalSnapshot();');
  const observation = () =>
    js(
      'return window.__TAURI_INTERNALS__.invoke("test_terminal_observation");',
    );
  const send = (input) =>
    js('window.ironLeanTest.terminalInput(arguments[0]);', input);
  const shellText = (label, regex) =>
    eventually(label, snapshot, (value) => regex.test(value?.text));
  const ready = (id = terminalCommand) =>
    eventually(`Enables ${id}`, menu, (items) => items[id]);
  const native = (name, args = {}) =>
    js(
      `return window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1]).then(value => ({ value }), error => ({ error: String(error) }));`,
      name,
      args,
    );
  const projectId = () => js('return window.ironLeanTest.projectId();');
  const invocation = (id, envPathExtensions = []) => ({
    id,
    size: { cols: 80, rows: 20 },
    envPathExtensions,
    events: '__CHANNEL__:0',
  });
  const absent = (pid) =>
    eventually(`Terminal process ${pid} exits`, () => !isAlive(pid), Boolean);
  const setDraft = (value) =>
    js('window.ironLeanTest.replace(arguments[0]);', value);
  const text = () => js('return window.ironLeanTest.text();');
  const commandLog = () =>
    readFile(join(elanHome, 'commands'), 'utf8').catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return '';
    });
  const begin = async () => {
    await ready();
    await dispatch(terminalCommand);
    return shellText('Interactive login shell is ready', /iron-lean%/);
  };
  const select = async (name) => {
    assert.equal(await clickFile(name), true);
    await eventually(
      `Selects ${name}`,
      () => js('return window.ironLeanTest.tab()?.relative;'),
      (path) => path === name,
    );
  };
  const close = async () => {
    await ready(closeCommand);
    await dispatch(closeCommand);
    await show('lake-confirm');
    await click('#lake-confirm-accept');
    await eventually(
      'Clears the terminal after cleanup',
      snapshot,
      (value) => !value,
    );
  };
  const foreground = async () => {
    await send(
      '/bin/sh -c \'printf "terminal-pid:%s\\n" "$$"; exec /bin/sleep 120\'\r',
    );
    const value = await shellText(
      'Starts a real foreground process',
      /\nterminal-pid:[0-9]+/,
    );
    const pid = Number(
      value.text
        .match(/\nterminal-pid:([0-9]+)/g)
        .at(-1)
        .split(':')[1],
    );
    await eventually(
      'The PTY observes the new foreground',
      observation,
      (sample) => sample?.foreground.includes(pid),
    );
    return pid;
  };
  const confirmSwap = async (path) => {
    await js('void window.ironLeanTest.openProject(arguments[0]);', path);
    await show('unsaved');
    await click('#unsaved button[value=discard]');
    await show('lake-confirm');
  };

  // 1. Pre-trust native refusals across all trust-sensitive commands + pendingAcquireSetup preservation.
  const before = await commandLog();
  await js('void window.ironLeanTest.openProject(arguments[0]);', root);
  await eventually('Admits a fresh Lake workspace', status, (message) =>
    message.startsWith('Project opened'),
  );
  const id = await projectId();
  await js('window.ironLeanTest.pendingAcquireSetup("downloaded");');
  assert.equal(await observation(), null);
  assert.match(
    (await native('start_terminal', invocation(id))).error,
    /trust/i,
  );
  assert.match(
    (await native('preflight_lake_project', { id, envPathExtensions: [] }))
      .error,
    /trust/i,
  );
  assert.match(
    (
      await native('install_toolchain', {
        id,
        expected: 'leanprover/lean4:v4.36.0',
        envPathExtensions: [],
      })
    ).error,
    /trust/i,
  );
  assert.match(
    (
      await native('run_lake_job', {
        id,
        job: 1,
        operation: { kind: 'build' },
        envPathExtensions: [],
        events: '__CHANNEL__:0',
      })
    ).error,
    /trust/i,
  );
  assert.match(
    (
      await native('start_lean', {
        id,
        session: 1,
        options: { serverArgs: [], envPathExtensions: [] },
        events: '__CHANNEL__:0',
      })
    ).error,
    /trust/i,
  );
  assert.equal(await commandLog(), before);

  // 2. Opening Lakefile does not start a shell; repeated deferrals & approval run no Elan/Lake and preserve pendingAcquireSetup.
  await select('lakefile.toml');
  assert.equal(await observation(), null);
  for (let i = 0; i < 2; i++) {
    await ready();
    await dispatch(terminalCommand);
    await show('trust-dialog');
    assert.match(
      await js('return document.querySelector("#trust-project").textContent;'),
      /Open Terminal/,
    );
    await click('#defer-trust');
    await ready();
    assert.equal(await dialog('trust-dialog'), false);
    assert.equal(await observation(), null);
  }
  await dispatch(terminalCommand);
  await show('trust-dialog');
  await click('#trust-project');
  const first = await shellText(
    'Approved login shell runs without starting Lean',
    /iron-lean%/,
  );
  assert.equal(await commandLog(), before);
  assert.equal(
    await js('return window.ironLeanTest.pendingAcquireSetup();'),
    'downloaded',
    'Opening a project terminal preserves pending acquisition setup',
  );
  await js('window.ironLeanTest.pendingAcquireSetup(null);');
  assert.equal(
    await js('return window.ironLeanTest.serverSession() ?? null;'),
    null,
  );
  assert.match(
    (await native('start_terminal', invocation(id))).error,
    /terminal/i,
  );
  assert.match(
    (
      await native('terminal_input', {
        terminal: first.id,
        text: 'x'.repeat(8193),
      })
    ).error,
    /limit/i,
  );
  assert.match(
    (
      await native('terminal_resize', {
        terminal: first.id,
        size: { cols: 501, rows: 20 },
      })
    ).error,
    /size/i,
  );

  // 3. Login profile, Unicode/ANSI, real `lake --version`, hide/show, Modern themes, compact 840x600 geometry, kernel resize, Ctrl-C.
  await send(
    'printf "login:%s\\n" "$IRON_LEAN_LOGIN_PROFILE"; printf "native-cwd:%s\\n" "$PWD"; printf "\\033[31mterminal-unicode:あ\\033[0m\\n"; lake --version\r',
  );
  const output = await shellText(
    'The login profile, actual Lake binary, and UTF-8 work inside the PTY',
    /\nlogin:1[\s\S]*\nterminal-unicode:あ[\s\S]*Lake version/,
  );
  assert.ok(
    output.text
      .replaceAll('\n', '')
      .includes(`native-cwd:${await realpath(root)}`),
  );
  await dispatch('view-problems');
  await eventually(
    'Problems hides the terminal surface',
    () => js('return document.querySelector("#terminal-pane").hidden;'),
    Boolean,
  );
  await dispatch(terminalCommand);
  assert.equal(
    (
      await shellText(
        'Revealing Terminal keeps scrollback',
        /\nterminal-unicode:あ/,
      )
    ).id,
    first.id,
  );
  await js('void window.ironLeanTest.resize(840, 600);');
  for (const [dark, background] of [
    [true, '#1f1f1f'],
    [false, '#ffffff'],
  ]) {
    await js('void window.ironLeanTest.appearance(arguments[0]);', dark);
    await eventually(
      'Terminal follows the Modern palette without restarting',
      snapshot,
      (value) =>
        value?.background.toLowerCase() === background && value.id === first.id,
    );
  }
  assert.equal(
    await js(`const editor = document.querySelector('#editor').getBoundingClientRect();
      const pane = document.querySelector('#terminal-pane').getBoundingClientRect();
      const bar = document.querySelector('#status-bar').getBoundingClientRect();
      const closeBtn = document.querySelector('#terminal-close').getBoundingClientRect();
      return editor.height > 150 && pane.height >= 120 && bar.height > 0 && bar.bottom <= innerHeight + 1 && closeBtn.width > 0 && closeBtn.right <= pane.right + 1;`),
    true,
    'Editor, terminal, Close Terminal, and status bar fit within 840x600',
  );
  const size = await eventually(
    'Kernel PTY tracks the new dimensions',
    async () => [await snapshot(), await observation()],
    ([view, kernel]) =>
      view &&
      kernel &&
      view.cols !== first.cols &&
      view.cols === kernel.cols &&
      view.rows === kernel.rows,
  );
  await send('printf "terminal-size:"; stty size\r');
  await shellText(
    'The interactive shell sees the kernel resize',
    new RegExp(`\\nterminal-size:${size[0].rows} ${size[0].cols}`),
  );
  const interrupted = await foreground();
  if (physical) {
    execFileSync('/usr/bin/swift', [
      fileURLToPath(new URL('./ime.swift', import.meta.url)),
      String(app.pid),
      '--control-c',
    ]);
  } else await send('\u0003');
  await absent(interrupted);

  // 4. Lean start/stop coexistence with live terminal.
  await select('Proof.lean');
  await js('window.ironLeanTest.position(2, 14);');
  await start();
  await eventually(
    'The same trusted workspace can also start Lean',
    state,
    hasGoals,
  );
  await dispatch('lean-stop');
  await eventually(
    'Lean stops without closing the shell',
    () => js('return window.ironLeanTest.serverSession() ?? null;'),
    (session) => session === null,
  );
  assert.equal((await snapshot()).id, first.id);

  // 5. Full 64 KiB backpressure, unknown/stale receipts, resize & stop at zero credit.
  await js('window.ironLeanTest.holdTerminalAck(true);');
  let blockedChild;
  try {
    await send('/bin/dd if=/dev/zero bs=65536 count=64\r');
    const full = await eventually(
      'Renderer backpressure spends all output credit',
      observation,
      (value) => value?.credit === 0,
    );
    blockedChild = await eventually(
      'The blocked output process is still alive',
      () =>
        processes().find(
          ({ parent, command }) =>
            parent === full.leader && command.includes('dd if=/dev/zero'),
        )?.pid,
      Boolean,
    );
    assert.ok(full.sequences.length > 0);
    await native('terminal_ack', { terminal: first.id, sequence: 999999999 });
    assert.equal((await observation()).credit, 0);
    await js('void window.ironLeanTest.resize(1100, 720);');
    await eventually(
      'Backpressure does not block PTY resizing',
      observation,
      (value) => value?.credit === 0 && value.cols !== full.cols,
    );
    await close();
    await Promise.all([absent(full.leader), absent(blockedChild)]);
    const next = await begin();
    assert.ok(next.id > first.id);
    const pending = await eventually(
      'The new terminal has its own unacknowledged prompt',
      observation,
      (value) => value?.credit < 65536,
    );
    await native('terminal_ack', {
      terminal: first.id,
      sequence: pending.sequences[0],
    });
    assert.equal((await observation()).credit, pending.credit);
    assert.match(
      (await native('terminal_input', { terminal: first.id, text: 'exit\r' }))
        .error,
      /active/i,
    );
  } finally {
    await js('window.ironLeanTest.holdTerminalAck(false);');
  }

  // 6. HUP-resistant foreground surviving dead leader blocks Close Terminal, replacement, and AppKit Quit.
  const leaderInfo = await eventually(
    'Observes shell leader before survivor check',
    observation,
    (sample) => sample?.leader > 0,
  );
  await send(
    '/bin/sh -c \'trap "" HUP; printf "surviving-fg:%s\\n" "$$"; exec /bin/sleep 120\'\r',
  );
  const survOut = await shellText(
    'Starts HUP-resistant foreground job',
    /\nsurviving-fg:[0-9]+/,
  );
  const survivor = Number(
    survOut.text
      .match(/\nsurviving-fg:([0-9]+)/g)
      .at(-1)
      .split(':')[1],
  );
  await eventually(
    'Observes survivor PID in foreground group',
    observation,
    (sample) => sample?.foreground.includes(survivor),
  );
  try {
    process.kill(leaderInfo.leader, 'SIGKILL');
    await eventually(
      'Leader dies while HUP-resistant foreground survives',
      () => !isAlive(leaderInfo.leader) && isAlive(survivor),
      Boolean,
    );
    await ready(closeCommand);
    await dispatch(closeCommand);
    await show('lake-confirm');
    await click('#lake-confirm-accept');
    await eventually(
      'Unconfirmed cleanup fails Close Terminal and keeps slot reserved',
      opError,
      (msg) => /Terminal cleanup could not be confirmed/.test(msg),
    );
    assert.equal((await snapshot()).unconfirmed, true);
    assert.match(
      (await native('start_terminal', invocation(id))).error,
      /terminal/i,
    );

    await js('document.querySelector("#dismiss-operation-error").click();');
    await js('void window.ironLeanTest.openProject(arguments[0]);', project);
    await show('lake-confirm');
    await click('#lake-confirm-accept');
    await eventually(
      'Unconfirmed cleanup blocks workspace replacement',
      opError,
      (msg) => /Terminal cleanup could not be confirmed/.test(msg),
    );
    assert.equal(await projectId(), id);

    await js('document.querySelector("#dismiss-operation-error").click();');
    await dispatch('file-close-window');
    await show('lake-confirm');
    await click('#lake-confirm-accept');
    await eventually(
      'Unconfirmed cleanup blocks Close Window and leaves app running',
      opError,
      (msg) => /Terminal cleanup could not be confirmed/.test(msg),
    );
    assert.equal(app.exitCode, null);

    await js('document.querySelector("#dismiss-operation-error").click();');
    await js('void window.__TAURI_INTERNALS__.invoke("test_appkit_quit");');
    await show('lake-confirm');
    await click('#lake-confirm-accept');
    await eventually(
      'Unconfirmed cleanup blocks AppKit Quit and leaves app running',
      opError,
      (msg) => /Terminal cleanup could not be confirmed/.test(msg),
    );
    assert.equal(app.exitCode, null);
  } finally {
    if (isAlive(survivor)) {
      const cmd = execFileSync(
        '/bin/ps',
        ['-p', String(survivor), '-o', 'command='],
        {
          encoding: 'utf8',
        },
      );
      assert.match(cmd, /sleep 120/);
      process.kill(survivor, 'SIGKILL');
    }
  }
  await eventually(
    'Slot retires once observed foreground exits',
    async () => [await snapshot(), await observation()],
    ([view, nativeState]) => !view?.active && !nativeState,
  );
  await begin();

  // 7. Canceled and committed project replacement with cutover fence.
  const draft = `${source}\n-- Terminal cutover draft\n`;
  await setDraft(draft);
  const retiring = await foreground();
  await confirmSwap(project);
  await click('#lake-confirm-cancel');
  await ready();
  assert.equal(await text(), draft);
  assert.equal(await projectId(), id);
  assert.ok(isAlive(retiring));

  await js(
    'window.ironLeanTest.beforeWorkspaceCommit = () => new Promise(resolve => { window.ironLeanTest.resumeWorkspaceCommit = resolve; });',
  );
  await confirmSwap(project);
  await click('#lake-confirm-accept');
  await eventually(
    'Cutover has finished retirement and holds its native fence',
    () => js('return !!window.ironLeanTest.resumeWorkspaceCommit;'),
    Boolean,
  );
  await absent(retiring);
  assert.match(
    (await native('start_terminal', invocation(id))).error,
    /chang|clos|cutover/i,
  );
  assert.match(
    (
      await native('start_lean', {
        id,
        session: 100,
        options: { serverArgs: [], envPathExtensions: [] },
        events: '__CHANNEL__:0',
      })
    ).error,
    /chang|clos|cutover/i,
  );
  await js(
    'window.ironLeanTest.beforeWorkspaceCommit = undefined; window.ironLeanTest.resumeWorkspaceCommit();',
  );
  await eventually(
    'Commits the new root with no inherited trust or transcript',
    async () => [
      await projectId(),
      await snapshot(),
      await js('return window.ironLeanTest.trustState() ?? null;'),
    ],
    ([current, terminalState, trust]) =>
      current !== id && !terminalState && !trust,
  );
  assert.match(
    (await native('start_terminal', invocation(id))).error,
    /active/i,
  );
  await ready();

  // 8. Switch with NO live terminal + Lean preflight started BEFORE the cutover fence!
  const midId = await projectId();
  await native('grant_workspace_trust', { id: midId });
  await Promise.all([
    writeFile(join(elanHome, 'hold-preflight'), ''),
    writeFile(join(elanHome, 'capture-preflight-result'), ''),
  ]);
  await js(
    `window.ironLeanTest.heldLeanStart = window.__TAURI_INTERNALS__.invoke('start_lean', {
       id: arguments[0], session: 500, options: { serverArgs: [], envPathExtensions: [] }, events: '__CHANNEL__:0'
     }).then(() => 'started', error => String(error));`,
    midId,
  );
  await eventually(
    'In-flight Lean preflight began before the cutover fence',
    () =>
      readFile(join(elanHome, 'preflight-started'), 'utf8').catch(() => null),
    Boolean,
  );
  await js(
    'window.ironLeanTest.beforeWorkspaceCommit = () => new Promise(resolve => { window.ironLeanTest.resumeWorkspaceCommit = resolve; }); void window.ironLeanTest.openProject(arguments[0]);',
    replaced,
  );
  await eventually(
    'No-terminal switch acquires the native cutover fence',
    () => js('return !!window.ironLeanTest.resumeWorkspaceCommit;'),
    Boolean,
  );
  await Promise.all([
    rm(join(elanHome, 'hold-preflight'), { force: true }),
    rm(join(elanHome, 'capture-preflight-result'), { force: true }),
    rm(join(elanHome, 'preflight-started'), { force: true }),
  ]);
  const heldResult = await eventually(
    'In-flight Lean start is refused by the cutover fence at post-preflight check',
    () =>
      js(
        `return window.ironLeanTest.heldLeanStart && Promise.race([window.ironLeanTest.heldLeanStart, Promise.resolve('pending')]);`,
      ),
    (val) => val && val !== 'pending',
  );
  assert.match(heldResult, /chang|clos|cutover/i);
  assert.match(
    (await native('start_terminal', invocation(midId))).error,
    /chang|clos|cutover/i,
  );
  assert.equal(
    processes().some(
      ({ parent, command }) =>
        parent === app.pid && command.includes('lake serve'),
    ),
    false,
    'No lake serve process spawned for the fenced start_lean',
  );
  await js(
    'window.ironLeanTest.beforeWorkspaceCommit = undefined; window.ironLeanTest.resumeWorkspaceCommit();',
  );
  await eventually('Opens the replaceable root fixture', status, (message) =>
    message.startsWith('Project opened'),
  );

  // 9. Omitted relative PATH extensions + on-disk root replacement refusal.
  const absExt = join(sandbox, 'abs-path-ext');
  await mkdir(absExt);
  await dispatch('app-settings');
  await show('unicode-settings');
  await js(
    `document.querySelector('#server-env-path').value = arguments[0];
     document.querySelector('#unicode-settings button[value=apply]').click();`,
    `${absExt}\nrelbin`,
  );
  await eventually(
    'Saves PATH extensions in Settings',
    () => dialog('unicode-settings'),
    (isOpen) => !isOpen,
  );
  await ready();
  await dispatch(terminalCommand);
  await show('trust-dialog');
  await click('#trust-project');
  await shellText('Starts shell with configured PATH extensions', /iron-lean%/);
  await send(
    `case ":$PATH:" in *:"${absExt}":*) printf "path-abs:yes\\n";; *) printf "path-abs:no\\n";; esac; case ":$PATH:" in *relbin*) printf "path-rel:yes\\n";; *) printf "path-rel:no\\n";; esac\r`,
  );
  await shellText(
    'Shell PATH includes absolute extension and omits relative extension',
    /\npath-abs:yes\npath-rel:no/,
  );
  await close();
  await dispatch('app-settings');
  await show('unicode-settings');
  await js(
    `document.querySelector('#server-env-path').value = '';
     document.querySelector('#unicode-settings button[value=apply]').click();`,
  );
  await eventually(
    'Restores empty PATH extensions',
    () => dialog('unicode-settings'),
    (isOpen) => !isOpen,
  );
  const replacedId = await projectId();
  const movedAside = join(sandbox, 'Replaced Terminal Root Moved');
  await rename(replaced, movedAside);
  await mkdir(replaced);
  assert.match(
    (await native('start_terminal', invocation(replacedId, ['relbin']))).error,
    /replaced/i,
    'Replaced root inode cannot admit a terminal',
  );

  // 10. Standalone mode disables menu and hides palette & bottom panel controls.
  await js(
    'void window.ironLeanTest.openLeanFile(arguments[0]);',
    join(sandbox, 'Loose.lean'),
  );
  await show('trust-dialog');
  await click('#defer-trust');
  await eventually(
    'Standalone mode excludes the project terminal',
    menu,
    (items) => items['file-open-project'] && !items[terminalCommand],
  );
  assert.equal(
    await js('return document.querySelector("#terminal-button").hidden;'),
    true,
  );
  await dispatch('view-command-palette');
  await show('workbench-picker');
  await js(`const input = document.querySelector('#workbench-picker input');
    input.value = 'terminal'; input.dispatchEvent(new Event('input', { bubbles: true }));`);
  assert.equal(
    await js(
      'return document.querySelector("#workbench-picker-results").options.length;',
    ),
    0,
    'Command palette hides Project Terminal and Close Terminal outside Lake projects',
  );
  await js('document.querySelector("#workbench-picker").close();');
  await eventually(
    'Closes command palette',
    menu,
    (items) => items['file-open-project'],
  );
  const standaloneId = await projectId();
  assert.match(
    (await native('start_terminal', invocation(standaloneId))).error,
    /trust/i,
  );
  await native('grant_workspace_trust', { id: standaloneId });
  assert.match(
    (await native('start_terminal', invocation(standaloneId))).error,
    /Lake project/i,
  );

  // 11. Fresh project, relative PATH omission inside live shell, natural exit, and AppKit Quit!
  await js('void window.ironLeanTest.openProject(arguments[0]);', project);
  await eventually('Reopens the ordinary Lake workspace', status, (message) =>
    message.startsWith('Project opened'),
  );
  await select('Proof.lean');
  await show('trust-dialog');
  await click('#defer-trust');
  await ready();
  if (physical) {
    await js('window.ironLeanTest.focusEditor();');
    execFileSync('/usr/bin/swift', [
      fileURLToPath(new URL('./ime.swift', import.meta.url)),
      String(app.pid),
      '--project-terminal',
    ]);
  } else await dispatch(terminalCommand);
  await show('trust-dialog');
  await click('#trust-project');
  await shellText(
    'The new project starts a distinct shell only after approval',
    /iron-lean%/,
  );
  if (physical) {
    assert.equal(
      await js(
        'return document.querySelector("#terminal-pane").contains(document.activeElement);',
      ),
      true,
      'Physical Command-Shift-Backtick focuses the terminal',
    );
    execFileSync('/usr/bin/swift', [
      fileURLToPath(new URL('./ime.swift', import.meta.url)),
      String(app.pid),
      '--type-ok',
    ]);
    await shellText('Physical typing reaches the focused shell', /\nphys-ok/);
    await dispatch('view-problems');
    await eventually(
      'Problems hides terminal during physical check',
      () => js('return document.querySelector("#terminal-pane").hidden;'),
      Boolean,
    );
    execFileSync('/usr/bin/swift', [
      fileURLToPath(new URL('./ime.swift', import.meta.url)),
      String(app.pid),
      '--project-terminal',
    ]);
    await shellText(
      'Physical Command-Shift-Backtick returns to the same shell with scrollback',
      /\nphys-ok/,
    );
    assert.equal(
      await js(
        'return document.querySelector("#terminal-pane").contains(document.activeElement);',
      ),
      true,
      'Physical reveal focuses the terminal again',
    );
    await close();
    await eventually(
      'Closing terminal restores editor focus',
      () =>
        js(
          'return document.querySelector("#editor").contains(document.activeElement);',
        ),
      Boolean,
    );
    const beforeType = await text();
    execFileSync('/usr/bin/swift', [
      fileURLToPath(new URL('./ime.swift', import.meta.url)),
      String(app.pid),
      '--type-ok',
    ]);
    await eventually(
      'Editor accepts physical typing after closing the terminal',
      text,
      (value) => value !== beforeType && value.includes('phys-ok'),
    );
    await setDraft(source);
    await begin();
  }
  await send('exit\r');
  await eventually(
    'Normal exit retains a read-only transcript and frees the native slot',
    async () => [await snapshot(), await observation()],
    ([view, nativeState]) => view && !view.active && !nativeState,
  );
  await begin();
  const quitChild = await foreground();
  await setDraft(draft);
  await dispatch('quit-iron-lean');
  await show('unsaved');
  await click('#unsaved button[value=discard]');
  await show('lake-confirm');
  await click('#lake-confirm-cancel');
  await ready();
  assert.equal(await text(), draft);
  assert.ok(isAlive(quitChild));
  await js('void window.__TAURI_INTERNALS__.invoke("test_appkit_quit");');
  await show('unsaved');
  await click('#unsaved button[value=discard]');
  await show('lake-confirm');
  await click('#lake-confirm-cancel');
  await ready();
  assert.equal(await text(), draft);
  assert.ok(isAlive(quitChild));
  await js('void window.__TAURI_INTERNALS__.invoke("test_appkit_quit");');
  await show('unsaved');
  await click('#unsaved button[value=discard]');
  await show('lake-confirm');
  await click('#lake-confirm-accept');
  await absent(quitChild);
  await eventually(
    'AppKit Quit exits after terminal cleanup',
    () => app.exitCode,
    (code) => code === 0,
  );
  console.log(
    'Native project terminal passed: trust, controlling PTY, backpressure, survivor, workspace cutover, and AppKit Quit.',
  );
}
