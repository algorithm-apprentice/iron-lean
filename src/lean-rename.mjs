import { IBulkEditService } from 'monaco-editor/editor/browser/services/bulkEditService.js';
import * as monaco from 'monaco-editor/editor/editor.api.js';
import 'monaco-editor/editor/contrib/rename/browser/rename.js';
import { StandaloneServices } from 'monaco-editor/editor/standalone/browser/standaloneServices.js';
import { awaitWithCancellation } from './connection.mjs';
import { editorRangeInModel } from './editor-protocol.mjs';
import { toLspPosition } from './proof-state.mjs';

const stale = 'The Lean source changed. Start Rename Symbol again.';

function cancellationScope(token, timeout) {
  const cancellation = new AbortController();
  const abort = () =>
    cancellation.abort(new DOMException('Rename cancelled.', 'AbortError'));
  const subscription = token.onCancellationRequested(abort);
  if (token.isCancellationRequested) abort();
  return {
    signal: AbortSignal.any([
      cancellation.signal,
      AbortSignal.timeout(timeout),
    ]),
    dispose() {
      subscription.dispose();
      abort();
    },
  };
}

async function waitForIndex(lease, request, signal) {
  await awaitWithCancellation(
    Promise.all(lease.indexDocuments.map(({ pending }) => pending)),
    signal,
  );
  if (!lease.current() || !lease.synchronized()) throw new Error(stale);
  await Promise.all(
    lease.indexDocuments.map(async ({ uri, version }) => {
      for (;;) {
        signal.throwIfAborted();
        if (!lease.current()) throw new Error(stale);
        const attempt = AbortSignal.timeout(1_000);
        try {
          await request(
            lease,
            '$/lean/waitForILeans',
            { uri, version },
            AbortSignal.any([signal, attempt]),
          );
          return;
        } catch (error) {
          if (error !== attempt.reason || signal.aborted) throw error;
        }
      }
    }),
  );
}

export function verifyClosedRename(
  source,
  edits,
  spelling,
  { text, relative },
) {
  const boundary = (character) =>
    !character || /[\s()[\]{},;:=]/u.test(character);
  const unverified = () =>
    new Error(
      `Open ${relative} before retrying Rename Symbol; the original identifier cannot be verified on disk.`,
    );
  // Whitespace can be inside a multiline quoted Lean identifier. A local range
  // cannot establish that boundary when the closed snapshot contains guillemets.
  if (/[«»]/.test(text)) throw unverified();
  for (const {
    range: { start, end },
  } of edits) {
    const line = source.getLineContent(start.line + 1);
    if (
      start.line !== end.line ||
      line.slice(start.character, end.character) !== spelling ||
      !boundary(line[start.character - 1]) ||
      !boundary(line[end.character])
    ) {
      throw unverified();
    }
  }
}

export function bindLeanRename(editor, host) {
  const bulk = StandaloneServices.get(IBulkEditService);
  const apply = bulk.apply.bind(bulk);
  const handoffs = new WeakMap();
  let rename;
  bulk.apply = (edit, options) => {
    const claim = handoffs.get(edit);
    if (!claim) return apply(edit, options);
    handoffs.delete(edit);
    return options?.editor === editor
      ? claim()
      : Promise.resolve({ isApplied: false });
  };

  return (capability) => {
    rename = undefined;
    if (!capability?.prepareProvider) return undefined;
    return monaco.languages.registerRenameProvider('lean4', {
      async resolveRenameLocation(model, position, token) {
        rename = undefined;
        const lease = host.captureForRename(model);
        if (!lease) return { rejectReason: stale };
        const job = { lease, model, position };
        rename = job;
        const current = () => rename === job && lease.current();
        const declined = () =>
          token.isCancellationRequested ? undefined : { rejectReason: stale };
        const scope = cancellationScope(token, 12_000);
        try {
          try {
            await waitForIndex(lease, host.request, scope.signal);
          } catch (error) {
            if (!current() || token.isCancellationRequested) return declined();
            throw new Error(
              error.message === stale
                ? stale
                : 'Lean’s reference index is not ready. Wait for checking to finish and try Rename Symbol again.',
            );
          }
          if (!current() || token.isCancellationRequested) return declined();
          const reply = await host.request(
            lease,
            'textDocument/prepareRename',
            {
              textDocument: { uri: lease.uri },
              position: toLspPosition(position),
            },
            scope.signal,
          );
          if (!current() || token.isCancellationRequested) return declined();
          const range = editorRangeInModel(reply?.range ?? reply, model);
          const text = range && model.getValueInRange(range);
          if (!text)
            return {
              rejectReason: 'Lean cannot rename the symbol at this position.',
            };
          job.spelling = text;
          // WKWebView can defer rendering the stock widget until after its focus timer.
          setTimeout(() => {
            if (rename === job && lease.current()) editor.render(true);
          }, 0);
          return { range, text };
        } catch (error) {
          if (!current() || token.isCancellationRequested) return declined();
          return { rejectReason: error.message };
        } finally {
          scope.dispose();
        }
      },
      async provideRenameEdits(model, position, name, token) {
        const job = rename;
        if (
          !job?.spelling ||
          job.model !== model ||
          !job.position.equals(position) ||
          job.claimed ||
          !job.lease.current()
        ) {
          return { edits: [], rejectReason: stale };
        }
        job.claimed = true;
        if (!name.trim() || /[\r\n]/.test(name))
          return { edits: [], rejectReason: 'Enter a Lean name on one line.' };
        const scope = cancellationScope(token, 12_000);
        const { lease } = job;
        try {
          const reply = await host.request(
            lease,
            'textDocument/rename',
            {
              textDocument: { uri: lease.uri },
              position: toLspPosition(position),
              newName: name,
            },
            scope.signal,
          );
          if (
            rename !== job ||
            !lease.current() ||
            token.isCancellationRequested
          )
            return { edits: [], rejectReason: stale };
          const result = { edits: [] };
          handoffs.set(result, async () => {
            if (
              rename !== job ||
              !lease.current() ||
              token.isCancellationRequested
            )
              return { isApplied: false };
            const origin = {
              ...lease,
              current: (owner) => rename === job && lease.current(owner),
            };
            const applied = await host.run(() =>
              host.applyEdit(origin, reply, { name, spelling: job.spelling }),
            );
            return {
              isApplied: applied === true,
              ariaSummary: applied ? 'Lean rename applied.' : undefined,
            };
          });
          return result;
        } catch (error) {
          return { edits: [], rejectReason: error.message };
        } finally {
          scope.dispose();
        }
      },
    });
  };
}
