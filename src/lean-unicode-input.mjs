import unicode from '@leanprover/unicode-input';
import {
  defaultUnicodePreferences,
  validateUnicodePreferences,
} from './unicode-preferences.mjs';

const { AbbreviationProvider, AbbreviationRewriter, Range } = unicode;

function remapOffset(offset, changes) {
  let delta = 0;
  for (const { range, newText } of changes) {
    if (offset <= range.offset) break;
    if (offset < range.offset + range.length) {
      return (
        range.offset + delta + Math.min(offset - range.offset, newText.length)
      );
    }
    delta += newText.length - range.length;
  }
  return offset + delta;
}

export function bindLeanUnicodeInput(
  editor,
  onAvailability,
  report,
  eagerReplacementEnabled = true,
) {
  let preferences = { ...defaultUnicodePreferences(), eagerReplacementEnabled };
  const providers = new Map();
  function providerFor(eol) {
    if (!providers.has(eol)) {
      providers.set(
        eol,
        new AbbreviationProvider({
          abbreviationCharacter: preferences.leader,
          customTranslations: Object.fromEntries(
            Object.entries(preferences.customTranslations).map(
              ([name, text]) => [name, text.replace(/\r\n|\r|\n/g, eol)],
            ),
          ),
          eagerReplacementEnabled: preferences.eagerReplacementEnabled,
        }),
      );
    }
    return providers.get(eol);
  }
  let eligibleModel;
  let session;
  let composing = false;
  let available = false;
  let tracking = false;

  const owns = (owner) =>
    Boolean(
      owner &&
        session === owner &&
        editor.getModel() === owner.model &&
        !composing,
    );
  const canConvert = () =>
    owns(session) &&
    [...session.rewriter.getTrackedAbbreviations()].some(
      (item) => item.matchingSymbol,
    );
  const publish = () => {
    const next = canConvert();
    const tracked =
      owns(session) && session.rewriter.getTrackedAbbreviations().size > 0;
    if (available !== next || tracking !== tracked) {
      available = next;
      tracking = tracked;
      onAvailability(next, tracked);
    }
  };
  const readSelections = (owner) =>
    (editor.getSelections() ?? []).map((selection) => {
      const anchor = owner.model.getOffsetAt({
        lineNumber: selection.selectionStartLineNumber,
        column: selection.selectionStartColumn,
      });
      const active = owner.model.getOffsetAt({
        lineNumber: selection.positionLineNumber,
        column: selection.positionColumn,
      });
      return { anchor, active };
    });
  const asRanges = (selections) =>
    selections.map(
      ({ anchor, active }) =>
        new Range(Math.min(anchor, active), Math.abs(active - anchor)),
    );
  const editorRange = (model, range) => {
    const start = model.getPositionAt(range.offset);
    const end = model.getPositionAt(range.offset + range.length);
    return {
      startLineNumber: start.lineNumber,
      startColumn: start.column,
      endLineNumber: end.lineNumber,
      endColumn: end.column,
    };
  };

  function reset() {
    if (
      !eligibleModel ||
      composing ||
      !preferences.enabled ||
      !preferences.languages.includes(eligibleModel.getLanguageId())
    ) {
      session = undefined;
      publish();
      return;
    }
    const owner = {
      model: eligibleModel,
      eol: eligibleModel.getEOL(),
      tail: Promise.resolve(),
      selectionRevision: 0,
      replacing: false,
    };
    const provider = providerFor(owner.eol);
    owner.rewriter = new AbbreviationRewriter(provider.config, provider, {
      selectionMoveMode: () => ({ kind: 'MoveAllSelections' }),
      collectSelections: () => asRanges(owner.plan?.before ?? []),
      setSelections(selections) {
        if (owner.plan) owner.plan.after = selections;
      },
      async replaceAbbreviations(changes) {
        if (!owns(owner) || !owner.plan) return false;
        // Ask the upstream rewriter to plan the selections before committing the edit.
        owner.plan.changes = changes;
        return true;
      },
    });
    session = owner;
    publish();
  }

  async function perform(owner, operation) {
    if (!owns(owner)) return;
    const plan = {
      before: readSelections(owner),
      version: owner.model.getVersionId(),
      selection: owner.selectionRevision,
    };
    owner.plan = plan;
    try {
      await operation(owner.rewriter);
      if (!owns(owner) || !plan.changes?.length) return;
      if (
        owner.model.getVersionId() !== plan.version ||
        owner.selectionRevision !== plan.selection ||
        plan.after?.length !== plan.before.length
      ) {
        reset();
        return;
      }
      const edits = plan.changes.map(({ range, newText: text }) => ({
        range: editorRange(owner.model, range),
        text,
      }));
      owner.replacing = true;
      editor.pushUndoStop();
      const applied = editor.executeEdits('lean-unicode-input', edits, () =>
        plan.before.map(({ anchor, active }, index) => {
          const caret = plan.after[index].offset;
          const from =
            anchor === active ? caret : remapOffset(anchor, plan.changes);
          const to =
            anchor === active ? caret : remapOffset(active, plan.changes);
          const range = editorRange(
            owner.model,
            new Range(Math.min(from, to), Math.abs(to - from)),
          );
          const anchorPosition = owner.model.getPositionAt(from);
          const activePosition = owner.model.getPositionAt(to);
          return {
            ...range,
            selectionStartLineNumber: anchorPosition.lineNumber,
            selectionStartColumn: anchorPosition.column,
            positionLineNumber: activePosition.lineNumber,
            positionColumn: activePosition.column,
          };
        }),
      );
      if (applied && owns(owner)) editor.pushUndoStop();
      else if (owns(owner)) reset();
    } catch (error) {
      if (owns(owner)) reset();
      report(
        `Lean Unicode input failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      owner.plan = undefined;
      owner.replacing = false;
      publish();
    }
  }

  function enqueue(owner, operation) {
    if (!owns(owner)) return Promise.resolve();
    owner.tail = owner.tail.then(() => perform(owner, operation));
    return owner.tail;
  }

  editor.onDidChangeModelContent((event) => {
    const owner = session;
    if (!owns(owner)) return;
    if (
      event.isFlush ||
      event.isUndoing ||
      event.isRedoing ||
      owner.eol !== owner.model.getEOL()
    ) {
      reset();
      return;
    }
    const tracked = owner.rewriter.getTrackedAbbreviations();
    const before = owner.replacing ? new Set(tracked) : undefined;
    owner.rewriter.changeInput(
      event.changes.map(({ rangeOffset, rangeLength, text }) => ({
        range: new Range(rangeOffset, rangeLength),
        newText: text,
      })),
    );
    if (before) {
      // Programmatic replacements move existing ranges but must not start another abbreviation.
      for (const abbreviation of tracked)
        if (!before.has(abbreviation)) tracked.delete(abbreviation);
    }
    publish();
    if (!owner.replacing)
      void enqueue(owner, (rewriter) =>
        rewriter.triggerAbbreviationReplacement(),
      );
  });

  editor.onDidChangeCursorSelection(() => {
    const owner = session;
    if (!owns(owner) || owner.replacing) return;
    owner.selectionRevision++;
    const version = owner.model.getVersionId();
    const selections = readSelections(owner);
    void enqueue(owner, (rewriter) => {
      const current = readSelections(owner);
      if (
        owner.model.getVersionId() !== version ||
        selections.length !== current.length ||
        selections.some(
          (selection, index) =>
            selection.anchor !== current[index].anchor ||
            selection.active !== current[index].active,
        )
      )
        return Promise.resolve();
      return rewriter.changeSelections(asRanges(selections));
    });
  });

  editor.onDidCompositionStart(() => {
    composing = true;
    reset();
  });
  editor.onDidCompositionEnd(() => {
    if (!composing) return;
    composing = false;
    reset();
  });

  return {
    abbreviations: () => providerFor('\n'),
    withoutTracking(operation) {
      session = undefined;
      publish();
      try {
        return operation();
      } finally {
        reset();
      }
    },
    setPreferences(value) {
      preferences = validateUnicodePreferences(value);
      providers.clear();
      reset();
    },
    attach(model) {
      eligibleModel = model;
      reset();
    },
    detach() {
      eligibleModel = undefined;
      composing = false;
      reset();
    },
    canConvert,
    convert: () =>
      enqueue(session, (rewriter) => rewriter.replaceAllTrackedAbbreviations()),
    settled: () => session?.tail ?? Promise.resolve(),
  };
}
