function isEditableProjectLean(tab) {
  return Boolean(tab && !tab.readOnly && tab.relative?.endsWith('.lean'));
}

export function openCacheFilePicks(tabs, selectedTab) {
  const seen = new Set();
  const visible = [];
  const rest = [];
  for (const tab of tabs) {
    if (!isEditableProjectLean(tab) || seen.has(tab.uri)) continue;
    seen.add(tab.uri);
    if (selectedTab && tab.uri === selectedTab.uri) visible.push(tab);
    else rest.push(tab);
  }
  rest.sort((a, b) => a.relative.localeCompare(b.relative));
  return [...visible, ...rest];
}

export function nextPendingSetup(current, workflow, outcome) {
  if (!current || outcome !== 'completed') return current;
  if (
    workflow === 'post-trust-setup' ||
    workflow === 'build' ||
    workflow === 'fetch-project-cache'
  ) {
    return undefined;
  }
  if (workflow === 'update-dependency' && current === 'downloaded') {
    return undefined;
  }
  return current;
}
