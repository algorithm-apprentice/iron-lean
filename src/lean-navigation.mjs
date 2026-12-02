import { editorRange, localLeanPath } from './editor-protocol.mjs';
import { validLeanModuleName } from './lean-module-name.mjs';

function location(uri, selection) {
  const path = localLeanPath(uri);
  const range = editorRange(selection);
  return path && range ? { uri, path, range } : undefined;
}

function* references(reply) {
  if (!Array.isArray(reply)) return;
  const seen = new Set();
  for (const entry of reply) {
    const target = location(entry?.uri, entry?.range);
    if (!target) continue;
    const key = JSON.stringify([target.uri, target.range]);
    if (seen.has(key)) continue;
    seen.add(key);
    yield { target };
  }
}

function callItem(item) {
  if (
    typeof item?.name !== 'string' ||
    !item.name.trim() ||
    !Number.isInteger(item.kind) ||
    item.kind < 1 ||
    item.kind > 26 ||
    !editorRange(item.range)
  )
    return undefined;
  const target = location(item.uri, item.selectionRange);
  return target ? { item, label: item.name, target } : undefined;
}

function* calls(reply, parent, direction) {
  if (!Array.isArray(reply)) return;
  for (const entry of reply) {
    const incoming = direction === 'incomingCalls';
    const child = callItem(incoming ? entry?.from : entry?.to);
    if (!child) continue;
    const siteUri = incoming ? child.item.uri : parent.uri;
    const fromRanges = Array.isArray(entry.fromRanges) ? entry.fromRanges : [];
    yield {
      ...child,
      *sites() {
        for (const range of fromRanges) {
          const target = location(siteUri, range);
          if (target) yield { label: 'Call site', target };
        }
      },
    };
  }
}

export const referenceSearch = {
  capability: 'referencesProvider',
  title: 'References',
  empty: 'No references found.',
  async load(request, params, signal) {
    return references(
      await request(
        'textDocument/references',
        {
          ...params,
          context: { includeDeclaration: true },
        },
        signal,
      ),
    );
  },
};

export const callHierarchy = {
  capability: 'callHierarchyProvider',
  title: 'Call Hierarchy',
  empty: 'No call hierarchy found.',
  directions: [
    ['incomingCalls', 'Incoming'],
    ['outgoingCalls', 'Outgoing'],
  ],
  async load(request, params, signal) {
    const reply = await request(
      'textDocument/prepareCallHierarchy',
      params,
      signal,
    );
    return Array.isArray(reply) ? reply.map(callItem).filter(Boolean) : [];
  },
  async expand(request, item, direction, signal) {
    const reply = await request(`callHierarchy/${direction}`, { item }, signal);
    return calls(reply, item, direction);
  },
};

export function hasModuleHierarchy(capabilities) {
  const provider = capabilities?.experimental?.moduleHierarchyProvider;
  return (
    provider === true ||
    (Boolean(provider) &&
      typeof provider === 'object' &&
      !Array.isArray(provider))
  );
}

const moduleStart = {
  start: { line: 0, character: 0 },
  end: { line: 0, character: 0 },
};

function moduleRow(item) {
  const name = item?.name;
  if (!validLeanModuleName(name)) return undefined;
  const target = location(item.uri, moduleStart);
  return target ? { item, label: name, target } : undefined;
}

export async function prepareModule(request, uri, signal) {
  const reply = await request(
    '$/lean/prepareModuleHierarchy',
    { textDocument: { uri } },
    signal,
  );
  return reply?.uri === uri ? moduleRow(reply) : undefined;
}

function* relatedModules(reply) {
  if (!Array.isArray(reply)) return;
  for (const entry of reply) {
    const module = moduleRow(entry?.module);
    if (!module) continue;
    const { isPrivate, isAll, metaKind } = entry.kind ?? {};
    const qualifiers = [];
    if (isPrivate === false) qualifiers.push('public');
    if (isAll === true) qualifiers.push('all');
    if (metaKind === 'meta') qualifiers.push('meta');
    if (metaKind === 'full') qualifiers.push('meta and non-meta');
    if (qualifiers.length) module.label += ` (${qualifiers.join(', ')})`;
    yield module;
  }
}

export const moduleHierarchy = {
  title: 'Module Hierarchy',
  empty: 'No module name is available for this file.',
  leaf: 'No related modules.',
  directions: [
    ['imports', 'Imports'],
    ['importedBy', 'Imported By'],
  ],
  supported: hasModuleHierarchy,
  async load(request, { textDocument }, signal) {
    const root = await prepareModule(request, textDocument.uri, signal);
    return root ? [root] : [];
  },
  async expand(request, module, direction, signal) {
    const reply = await request(
      `$/lean/moduleHierarchy/${direction}`,
      { module },
      signal,
    );
    return relatedModules(reply);
  },
};
