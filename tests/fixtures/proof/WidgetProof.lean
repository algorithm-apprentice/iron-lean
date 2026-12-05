import Lean

example (P : Prop) (hp : P) : P := by
  exact hp

open Lean Server Widget

@[server_rpc_method]
def ironWidgetsEcho (number : Nat) : RequestM (RequestTask String) :=
  RequestM.asTask do pure s!"Lean answered {number}"

@[widget_module]
def widgetHelper : Widget.Module where
  javascript := "export const label = 'Imported widget helper';"

@[widget_module]
def ironWidget : Widget.Module where
  javascript :=
    "import { label } from 'widget_module:hash," ++ toString widgetHelper.javascriptHash ++ "';\n" ++
    r#"
import * as React from 'react';
import { EditorContext, useRpcSession } from '@leanprover/infoview';

const h = React.createElement;
export default function ({ pos, selectedLocations }) {
  const { api } = React.useContext(EditorContext);
  const session = useRpcSession();
  const [message, setMessage] = React.useState('');
  const position = {line: 0, character: 0};
  const range = {start: position, end: position};
  const edit = (name) => ({range, newText: `-- ${name}\n`});
  const neighbor = (name) => new URL(name, pos.uri).href;
  const button = (name, action) => h('button', { 'data-widget-action': name, onClick: async () => {
    setMessage('');
    try { setMessage(String(await action())); }
    catch (error) { setMessage(String(error.message ?? error)); }
  } }, name);
  return h('section', { className: 'iron-widget-fixture' },
    h('p', { className: 'widget-module-label' }, label),
    h('p', { className: 'widget-selection-count' }, `Selected: ${selectedLocations.length}`),
    h('p', { className: 'widget-action-result' }, message),
    button('RPC', () => session.call('ironWidgetsEcho', 42)),
    button('Copy', () => api.copyToClipboard('ProofWidget clipboard ∀')),
    button('Insert here', () => api.insertText('-- widget here\n', 'here', {textDocument: {uri: pos.uri}, position})),
    button('Insert above', () => api.insertText('-- widget above', 'above', {textDocument: {uri: pos.uri}, position})),
    button('Edit two', () => api.applyEdit({changes: {[pos.uri]: [edit('widget main')], [neighbor('Other.lean')]: [edit('widget other')]}})),
    button('Lake file', () => api.applyEdit({changes: {[neighbor('Lakefile.lean')]: [edit('Lake config')]}})),
    button('Outside', () => api.applyEdit({changes: {[neighbor('../Outside.lean')]: [edit('outside')]}})),
    button('Old version', () => api.applyEdit({documentChanges: [{textDocument: {uri: pos.uri, version: 0}, edits: [edit('old')]}]})),
    button('Unsupported request', () => api.sendClientRequest(pos.uri, 'workspace/executeCommand', {})),
  );
}
"#

show_panel_widgets [ironWidget]

example (P Q : Prop) : P → Q → P ∧ Q := by
  intro hp hq
  constructor
  · exact?
  · exact hq
