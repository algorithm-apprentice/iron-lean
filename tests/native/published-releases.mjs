import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const installed = 'leanprover/lean4:v4.36.0';
const published = 'leanprover/lean4:v4.35.0';
const prerelease = 'leanprover/lean4:v4.37.0-rc2';
const olderNightly = 'leanprover/lean4-nightly:nightly-2024-12-31';

export async function verifyPublishedReleases({
  js,
  dispatch,
  menu,
  eventually,
  project,
  elanHome,
  live,
}) {
  const command = 'project-select-toolchain';
  const disk = () => readFile(join(project, 'lean-toolchain'), 'utf8');
  const initialPin = await disk();
  const picker = () =>
    js(`const dialog = document.querySelector('#workbench-picker');
    const browse = dialog.querySelector('#workbench-picker-load-more');
    const list = dialog.querySelector('select');
    return { open: dialog.open, query: dialog.querySelector('input').value,
      browse: Boolean(browse && !browse.hidden), loading: Boolean(browse?.disabled),
      canSet: !dialog.querySelector('button[value=select]').disabled,
      status: dialog.querySelector('#workbench-picker-load-status')?.textContent ?? '',
      choices: Array.from(list.options, option => option.textContent),
      selected: list.selectedOptions[0]?.textContent ?? '' };`);
  const readyMenu = () =>
    eventually(
      'Release selection is available',
      menu,
      (items) => items[command],
    );
  const show = async () => {
    await readyMenu();
    await dispatch(command);
    const opened = await eventually(
      'The version selector shows the local choices',
      picker,
      (state) =>
        state.open &&
        state.choices.some((choice) => choice.includes(installed)),
    );
    assert.equal(
      opened.browse,
      true,
      'Published releases can be requested from the same picker',
    );
    return opened;
  };
  const close = async () => {
    await js('document.querySelector("#workbench-picker").close();');
    await readyMenu();
  };
  const browse = () =>
    js(`const button = document.querySelector('#workbench-picker-load-more');
    button.click(); button.click();`);
  const setVersion = () =>
    js(
      'document.querySelector("#workbench-picker button[value=select]").click();',
    );
  const filter = (query) =>
    js(
      `const input = document.querySelector('#workbench-picker input');
    input.value = arguments[0]; input.dispatchEvent(new Event('input'));`,
      query,
    );
  const waitChoices = (label, matches) =>
    eventually(label, picker, ({ choices }) => matches(choices));

  if (live) {
    await show();
    await browse();
    await eventually(
      'Official catalog loads through the native HTTPS command',
      picker,
      ({ status }) => /releases loaded/i.test(status),
    );
    for (const [needle, family] of [
      ['v4.35.0', 'Stable release'],
      ['prerelease', 'Prerelease'],
      ['nightly', 'Nightly'],
    ]) {
      await filter(needle);
      await waitChoices(
        `The live catalog offers ${family} entries`,
        (choices) => choices.some((choice) => choice.includes(family)),
      );
    }
    await close();
    assert.equal(await disk(), initialPin);
    assert.equal(await js('return window.ironLeanTest.serverSession();'), null);
    console.log(
      'The live official catalog supplies stable, prerelease and nightly choices.',
    );
    return;
  }

  await js(`const test = window.ironLeanTest;
    test.releaseRequests = [];
    test.publishedReleaseRequest = () => {
      const request = {};
      request.promise = new Promise((resolve, reject) => Object.assign(request, { resolve, reject }));
      test.releaseRequests.push(request);
      return request.promise;
    };`);
  const count = () => js('return window.ironLeanTest.releaseRequests.length;');
  const waitRequest = (number) =>
    eventually(
      'The explicit request has started',
      count,
      (value) => value === number,
    );
  const settle = (index, releases) =>
    js(
      `const request = window.ironLeanTest.releaseRequests[arguments[0]];
    if (arguments[1] === null) request.reject(Error('Fixture connection failed'));
    else request.resolve(arguments[1]);
    return request.promise.then(() => null, () => null);`,
      index,
      releases,
    );

  await show();
  await filter('v4.35.0');
  await waitChoices(
    'An exact manual pin cannot select a longer installed prerelease',
    (choices) => choices.length === 1 && choices[0].startsWith('v4.35.0 —'),
  );
  assert.equal(await count(), 0);
  await browse();
  await waitRequest(1);
  await eventually(
    'The request does not disable the local/manual choices',
    picker,
    ({ loading, canSet, choices }) =>
      loading && canSet && choices[0]?.startsWith('v4.35.0 —'),
  );
  await settle(0, null);
  await eventually(
    'A network failure permits retry in the same picker',
    picker,
    ({ open, loading, browse, canSet, status, choices }) =>
      open &&
      browse &&
      !loading &&
      canSet &&
      /still available/.test(status) &&
      choices.length === 1,
  );

  await browse();
  await waitRequest(2);
  await filter('leanprover/lean4:');
  await waitChoices(
    'Installed rows stay usable while the catalog is pending',
    (choices) => choices.length === 2,
  );
  await js(`const results = document.querySelector('#workbench-picker-results');
    results.selectedIndex = 1; results.dispatchEvent(new Event('change'));`);
  const before = await picker();
  assert.match(before.selected, /v4\.36\.0/);
  assert.notEqual(before.selected, before.choices[0]);
  assert.equal(await count(), 2);
  await settle(1, [
    { version: installed, kind: 'stable' },
    { version: published, kind: 'stable' },
    { version: prerelease, kind: 'prerelease' },
    ...Array.from({ length: 205 }, (_, i) => ({
      version: `leanprover/lean4-nightly:nightly-2025-01-01-rev${i + 1}`,
      kind: 'nightly',
    })),
    { version: olderNightly, kind: 'nightly' },
  ]);
  const merged = await eventually(
    'The published catalog merges into the current query',
    picker,
    ({ choices }) =>
      choices.length === 4 &&
      choices.some((choice) => choice.includes(prerelease)),
  );
  assert.equal(merged.query, before.query);
  assert.ok(merged.selected.startsWith(installed));
  assert.match(merged.selected, /Installed.*Stable release/);
  assert.equal(
    merged.choices.filter((choice) => choice.startsWith(installed)).length,
    1,
  );
  await filter('nightly');
  await waitChoices(
    'The picker caps displayed catalog rows',
    (choices) => choices.length === 200,
  );
  await filter('2024-12-31');
  await waitChoices(
    'Filtering reaches records past the display limit',
    (choices) => choices.length === 1 && choices[0].startsWith(olderNightly),
  );
  await filter('prerelease');
  await waitChoices(
    'Search matches the release family',
    (choices) => choices.length === 1 && choices[0].startsWith(prerelease),
  );
  await filter('v4.35.0');
  await waitChoices(
    'A complete published pin suppresses longer installed matches',
    (choices) =>
      choices.length === 1 &&
      choices[0].startsWith(`${published} — Stable release`),
  );
  await setVersion();
  await readyMenu();
  assert.equal(await disk(), `${published}\n`);
  assert.equal(await js('return window.ironLeanTest.serverSession();'), null);
  await assert.rejects(readFile(join(elanHome, 'install-started')), {
    code: 'ENOENT',
  });

  await show();
  await browse();
  await waitRequest(3);
  await filter('v4.36.0');
  await waitChoices(
    'An installed version remains selectable during the request',
    (choices) => choices.length === 1 && choices[0].startsWith(installed),
  );
  await setVersion();
  await readyMenu();
  assert.equal(await disk(), initialPin);
  await show();
  await settle(2, [{ version: 'leanprover/lean4:v4.59.0', kind: 'stable' }]);
  const reopened = await picker();
  assert.equal(reopened.status, '');
  assert.equal(reopened.choices.length, 2);
  assert.equal(reopened.browse, true);

  await browse();
  await waitRequest(4);
  await close();
  const other = join(dirname(project), 'Another Release Project');
  await mkdir(other);
  await writeFile(join(other, 'lean-toolchain'), initialPin);
  await writeFile(join(other, 'lakefile.toml'), 'name = "Another"\n');
  const old = await js('return window.ironLeanTest.projectId();');
  await js('void window.ironLeanTest.openProject(arguments[0]);', other);
  await eventually(
    'The replacement project owns the chooser',
    () => js('return window.ironLeanTest.projectId();'),
    (id) => id !== old,
  );
  await show();
  await settle(3, null);
  assert.equal((await picker()).status, '');
  assert.equal((await picker()).choices.length, 2);
  assert.equal(
    await readFile(join(other, 'lean-toolchain'), 'utf8'),
    initialPin,
  );
  assert.equal(await disk(), initialPin);

  await browse();
  await waitRequest(5);
  await eventually(
    'A missing native reply expires but leaves installed versions selectable',
    picker,
    ({ browse, loading, canSet, status }) =>
      browse && !loading && canSet && /still available/.test(status),
  );
  await browse();
  await waitRequest(6);
  await settle(4, [{ version: 'leanprover/lean4:v4.59.0', kind: 'stable' }]);
  await filter('4.59');
  await eventually(
    'An expired reply cannot publish while its retry is loading',
    picker,
    ({ browse, loading, status, choices }) =>
      browse && loading && status.includes('Loading') && choices.length === 0,
  );
  await filter('v4.35.0');
  await settle(5, [{ version: published, kind: 'stable' }]);
  await waitChoices(
    'The retry publishes its own catalog',
    (choices) =>
      choices.length === 1 &&
      choices[0].startsWith(`${published} — Stable release`),
  );
  await close();

  await writeFile(join(elanHome, 'fail-listing'), '');
  await dispatch(command);
  await eventually(
    'The version selector opens even when Elan cannot list installed pins',
    picker,
    ({ open, browse }) => open && browse,
  );
  await browse();
  await waitRequest(7);
  await settle(6, [{ version: published, kind: 'stable' }]);
  await waitChoices(
    'Published versions appear without an installed list',
    (choices) => choices.length === 1 && choices[0].startsWith(published),
  );
  await close();
  console.log(
    'Published releases remain optional, searchable, and scoped to the current picker.',
  );
}
