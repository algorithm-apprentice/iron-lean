const cursorMarker = '$CURSOR';

export function symbolText(raw, eol = '\n') {
  const normalized = raw.replace(/\r\n|\r|\n/g, eol);
  const marker = normalized.indexOf(cursorMarker);
  return {
    text: normalized.replace(cursorMarker, ''),
    caret: marker === -1 ? normalized.length : marker,
  };
}

export function symbolEntries(provider) {
  const groups = new Map();
  for (const [alias, raw] of Object.entries(
    provider.getSymbolsByAbbreviation(),
  )) {
    if (!groups.has(raw))
      groups.set(raw, { raw, ...symbolText(raw), aliases: [] });
    groups.get(raw).aliases.push(alias);
  }
  for (const { aliases } of groups.values())
    aliases.sort((a, b) => a.length - b.length || a.localeCompare(b));
  return [...groups.values()];
}

export function filterSymbols(entries, input, leader) {
  if (!input) return entries;
  const stripped = input.startsWith(leader)
    ? input.slice(leader.length)
    : input;
  const forward = [],
    reverse = [];
  for (const entry of entries) {
    const alias = entry.aliases.find(
      (name) =>
        name.startsWith(input) || (stripped && name.startsWith(stripped)),
    );
    if (alias) forward.push({ entry, length: alias.length });
    else if (entry.text.includes(input)) reverse.push(entry);
  }
  return [
    ...forward.sort((a, b) => a.length - b.length).map(({ entry }) => entry),
    ...reverse,
  ];
}

export function symbolHover(provider, line, offset) {
  const leader = provider.config.abbreviationCharacter;
  const matches = provider.findSymbolsIn(line.slice(offset)).filter(Boolean);
  const paragraphs = matches.map((symbol) => {
    const aliases = provider
      .collectAllAbbreviations(symbol)
      .map((name) => leader + name)
      .join(' or ');
    const closing = provider
      .findAutoClosingAbbreviations(symbol)
      .map(([alias, text]) => `${text} using ${leader}${alias}`)
      .join(' or ');
    return `Type ${symbol} using ${aliases}${closing ? `. Auto-close ${closing}.` : '.'}`;
  });
  return paragraphs.length
    ? {
        text: paragraphs.join('\n\n'),
        length: Math.max(...matches.map((text) => text.length)),
      }
    : undefined;
}
