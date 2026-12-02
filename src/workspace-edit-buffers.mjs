import { SingleModelEditStackElement } from 'monaco-editor/editor/common/model/editStack.js';
import { StandaloneServices } from 'monaco-editor/editor/standalone/browser/standaloneServices.js';
import { IUndoRedoService } from 'monaco-editor/platform/undoRedo/common/undoRedo.js';

export function hasEditHistory(resource) {
  const { past, future } =
    StandaloneServices.get(IUndoRedoService).getElements(resource);
  return past.length > 0 || future.length > 0;
}

export function clearUndoHistory(resource) {
  StandaloneServices.get(IUndoRedoService).removeElements(resource);
}

function pushUndoEntry(history, model, entry, group) {
  if (model.getInitialUndoRedoSnapshot() === null) {
    model._overwriteInitialUndoRedoSnapshot(history.createSnapshot(model.uri));
  }
  history.pushElement(entry, group);
}

export function recordGroupedEOLChange(model, eol, selection, group) {
  const undo = new SingleModelEditStackElement(
    'Normalize Lean line endings',
    'undoredo.textBufferEdit',
    model,
    selection,
  );
  model.setEOL(eol);
  undo.append(model, [], eol, model.getAlternativeVersionId(), selection);
  undo.close();
  pushUndoEntry(StandaloneServices.get(IUndoRedoService), model, undo, group);
}

export function editWorkspaceBuffers(
  targets,
  editor,
  beforeEdit,
  label = 'Lean workspace edit',
) {
  const history = StandaloneServices.get(IUndoRedoService);
  const view = editor.saveViewState();
  const applied = [];
  try {
    for (const [index, { model, edits }] of targets.entries()) {
      beforeEdit?.(index);
      const active = model === editor.getModel();
      const undo = new SingleModelEditStackElement(
        label,
        'undoredo.textBufferEdit',
        model,
        active ? editor.getSelections() : null,
      );
      // These fields are part of the pinned Monaco text model and edit stack.
      // applyEdits keeps existing history until we explicitly register the edit.
      const whitespace = model._trimAutoWhitespaceLines;
      const changes = model
        .applyEdits(edits, true)
        .map(({ textChange }) => textChange);
      model._trimAutoWhitespaceLines = null;
      undo.append(
        model,
        changes.sort((a, b) => a.oldPosition - b.oldPosition),
        model.getEOL() === '\r\n' ? 1 : 0,
        model.getAlternativeVersionId(),
        active ? editor.getSelections() : null,
      );
      applied.push({ model, undo, whitespace });
      undo.close();
    }
  } catch (error) {
    for (const { model, undo, whitespace } of applied.reverse()) {
      undo.undo();
      model._trimAutoWhitespaceLines = whitespace;
    }
    if (view) editor.restoreViewState(view);
    throw error;
  }
  for (const { model, undo } of applied) {
    model.pushStackElement();
    pushUndoEntry(history, model, undo);
  }
}
