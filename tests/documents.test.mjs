import assert from 'node:assert/strict';
import test from 'node:test';
import { Documents } from '../src/documents.mjs';
import { leanSavePlan } from '../src/lean-save.mjs';

const source = {
  uri: 'file:///project/Proof.lean',
  relative: 'Proof.lean',
  text: 'one',
  revision: 'r1',
};

test('a second Save can restore the old baseline while the first Save is in flight', async () => {
  const documents = new Documents();
  const document = documents.open(source);
  const first = Promise.withResolvers();
  documents.edit(document, 'two');
  const writing = documents.save(document, () => first.promise);
  documents.edit(document, 'one');
  assert.equal(documents.canSave(document), true);
  const restoring = documents.save(document, async ({ text, revision }) => {
    assert.equal(text, 'one');
    assert.equal(revision, 'r2');
    return 'r3';
  });
  first.resolve('r2');
  await Promise.all([writing, restoring]);
  assert.equal(documents.dirty(document), false);
});

test('a saved snapshot advances the baseline without hiding newer edits', async () => {
  const documents = new Documents();
  const document = documents.open(source);
  documents.edit(document, 'two');
  const first = Promise.withResolvers();
  const started = Promise.withResolvers();
  const save = documents.save(document, (snapshot) => {
    started.resolve(snapshot);
    return first.promise;
  });
  assert.equal((await started.promise).text, 'two');
  documents.edit(document, 'three');
  const next = documents.save(document, async (snapshot) => {
    assert.equal(snapshot.revision, 'r2');
    assert.equal(snapshot.text, 'three');
    return 'r3';
  });
  first.resolve('r2');
  await save;
  await next;
  assert.equal(documents.dirty(document), false);
  documents.edit(document, 'four');
  const finishing = Promise.withResolvers();
  const pending = documents.save(document, () => finishing.promise);
  documents.edit(document, 'five');
  finishing.resolve('r4');
  await pending;
  assert.equal(documents.dirty(document), true);
});

test('wire versions and instances do not repeat across close and reopen', () => {
  const documents = new Documents();
  const initial = documents.open(source);
  assert.equal(documents.open(source), initial);
  documents.edit(initial, 'two');
  const previous = initial.wireVersion;
  documents.close(initial);
  const reopened = documents.open(source);
  assert.notEqual(initial, reopened);
  assert.ok(reopened.wireVersion > previous);
  assert.equal(documents.match(source.uri, previous), undefined);
  assert.equal(documents.match(source.uri, undefined), undefined);
  assert.equal(documents.match(source.uri, reopened.wireVersion), reopened);
});

test('Lean save plans trim only horizontal line endings and keep one LF on nonempty text', () => {
  const plan = leanSavePlan('  one \t\r\n  two\r\n \r\n');
  assert.equal(plan.text, '  one\n  two\n');
  assert.deepEqual(plan.mapPosition({ lineNumber: 1, column: 8 }), {
    lineNumber: 1,
    column: 6,
  });
  assert.deepEqual(plan.mapPosition({ lineNumber: 4, column: 1 }), {
    lineNumber: 3,
    column: 1,
  });
  assert.equal(leanSavePlan('old').text, 'old\n');
  assert.equal(leanSavePlan(' \t\r\n\r\n').text, '');
  assert.equal(leanSavePlan('x \u2028').text, 'x \u2028\n');
});

test('a dirty snapshot that normalizes to its baseline still checks the disk revision', async () => {
  const documents = new Documents();
  const document = documents.open({ ...source, text: 'one\n' });
  documents.edit(document, 'one  \n');
  await assert.rejects(
    documents.save(
      document,
      async ({ text, revision }) => {
        assert.equal(text, 'one\n');
        assert.equal(revision, 'r1');
        throw new Error('conflicting disk revision');
      },
      {
        format: (text) => leanSavePlan(text).text,
        apply: () => assert.fail('failed writes must not normalize the buffer'),
      },
    ),
    /conflicting disk revision/,
  );
  assert.equal(document.text, 'one  \n');
  assert.equal(document.savedText, 'one\n');
});

test('normalization runs inside the save job and returns only its own version', async () => {
  const documents = new Documents();
  const document = documents.open(source);
  documents.edit(document, 'two  ');
  const start = document.wireVersion;
  const clean = {
    format: (text) => leanSavePlan(text).text,
    apply(text) {
      assert.equal(document.savedText, text);
      assert.ok(document.saving);
      documents.edit(document, text);
      return document.wireVersion;
    },
  };
  assert.ok(
    (await documents.save(
      document,
      async ({ text }) => {
        assert.equal(text, 'two\n');
        return 'r2';
      },
      clean,
    )) > start,
  );
  assert.equal(documents.dirty(document), false);
  const hold = Promise.withResolvers();
  documents.edit(document, 'three  ');
  const pending = documents.save(document, () => hold.promise, clean);
  documents.edit(document, 'newer  ');
  hold.resolve('r3');
  assert.equal(await pending, undefined);
  assert.equal(document.savedText, 'three\n');
  assert.equal(document.text, 'newer  ');
  assert.equal(documents.dirty(document), true);
});

test('tracks normalized display alongside exact disk bytes for mixed line endings and BOMs', async () => {
  const documents = new Documents();
  const raw = '\ufeffname = "App"\r\ndefaultTargets = ["App"]\n';
  const display = 'name = "App"\ndefaultTargets = ["App"]\n';
  const document = documents.open(
    {
      uri: 'file:///project/lakefile.toml',
      relative: 'lakefile.toml',
      text: raw,
      revision: 'r1',
    },
    display,
  );
  assert.equal(documents.dirty(document), false);
  assert.equal(document.savedText, raw);

  // Edit then undo back to admitted display: stays clean and save does not write.
  documents.edit(document, `${display}# draft\n`);
  assert.equal(documents.dirty(document), true);
  documents.edit(document, display);
  assert.equal(documents.dirty(document), false);
  let writes = 0;
  await documents.save(document, async () => {
    writes++;
    return 'r2';
  });
  assert.equal(writes, 0);
  assert.equal(document.savedText, raw);

  // Save changed text B preserving BOM, then undo back to A -> dirty.
  const changed = `${display}# saved\n`;
  documents.edit(document, changed);
  assert.equal(documents.dirty(document), true);
  await documents.save(
    document,
    async ({ text, revision }) => {
      assert.equal(revision, 'r1');
      assert.equal(text, `\ufeff${changed}`);
      writes++;
      return 'r2';
    },
    {
      format: (text) => `\ufeff${text}`,
      display: (_text, original) => original,
    },
  );
  assert.equal(writes, 1);
  assert.equal(documents.dirty(document), false);
  assert.equal(document.savedText, `\ufeff${changed}`);

  documents.edit(document, display);
  assert.equal(documents.dirty(document), true);
  documents.edit(document, changed);
  assert.equal(documents.dirty(document), false);
});
