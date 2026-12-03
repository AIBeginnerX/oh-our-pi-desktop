# Settings and project overrides

On web and desktop, the "Applying settings for …" sentence at the top of Settings pages picks
the project and environment a change applies to. Pages that only hold device preferences, such as
Appearance, don't show it. They start at **All projects** and **All environments**
and stay selected as you move between categories or search for a setting.

Preferences saved on this device, such as appearance, confirmations and browser profiles, always
show and ignore the selection. Everything else is stored on a server. Choose one environment to
edit its settings, or leave **All environments** to edit every connected environment at once.
Offline environments keep their current values; this is a bulk edit, not a synced global default.

Choose a project to override settings for it on the selected environments. A layers icon beside
each server row's title shows where the value comes from: the built-in default, the environment,
or a project override. Click it to see that chain on every selected environment. An override can
be reset to inherit again. Settings that cannot be overridden by a project are shown read-only
while a project is selected.

When the selected environments disagree, the control shows **Mixed** in place of a value and the
layers icon turns amber. Picking a value applies it to every selected environment.

Changing an environment value never touches a project's own override. When projects override the
setting you are editing, the layers icon counts them and the chain lists each one with its value:
click a project to jump to it, or **Reset all** to make those projects follow the environment
again.

Providers and diagnostics are per machine: they show one environment at a time, the primary
one until you pick another. Scheduled prompts are saved to the one environment you choose for
the project. Every other setting fans out to the selection.

On mobile, open **Settings** and use the filter in its header to choose connected environments
and a project. The filter stays available in server-setting pages. With **All projects** selected,
the **Server settings** categories and auto-settle controls in **Thread behavior** edit the
selected environments' defaults. Choosing a project edits its overrides on the selected
environments. Use **Use defaults** in a page to remove that page's project overrides.
Open **Settings → Projects & threads → Overview** to rename the project across its selected
connected checkouts and see where those checkouts live.
Settings that are environment-wide stay read-only while a project is selected. When selected
targets disagree, a control shows **Mixed** until you choose one value. Appearance, keyboard,
and other phone-only settings ignore the filter.

## Defaults and inheritance

General contains the model and workspace for new threads. Integrations controls agent browser
access. Source Control contains automatic pull, the default pull request merge method and text
generation. The same rows edit environment defaults or project overrides depending on the
project crumb.

The Project category, shown while a project is selected, holds the project's name, icon, actions,
checkouts and removal. Actions belong to a project: editing them creates the project's own list
on each selected environment, and reset returns to the environment's shared list. A project's
`t3.json` actions can be imported there.

You can also import preview configurations from the project's `.claude/launch.json` as ordinary
actions without running them. Each configuration's name, launch command and working folder become
the action's name and command; its URL, or localhost address using its port, becomes the preview
address. Environment variables and automatic port selection are not imported.

Settings a repository can also declare in `t3.json`, such as the workspace for new threads,
resolve in one order: a project override, then the environment setting, then `t3.json`, then the
built-in default. Leave a setting on **Inherit** to let the next tier decide.
Browser access changes apply when an agent session next starts.

New worktrees initialize git submodules recursively. If that step is slow because the repository
declares many nested submodules, set **Submodules** in **Settings → General** (with the project
selected to override it there) to **Top level only** to stop at the ones the repository declares
itself, or **Skip** to leave them for a setup script. It resolves in the same order as the
workspace default: a `"worktreeSubmodules"` value in the `t3.json` of the branch being checked out
applies when the project and environment are both on **Inherit**.

## Scheduled prompts

In **Settings → Project → Scheduled prompts** (**Projects & threads → Overview** on mobile),
choose a project and one environment. Add a prompt with a title and a time of day, then pick
when it repeats: every day, on the days of the week you choose, or once on a date. Times use the
server's local time, and a prompt runs only while that OOP server is running. If the machine
was asleep at that time, the prompt runs when it wakes, unless that is more than an hour late.
Restarting the server does not replay missed runs. Changing an entry to a later time the same
day runs it again that day.

A once-only prompt turns itself off after it runs. If its time passes while the server is down
or asleep for more than an hour, it does not run late; it is turned off and marked as passed.
To use it again, edit it, pick a new date, and turn it back on.

Each run opens a new thread in the project's own checkout and sends the saved prompt. It uses
the project's default model. Its permission mode is the project's default unless you choose one
for the prompt, and that choice can be broader or narrower than the default. A prompt that
needs approval waits for you in its thread, so use a supervised mode only for prompts you
expect to check on.

## Selected checks

Every thread on a server has a **Checks** action in the chat header (in the
overflow menu when the header is narrow). Select up to ten of the project's
actions and run them against that thread's workspace on the server. The run
covers only the selected action commands.

A **passed** result means only this: each selected check exited 0 on its
own, the workspace tree and repository matched at the start and end of that
run, and each recorded process group ended empty. It is a record of that
run — it does not verify the whole task, and the current workspace is not
rechecked afterward. Programs a check started outside its own process group
are not tracked. The panel shows the latest recorded attempt; changed
action commands and newer agent turns are flagged next to it instead of
being silently treated as part of that record.

Run, stop, and recovery actions stay disabled until your permission is
confirmed on that connection; if confirmation fails, the panel offers a
retry. If a previous run's ownership marker needs review, the panel shows
what was recorded and offers a recheck or an explicit acknowledgement;
acknowledging never stops programs and never reruns checks. Stop asks the
server to stop the displayed attempt's process group.

Selected checks require a server version that supports them.

## Project skill candidates

Servers that support them list **Project skill candidates** in a project's
settings. A candidate starts from a **passed** selected-checks record: open
**Checks** in the chat header and choose **Save as skill candidate…**, then
write the six fields yourself. Nothing is generated automatically.

Candidates are inactive: they are never sent to or used by the agent. In the
candidate's detail you can revise it (creating a new, immutable version),
record rights and review judgments against an exact version, withdraw a
judgment, or delete the whole candidate. A judgment is a record made by an
authenticated connection — not a human or legal verification — and recording
one does not make a candidate ready for anything.

## Storage cleanup

Open **Settings → Storage** to enable automatic cleanup on one machine or all connected
environments. Policies are off by default and run on the server at startup, when changed, and
hourly. Offline machines keep their existing policies.

Select a project to set **Automatic worktree cleanup** to **Inherit**, **Off**, or **Custom**.
Inherit follows each machine's rules; Off keeps that project's worktrees until you remove them
manually. Custom applies separate worktree rules to the selected project or checkout. Browser
captures and log retention remain machine-wide.

Worktrees can be removed after a chosen number of inactive days, after merging, or when they
have no commits beyond the default branch. Only OOP-managed worktrees are eligible. Active
sessions, shared worktrees, uncommitted changes, and ignored files other than `node_modules`
prevent removal. Branches and thread history stay; starting another turn recreates the checkout.
Merge cleanup requires the commits to be included in the remote default branch, so squash merges
may need the inactivity rule instead.

Enable **Delete worktrees with deleted threads** to remove safe worktrees after their last
thread is deleted, including archived threads and worktrees left by earlier deletions. The
server waits for sessions and terminals to stop and retries skipped worktrees after restart.
Existing prompts for deleting a worktree manually remain available when this policy is off.

Browser captures and rotated logs have separate retention periods. Expired capture links stop
working. Current logs, message attachments, and browser profiles are kept.

## Project icons

Select the project and open Project to choose an icon, emoji, monogram, or image. The choice applies to
every checkout in the project group and appears on connected clients. Choose **Automatic** to let
OOP detect an icon again.

Choose **Monogram** in the icon picker to set one or two letters or numbers and a color.

When no image is found, web and desktop show a two-character monogram with a color
from the icon palette, derived from the saved project name. For example, `Nebula` becomes `NA`,
`Silver Orchard` becomes `SO`, and `M7 Forge` becomes `M7`.

## Keep the default branch current

In Source Control, enable **Automatically pull** to keep the default-branch checkout up to date
with its configured upstream. Choose an environment to set the default or a project to override it.
On mobile, use **Settings → Source control** to change selected environment defaults or project overrides.

OOP only pulls when it can fast-forward and the checkout has no changed files, untracked files,
or local commits. It skips checkouts on another branch or without an upstream. If a checkout has
local work, resolve it yourself before automatic pulls can resume.
