import { symbolText } from './unicode-symbols.mjs';

export const MAX_LOOGLE_QUERY_BYTES = 512;
export const MAX_LOOGLE_HISTORY = 20;

const utf8Encoder = new TextEncoder();
const BIDI_AND_CONTROL =
  /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

export function utf8ByteLength(text) {
  return utf8Encoder.encode(text).length;
}

export function extractLooglePrefill(selectionText) {
  if (typeof selectionText !== 'string') return '';
  const cleaned = selectionText
    .replace(BIDI_AND_CONTROL, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  if (utf8ByteLength(cleaned) <= MAX_LOOGLE_QUERY_BYTES) return cleaned;
  let out = '';
  let bytes = 0;
  for (const ch of cleaned) {
    const chBytes = utf8ByteLength(ch);
    if (bytes + chBytes > MAX_LOOGLE_QUERY_BYTES) break;
    out += ch;
    bytes += chBytes;
  }
  return out.trimEnd();
}

function findAbbreviationAtCaret(value, caretOffset, leader, provider) {
  if (!leader || !provider || typeof value !== 'string') return null;
  if (caretOffset < leader.length || caretOffset > value.length) return null;
  const prefix = value.slice(0, caretOffset);
  // Scan within the contiguous non-whitespace token ending at caretOffset from earliest
  // leader occurrence to latest so abbreviations containing the leader (e.g. `\\`) match longest first.
  let tokenStart = prefix.length;
  while (tokenStart > 0 && !/\s/.test(prefix[tokenStart - 1])) {
    tokenStart--;
  }
  const table = provider.getSymbolsByAbbreviation();
  let searchFrom = tokenStart;
  while (searchFrom <= prefix.length - leader.length) {
    const start = prefix.indexOf(leader, searchFrom);
    if (start === -1) break;
    const abbr = prefix.slice(start + leader.length);
    if (abbr && Object.hasOwn(table, abbr) && typeof table[abbr] === 'string') {
      return { start, abbr, raw: table[abbr] };
    }
    searchFrom = start + 1;
  }
  return null;
}

export function convertLoogleAbbreviation(
  value,
  caretOffset,
  leader,
  provider,
  appendSpace = false,
) {
  const match = findAbbreviationAtCaret(value, caretOffset, leader, provider);
  if (!match) {
    return { nextValue: value, nextCaret: caretOffset, matched: false };
  }
  const hasCursor = match.raw.includes('$CURSOR');
  const { text, caret } = symbolText(match.raw, ' ');
  const suffix = appendSpace && !hasCursor ? ' ' : '';
  const inserted = text + suffix;
  const nextValue =
    value.slice(0, match.start) + inserted + value.slice(caretOffset);
  const nextCaret = match.start + (hasCursor ? caret : inserted.length);
  return { nextValue, nextCaret, matched: true };
}

export function previewLoogleAbbreviation(
  value,
  caretOffset,
  leader,
  provider,
) {
  const match = findAbbreviationAtCaret(value, caretOffset, leader, provider);
  if (!match) return '';
  const { text } = symbolText(match.raw, ' ');
  return `${leader}${match.abbr} → ${text} (Tab or Space)`;
}

export function pushLoogleHistory(history, query, max = MAX_LOOGLE_HISTORY) {
  const trimmed = typeof query === 'string' ? query.trim() : '';
  if (!trimmed) return [...(history ?? [])];
  const next = [trimmed];
  for (const item of history ?? []) {
    if (item !== trimmed && next.length < max) {
      next.push(item);
    }
  }
  return next;
}
