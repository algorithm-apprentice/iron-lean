import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export async function verifyProjectNavigation({
  js,
  dispatch,
  menu,
  eventually,
  project,
  clickFile,
  prefsFile,
  appPid,
}) {
  const visible = (id) =>
    eventually(
      `Shows ${id}`,
      () => js('return document.getElementById(arguments[0]).open;', id),
      Boolean,
    );
  const click = (selector) =>
    js('document.querySelector(arguments[0]).click();', selector);
  const close = (id) =>
    js('document.getElementById(arguments[0]).close();', id);
  const input = (selector, value) =>
    js(
      `const field = document.querySelector(arguments[0]);
    field.value = arguments[1]; field.dispatchEvent(new Event('input'));`,
      selector,
      value,
    );
  const release = () =>
    eventually('Releases the modal scope', menu, (items) => items['go-file']);
  const selected = (path) =>
    eventually(
      `Selects ${path}`,
      () => js('return window.ironLeanTest.tab()?.relative;'),
      (value) => value === path,
    );
  const noTab = (name) =>
    js(
      'return !Array.from(document.querySelectorAll("#tabs button")).some(button => button.getAttribute("aria-label") === "Close " + arguments[0]);',
      name,
    );
  const choices = () =>
    js(
      'return Array.from(document.querySelectorAll("#workbench-picker option"), option => option.textContent);',
    );
  const query = '#workbench-picker input';
  const pick = '#workbench-picker button[value=select]';
  const choose = async (command, text) => {
    if (
      command === 'view-command-palette' &&
      process.argv.includes('--project-navigation-ax')
    ) {
      execFileSync('/usr/bin/swift', [
        fileURLToPath(new URL('./picker.swift', import.meta.url)),
        '--command-palette-menu',
        String(appPid),
      ]);
    } else await dispatch(command);
    await visible('workbench-picker');
    await input(query, text);
    await eventually(
      'The query finds a candidate',
      choices,
      (rows) => rows.length > 0,
    );
  };

  assert.equal((await menu())['go-file'], true);
  assert.equal((await menu())['go-definition'], false);
  await choose('go-file', 'guide.md');
  await js(
    `window.ironLeanTest.beforeFileActivation = () => new Promise(resolve => { window.ironLeanTest.releaseQuickFile = resolve; });`,
  );
  await click(pick);
  await eventually(
    'Quick Open has a held read',
    () => js('return !!window.ironLeanTest.releaseQuickFile;'),
    Boolean,
  );
  await close('workbench-picker');
  await release();
  await js(
    'window.ironLeanTest.beforeFileActivation = undefined; window.ironLeanTest.releaseQuickFile();',
  );
  assert.equal(await noTab('Guide.md'), true);
  await choose('go-file', 'md');
  await js(`window.ironLeanTest.releaseQuickFile = undefined;
    window.ironLeanTest.beforeFileActivation = () => new Promise(resolve => { window.ironLeanTest.releaseQuickFile = resolve; });`);
  await click(pick);
  await eventually(
    'The first highlighted file is reading',
    () => js('return !!window.ironLeanTest.releaseQuickFile;'),
    Boolean,
  );
  await js(`const results = document.querySelector('#workbench-picker-results');
    results.selectedIndex = 1; results.dispatchEvent(new Event('change'));
    window.ironLeanTest.beforeFileActivation = undefined; window.ironLeanTest.releaseQuickFile();`);
  assert.equal(await noTab('Guide.md'), true);
  assert.equal(
    await js('return document.querySelector("#workbench-picker").open;'),
    true,
  );
  await close('workbench-picker');
  await release();
  await choose('go-file', 'guide.md');
  await click(pick);
  await selected('Guide.md');
  await release();

  async function explorer(action, path) {
    if (path) {
      assert.equal(
        await js(
          `const target = Array.from(document.querySelectorAll('#files button[data-file], #files summary[data-folder]'))
        .find(node => (node.dataset.file ?? node.dataset.folder) === arguments[0]);
        target?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); return Boolean(target);`,
          path,
        ),
        true,
      );
    } else await click('#explorer-actions-button');
    await visible('explorer-actions');
    await click(`#explorer-actions button[value=${action}]`);
  }
  async function applyPath(path) {
    await visible('file-operation');
    await input('#file-operation-path', path);
    await click('#file-operation button[value=apply]');
    await release();
  }
  await explorer('createFolder');
  await applyPath('Notes');
  await explorer('createFile', 'Notes');
  await applyPath('Notes/New.md');
  await selected('Notes/New.md');
  await js(
    'window.ironLeanTest.replaceFirst("", "Old draft", true); window.ironLeanTest.editorCommand("undo");',
  );
  await eventually(
    'The old file has empty text and a redo entry',
    () => js('return window.ironLeanTest.text();'),
    (text) => text === '',
  );
  await dispatch('file-close-editor');
  await eventually(
    'The source tab was closed before its move',
    () => noTab('Notes/New.md'),
    Boolean,
  );
  await release();
  await explorer('move', 'Notes/New.md');
  await applyPath('Notes/Archived.md');
  await explorer('createFile', 'Notes');
  await applyPath('Notes/New.md');
  await selected('Notes/New.md');
  await js('window.ironLeanTest.editorCommand("redo");');
  assert.equal(await js('return window.ironLeanTest.text();'), '');
  await js('window.ironLeanTest.replace("# New draft\\n");');
  await explorer('move', 'Notes/New.md');
  await visible('unsaved');
  await close('unsaved');
  await release();
  assert.equal(await readFile(join(project, 'Notes/New.md'), 'utf8'), '');
  await explorer('move', 'Notes/New.md');
  await visible('unsaved');
  await click('#unsaved button[value=save]');
  await applyPath('Notes/Moved.md');
  await selected('Notes/Moved.md');
  assert.equal(
    await readFile(join(project, 'Notes/Moved.md'), 'utf8'),
    '# New draft\n',
  );
  await assert.rejects(readFile(join(project, 'Notes/New.md')), {
    code: 'ENOENT',
  });

  await explorer('mark', 'Notes/Moved.md');
  await release();
  await js('window.ironLeanTest.replace("# An unsaved difference\\n");');
  await explorer('compare', 'SearchNotes.md');
  await visible('file-comparison');
  const comparison = () => js('return window.ironLeanTest.comparison();');
  const diff = await eventually(
    'Diff highlights changes in two immutable snapshots',
    comparison,
    ({ left, right, changed }) =>
      left === '# An unsaved difference\n' &&
      right === '# Needle notes\n' &&
      changed === 1,
  );
  assert.equal(diff.editable, false);
  assert.equal(await noTab('SearchNotes.md'), true);
  await close('file-comparison');
  await release();
  assert.equal((await comparison()).scratch, 0);
  await js('window.ironLeanTest.replace("# Another snapshot\\n");');
  await explorer('compare', 'SearchNotes.md');
  await eventually(
    'A new diff shows only its own snapshots',
    comparison,
    ({ left, scratch, changed }) =>
      left === '# Another snapshot\n' && scratch === 2 && changed === 1,
  );
  await close('file-comparison');
  await release();
  assert.equal((await comparison()).scratch, 0);

  await js(
    `window.ironLeanTest.beforeFileActivation = () => new Promise(resolve => { window.ironLeanTest.releaseExplorer = resolve; });`,
  );
  assert.equal(await clickFile('Stale.lean'), true);
  await eventually(
    'An ordinary Explorer read is held',
    () => js('return !!window.ironLeanTest.releaseExplorer;'),
    Boolean,
  );
  await explorer('move', 'Stale.lean');
  await applyPath('Notes/Fresh.lean');
  await js(
    'window.ironLeanTest.beforeFileActivation = undefined; window.ironLeanTest.releaseExplorer();',
  );
  assert.ok(await noTab('Stale.lean'));
  if (process.argv.includes('--explorer-trash')) {
    await explorer('trash', 'Notes/Fresh.lean');
    await visible('file-operation');
    await click('#file-operation button[value=apply]');
    await release();
    await assert.rejects(readFile(join(project, 'Notes/Fresh.lean')), {
      code: 'ENOENT',
    });
    const trash = process.env.IRON_LEAN_E2E_TRASH_ROOT;
    const moved = (await readdir(trash)).find(
      (name) => name.startsWith('Fresh') && name.endsWith('.lean'),
    );
    assert.ok(moved, 'macOS Trash contains the confirmed file');
    assert.equal(
      await readFile(join(trash, moved), 'utf8'),
      'def movedFile := 1\n',
    );
  }

  await dispatch('edit-find-files');
  await eventually(
    'Project search opens',
    () => js('return !document.querySelector("#project-search").hidden;'),
    Boolean,
  );
  await input('#project-search-include', '**/*.lean, SearchNotes.md');
  await input('#project-search-query', 'Needle');
  const hits = () =>
    js(
      'return Array.from(document.querySelectorAll("#project-search-results button"), row => row.textContent);',
    );
  await eventually(
    'Search locates Lean and unopened Markdown with exact columns',
    hits,
    (rows) =>
      rows.length === 2 &&
      rows[0].startsWith('Proof.lean:1:7') &&
      rows[1].startsWith('SearchNotes.md:1:3'),
  );
  await input('#project-replacement', '$1\\name');
  const review = async () => {
    await eventually(
      'Replacement review is available',
      () =>
        js(
          'return !document.querySelector("#project-replace-button").disabled;',
        ),
      Boolean,
    );
    await click('#project-replace-button');
    await visible('workspace-edit-preview');
  };
  const apply = () => click('#workspace-edit-preview button[value=apply]');
  const error = () =>
    js('return document.querySelector("#operation-error").textContent;');
  await review();
  assert.match(
    await js(
      'return document.querySelector("#workspace-edit-files").textContent;',
    ),
    /SearchNotes.md \(1\)/,
  );
  await close('workspace-edit-preview');
  await release();
  assert.ok(await noTab('SearchNotes.md'));
  await review();
  await writeFile(
    join(project, 'SearchNotes.md'),
    '# Needle notes changed on disk\n',
  );
  await apply();
  await eventually(
    'An externally changed target refuses the whole edit',
    error,
    (message) => message.includes('SearchNotes.md') && /disk/.test(message),
  );
  assert.ok(await noTab('SearchNotes.md'));
  assert.equal(await clickFile('Proof.lean'), true);
  await selected('Proof.lean');
  const buffer = () => js('return window.ironLeanTest.text();');
  const unchanged = await buffer();
  await js(
    `window.ironLeanTest.replaceFirst('example', '-- draft line\\nexample', true);`,
  );
  const draft = await buffer();
  await input('#project-search-query', 'Needle');
  await review();
  await js(
    `window.ironLeanTest.beforeWorkspaceEdit = index => { if (index === 1) throw Error('later edit failure'); };`,
  );
  await apply();
  await eventually(
    'A later edit failure rolls back the transaction',
    error,
    (message) => message.includes('later edit failure'),
  );
  assert.ok(await noTab('SearchNotes.md'));
  assert.equal(await buffer(), draft);
  await js('window.ironLeanTest.editorCommand("undo");');
  await eventually(
    'The previous edit remains the next undo after rollback',
    buffer,
    (text) => text === unchanged,
  );
  await js('window.ironLeanTest.editorCommand("redo");');
  await eventually(
    'The previous edit can still redo',
    buffer,
    (text) => text === draft,
  );
  await js('window.ironLeanTest.beforeWorkspaceEdit = undefined;');
  await input('#project-search-query', 'Needle');
  await review();
  await apply();
  await release();
  assert.equal(await clickFile('SearchNotes.md'), true);
  await selected('SearchNotes.md');
  assert.equal(
    await js('return window.ironLeanTest.text();'),
    '# $1\\name notes changed on disk\n',
  );
  assert.equal(
    await readFile(join(project, 'SearchNotes.md'), 'utf8'),
    '# Needle notes changed on disk\n',
  );
  await js('window.ironLeanTest.editorCommand("undo");');
  await eventually(
    'Undo restores the Markdown buffer',
    () => js('return window.ironLeanTest.text();'),
    (text) => text.includes('Needle'),
  );
  await js('window.ironLeanTest.editorCommand("redo");');
  await eventually(
    'Redo restores the literal replacement',
    () => js('return window.ironLeanTest.text();'),
    (text) => text.includes('$1\\name'),
  );

  await choose('view-command-palette', 'go-definition');
  assert.match((await choices())[0], /Unavailable/);
  await input(query, 'app-settings');
  await eventually(
    'Settings is actionable from its own palette transition',
    choices,
    (rows) =>
      rows[0]?.includes('Settings…') && !rows[0].includes('Unavailable'),
  );
  await click(pick);
  await visible('unicode-settings');
  await click('#show-shortcuts');
  const record = async (id, length) => {
    await js(
      `const command = document.querySelector('#shortcut-command');
      command.value = arguments[0]; command.dispatchEvent(new Event('change'));
      document.querySelector('#shortcut-length').value = arguments[1];`,
      id,
      String(length),
    );
    await click('#record-shortcut');
  };
  const key = (key, code, flags = {}) =>
    js(
      `return document.activeElement.dispatchEvent(new KeyboardEvent('keydown',
    { key: arguments[0], code: arguments[1], bubbles: true, cancelable: true, ...arguments[2] }));`,
      key,
      code,
      flags,
    );
  await record('go-file', 1);
  await key('l', 'KeyL', { metaKey: true, shiftKey: true });
  assert.equal(
    await js('return document.querySelector("#shortcut-keys").value;'),
    'Shift+Cmd+L',
  );
  await record('edit-find-files', 2);
  await key('k', 'KeyK', { metaKey: true });
  await key('f', 'KeyF');
  for (const compositionKey of ['Dead', 'Process']) {
    await record('view-problems', 1);
    assert.equal(
      await key(compositionKey, 'KeyE', { altKey: true, isComposing: false }),
      true,
    );
    assert.equal(
      await js('return document.querySelector("#shortcut-keys").value;'),
      '',
    );
  }
  await record('view-problems', 1);
  await key('e', 'KeyE', { altKey: true });
  await click('#unicode-settings button[value=apply]');
  await release();
  const saved = await readFile(prefsFile, 'utf8');
  assert.deepEqual(JSON.parse(saved).shortcuts, {
    'go-file': ['Shift+Cmd+L'],
    'edit-find-files': ['Cmd+K', 'F'],
    'view-problems': ['Alt+E'],
  });
  await js('window.ironLeanTest.focusEditor();');
  await key('l', 'KeyL', { metaKey: true, shiftKey: true });
  await visible('workbench-picker');
  assert.equal(
    await js(
      'return document.querySelector("#workbench-picker-title").textContent;',
    ),
    'Go to File',
  );
  await close('workbench-picker');
  await release();
  await click('#close-project-search');
  await js('window.ironLeanTest.focusEditor();');
  for (const mismatch of ['§', 'Dead', 'Process']) {
    await key('k', 'KeyK', { metaKey: true });
    assert.equal(
      await key(mismatch, mismatch === '§' ? 'IntlBackslash' : 'KeyE', {
        altKey: mismatch !== '§',
        isComposing: false,
      }),
      true,
    );
    assert.equal(
      await js('return document.querySelector("#pending-shortcut").hidden;'),
      true,
    );
    await key('f', 'KeyF');
    assert.equal(
      await js(
        'return document.querySelector("#project-search").hidden && document.querySelector("#lean-problems").hidden;',
      ),
      true,
    );
  }
  await key('k', 'KeyK', { metaKey: true });
  assert.match(
    await js('return document.querySelector("#pending-shortcut").textContent;'),
    /Cmd\+K/,
  );
  await key('f', 'KeyF');
  await eventually(
    'The saved chord routes to Find in Files',
    () => js('return !document.querySelector("#project-search").hidden;'),
    Boolean,
  );
  await dispatch('app-settings');
  await visible('unicode-settings');
  await click('#show-shortcuts');
  await record('go-file', 1);
  await key('j', 'KeyJ', { metaKey: true, shiftKey: true });
  await js(
    'window.ironLeanTest.beforePreferencesWrite = () => { throw Error("fixture write failure"); };',
  );
  await click('#unicode-settings button[value=apply]');
  await eventually(
    'Settings keeps the failed draft editable',
    () =>
      js(
        'return document.querySelector("#unicode-settings-error").textContent;',
      ),
    (text) => text.includes('fixture write failure'),
  );
  await close('unicode-settings');
  await release();
  assert.equal(await readFile(prefsFile, 'utf8'), saved);
  await js('window.ironLeanTest.focusEditor();');
  await key('j', 'KeyJ', { metaKey: true, shiftKey: true });
  assert.equal(
    await js('return document.querySelector("#workbench-picker").open;'),
    false,
  );
  await key('l', 'KeyL', { metaKey: true, shiftKey: true });
  await visible('workbench-picker');
  await close('workbench-picker');
  console.log(
    'Quick Open, Explorer moves and diff, atomic search replacement, and command shortcuts passed.',
  );
}
