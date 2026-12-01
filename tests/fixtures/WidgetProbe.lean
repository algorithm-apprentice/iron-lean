import Lean.Widget.Commands
open Lean

@[widget_module]
def executionProbe : Widget.Module where
  javascript := "
    document.documentElement.dataset.ironLeanWidgetProbe = 'executed';
    export default function() { return null; }
  "

show_panel_widgets [executionProbe]
