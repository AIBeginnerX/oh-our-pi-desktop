# Right-hand panels

In a wide terminal, the right panel has Workflow, Agents, Savvy, and Files tabs. Assistant
appears as a fifth tab when the connected environment enables the inbox. The rule below the
tabs marks the active view.

## Sub-features

- `savvy-on` `/savvy` shows the Savvy view (`Progress`, `Crew`). Exercised by savvy-progress.
- `workflow-on` `/dag-workflow` shows the Workflow view. Not yet run.
- `files-on` `/files` shows the Files view. Not yet run.
- `assistant-on` `/assistant on` shows the selected account's inbox.

## How to get to it (user POV)

- Slash commands above (each with `on|off`), or Ctrl-G / `/panel` to open and close it. Tab / Shift-Tab or a click on a tab title switches views; the
  Agents view is reached only that way (it has no slash command).

## Driving it with verify-oop-terminal

Preconditions: open thread, pane at least 200 columns (the default of `launch.sh`).

- **Savvy.** `drive.sh say /savvy`, `drive.sh wait "Idle . nothing is running" 10`, `drive.sh cap savvy-open`;
  `pane.py right <cap>.ansi` starts with the tab row and `Progress`.
- **Assistant.** With the inbox enabled and a test account configured through web settings,
  use `drive.sh say "/assistant on"` and check the account and inbox on the right. Use
  `/assistant answer <card-number> <choice-number>` for an open choice card. For text or
  verification cards, expect a hint to answer in the web panel or the app. Use
  `drive.sh say "/assistant off"` to close the view. With the inbox disabled or on an older
  server, the tab is absent.
- **Other views.** Same with the command, then expect the view's own header text on the right.

## Gotchas

- With the pane under 90 columns no right pane is drawn and `pane.py` prints
  `no right pane / Savvy tab on screen`.
- An empty thread shows `No work to draw yet` in Workflow/Agents until an agent uses a tool.
