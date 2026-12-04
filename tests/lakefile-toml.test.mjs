import assert from 'node:assert/strict';
import test from 'node:test';
import {
  completeLakefileToml,
  hoverLakefileToml,
  parseToml,
  validateLakefileToml,
} from '../src/lakefile-toml.mjs';

test('parses TOML 1.0 syntax with UTF-16 spans, four table states, array-of-tables subtables, and error recovery', () => {
  const sample = [
    '# Comment with 🚀 emoji',
    'name = "MathProject"',
    "version = '0.1.0'",
    'precompileModules = true',
    'keywords = ["math", "lean",]',
    '',
    '[leanOptions]',
    'pp.unicode.fun = true',
    'maxHeartbeats = 200_000',
    'hexVal = 0x10_ff',
    'octVal = 0o755',
    'binVal = 0b1010',
    'floatVal = 1.5e2',
    'infVal = +inf',
    'nanVal = nan',
    'dateVal = 2026-12-05T10:30:00Z',
    'multi = """\nhello \\\n  world"""',
    "litMulti = '''\nraw \\n text'''",
    '',
    '[[lean_lib]]',
    'name = "LibOne"',
    '[lean_lib.leanOptions]',
    'autoImplicit = false',
    '[lean_lib.leanOptions.pp]',
    'all = true',
    '',
    '[[lean_lib]]',
    'name = "LibTwo"',
    '[lean_lib.leanOptions]',
    'autoImplicit = true',
    '',
    '[[require]]',
    'name = "mathlib"',
    'git = { url = "https://github.com/leanprover-community/mathlib4", subDir = "src" }',
  ].join('\r\n');

  const parsed = parseToml(sample);
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.root.entries.get('name').value.value, 'MathProject');
  assert.equal(parsed.root.entries.get('version').value.value, '0.1.0');
  const opts = parsed.root.entries.get('leanOptions').value;
  assert.equal(opts.entries.get('maxHeartbeats').value.kind, 'integer');
  assert.equal(opts.entries.get('maxHeartbeats').value.value, 200000n);
  assert.equal(opts.entries.get('hexVal').value.value, 0x10ffn);
  assert.equal(opts.entries.get('octVal').value.value, 0o755n);
  assert.equal(opts.entries.get('binVal').value.value, 0b1010n);
  assert.equal(opts.entries.get('floatVal').value.kind, 'float');
  assert.equal(opts.entries.get('infVal').value.kind, 'float');
  assert.equal(opts.entries.get('nanVal').value.kind, 'float');
  assert.equal(opts.entries.get('dateVal').value.kind, 'datetime');
  assert.equal(parsed.root.entries.get('lean_lib').value.items.length, 2);
  const lib1Opts = parsed.root.entries
    .get('lean_lib')
    .value.items[0].entries.get('leanOptions').value;
  const lib2Opts = parsed.root.entries
    .get('lean_lib')
    .value.items[1].entries.get('leanOptions').value;
  assert.equal(lib1Opts.entries.get('autoImplicit').value.value, false);
  assert.equal(
    lib1Opts.entries.get('pp').value.entries.get('all').value.value,
    true,
  );
  assert.equal(lib2Opts.entries.get('autoImplicit').value.value, true);

  // UTF-16 columns with supplementary Unicode (🚀 is 2 UTF-16 code units).
  const unicode = 'name = "🚀"\nbuildType = "bad"\n';
  const uniParsed = parseToml(unicode);
  const nameVal = uniParsed.root.entries.get('name').value;
  // "name = " is columns 1..7, opening quote at 8, 🚀 at 9..10, closing quote at 11, endColumn = 12.
  assert.equal(nameVal.range.startLineNumber, 1);
  assert.equal(nameVal.range.startColumn, 8);
  assert.equal(nameVal.range.endColumn, 12);

  // Prototype-key safety (__proto__, constructor, toString).
  const proto = parseToml(
    'name = "App"\n[leanOptions]\n__proto__ = true\nconstructor = "x"\ntoString = 1\n',
  );
  assert.deepEqual(proto.errors, []);
  assert.equal(
    proto.root.entries.get('leanOptions').value.entries.get('__proto__').value
      .value,
    true,
  );

  // Table state violations: dotted table cannot be reopened; inline table cannot be extended;
  // duplicate key rejected; static array cannot be extended by [[...]]; surrogate escape rejected.
  for (const bad of [
    'a.b.c = 1\n[a.b]\nd = 2\n',
    'a = { b = 1 }\n[a]\nc = 2\n',
    'name = "A"\nname = "B"\n',
    'lean_lib = []\n[[lean_lib]]\nname = "X"\n',
    'name = "\\uD800"\n',
    'name = "\\U00110000"\n',
    'x = 01\n',
    'x = +0x10\n',
    'x = { a = 1, }\n',
    'x = { a = 1\nb = 2 }\n',
  ]) {
    assert.ok(parseToml(bad).errors.length > 0, `expected error for:\n${bad}`);
  }

  // Implicit super-table created by [a.b.c] CAN be explicitly opened later by [a.b].
  const implicitSuper = parseToml(
    'name = "A"\n[leanOptions.pp.unicode]\nfun = true\n[leanOptions.pp]\nall = true\n',
  );
  assert.deepEqual(implicitSuper.errors, []);

  // Line/header error recovery retains valid subsequent diagnostics and active section.
  const recovering = validateLakefileToml(
    'name = "App"\n[[lean_lib]]\nbuildType =\nbackend = "rust"\n',
  );
  assert.ok(
    recovering.some((m) => m.severity === 'error' && m.startLineNumber === 3),
  );
  assert.ok(
    recovering.some(
      (m) =>
        m.severity === 'error' &&
        m.startLineNumber === 4 &&
        /backend|enum|one of/i.test(m.message),
    ),
  );

  // Size, depth, and marker count bounds.
  const oversize = validateLakefileToml('a'.repeat(2 * 1024 * 1024 + 10));
  assert.equal(oversize.length, 1);
  assert.equal(oversize[0].severity, 'error');

  const deep = `name = "App"\nmoreLeanArgs = ${'['.repeat(40)}${']'.repeat(40)}\n`;
  const deepMarkers = validateLakefileToml(deep);
  assert.equal(deepMarkers.length, 1);
  assert.equal(deepMarkers[0].severity, 'error');
  assert.match(deepMarkers[0].message, /depth/i);

  const manyErrors = Array.from(
    { length: 300 },
    (_, i) => `unknownKey${i} = 1`,
  ).join('\n');
  assert.ok(
    validateLakefileToml(`name = "App"\n${manyErrors}\n`).length <= 256,
  );
});

test('validates lakefile.toml against pinned Lean 4 v4.36.0 schema', () => {
  // Valid standalone & Mathlib Lakefiles produce zero markers.
  const validStandalone = `name = "Demo"
defaultTargets = ["Demo"]
buildType = "release"
backend = "default"
precompileModules = false

[leanOptions]
pp.unicode.fun = true
maxHeartbeats = 0

[[lean_lib]]
name = "Demo"
globs = ["Demo.*"]

[[lean_exe]]
name = "demo"
root = "Main"
`;
  assert.deepEqual(validateLakefileToml(validStandalone), []);

  const validMathlib = `name = "MathDemo"
defaultTargets = ["MathDemo"]

[leanOptions]
pp.unicode.fun = true
relaxedAutoImplicit = false

[[require]]
name = "mathlib"
scope = "leanprover-community"
rev = "v4.36.0"

[[require]]
name = "localDep"
path = "../local"

[[require]]
name = "gitObjDep"
git = { url = "https://example.com/dep.git", subDir = "pkg" }

[[lean_lib]]
name = "MathDemo"

[lean_lib.leanOptions]
autoImplicit = false

[[input_dir]]
name = "assets"
[input_dir.filter]
extension = ["txt"]
`;
  assert.deepEqual(validateLakefileToml(validMathlib), []);

  // Empty file reports missing required root `name` anchored safely at (1,1,1,1).
  const emptyMarkers = validateLakefileToml('');
  assert.equal(emptyMarkers.length, 1);
  assert.equal(emptyMarkers[0].severity, 'error');
  assert.equal(emptyMarkers[0].startLineNumber, 1);
  assert.equal(emptyMarkers[0].startColumn, 1);
  assert.equal(emptyMarkers[0].endLineNumber, 1);
  assert.equal(emptyMarkers[0].endColumn, 1);

  // Missing required `name` on SECOND [[require]] and SECOND [[lean_lib]] entry (normalized require.items).
  const secondMissing = validateLakefileToml(`name = "App"
[[require]]
name = "first"
git = "https://example.com/a"

[[require]]
git = "https://example.com/b"

[[lean_lib]]
name = "Lib1"

[[lean_lib]]
srcDir = "src"
`);
  const missingNameErrors = secondMissing.filter(
    (m) => m.severity === 'error' && /required.*\bname\b/i.test(m.message),
  );
  assert.equal(missingNameErrors.length, 2);
  assert.equal(missingNameErrors[0].startLineNumber, 6);
  assert.equal(missingNameErrors[1].startLineNumber, 12);

  // Implicit object typing catches non-table array elements and table-vs-array mismatches.
  for (const invalidShape of [
    'name = "App"\nlean_lib = ["not-a-table"]\n',
    'name = "App"\n[lean_lib]\nname = "Bad"\n',
    'name = "App"\n[[leanOptions]]\nfoo = true\n',
  ]) {
    const markers = validateLakefileToml(invalidShape);
    assert.ok(
      markers.some((m) => m.severity === 'error'),
      `expected error for:\n${invalidShape}`,
    );
  }

  // Type mismatches, enum errors, negative integer in leanOptions, float/datetime where disallowed, array item types.
  const badTypes = validateLakefileToml(`name = "App"
defaultTargets = "Proof"
precompileModules = "true"
buildType = "fast"
backend = "rust"
moreLeanArgs = [123]
version = 2026-12-05

[leanOptions]
negVal = -1
fltVal = 1.25
`);
  assert.ok(
    badTypes.filter((m) => m.severity === 'error').length >= 8,
    JSON.stringify(badTypes),
  );

  // Unknown keys and [leanConfig] produce Warnings (not Errors); open objects allow arbitrary keys.
  const warnings = validateLakefileToml(`name = "App"
defaltTargets = ["App"]

[leanConfig]
buildType = "release"

[[lean_libs]]
name = "Oops"

[versionTags]
startsWith = "v"
`);
  assert.ok(
    warnings.every((m) => m.severity === 'warning'),
    JSON.stringify(warnings),
  );
  assert.equal(warnings.length, 3);
});

test('provides context-aware schema completions and safe untrusted Markdown hovers', () => {
  // 1. Header completions (`[` and `[[` and subtable `[lean_lib.`).
  const headerDouble = completeLakefileToml('name = "App"\n[[', 2, 3);
  assert.ok(headerDouble.some((item) => item.label === '[[lean_lib]]'));
  assert.ok(headerDouble.some((item) => item.label === '[[require]]'));
  assert.ok(
    headerDouble.every(
      (item) =>
        item.documentation.isTrusted === false &&
        item.documentation.supportHtml === false,
    ),
  );

  const headerSingle = completeLakefileToml('name = "App"\n[', 2, 2);
  assert.ok(headerSingle.some((item) => item.label === '[leanOptions]'));
  assert.ok(headerSingle.some((item) => item.label === '[[lean_lib]]'));

  const subtableHeader = completeLakefileToml(
    'name = "App"\n[[lean_lib]]\nname = "A"\n[lean_lib.',
    4,
    11,
  );
  assert.ok(subtableHeader.some((item) => item.label === 'leanOptions'));
  assert.ok(subtableHeader.some((item) => item.label === 'moreServerOptions'));

  // 2. Section-scoped key completions omit already-defined keys per array-of-tables entry (including 2nd [[require]]).
  const rootKeys = completeLakefileToml('name = "App"\n', 2, 1);
  assert.ok(!rootKeys.some((item) => item.label === 'name'));
  assert.ok(rootKeys.some((item) => item.label === 'defaultTargets'));
  assert.ok(rootKeys.some((item) => item.label === 'buildType'));

  const secondRequireText = `name = "App"
[[require]]
name = "first"
git = "https://example.com/a"

[[require]]
name = "second"
`;
  const secondRequireKeys = completeLakefileToml(secondRequireText, 8, 1);
  assert.ok(!secondRequireKeys.some((item) => item.label === 'name'));
  assert.ok(secondRequireKeys.some((item) => item.label === 'git'));
  assert.ok(secondRequireKeys.some((item) => item.label === 'rev'));

  // 3. Value completions for enum & boolean keys (unquoted, inside "...", inside '...'), suppressed in comments & non-enum strings.
  const unquotedEnum = completeLakefileToml(
    'name = "App"\nbuildType = ',
    2,
    13,
  );
  assert.ok(unquotedEnum.some((item) => item.insertText === '"release"'));

  const doubleQuotedEnum = completeLakefileToml(
    'name = "App"\nbuildType = ""',
    2,
    14,
  );
  assert.ok(doubleQuotedEnum.some((item) => item.insertText === 'release'));

  const singleQuotedEnum = completeLakefileToml(
    'name = "App"\nbackend = \'\'',
    2,
    12,
  );
  assert.ok(singleQuotedEnum.some((item) => item.insertText === 'llvm'));

  const boolVal = completeLakefileToml(
    'name = "App"\nprecompileModules = ',
    2,
    21,
  );
  assert.deepEqual(boolVal.map((item) => item.label).sort(), ['false', 'true']);

  assert.deepEqual(
    completeLakefileToml('name = "App" # buildType = ', 1, 28),
    [],
  );
  assert.deepEqual(completeLakefileToml('name = "App"', 1, 10), []);

  // 4. Hovers on root keys, headers, 2nd [[require]] keys, dotted leanOptions, and hostile quoted keys.
  const hoverText = `name = "App"
defaultTargets = ["App"]

[[require]]
name = "first"
git = "https://example.com/a"

[[require]]
name = "second"
scope = "leanprover-community"

[leanOptions]
pp.unicode.fun = true
"\`[click](https://evil.example)<img src=x>" = true
`;
  const rootHover = hoverLakefileToml(hoverText, 2, 4);
  assert.ok(rootHover);
  assert.equal(rootHover.contents[0].isTrusted, false);
  assert.equal(rootHover.contents[0].supportHtml, false);
  assert.match(rootHover.contents[0].value, /defaultTargets/);
  assert.match(rootHover.contents[0].value, /targets to build by default/i);

  const headerHover = hoverLakefileToml(hoverText, 8, 5);
  assert.ok(headerHover);
  assert.match(headerHover.contents[0].value, /Dependencies of a package/i);

  const secondReqKeyHover = hoverLakefileToml(hoverText, 10, 3);
  assert.ok(secondReqKeyHover);
  assert.match(secondReqKeyHover.contents[0].value, /Reservoir/i);

  const dottedOptHover = hoverLakefileToml(hoverText, 13, 5);
  assert.ok(dottedOptHover);
  assert.match(dottedOptHover.contents[0].value, /set_option/i);

  // Hostile quoted key cannot break out of inline code fence or inject clickable links/HTML.
  const hostileHover = hoverLakefileToml(hoverText, 14, 10);
  assert.ok(hostileHover);
  assert.equal(hostileHover.contents[0].isTrusted, false);
  assert.equal(hostileHover.contents[0].supportHtml, false);
  assert.ok(hostileHover.contents[0].value.includes('``'));
});

test('completions replace exactly the active header segment, key, or value', () => {
  function accept(sample, label) {
    const lines = sample.split('\n');
    const line = lines.findIndex((text) => text.includes('|'));
    const column = lines[line].indexOf('|') + 1;
    lines[line] = lines[line].replace('|', '');
    const item = completeLakefileToml(lines.join('\n'), line + 1, column).find(
      (candidate) => candidate.label === label,
    );
    assert.ok(item, `${label} in ${sample}`);
    const { startLineNumber, startColumn, endLineNumber, endColumn } =
      item.range;
    assert.equal(startLineNumber, line + 1);
    assert.equal(endLineNumber, line + 1);
    assert.ok(startColumn <= column && column <= endColumn, sample);
    return `${lines[line].slice(0, startColumn - 1)}${item.insertText}${lines[line].slice(endColumn - 1)}`;
  }
  assert.equal(
    accept('  [|] # comment', '[[lean_lib]]'),
    '  [[lean_lib]] # comment',
  );
  assert.equal(accept('[[lean_l|ib]]', '[[lean_lib]]'), '[[lean_lib]]');
  assert.equal(accept('[lean_lib.|]', 'leanOptions'), '[lean_lib.leanOptions]');
  assert.equal(
    accept('[lean_l|.leanOptions]', 'lean_lib'),
    '[lean_lib.leanOptions]',
  );
  assert.equal(
    accept('[lean_lib . leanO|ptions ]', 'leanOptions'),
    '[lean_lib . leanOptions ]',
  );
  assert.equal(
    accept('[lean_lib.leanO|', 'leanOptions'),
    '[lean_lib.leanOptions]',
  );
  assert.equal(
    accept('buildTy|p = "debug"', 'buildType'),
    'buildType = "debug"',
  );
  assert.equal(
    accept('backend = |   # comment', 'llvm'),
    'backend = "llvm"   # comment',
  );
  assert.equal(
    accept('backend = "ll|x" # comment', 'llvm'),
    'backend = "llvm" # comment',
  );
  assert.equal(
    accept("backend = 'll|x' # comment", 'llvm'),
    "backend = 'llvm' # comment",
  );
  assert.equal(accept('backend = "ll|', 'llvm'), 'backend = "llvm"');
  assert.equal(
    accept('precompileModules = fa|e', 'false'),
    'precompileModules = false',
  );
  const inline = completeLakefileToml('lean_lib = [{name = "A", }]', 1, 26).map(
    ({ label }) => label,
  );
  assert.ok(inline.includes('buildType'));
  assert.ok(!inline.includes('name'));
});

test('an unfinished array cannot consume the next table header or anchor its error there', () => {
  const markers = validateLakefileToml(
    'name = "App"\nmoreLeanArgs = [\n[[lean_lib]]\nbackend = "rust"\n',
  );
  assert.ok(
    markers.some((m) => m.startLineNumber === 2 && m.severity === 'error'),
  );
  assert.ok(
    markers.some(
      (m) => m.startLineNumber === 3 && /required.*name/.test(m.message),
    ),
  );
  assert.ok(
    markers.some((m) => m.startLineNumber === 4 && /backend/.test(m.message)),
  );
});

test('recovers after already consumed multiline array values', () => {
  const pairs = `name = "App"\n[leanOptions]\nkeys = [\n  ["value"]\nautoImplicit = 1.5\n`;
  const markers = validateLakefileToml(pairs);
  assert.equal(markers.length, 2);
  assert.ok(
    markers.some(
      (m) => m.startLineNumber === 5 && /autoImplicit/.test(m.message),
    ),
  );
  assert.ok(markers.every((m) => m.severity === 'error'));

  // Quoted-key assignment (including dotted quoted keys) after an unfinished array recovers cleanly.
  const quotedAfterArray =
    'name = "App"\nkeywords = [\n  "word",\n"buildType" = "fast"\n';
  const quotedMarkers = validateLakefileToml(quotedAfterArray);
  assert.equal(quotedMarkers.length, 2, JSON.stringify(quotedMarkers));
  assert.equal(quotedMarkers[0].startLineNumber, 2);
  assert.equal(quotedMarkers[1].startLineNumber, 4);
  assert.match(quotedMarkers[1].message, /buildType/);

  const dottedQuotedAfterArray =
    'name = "App"\n[leanOptions]\nkeys = [\n  "word",\n"pp".all = 1.5\n';
  const dottedMarkers = validateLakefileToml(dottedQuotedAfterArray);
  assert.equal(dottedMarkers.length, 2, JSON.stringify(dottedMarkers));
  assert.equal(dottedMarkers[0].startLineNumber, 3);
  assert.equal(dottedMarkers[1].startLineNumber, 5);
  assert.match(dottedMarkers[1].message, /all/);

  const long = `name = "App"\nkeywords = [\n${'  "line",\n'.repeat(300)}[[lean_lib]]\nbuildType = "unknown"\n`;
  const longMarkers = validateLakefileToml(long);
  assert.equal(longMarkers.length, 3);
  assert.ok(longMarkers.some((m) => /buildType/.test(m.message)));
  assert.ok(hoverLakefileToml(long, 304, 2));
  assert.ok(
    completeLakefileToml(long, 305, 1).some(({ label }) => label === 'name'),
  );

  // Unclosed array at EOF (with or without trailing newline) produces one error without rewinding.
  for (const eof of [
    'name = "App"\nkeywords = [\n  "only",',
    'name = "App"\nkeywords = [\n  "only"\n',
  ]) {
    const eofMarkers = validateLakefileToml(eof);
    assert.equal(eofMarkers.length, 1, JSON.stringify(eofMarkers));
    assert.equal(eofMarkers[0].startLineNumber, 2);
  }
});

test('bounds integer conversion while retaining exact signed 64-bit values', () => {
  const atLimit = parseToml(
    `dec = +${'9'.repeat(4096)}\nhex = 0x${'f'.repeat(4096)}\n`,
  );
  assert.deepEqual(atLimit.errors, []);
  assert.equal(atLimit.root.entries.get('dec').value.kind, 'integer');
  assert.equal(atLimit.root.entries.get('hex').value.kind, 'integer');

  const overLimit = validateLakefileToml(
    `name = "App"\n[leanOptions]\noverDec = ${'9'.repeat(4097)}\noverHex = 0x${'f'.repeat(4097)}\nnext = -1\n`,
  );
  assert.equal(overLimit.length, 3);
  assert.match(overLimit[0].message, /4,096/);
  assert.equal(overLimit[0].startLineNumber, 3);
  assert.match(overLimit[1].message, /4,096/);
  assert.equal(overLimit[1].startLineNumber, 4);
  assert.equal(overLimit[2].startLineNumber, 5);

  const options = `name = "App"\n[leanOptions]\nlimit = ${'9'.repeat(500_000)}\nnext = -1\n`;
  const markers = validateLakefileToml(options);
  assert.equal(markers.length, 2);
  assert.match(markers[0].message, /integer.*4,096/i);
  assert.equal(markers[0].startLineNumber, 3);
  assert.equal(markers[1].startLineNumber, 4);
  const { root, errors } = parseToml(
    'min = -9223372036854775808\nmax = 0x7fff_ffff_ffff_ffff\n',
  );
  assert.deepEqual(errors, []);
  assert.equal(root.entries.get('min').value.value, -9223372036854775808n);
  assert.equal(root.entries.get('max').value.value, 9223372036854775807n);
});

test('header and key completions preserve Monaco filterText for whitespace and quotes', () => {
  function verifyFilter(sample, label, expected) {
    const lines = sample.split('\n');
    const line = lines.findIndex((text) => text.includes('|'));
    const column = lines[line].indexOf('|') + 1;
    lines[line] = lines[line].replace('|', '');
    const item = completeLakefileToml(lines.join('\n'), line + 1, column).find(
      (candidate) => candidate.label === label,
    );
    assert.ok(item, `${label} in ${sample}`);
    const typed = lines[line].slice(item.range.startColumn - 1, column - 1);
    const haystack = (item.filterText ?? item.label).toLowerCase();
    let pos = 0;
    for (const ch of typed.toLowerCase()) {
      pos = haystack.indexOf(ch, pos);
      assert.notEqual(
        pos,
        -1,
        `expected filterText "${item.filterText ?? item.label}" to match typed "${typed}"`,
      );
      pos++;
    }
    const applied = `${lines[line].slice(0, item.range.startColumn - 1)}${item.insertText}${lines[line].slice(item.range.endColumn - 1)}`;
    assert.equal(applied, expected);
  }
  verifyFilter('[ lean_l|]', '[[lean_lib]]', '[[lean_lib]]');
  verifyFilter('["lean_l|"]', '[[lean_lib]]', '[[lean_lib]]');
  verifyFilter('[ "lean_l|" ]', '[[lean_lib]]', '[[lean_lib]]');
  verifyFilter("[ 'lean_l|']", '[[lean_lib]]', '[[lean_lib]]');
  verifyFilter(
    '[lean_lib . "leanO|"]',
    'leanOptions',
    '[lean_lib . leanOptions]',
  );
  verifyFilter('"buildT|"', 'buildType', 'buildType');
});

test('inline tables allow line breaks within values and reject them between entries', () => {
  assert.deepEqual(
    parseToml(
      'table = { values = [\n  1,\n  2\n], note = """\nfirst\nsecond""" }\n',
    ).errors,
    [],
  );
  assert.ok(parseToml('table = { first = 1,\n  second = 2 }\n').errors.length);
});
