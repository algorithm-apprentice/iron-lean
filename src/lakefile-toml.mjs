import { splitsSurrogate } from './editor-protocol.mjs';
// Lean v4.36.0: src/lake/schemas/lakefile-toml-schema.json (Apache-2.0).
import lakeSchema from './lakefile-toml-schema.json' with { type: 'json' };

const maxBytes = 2 * 1024 * 1024;
const maxDepth = 32;
const maxMarkers = 256;
const maxIntegerDigits = 4096;
const whitespace = /[ \t]*/y;
const bareKey = /[A-Za-z0-9_-]+/y;
const atom = /[^ \t\r\n#,\]}]+/y;
const decimal = '[+-]?(?:0|[1-9](?:_?\\d)*)';
const integer = new RegExp(
  `^(?:${decimal}|0x[\\da-fA-F](?:_?[\\da-fA-F])*|0o[0-7](?:_?[0-7])*|0b[01](?:_?[01])*)$`,
);
const float = new RegExp(
  `^(?:${decimal}(?:\\.\\d(?:_?\\d)*(?:[eE][+-]?\\d(?:_?\\d)*)?|[eE][+-]?\\d(?:_?\\d)*)|[+-]?(?:inf|nan))$`,
);
const date = /^\d{4}-\d{2}-\d{2}$/;
const dateTime =
  /^(?:(\d{4})-(\d{2})-(\d{2}))?(?:[Tt ]?(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):(\d{2}))?)?$/;
const escapes = new Map([
  ['b', '\b'],
  ['t', '\t'],
  ['n', '\n'],
  ['f', '\f'],
  ['r', '\r'],
  ['"', '"'],
  ['\\', '\\'],
]);

function isDateTime(text) {
  const match = dateTime.exec(text);
  if (!match) return false;
  const [
    ,
    year,
    month,
    day,
    hour,
    minute,
    second,
    offset,
    offsetHour,
    offsetMinute,
  ] = match;
  if (!year && (!hour || offset || /^[Tt ]|[Zz]$/.test(text))) return false;
  if (year) {
    const y = Number(year);
    const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (day < 1 || day > days[month - 1] || !days[month - 1]) return false;
    if (hour && !/[Tt ]/.test(text[10])) return false;
  }
  return (
    !hour ||
    (hour <= 23 &&
      minute <= 59 &&
      second <= 60 &&
      (!offset || (offsetHour <= 23 && offsetMinute <= 59)))
  );
}

function table(state, start, end = start) {
  return { kind: 'object', state, entries: new Map(), start, end };
}

class TomlError extends Error {
  constructor(message, start, end, resumeOffset = start) {
    super(message);
    this.start = start;
    this.end = end;
    this.resumeOffset = resumeOffset;
  }
}

class TomlDocument {
  constructor(text, line, column) {
    this.text = text;
    this.offset = 0;
    this.root = table('explicit', 0);
    this.section = this.root;
    this.sectionPath = [];
    this.errors = [];
    this.lineStarts = [0];
    if (
      text.length > maxBytes ||
      new TextEncoder().encode(text).length > maxBytes
    ) {
      this.errors.push({
        ...this.range(0, 0),
        severity: 'error',
        message: 'TOML exceeds the 2 MiB editing limit.',
      });
      this.tooLarge = true;
      return;
    }
    for (const match of text.matchAll(/\n/g))
      this.lineStarts.push(match.index + 1);
    const start = this.lineStarts[line - 1];
    if (start !== undefined && column >= 1) {
      this.cursor = Math.min(start + column - 1, this.lineEnd(line - 1));
    }
    this.readDocument();
  }

  lineAt(offset) {
    let first = 0;
    let last = this.lineStarts.length;
    while (first + 1 < last) {
      const middle = (first + last) >>> 1;
      if (this.lineStarts[middle] <= offset) first = middle;
      else last = middle;
    }
    return first;
  }

  lineEnd(line) {
    const after = this.lineStarts[line + 1];
    if (after === undefined) return this.text.length;
    return after - (this.text[after - 2] === '\r' ? 2 : 1);
  }

  range(start, end) {
    const position = (offset) => {
      const line = this.lineAt(offset);
      const last = this.lineEnd(line);
      const safe = splitsSurrogate(this.text, offset) ? offset - 1 : offset;
      return [line + 1, Math.min(safe, last) - this.lineStarts[line] + 1];
    };
    const [startLineNumber, startColumn] = position(start);
    const [endLineNumber, endColumn] = position(end);
    return { startLineNumber, startColumn, endLineNumber, endColumn };
  }

  take(pattern) {
    pattern.lastIndex = this.offset;
    const matched = pattern.exec(this.text)?.[0];
    if (matched !== undefined) this.offset += matched.length;
    return matched;
  }

  at(value) {
    return this.text.startsWith(value, this.offset);
  }

  eat(value) {
    if (!this.at(value)) return false;
    this.offset += value.length;
    return true;
  }

  newline() {
    return this.eat('\n') || this.eat('\r\n');
  }

  fail(
    message,
    start = this.offset,
    end = Math.min(this.text.length, start + 1),
  ) {
    throw new TomlError(
      message,
      start,
      splitsSurrogate(this.text, end) ? end + 1 : end,
    );
  }

  depth(depth, start) {
    if (depth > maxDepth)
      this.fail(`TOML exceeds the maximum depth of ${maxDepth}.`, start);
  }

  comment() {
    if (!this.at('#')) return;
    const end = this.lineEnd(this.lineAt(this.offset));
    const invalid = /[^\t\x20-\x7e\u0080-\ud7ff\ue000-\u{10ffff}]/u.exec(
      this.text.slice(this.offset, end),
    );
    if (invalid)
      this.fail(
        'Unexpected control character in comment.',
        this.offset + invalid.index,
      );
    this.offset = end;
  }

  arraySpace() {
    do {
      this.take(whitespace);
      this.comment();
    } while (this.newline());
  }

  atCursor(start, end) {
    return (
      this.cursor >= start &&
      this.cursor <= end &&
      this.text[this.cursor] !== '#'
    );
  }

  readDocument() {
    while (this.errors.length < maxMarkers) {
      const start = this.offset;
      this.take(whitespace);
      if (this.atCursor(start, this.offset)) {
        this.completion = {
          kind: 'key',
          base: this.section,
          path: this.sectionPath,
          start: this.cursor,
          end: this.cursor,
          parents: [],
        };
      }
      try {
        this.comment();
        if (this.offset === this.text.length) break;
        if (this.newline()) continue;
        const apply = this.at('[')
          ? this.readHeader()
          : this.readAssignment(this.section, this.sectionPath);
        this.take(whitespace);
        this.comment();
        const eof = this.offset === this.text.length;
        if (!eof && !this.newline()) {
          this.fail('Expected the end of the line.');
        }
        apply();
        if (eof) break;
      } catch (error) {
        if (!(error instanceof TomlError)) throw error;
        this.errors.push({
          ...this.range(error.start, error.end),
          severity: 'error',
          message: error.message,
        });
        // Skip continuation lines already consumed by a multiline value, and
        // resume at the failing line when an unfinished container ran into the
        // start of the next statement.
        const startLine = this.lineAt(start);
        const failOffset = error.resumeOffset ?? error.start;
        let nextLine = startLine + 1;
        if (failOffset >= this.text.length) {
          if (this.lineAt(failOffset) > startLine) break;
        } else {
          const failLine = this.lineAt(failOffset);
          if (failLine > startLine) {
            const before = this.text.slice(
              this.lineStarts[failLine],
              failOffset,
            );
            const startsStatement =
              error.message !== 'Unclosed TOML string.' &&
              (/^[ \t]*(?:\[{1,2}[ \t]*)?$/.test(before) ||
                ((this.text[failOffset] === '=' ||
                  this.text[failOffset] === '.') &&
                  /^[ \t]*(?:[A-Za-z0-9_-]+|"(?:\\.|[^"\\\r\n])*"|'[^'\r\n]*')[ \t]*$/.test(
                    before,
                  )));
            nextLine = startsStatement ? failLine : failLine + 1;
          }
        }
        const next = this.lineStarts[nextLine];
        if (next === undefined) break;
        this.offset = next;
      }
    }
  }

  readString(allowMultiline) {
    const start = this.offset;
    const quote = this.text[this.offset++];
    const multiline = allowMultiline && this.eat(quote.repeat(2));
    const delimiter = multiline ? quote.repeat(3) : quote;
    if (multiline) this.newline();
    const parts = [];
    let chunk = this.offset;
    while (this.offset < this.text.length) {
      const end = this.offset;
      if (this.eat(delimiter)) {
        // At most two extra quotes immediately before the multiline delimiter.
        let extra = '';
        if (multiline && this.eat(quote)) extra += quote;
        if (extra && this.eat(quote)) extra += quote;
        parts.push(this.text.slice(chunk, end), extra);
        return {
          kind: 'string',
          value: parts.join(''),
          start,
          end: this.offset,
          range: this.range(start, this.offset),
        };
      }
      if (multiline && this.newline()) {
        // Normalize CRLF within multiline TOML string values.
        if (this.offset - end === 2) {
          parts.push(this.text.slice(chunk, end), '\n');
          chunk = this.offset;
        }
        continue;
      }
      if (quote === '"' && this.eat('\\')) {
        parts.push(this.text.slice(chunk, end));
        const escaped = this.text[this.offset];
        if (
          multiline &&
          (escaped === ' ' ||
            escaped === '\t' ||
            escaped === '\r' ||
            escaped === '\n')
        ) {
          this.take(whitespace);
          if (!this.newline())
            this.fail(
              'Expected a newline after the continuation backslash.',
              end,
            );
          do this.take(whitespace);
          while (this.newline());
        } else if (escapes.has(escaped)) {
          this.offset++;
          parts.push(escapes.get(escaped));
        } else if (escaped === 'u' || escaped === 'U') {
          const size = escaped === 'u' ? 4 : 8;
          const digits = this.text.slice(
            this.offset + 1,
            this.offset + size + 1,
          );
          const point = Number.parseInt(digits, 16);
          if (
            digits.length !== size ||
            /[^0-9A-Fa-f]/.test(digits) ||
            point > 0x10ffff ||
            (point >= 0xd800 && point <= 0xdfff)
          ) {
            this.fail('Invalid Unicode escape.', end);
          }
          parts.push(String.fromCodePoint(point));
          this.offset += size + 1;
        } else this.fail('Invalid TOML escape sequence.', end);
        chunk = this.offset;
        continue;
      }
      const point = this.text.codePointAt(this.offset);
      if (
        (point < 0x20 && point !== 9) ||
        point === 0x7f ||
        (point >= 0xd800 && point <= 0xdfff)
      ) {
        this.fail(
          point === 10 || point === 13
            ? 'Unclosed TOML string.'
            : 'Unexpected character in TOML string.',
        );
      }
      this.offset += point > 0xffff ? 2 : 1;
    }
    this.fail('Unclosed TOML string.', start);
  }

  readKeys(depth, collect) {
    const keys = [];
    do {
      const before = this.offset;
      this.take(whitespace);
      const start = this.offset;
      this.depth(depth + keys.length + 1, start);
      let name;
      if (this.at('"') || this.at("'")) {
        try {
          name = this.readString(false).value;
        } catch (error) {
          if (error instanceof TomlError)
            collect(before, start, this.lineEnd(this.lineAt(start)), keys);
          throw error;
        }
      } else name = this.take(bareKey);
      const end = this.offset;
      this.take(whitespace);
      collect(before, start, end, keys, name);
      if (name === undefined) this.fail('Expected a TOML key.');
      keys.push({ name, start, end });
    } while (this.eat('.'));
    return keys;
  }

  keyFilter(rangeStart, keyStart, keyEnd) {
    const quote =
      keyStart !== undefined &&
      (this.text[keyStart] === '"' || this.text[keyStart] === "'")
        ? this.text[keyStart]
        : '';
    const contentStart =
      keyStart === undefined ? this.cursor : keyStart + quote.length;
    const filterPrefix = this.text.slice(
      rangeStart,
      Math.min(this.cursor, contentStart),
    );
    const filterSuffix =
      quote &&
      keyEnd > keyStart + 1 &&
      this.text[keyEnd - 1] === quote &&
      this.cursor >= keyEnd
        ? quote
        : '';
    return { filterPrefix, filterSuffix };
  }

  readHeader() {
    const start = this.offset++;
    const repeated = this.eat('[');
    const close = repeated ? ']]' : ']';
    const pathStart = this.offset;
    let key;
    let keys;
    let closed;
    try {
      keys = this.readKeys(0, (before, from, to, parents) => {
        if (this.atCursor(before, to))
          key = {
            start: from,
            end: to,
            parents: parents.map(({ name }) => name),
          };
      });
      closed = this.eat(close);
      if (!closed) this.fail(`Expected “${close}” to close the table header.`);
    } finally {
      if (key || this.atCursor(start, pathStart)) {
        const afterKey =
          key && /^[ \t]*(\.|\]+)/.exec(this.text.slice(key.end));
        const prefix = afterKey?.[1] === '.';
        const segment = prefix || Boolean(key?.parents.length);
        // Replace a single key within a dotted path. For root headers, include
        // the brackets so that a single-bracket prefix can become a pair.
        const brackets = /^\]*/.exec(this.text.slice(this.offset))[0];
        const rangeStart = segment ? Math.min(key.start, this.cursor) : start;
        this.completion = {
          kind: 'header',
          repeated,
          closed: closed || afterKey?.[1].startsWith(']'),
          segment,
          prefix,
          parents: key?.parents ?? [],
          start: rangeStart,
          end: segment
            ? key.end
            : Math.max(this.cursor, this.offset + brackets.length),
          ...this.keyFilter(rangeStart, key?.start, key?.end),
        };
      }
    }
    const end = this.offset;
    if (this.atCursor(start, end))
      this.hover = {
        header: true,
        path: keys.map(({ name }) => name),
        start,
        end,
      };
    return () => this.openTable(keys, repeated, start, end);
  }

  openTable(keys, repeated, start, end) {
    let parent = this.root;
    const path = [];
    // Stage new ancestors so an invalid header cannot leave partially opened tables.
    const additions = [];
    for (const [index, key] of keys.entries()) {
      const last = index === keys.length - 1;
      const entry = parent.entries.get(key.name);
      let node = entry?.value;
      path.push(key.name);
      if (repeated && last) {
        if (!node) {
          node = { kind: 'array', items: [], repeated: true, start, end };
          additions.push([parent, key, node]);
        }
        if (!node.repeated)
          this.fail(
            'This key cannot be opened as an array of tables.',
            key.start,
            key.end,
          );
        path.push(null);
        this.depth(path.length, key.start);
        parent = table('explicit', start, end);
        node.items.push(parent);
      } else if (node?.repeated && !last) {
        path.push(null);
        parent = node.items.at(-1);
      } else {
        if (!node) {
          node = table(last ? 'explicit' : 'implicitSuper', start, end);
          additions.push([parent, key, node]);
        } else if (
          node.kind !== 'object' ||
          node.state === 'inline' ||
          (last && node.state !== 'implicitSuper')
        ) {
          this.fail(
            'This key cannot be reopened as a table.',
            key.start,
            key.end,
          );
        }
        this.depth(path.length, key.start);
        if (last) Object.assign(node, { state: 'explicit', start, end });
        parent = node;
      }
      this.depth(path.length, key.start);
    }
    for (const [owner, key, value] of additions)
      owner.entries.set(key.name, { ...key, value });
    this.section = parent;
    this.sectionPath = path;
  }

  readAssignment(base, path) {
    const keys = this.readKeys(
      path.length,
      (before, start, end, parents, name) => {
        if (!this.atCursor(before, end)) return;
        const prefix = parents.map((key) => key.name);
        const rangeStart = Math.min(start, this.cursor);
        this.completion = {
          kind: 'key',
          base,
          path,
          parents: prefix,
          start: rangeStart,
          end,
          ...this.keyFilter(rangeStart, start, end),
        };
        if (name !== undefined && this.cursor >= start && this.cursor < end) {
          this.hover = { path: [...path, ...prefix, name], start, end };
        }
      },
    );
    if (!this.eat('=')) this.fail('Expected “=” after the TOML key.');
    const valuePath = [...path, ...keys.map(({ name }) => name)];
    const start = this.offset;
    this.take(whitespace);
    const valueStart = this.offset;
    let value;
    try {
      value = this.readValue(valuePath, start);
    } catch (error) {
      if (error instanceof TomlError) {
        // An incomplete value still establishes that the user supplied the key.
        try {
          this.insert(base, keys, { kind: 'invalid', start, end: start });
        } catch (conflict) {
          if (!(conflict instanceof TomlError)) throw conflict;
        }
        const line = this.lineAt(start);
        if (
          (this.text[valueStart] === '[' || this.text[valueStart] === '{') &&
          error.resumeOffset > this.lineEnd(line)
        ) {
          throw new TomlError(
            error.message,
            valueStart,
            this.lineEnd(line),
            error.resumeOffset,
          );
        }
      }
      throw error;
    }
    return () => this.insert(base, keys, value);
  }

  insert(base, keys, value) {
    const implicit = [];
    let parent = base;
    for (const key of keys.slice(0, -1)) {
      let entry = parent.entries.get(key.name);
      if (!entry) {
        entry = { ...key, value: table('dotted', key.start, key.end) };
        parent.entries.set(key.name, entry);
      }
      parent = entry.value;
      if (parent.state === 'implicitSuper') implicit.push(parent);
      else if (parent.state !== 'dotted')
        this.fail(
          'This key cannot be extended with a dotted key.',
          key.start,
          key.end,
        );
    }
    const key = keys.at(-1);
    if (parent.entries.has(key.name))
      this.fail('Duplicate TOML key.', key.start, key.end);
    for (const node of implicit) node.state = 'dotted';
    parent.entries.set(key.name, { ...key, value });
  }

  readValue(path, before) {
    const start = this.offset;
    this.depth(path.length, start);
    if (this.eat('[')) return this.readArray(path, start);
    if (this.eat('{')) return this.readInlineTable(path, start);
    if (this.at('"') || this.at("'")) {
      const quote = this.text[start];
      let node;
      try {
        node = this.readString(true);
        return node;
      } finally {
        if (!this.text.startsWith(quote.repeat(3), start)) {
          const end = node ? node.end - 1 : this.lineEnd(this.lineAt(start));
          if (this.atCursor(start + 1, end)) {
            this.completion = {
              kind: 'value',
              path,
              start: start + 1,
              end,
              quote,
              closed: !!node,
            };
          }
        }
      }
    }
    let token = this.take(atom);
    if (
      token &&
      date.test(token) &&
      this.at(' ') &&
      /\d/.test(this.text[this.offset + 1] ?? '')
    ) {
      this.offset++;
      token += ` ${this.take(atom)}`;
    }
    if (this.atCursor(before, this.offset)) {
      this.completion = {
        kind: 'value',
        path,
        start: Math.min(start, this.cursor),
        end: token ? this.offset : this.cursor,
      };
    }
    const end = this.offset;
    const scalar = (kind, value) => ({
      kind,
      value,
      start,
      end,
      range: this.range(start, end),
    });
    if (token === undefined) this.fail('Expected a TOML value.');
    if (token === 'true' || token === 'false')
      return scalar('boolean', token === 'true');
    if (integer.test(token)) {
      const normalized = token.replaceAll('_', '');
      const digits = /^0[xob]/.test(normalized)
        ? normalized.slice(2)
        : normalized.replace(/^[+-]/, '');
      if (digits.length > maxIntegerDigits) {
        this.fail('Integer literal exceeds the 4,096-digit limit.', start, end);
      }
      return scalar('integer', BigInt(normalized));
    }
    if (float.test(token)) {
      const value = token.endsWith('inf')
        ? token[0] === '-'
          ? -Infinity
          : Infinity
        : Number(token.replaceAll('_', ''));
      return scalar('float', value);
    }
    if (isDateTime(token)) return scalar('datetime', token);
    this.fail('Invalid TOML value.', start, end);
  }

  readArray(path, start) {
    const items = [];
    const itemPath = [...path, null];
    this.arraySpace();
    while (!this.eat(']')) {
      items.push(this.readValue(itemPath, this.offset));
      this.arraySpace();
      if (this.eat(']')) break;
      if (!this.eat(',')) this.fail('Expected “,” or “]” in the array.');
      this.arraySpace();
    }
    return { kind: 'array', items, start, end: this.offset };
  }

  readInlineTable(path, start) {
    const node = table('inline', start);
    const before = this.offset;
    this.take(whitespace);
    if (this.atCursor(before, this.offset)) {
      this.completion = {
        kind: 'key',
        base: node,
        path,
        start: this.cursor,
        end: this.cursor,
        parents: [],
      };
    }
    if (!this.eat('}')) {
      do {
        this.readAssignment(node, path)();
        this.take(whitespace);
      } while (this.eat(','));
      if (!this.eat('}')) this.fail('Expected “,” or “}” in the inline table.');
    }
    node.end = this.offset;
    return node;
  }
}

export function parseToml(text) {
  const { root, errors } = new TomlDocument(text);
  return { root, errors };
}

const schemaCache = new WeakMap();
const openObject = {};

function resolveSchema(raw) {
  if (!raw) return undefined;
  if (schemaCache.has(raw)) return schemaCache.get(raw);
  let schema = raw;
  if (raw.$ref) {
    const name = raw.$ref.slice('#/definitions/'.length);
    schema = resolveSchema(lakeSchema.definitions[name]);
  } else if (raw.allOf) {
    schema = { ...raw };
    for (const part of raw.allOf.map(resolveSchema)) {
      schema = {
        ...schema,
        ...part,
        properties: { ...schema.properties, ...part.properties },
        required: [...(schema.required ?? []), ...(part.required ?? [])],
      };
    }
  }
  schemaCache.set(raw, schema);
  return schema;
}

function schemaTypes(schema) {
  if (schema.type) return [schema.type].flat();
  return schema.properties || schema.required ? ['object'] : [];
}

const rootSchema = resolveSchema(lakeSchema);

function itemSchema(schema) {
  // Lake uses a single-element draft-04 tuple for all dependency entries.
  return resolveSchema(
    Array.isArray(schema.items) ? schema.items[0] : schema.items,
  );
}

function propertySchema(schema, key) {
  if (schema.properties && Object.hasOwn(schema.properties, key))
    return resolveSchema(schema.properties[key]);
  return schema.additionalProperties
    ? resolveSchema(schema.additionalProperties)
    : schema.properties
      ? undefined
      : openObject;
}

function schemaAt(path, header = false) {
  let schema = rootSchema;
  for (const key of path) {
    if (!schema) break;
    if (header && schemaTypes(schema).includes('array'))
      schema = itemSchema(schema);
    schema =
      schema &&
      (key === null ? itemSchema(schema) : propertySchema(schema, key));
  }
  return schema;
}

function displayKey(key) {
  const plain = key.replace(/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, '');
  const limit = splitsSurrogate(plain, 120) ? 119 : 120;
  return plain.length > limit ? `${plain.slice(0, limit)}…` : plain || '""';
}

export function validateLakefileToml(text) {
  const document = new TomlDocument(text);
  const markers = document.errors;
  if (document.tooLarge) return markers;
  function mark(node, message, severity = 'error') {
    if (markers.length < maxMarkers) {
      markers.push({
        ...document.range(node.start, node.end),
        severity,
        message,
      });
    }
  }
  function validate(node, schema, label, depth) {
    if (markers.length >= maxMarkers || node.kind === 'invalid') return;
    if (depth > maxDepth)
      return mark(node, `TOML exceeds the maximum depth of ${maxDepth}.`);
    const types = schemaTypes(schema);
    const numeric = node.kind === 'integer' || node.kind === 'float';
    if (
      types.length &&
      !types.includes(node.kind) &&
      !(numeric && types.includes('number'))
    ) {
      return mark(node, `${label} must be ${types.join(' or ')}.`);
    }
    if (schema.enum && !schema.enum.includes(node.value)) {
      mark(node, `${label} must be one of: ${schema.enum.join(', ')}.`);
    }
    if (
      numeric &&
      schema.minimum !== undefined &&
      node.value < schema.minimum
    ) {
      mark(node, `${label} must be at least ${schema.minimum}.`);
    }
    if (node.kind === 'array' && schema.items) {
      const item = itemSchema(schema);
      for (const value of node.items) {
        if (markers.length >= maxMarkers) break;
        validate(value, item, `An entry in ${label}`, depth + 1);
      }
    }
    if (node.kind !== 'object') return;
    for (const name of schema.required ?? []) {
      if (!node.entries.has(name))
        mark(node, `Missing required property “${name}”.`);
    }
    if (!schema.properties && !schema.additionalProperties) return;
    for (const [name, entry] of node.entries) {
      if (markers.length >= maxMarkers) break;
      if (entry.value.kind === 'invalid') continue;
      const property = propertySchema(schema, name);
      const key = `“${displayKey(name)}”`;
      if (property) validate(entry.value, property, key, depth + 1);
      else mark(entry, `Unknown Lakefile property ${key}.`, 'warning');
    }
  }
  validate(document.root, rootSchema, 'The Lakefile', 0);
  return markers;
}

function codeSpan(value) {
  let longest = 0;
  for (const match of value.matchAll(/`+/g))
    longest = Math.max(longest, match[0].length);
  const fence = '`'.repeat(longest + 1);
  return `${fence} ${value} ${fence}`;
}

function documentation(label, schema, required = false) {
  const lines = [codeSpan(label)];
  const types = schemaTypes(schema);
  if (types.length) lines.push(`Type: ${types.join(' or ')}`);
  if (required) lines.push('Required');
  if (Object.hasOwn(schema, 'default')) {
    const value = schema.default;
    const display =
      types.includes('boolean') && ['true', 'false'].includes(value)
        ? value
        : JSON.stringify(value);
    lines.push(`Default: ${codeSpan(display)}`);
  }
  if (schema.enum)
    lines.push(`Allowed values: ${schema.enum.map(codeSpan).join(', ')}`);
  if (schema.description) lines.push(schema.description);
  return { value: lines.join('\n\n'), isTrusted: false, supportHtml: false };
}

export function completeLakefileToml(text, line, column) {
  const document = new TomlDocument(text, line, column);
  const context = document.completion;
  if (!context) return [];
  const {
    kind,
    start,
    end,
    parents,
    path,
    filterPrefix = '',
    filterSuffix = '',
  } = context;
  const range = document.range(start, end);
  const item = (
    label,
    schema,
    insertText = label,
    required = false,
    matchName = label,
  ) => {
    const filterText =
      filterPrefix || filterSuffix
        ? `${filterPrefix}${matchName}${filterSuffix}`
        : undefined;
    return {
      kind,
      label,
      range,
      insertText,
      ...(filterText && filterText !== label ? { filterText } : {}),
      documentation: documentation(label, schema, required),
    };
  };

  if (kind === 'value') {
    const schema = schemaAt(path);
    if (!schema) return [];
    const { quote, closed } = context;
    const values =
      schema.enum ??
      (schemaTypes(schema).includes('boolean') ? [true, false] : []);
    return values.flatMap((value) => {
      if (quote && typeof value !== 'string') return [];
      return [
        item(
          String(value),
          schema,
          quote ? `${value}${closed ? '' : quote}` : JSON.stringify(value),
        ),
      ];
    });
  }

  if (kind === 'header') {
    let schema = schemaAt(parents, true);
    if (schema && schemaTypes(schema).includes('array'))
      schema = itemSchema(schema);
    return Object.entries(schema?.properties ?? {}).flatMap(([name, raw]) => {
      const property = resolveSchema(raw);
      const types = schemaTypes(property);
      const repeated =
        types.includes('array') &&
        schemaTypes(itemSchema(property) ?? openObject).includes('object');
      if (context.prefix)
        return repeated || types.includes('object')
          ? [item(name, property, name, false, name)]
          : [];
      if (!(repeated || (!context.repeated && types.includes('object'))))
        return [];
      if (context.segment) {
        if (context.repeated !== repeated) return [];
        const close = repeated ? ']]' : ']';
        return [
          item(
            name,
            property,
            context.closed ? name : `${name}${close}`,
            false,
            name,
          ),
        ];
      }
      const label = repeated ? `[[${name}]]` : `[${name}]`;
      return [item(label, property, label, false, name)];
    });
  }

  const schema = schemaAt([...path, ...parents]);
  let target = context.base;
  for (const parent of parents) target = target?.entries?.get(parent)?.value;
  return Object.entries(schema?.properties ?? {}).flatMap(([name, property]) =>
    target?.entries?.has(name)
      ? []
      : [
          item(
            name,
            resolveSchema(property),
            name,
            schema.required?.includes(name),
            name,
          ),
        ],
  );
}

export function hoverLakefileToml(text, line, column) {
  const document = new TomlDocument(text, line, column);
  const hover = document.hover;
  if (!hover) return undefined;
  const { path, header, start, end } = hover;
  const schema = schemaAt(path, header);
  if (!schema) return undefined;
  const label = displayKey(path.filter((key) => key !== null).join('.'));
  const parent = schemaAt(path.slice(0, -1), header);
  return {
    range: document.range(start, end),
    contents: [
      documentation(label, schema, parent?.required?.includes(path.at(-1))),
    ],
  };
}
