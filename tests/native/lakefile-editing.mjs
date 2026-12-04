import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const lakefile = 'lakefile.toml';
const valid = `# Lakefile syntax colors
name = "LakefileEditing"
precompileModules = false
buildType = "release"

[leanOptions]
maxHeartbeats = 0

[[lean_lib]]
name = "Proof"
`;
const invalid = `${valid.replace('"release"', '"fast"')}srcdir = "src"\n`;

export async function verifyLakefileEditing({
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
}) {
  const root = join(sandbox, 'Lakefile Editing');
  await mkdir(root);
  await Promise.all([
    copyFile(join(project, 'lean-toolchain'), join(root, 'lean-toolchain')),
    writeFile(join(root, lakefile), valid),
    writeFile(join(root, 'Proof.lean'), source),
    writeFile(join(root, 'z-notes.md'), 'fast\n'),
  ]);
  const status = () =>
    js('return document.querySelector("#status").textContent;');
  const click = (selector) =>
    js('document.querySelector(arguments[0]).click();', selector);
  const open = (id) =>
    js('return document.getElementById(arguments[0]).open;', id);
  const show = (id) => eventually(`Opens ${id}`, () => open(id), Boolean);
  const current = () => js('return window.ironLeanTest.tab()?.relative;');
  const replace = (text) =>
    js('window.ironLeanTest.replace(arguments[0]);', text);
  const rows = () =>
    js(
      `return Array.from(document.querySelectorAll('#problem-rows .problem-row'), row => row.textContent);`,
    );
  const issues = () =>
    eventually(
      'Shows the current schema error and warning',
      rows,
      (items) =>
        items.length === 2 &&
        items.some((row) => /Error.*lakefile\.toml:4:.*buildType/.test(row)) &&
        items.some((row) => /Warning.*lakefile\.toml:11:.*srcdir/.test(row)),
    );
  const commandLog = () =>
    readFile(join(elanHome, 'commands'), 'utf8').catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return '';
    });
  async function select(file) {
    assert.equal(await clickFile(file), true);
    await eventually(`Selects ${file}`, current, (path) => path === file);
  }
  async function readyMenu(id) {
    await eventually(`Enables ${id}`, menu, (items) => items[id]);
  }
  async function colors(selector, dark) {
    await eventually(
      'Renders TOML string, comment, boolean and integer colors',
      () =>
        js(
          `window.ironLeanTest.renderEditor();
       const spans = Array.from(document.querySelectorAll(arguments[0] + ' .view-lines span')).filter(node => !node.children.length);
       return ['"LakefileEditing"', '# Lakefile syntax colors', 'false', '0'].map(text => {
         const span = spans.find(node => node.textContent.replaceAll(String.fromCharCode(160), ' ').trim() === text);
         return span && getComputedStyle(span).color;
       });`,
          selector,
        ),
      (values) =>
        values.every(Boolean) &&
        values[0] === (dark ? 'rgb(206, 145, 120)' : 'rgb(163, 21, 21)') &&
        new Set(values).size === 4,
    );
  }
  async function suggest(text, line, column, label, accepted) {
    await js(
      `window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(arguments[1], arguments[2]); void window.ironLeanTest.editorAction('editor.action.triggerSuggest');`,
      text,
      line,
      column,
    );
    await eventually(
      `Monaco suggests ${label}`,
      () =>
        js(
          'return document.querySelector(".suggest-widget.visible")?.textContent ?? "";',
        ),
      (value) => value.includes(label),
    );
    if (accepted) {
      await js(
        'window.ironLeanTest.editorCommand("acceptSelectedSuggestion");',
      );
      await eventually(
        `Accepting ${label} replaces the entire intended range`,
        () => js('return window.ironLeanTest.text();'),
        (result) => result === accepted,
      );
    } else await js('window.ironLeanTest.editorCommand("hideSuggestWidget");');
  }

  const beforeTrust = await commandLog();
  await js(
    'window.ironLeanTest.documentTraffic = []; void window.ironLeanTest.openProject(arguments[0]);',
    root,
  );
  await eventually('Opens the Lakefile fixture', status, (text) =>
    text.startsWith('Project opened'),
  );
  await select(lakefile);
  assert.equal(
    await js('return window.ironLeanTest.leanEditorOptions().language;'),
    'toml',
  );
  assert.equal(await status(), 'Editing Lakefile');
  assert.equal(await open('trust-dialog'), false);
  const beforeLean = await menu();
  for (const command of [
    'lean-start',
    'project-fetch-file-cache',
    'project-fetch-open-file-caches',
    'project-fetch-all-open-file-caches',
  ]) {
    assert.equal(beforeLean[command], false, command);
  }
  for (const dark of [true, false]) {
    await js('void window.ironLeanTest.appearance(arguments[0]);', dark);
    await colors('#editor', dark);
  }
  await suggest('name = "App"\n[[]]', 2, 3, '[[lean_lib]]');
  await suggest(
    'name = "App"\n[[lean_l]]',
    2,
    9,
    '[[lean_lib]]',
    'name = "App"\n[[lean_lib]]',
  );
  await suggest(
    'name = "App"\n[ lean_l]',
    2,
    9,
    '[[lean_lib]]',
    'name = "App"\n[[lean_lib]]',
  );
  await suggest(
    'name = "App"\n["lean_l"]',
    2,
    9,
    '[[lean_lib]]',
    'name = "App"\n[[lean_lib]]',
  );
  await suggest('name = "App"\n[[require]]\nname = "dep"\n', 4, 1, 'git');
  await suggest('name = "App"\nbackend = ""', 2, 12, 'llvm');
  await suggest(
    'name = "App"\nbackend = "lvx"',
    2,
    13,
    'llvm',
    'name = "App"\nbackend = "llvm"',
  );
  await js(
    `window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(4, 4); void window.ironLeanTest.editorAction('editor.action.showHover');`,
    valid,
  );
  await eventually(
    'Monaco renders the official schema hover',
    () =>
      js(
        `return Array.from(document.querySelectorAll('.monaco-hover'), node => node.textContent).join(' ');`,
      ),
    (text) =>
      text.includes('The mode in which the modules should be built.') &&
      text.includes('release'),
  );
  await js('window.ironLeanTest.editorAction("editor.action.hideHover");');

  await replace(invalid);
  await dispatch('view-problems');
  await issues();
  await click('#problem-rows .problem-row:first-of-type');
  assert.deepEqual(await js('return window.ironLeanTest.cursor();'), {
    lineNumber: 4,
    column: 19,
  });
  // Huge integers must produce a ranged diagnostic in WKWebView JavaScriptCore without throwing.
  await replace(
    `name = "App"\n[leanOptions]\nlimit = ${'9'.repeat(500_000)}\nnext = -1\n`,
  );
  await eventually(
    'Diagnoses a 500,000-digit integer in WKWebView and validates the following key',
    rows,
    (items) =>
      items.length === 2 &&
      items.some((row) => /Error.*lakefile\.toml:3:.*4,096/.test(row)) &&
      items.some((row) => /Error.*lakefile\.toml:4:.*at least 0/.test(row)),
  );
  await replace(invalid);
  await issues();
  assert.equal(
    await js(
      `const row = document.querySelector('#problem-rows .problem-row');
    window.ironLeanTest.replace(arguments[0]); window.ironLeanTest.position(1, 1); row.click();
    return window.ironLeanTest.cursor().lineNumber;`,
      valid,
    ),
    1,
    'A row cannot navigate during the validation debounce',
  );
  await eventually(
    'Removes old schema diagnostics',
    rows,
    (items) => !items.length,
  );

  await click('#explorer-actions-button');
  await show('explorer-actions');
  assert.deepEqual(
    await js(`return ['move', 'trash', 'mark'].map(kind => {
    const control = document.querySelector('#explorer-actions button[value=' + kind + ']');
    return [control.hidden, control.disabled];
  });`),
    [
      [true, true],
      [true, true],
      [false, false],
    ],
  );
  await click('#explorer-actions button[value=mark]');
  await readyMenu('file-open-project');
  await select('Proof.lean');
  await show('trust-dialog');
  await click('#defer-trust');
  await readyMenu('file-open-project');
  await click('#explorer-actions-button');
  await show('explorer-actions');
  await click('#explorer-actions button[value=compare]');
  await show('file-comparison');
  await colors('#comparison-editor', false);
  assert.deepEqual(
    await js('return window.ironLeanTest.comparisonTomlServices();'),
    { markers: 0, hovers: 0, suggestions: 0 },
  );
  await js('document.querySelector("#file-comparison").close();');
  await readyMenu('file-open-project');
  for (const kind of ['move', 'trash']) {
    const response = await js(
      `const id = window.ironLeanTest.projectId();
      const invoke = window.__TAURI_INTERNALS__.invoke;
      return invoke('read_workspace_file', { id, relative: 'lakefile.toml' }).then(({ revision }) =>
        invoke('change_workspace_file', { id, reservedPaths: [], change: { kind: arguments[0], source: 'lakefile.toml', destination: 'Renamed.lean', expected: revision } }).then(() => null, String));`,
      kind,
    );
    assert.match(response, /other than a project configuration file/);
  }
  assert.equal(await readFile(join(root, lakefile), 'utf8'), valid);
  assert.equal(
    await commandLog(),
    beforeTrust,
    'No Elan commands ran before trust',
  );

  await select(lakefile);
  await replace(invalid);
  await issues();
  await select('Proof.lean');
  await start();
  await js('window.ironLeanTest.position(2, 14);');
  await eventually(
    'Trusted Lean starts with the saved Lakefile',
    state,
    hasGoals,
  );
  await issues();
  await dispatch('lean-stop');
  await eventually(
    'Lean stops independently of Lakefile markers',
    () => js('return window.ironLeanTest.serverSession() ?? null;'),
    (session) => session === null,
  );
  await issues();
  await start();
  await eventually(
    'Lean restarts independently of Lakefile markers',
    state,
    hasGoals,
  );
  await issues();
  const session = await js('return window.ironLeanTest.serverSession();');
  await select(lakefile);
  const saved = `${valid}\n# Preserve exact whitespace  \n# No final newline  `;
  await replace(saved);
  await readyMenu('file-save');
  await dispatch('file-save');
  await eventually(
    'Save writes the Lakefile without normalization',
    () => readFile(join(root, lakefile), 'utf8'),
    (text) => text === saved,
  );
  await eventually(
    'Save refreshes the configuration notice',
    () => js('return document.querySelector("#configuration").textContent;'),
    (text) => text.includes('Project configuration changed (lakefile.toml)'),
  );
  assert.equal(
    await js('return window.ironLeanTest.serverSession();'),
    session,
  );
  const traffic = await js('return window.ironLeanTest.documentTraffic;');
  assert.ok(
    traffic.some(
      ({ method, uri }) =>
        method === 'textDocument/didOpen' && uri.endsWith('/Proof.lean'),
    ),
  );
  assert.ok(traffic.every(({ uri }) => !uri.endsWith(`/${lakefile}`)));

  await replace(invalid);
  await issues();
  await dispatch('file-close-editor');
  await show('unsaved');
  await click('#unsaved button[value=discard]');
  await eventually(
    'Closing the tab removes its Problems',
    async () => [await current(), await rows()],
    ([path, items]) => path !== lakefile && !items.length,
  );
  await readyMenu('file-open-project');

  // Project search replacement: immediate validation on closed admission and marker restoration on rollback.
  const setInput = (selector, value) =>
    js(
      `const field = document.querySelector(arguments[0]);
       field.value = arguments[1];
       field.dispatchEvent(new Event('input', { bubbles: true }));`,
      selector,
      value,
    );
  await dispatch('edit-find-files');
  await eventually(
    'Project search opens for Lakefile replacement',
    () => js('return !document.querySelector("#project-search").hidden;'),
    Boolean,
  );
  await setInput('#project-search-include', lakefile);
  await setInput('#project-search-query', '"release"');
  await eventually(
    'Search finds closed lakefile.toml',
    () =>
      js(
        'return Array.from(document.querySelectorAll("#project-search-results button"), row => row.textContent);',
      ),
    (items) => items.length === 1 && items[0].startsWith(`${lakefile}:4:`),
  );
  await setInput('#project-replacement', '"fast"');
  await click('#project-replace-button');
  await show('workspace-edit-preview');
  await click('#workspace-edit-preview button[value=apply]');
  await readyMenu('file-open-project');
  await dispatch('view-problems');
  await eventually(
    'Closed Lakefile replacement immediately publishes schema Problems',
    rows,
    (items) =>
      items.length === 1 &&
      /Error.*lakefile\.toml:4:.*buildType/.test(items[0]),
  );

  await select(lakefile);
  await dispatch('edit-find-files');
  await setInput('#project-search-include', `${lakefile}, z-notes.md`);
  await setInput('#project-search-query', 'fast');
  await eventually(
    'Search finds open lakefile.toml before closed z-notes.md',
    () =>
      js(
        'return Array.from(document.querySelectorAll("#project-search-results button"), row => row.textContent);',
      ),
    (items) =>
      items.length === 2 &&
      items[0].startsWith(`${lakefile}:4:`) &&
      items[1].startsWith('z-notes.md:1:'),
  );
  await setInput('#project-replacement', 'debug');
  await click('#project-replace-button');
  await show('workspace-edit-preview');
  await js(
    `window.ironLeanTest.lakefileEditedBeforeRollback = false;
     window.ironLeanTest.beforeWorkspaceEdit = (index) => {
       if (index === 1) {
         const edited = window.ironLeanTest.text();
         window.ironLeanTest.lakefileEditedBeforeRollback = edited.includes('buildType = "debug"');
         throw new Error('injected lakefile rollback');
       }
     };`,
  );
  await click('#workspace-edit-preview button[value=apply]');
  await eventually(
    'Rollback reports the later target failure',
    () => js('return document.querySelector("#operation-error").textContent;'),
    (message) => message.includes('injected lakefile rollback'),
  );
  assert.equal(
    await js('return window.ironLeanTest.lakefileEditedBeforeRollback;'),
    true,
    'lakefile.toml was actually edited before target 1 threw and triggered rollback',
  );
  await js('window.ironLeanTest.beforeWorkspaceEdit = undefined;');
  await dispatch('view-problems');
  await eventually(
    'Rollback restores open Lakefile markers in Problems',
    rows,
    (items) =>
      items.length === 1 &&
      /Error.*lakefile\.toml:4:.*buildType/.test(items[0]),
  );
  await select(lakefile);
  assert.match(
    await js('return window.ironLeanTest.text();'),
    /buildType = "fast"/,
  );
  // Pasting a leading U+FEFF into a BOM-free Lakefile and saving twice must not duplicate it.
  await js(
    'window.ironLeanTest.replaceFirst("# Lakefile", "\\ufeff# Lakefile", true);',
  );
  await readyMenu('file-save');
  await dispatch('file-save');
  await eventually(
    'First save of pasted U+FEFF writes one U+FEFF',
    () => readFile(join(root, lakefile), 'utf8'),
    (text) =>
      text.startsWith('\ufeff# Lakefile') && !text.startsWith('\ufeff\ufeff'),
  );
  await js(
    'window.ironLeanTest.replaceFirst("buildType = \\"fast\\"", "buildType = \\"release\\"", true);',
  );
  await readyMenu('file-save');
  await dispatch('file-save');
  await eventually(
    'Second save does not duplicate the pasted U+FEFF',
    () => readFile(join(root, lakefile), 'utf8'),
    (text) =>
      text.startsWith('\ufeff# Lakefile') &&
      text.includes('buildType = "release"') &&
      !text.startsWith('\ufeff\ufeff'),
  );
  await dispatch('file-close-editor');
  await eventually(
    'Closing the clean Lakefile removes its tab',
    current,
    (path) => path !== lakefile,
  );
  await readyMenu('file-open-project');

  // Mixed line endings + UTF-8 BOM: undo back to baseline stays clean and preserves disk bytes;
  // saving changed text preserves BOM; undoing past a save marks dirty.
  const mixedRoot = join(sandbox, 'Mixed Lakefile');
  const mixedRaw =
    '\ufeffname = "Mixed"\r\ndefaultTargets = ["Proof"]\n\n[[lean_lib]]\nname = "Proof"\n';
  await mkdir(mixedRoot);
  await Promise.all([
    copyFile(
      join(project, 'lean-toolchain'),
      join(mixedRoot, 'lean-toolchain'),
    ),
    writeFile(join(mixedRoot, lakefile), mixedRaw),
    writeFile(join(mixedRoot, 'Proof.lean'), source),
  ]);
  await js('void window.ironLeanTest.openProject(arguments[0]);', mixedRoot);
  await eventually('Opens the mixed-EOL BOM Lakefile fixture', status, (text) =>
    text.startsWith('Project opened'),
  );
  await select(lakefile);
  await js('window.ironLeanTest.replaceFirst("Mixed", "Edited", true);');
  await readyMenu('file-save');
  await js('window.ironLeanTest.editorCommand("undo");');
  await eventually(
    'Undoing an edit on a mixed-EOL BOM Lakefile returns to a clean baseline',
    menu,
    (items) => items['file-open-project'] && !items['file-save'],
  );
  await dispatch('file-close-editor');
  await eventually(
    'Closing the undone Lakefile does not prompt for unsaved changes',
    async () => [await current(), await open('unsaved')],
    ([path, unsaved]) => !path && !unsaved,
  );
  assert.equal(await readFile(join(mixedRoot, lakefile), 'utf8'), mixedRaw);
  await readyMenu('file-open-project');
  await select(lakefile);
  await js('window.ironLeanTest.replaceFirst("Mixed", "Saved", true);');
  await readyMenu('file-save');
  await dispatch('file-save');
  await eventually(
    'Saving a changed BOM Lakefile preserves the BOM and clears dirty state',
    async () => [
      await readFile(join(mixedRoot, lakefile), 'utf8'),
      (await menu())['file-save'],
    ],
    ([disk, saveEnabled]) =>
      disk.startsWith('\ufeffname = "Saved"') && !saveEnabled,
  );
  await js('window.ironLeanTest.editorCommand("undo");');
  await eventually(
    'Undoing past a saved baseline marks the Lakefile dirty',
    menu,
    (items) => items['file-save'],
  );
  await replace(invalid);
  await dispatch('view-problems');
  await issues();
  await js(
    'window.ironLeanTest.replace(arguments[0]); void window.ironLeanTest.openProject(arguments[1]);',
    `${invalid}unknown = 0\n`,
    project,
  );
  await show('unsaved');
  await click('#unsaved button[value=discard]');
  await eventually(
    'Project switch clears the old Lakefile Problems',
    async () => [await status(), await rows()],
    ([text, items]) => text.startsWith('Project opened') && !items.length,
  );
  await select(lakefile);
  assert.deepEqual(await rows(), []);
  console.log(
    'Native Lakefile editing passed: offline language support, guarded save, Problems, and Lean session isolation.',
  );
}
