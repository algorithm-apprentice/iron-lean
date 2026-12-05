export const MAX_UNINSTALL_SELECTION = 64;

const CHANNELS = [
  {
    channel: 'stable',
    label: 'stable',
    summary: 'Latest stable Lean 4 release channel',
  },
  {
    channel: 'beta',
    label: 'beta',
    summary: 'Latest prerelease / release-candidate channel',
  },
  {
    channel: 'nightly',
    label: 'nightly',
    summary: 'Latest nightly Lean 4 channel',
  },
];

const RELEASE_FAMILY = {
  stable: 'Stable release',
  prerelease: 'Prerelease',
  nightly: 'Nightly',
};

const EXACT_RELEASE =
  /^(?:leanprover\/lean4:)?(v4\.\d+\.\d+(?:-(?:rc|m)\d+)?)$/;
const EXACT_NIGHTLY =
  /^(?:leanprover\/lean4(?:-nightly)?:)?(nightly-\d{4}-\d{2}-\d{2}(?:-rev\d+)?)$/;

export function canonicalOfficialToolchain(raw) {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 80) return undefined;
  const rel = EXACT_RELEASE.exec(trimmed);
  if (rel) return `leanprover/lean4:${rel[1]}`;
  const night = EXACT_NIGHTLY.exec(trimmed);
  if (night) return `leanprover/lean4-nightly:${night[1]}`;
  return undefined;
}

export function defaultToolchainPicks(inventory, published = [], query = '') {
  const needle = query.trim().toLowerCase();
  const currentChannel = inventory?.defaultToolchain?.channel ?? null;
  const installedList = inventory?.installed ?? [];
  const installedByName = new Map(installedList.map((e) => [e.name, e]));
  const publishedKind = new Map(
    (published ?? []).map(({ version, kind }) => [version, kind]),
  );

  const items = [];

  for (const { channel, label, summary } of CHANNELS) {
    const parts = [
      summary,
      channel === currentChannel ? 'Current default' : null,
      'Unpinned standalone files require an exact version under offline preflight',
    ].filter(Boolean);
    items.push({
      key: `channel:${channel}`,
      label,
      detail: parts.join(' · '),
      target: { kind: 'channel', channel },
      requiresInstall: true,
    });
  }

  for (const entry of installedList) {
    const family = RELEASE_FAMILY[publishedKind.get(entry.name)];
    const parts = [
      'Installed',
      entry.isDefault ? 'Current default' : null,
      entry.isLinked ? 'Linked' : null,
      family ?? null,
    ].filter(Boolean);
    items.push({
      key: `exact:${entry.name}`,
      label: entry.name,
      detail: parts.join(' · '),
      target: { kind: 'exact', version: entry.name },
      requiresInstall: false,
    });
  }

  for (const { version, kind } of published ?? []) {
    if (installedByName.has(version)) continue;
    const family = RELEASE_FAMILY[kind] ?? 'Published release';
    items.push({
      key: `exact:${version}`,
      label: version,
      detail: `${family} · Requires download`,
      target: { kind: 'exact', version },
      requiresInstall: true,
    });
  }

  if (!needle) return items;

  const canonicalQuery = canonicalOfficialToolchain(query);
  const filtered = items.filter((item) => {
    if (canonicalQuery && item.target.kind === 'exact') {
      return (
        item.target.version === canonicalQuery ||
        item.label.toLowerCase().includes(needle)
      );
    }
    return (
      item.label.toLowerCase().includes(needle) ||
      item.detail.toLowerCase().includes(needle)
    );
  });

  if (canonicalQuery && !filtered.some((i) => i.label === canonicalQuery)) {
    const installed = installedByName.has(canonicalQuery);
    filtered.push({
      key: `exact:${canonicalQuery}`,
      label: canonicalQuery,
      detail: installed
        ? 'Installed'
        : 'Official Lean 4 pin · Requires download',
      target: { kind: 'exact', version: canonicalQuery },
      requiresInstall: !installed,
    });
  }
  return filtered;
}

export function releaseChannelPicks(inventory, query = '') {
  const needle = query.trim().toLowerCase();
  const currentChannel = inventory?.defaultToolchain?.channel ?? null;
  const resolvedCached = inventory?.defaultToolchain?.resolvedCached;
  return CHANNELS.map(({ channel, label, summary }) => {
    const isCurrent = channel === currentChannel;
    const parts = [
      summary,
      isCurrent
        ? `Current default${resolvedCached ? ` (${resolvedCached})` : ''}`
        : null,
    ].filter(Boolean);
    return {
      label,
      detail: parts.join(' · '),
      channel,
    };
  }).filter(
    (item) =>
      !needle ||
      item.label.toLowerCase().includes(needle) ||
      item.detail.toLowerCase().includes(needle),
  );
}

export function summarizeUninstallSelection(
  installed = [],
  selectedNames = [],
) {
  const byName = new Map(installed.map((entry) => [entry.name, entry]));
  const selected = [];
  const seen = new Set();
  for (const name of selectedNames) {
    if (!seen.has(name) && byName.has(name)) {
      seen.add(name);
      selected.push(name);
    }
  }
  let unusedCount = 0;
  let inUseCount = 0;
  let customCount = 0;
  let linkedCount = 0;
  let defaultSelected = false;
  let activeSelected = false;
  for (const name of selected) {
    const entry = byName.get(name);
    if (entry.usage === 'unused') unusedCount++;
    else if (entry.usage === 'inUse') inUseCount++;
    else customCount++;
    if (entry.isLinked) linkedCount++;
    if (entry.isDefault) defaultSelected = true;
    if (entry.activeInSession) activeSelected = true;
  }
  const exceedsLimit = selected.length > MAX_UNINSTALL_SELECTION;
  const hasWarnings =
    inUseCount > 0 || defaultSelected || activeSelected || customCount > 0;
  return {
    selected,
    unusedCount,
    inUseCount,
    customCount,
    linkedCount,
    defaultSelected,
    activeSelected,
    exceedsLimit,
    hasWarnings,
  };
}

export function shouldClearMissingToolchain(
  missingName,
  installedNames = [],
  activeDeclared = null,
  newDefault = null,
) {
  if (!missingName) return false;
  if (installedNames.includes(missingName)) return true;
  if (
    !activeDeclared &&
    newDefault &&
    !newDefault.channel &&
    newDefault.resolvedLive &&
    installedNames.includes(newDefault.resolvedLive)
  ) {
    return true;
  }
  return false;
}
