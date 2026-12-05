import assert from 'node:assert/strict';
import test from 'node:test';
import { composeConfigurationNotice } from '../src/editor-preferences.mjs';
import {
  defaultToolchainPicks,
  MAX_UNINSTALL_SELECTION,
  releaseChannelPicks,
  shouldClearMissingToolchain,
  summarizeUninstallSelection,
} from '../src/elan-manager.mjs';

const sampleInventory = {
  elanVersion: '4.4.0',
  defaultToolchain: {
    display: 'stable',
    channel: 'stable',
    resolvedLive: null,
    resolvedCached: 'leanprover/lean4:v4.36.0',
  },
  installed: [
    {
      name: 'leanprover/lean4:v4.36.0',
      isDefault: true,
      isLinked: false,
      usage: 'inUse',
      usedBy: ['default toolchain', '/Users/alice/Proj'],
      totalUsers: 2,
      activeInSession: true,
    },
    {
      name: 'leanprover/lean4:v4.35.0',
      isDefault: false,
      isLinked: false,
      usage: 'unused',
      usedBy: [],
      totalUsers: 0,
      activeInSession: false,
    },
    {
      name: 'my-local-lean',
      isDefault: false,
      isLinked: true,
      usage: 'custom',
      usedBy: [],
      totalUsers: 0,
      activeInSession: false,
    },
  ],
};

test('defaultToolchainPicks ranks channels, installed versions, published releases, and custom pins with accurate install flags', () => {
  const picks = defaultToolchainPicks(
    sampleInventory,
    [
      { version: 'leanprover/lean4:v4.36.0', kind: 'stable' },
      { version: 'leanprover/lean4:v4.37.0-rc1', kind: 'prerelease' },
    ],
    '',
  );

  // First three entries are the official channels, all requiring explicit install consent and disclosing offline preflight.
  assert.deepEqual(
    picks.slice(0, 3).map((p) => ({
      kind: p.target.kind,
      channel: p.target.channel,
      requiresInstall: p.requiresInstall,
    })),
    [
      { kind: 'channel', channel: 'stable', requiresInstall: true },
      { kind: 'channel', channel: 'beta', requiresInstall: true },
      { kind: 'channel', channel: 'nightly', requiresInstall: true },
    ],
  );
  assert.match(picks[0].detail, /current default/i);
  assert.match(picks[0].detail, /exact|offline|standalone/i);

  // Installed versions have requiresInstall: false and include linked custom toolchains.
  const installedV436 = picks.find(
    (p) =>
      p.target.kind === 'exact' &&
      p.target.version === 'leanprover/lean4:v4.36.0',
  );
  assert.equal(installedV436.requiresInstall, false);
  assert.match(installedV436.detail, /installed/i);
  assert.match(installedV436.detail, /default/i);

  const customLocal = picks.find(
    (p) => p.target.kind === 'exact' && p.target.version === 'my-local-lean',
  );
  assert.equal(customLocal.requiresInstall, false);
  assert.match(customLocal.detail, /linked/i);

  // Uninstalled published release appears once (deduplicated against installed) with requiresInstall: true.
  const publishedUninstalled = picks.filter(
    (p) =>
      p.target.kind === 'exact' &&
      p.target.version === 'leanprover/lean4:v4.37.0-rc1',
  );
  assert.equal(publishedUninstalled.length, 1);
  assert.equal(publishedUninstalled[0].requiresInstall, true);

  // Custom exact version query offers canonical pin with requiresInstall: true.
  const queryPicks = defaultToolchainPicks(sampleInventory, [], 'v4.34.0');
  assert.equal(queryPicks.length, 1);
  assert.deepEqual(queryPicks[0].target, {
    kind: 'exact',
    version: 'leanprover/lean4:v4.34.0',
  });
  assert.equal(queryPicks[0].requiresInstall, true);

  // Querying an installed canonical pin still marks requiresInstall: false.
  const installedQuery = defaultToolchainPicks(sampleInventory, [], 'v4.36.0');
  assert.equal(installedQuery[0].requiresInstall, false);
});

test('releaseChannelPicks highlights current default channel and filters by query', () => {
  const all = releaseChannelPicks(sampleInventory, '');
  assert.equal(all.length, 3);
  assert.equal(all[0].channel, 'stable');
  assert.match(all[0].detail, /current default/i);
  assert.doesNotMatch(all[1].detail, /current default/i);

  const filtered = releaseChannelPicks(sampleInventory, 'night');
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].channel, 'nightly');
});

test('summarizeUninstallSelection classifies unused, in-use, default, active-session, linked, and 64-item cap', () => {
  assert.equal(MAX_UNINSTALL_SELECTION, 64);

  const empty = summarizeUninstallSelection([], []);
  assert.equal(empty.selected.length, 0);
  assert.equal(empty.hasWarnings, false);

  const unusedOnly = summarizeUninstallSelection(sampleInventory.installed, [
    'leanprover/lean4:v4.35.0',
  ]);
  assert.deepEqual(unusedOnly.selected, ['leanprover/lean4:v4.35.0']);
  assert.equal(unusedOnly.inUseCount, 0);
  assert.equal(unusedOnly.defaultSelected, false);
  assert.equal(unusedOnly.activeSelected, false);
  assert.equal(unusedOnly.linkedCount, 0);
  assert.equal(unusedOnly.exceedsLimit, false);

  const mixed = summarizeUninstallSelection(sampleInventory.installed, [
    'leanprover/lean4:v4.36.0',
    'my-local-lean',
  ]);
  assert.equal(mixed.inUseCount, 1);
  assert.equal(mixed.defaultSelected, true);
  assert.equal(mixed.activeSelected, true);
  assert.equal(mixed.linkedCount, 1);
  assert.equal(mixed.hasWarnings, true);

  // 65 entries exceed MAX_UNINSTALL_SELECTION.
  const manyInstalled = Array.from({ length: 65 }, (_, i) => ({
    name: `leanprover/lean4:v4.${i}.0`,
    isDefault: false,
    isLinked: false,
    usage: 'unused',
    usedBy: [],
    totalUsers: 0,
    activeInSession: false,
  }));
  const over = summarizeUninstallSelection(
    manyInstalled,
    manyInstalled.map((e) => e.name),
  );
  assert.equal(over.exceedsLimit, true);
});

test('shouldClearMissingToolchain and composeConfigurationNotice handle global default changes', () => {
  // Clears when the missing toolchain is now installed.
  assert.equal(
    shouldClearMissingToolchain(
      'leanprover/lean4:v4.35.0',
      ['leanprover/lean4:v4.35.0'],
      'leanprover/lean4:v4.35.0',
      null,
    ),
    true,
  );
  // Does not clear for a pinned project when only default changed.
  assert.equal(
    shouldClearMissingToolchain(
      'leanprover/lean4:v4.35.0',
      ['leanprover/lean4:v4.36.0'],
      'leanprover/lean4:v4.35.0',
      {
        display: 'leanprover/lean4:v4.36.0',
        channel: null,
        resolvedLive: 'leanprover/lean4:v4.36.0',
        resolvedCached: 'leanprover/lean4:v4.36.0',
      },
    ),
    false,
  );
  // Clears for an unpinned workspace when default switched to an installed exact version.
  assert.equal(
    shouldClearMissingToolchain(
      'leanprover/lean4:v4.35.0',
      ['leanprover/lean4:v4.36.0'],
      null,
      {
        display: 'leanprover/lean4:v4.36.0',
        channel: null,
        resolvedLive: 'leanprover/lean4:v4.36.0',
        resolvedCached: 'leanprover/lean4:v4.36.0',
      },
    ),
    true,
  );
  // Does not clear for an unpinned workspace when default is a floating channel (offline preflight unverified).
  assert.equal(
    shouldClearMissingToolchain(
      'leanprover/lean4:v4.35.0',
      ['leanprover/lean4:v4.36.0'],
      null,
      {
        display: 'stable',
        channel: 'stable',
        resolvedLive: null,
        resolvedCached: 'leanprover/lean4:v4.36.0',
      },
    ),
    false,
  );

  // composeConfigurationNotice reports default Lean version changes for unpinned sessions,
  // and keeps the default-changed suffix even alongside configCheckError.
  const notice = composeConfigurationNotice({
    changedFiles: [],
    configCheckError: '',
    changedServerPreferences: [],
    defaultToolchainChanged: true,
    standalone: true,
  });
  assert.ok(notice);
  assert.match(notice.banner, /default lean version/i);
  assert.match(notice.copy, /restart lean/i);

  const combined = composeConfigurationNotice({
    changedFiles: ['lakefile.toml'],
    configCheckError: 'stat failed',
    changedServerPreferences: [],
    defaultToolchainChanged: true,
    standalone: false,
  });
  assert.match(combined.banner, /Default Lean version also changed/);
  assert.match(combined.banner, /stat failed/);
});
