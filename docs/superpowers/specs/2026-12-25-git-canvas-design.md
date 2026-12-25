# Git Canvas design

Status: built without review. The owner was asleep and asked for the work to go ahead, so every choice below is the builder's call unless it is listed under "What the owner said".

Extended by [Select files, amend, fetch and colored code](2026-12-25-select-fetch-color-design.md), which replaces this document on staging, fetching, coloring and dependencies.

Mockup: [`../mockups/git-canvas.html`](../mockups/git-canvas.html) (static, sample data)

## What the owner said

- Another session made a mockup of a git canvas. Use the brainstorming skill to write the plan and specs, then build it.
- If that session takes too long to reply, make a new mockup and do the job.

The other session lives on the owner's Mac, which stopped responding before it sent anything. **This design does not draw on the original mockup.**

## Intent

A canvas is a side panel in the GitHub Copilot app that both the person and the agent can see and drive. Git Canvas puts the repository's history and working tree in that panel.

An ordinary git client already draws a graph. What a canvas adds is pointing: the agent can mark the commits it is talking about, and the person can select a commit or a few diff lines and ask about exactly those.

## Goals

1. See the commit graph, with branches, tags, HEAD and uncommitted work.
2. Open any commit or changed file and read its diff.
3. Stage, unstage, commit, switch branch and create a branch.
4. Ask Copilot about the current selection without describing it in words.
5. Let the agent select, search and mark commits with a note.
6. Stay current while the agent or a terminal changes the repository.

## Non-goals

- Discard, reset, rebase, merge, stash, fetch, pull and push. They destroy work or touch a remote. The agent can still do them in the shell, where the app's permission prompts apply.
- Conflict resolution, blame, syntax highlighting.
- Any agent action that writes to the repository. Agent writes go through the shell for the same permission reason.

## Failure conditions

- Losing or changing work the person did not ask to change.
- Another web page or local user reading the repository through the panel's local server.
- Slowing down or locking the repository while an agent works in it.

## Approaches

| Approach | For | Against |
|---|---|---|
| **A. Extension with no dependencies and no build step (chosen)** | Runs straight from `.github/extensions`; copying one folder installs it anywhere; nothing to compile or audit | UI code is written by hand |
| B. Extension with React and a bundler | Familiar components | Needs committed build output or an install step before the app can load it |
| C. Standalone web app or desktop client | Not tied to the app | Loses the shared surface with the agent, which is the point |

A small standalone launcher is kept from C, because it lets the UI run in any browser for development.

## Structure

```
.github/extensions/git-canvas/
  extension.json    canvas and action declarations, so the app lists it without starting it
  extension.mjs     connects the declarations to the server and the session
  serve.mjs         opens the same UI in a browser, without Copilot
  lib/parse.mjs     git output to objects (pure)
  lib/git.mjs       runs git; one Repo object per repository
  lib/panel.mjs     one open panel: shared view state, agent actions, change watching
  lib/server.mjs    local HTTP server and live events
  web/graph.js      commits to lanes (pure)
  web/*.js, css     the panel
test/               node:test suites using temporary repositories
```

**Shared view state.** The server holds the selection, search and marks for each open panel. The person and the agent both change that one object, and every change is broadcast. This is what lets `get_state` report what the person is looking at.

**Live updates.** While a panel is connected, the server compares a fingerprint of refs, status and changed-file timestamps. It waits at least 2 seconds between checks, and at least ten times as long as the last check took, so large repositories are not hammered. Reads run with `GIT_OPTIONAL_LOCKS=0` so they never contend with the agent's git commands.

## Behaviour

- **Graph.** Topological order, 300 commits at a time, more on scroll. Finding one commit loads up to 100,000. Lanes past the eleventh share a column. Uncommitted changes are drawn as the first node, attached to HEAD. Only visible rows are in the DOM.
- **Search.** Matches message, author or SHA prefix across the whole history in scope, not only loaded commits. Non-matches dim so the graph stays readable.
- **Commit detail.** Compared with the first parent. Diffs load when a file is opened and are cut at 3,000 lines with a visible notice.
- **Changes.** Conflicts, staged and unstaged sections. Committing uses the staged files only and runs the repository's hooks. The agent may be staging files at the same moment, so a commit is refused if the staged content or the branch is no longer what the panel showed.
- **Switch branch.** Uses `git switch --no-overwrite-ignore`, so git refuses if it would overwrite work, including ignored files such as `.env`, which plain `git switch` replaces silently. The refusal is shown as git wrote it.
- **Ask.** Sends the question with the SHA, path and line numbers. File contents and commit text are not pasted in; the agent reads them itself. Hidden when no session is attached.
- **Layout.** Graph above detail in a narrow panel, side by side from 880px. Follows the app's theme tokens in light and dark.

### Agent actions

| Action | Effect |
|---|---|
| `get_state` | Branch, change counts, the person's selection, search and marks |
| `select_commit` | Opens a commit in the panel, optionally at a file |
| `show_changes` | Opens uncommitted changes, optionally at a file |
| `search_commits` | Runs a search in the panel and returns the matches |
| `mark_commits` | Highlights commits, each with an optional note, under a title |
| `clear_marks` | Removes the highlights |

## Security

- The server listens on 127.0.0.1 only. Every panel has a random 192-bit path, which other pages and local users cannot guess, and the page never sends it as a referrer. Data requests that a browser labels as coming from another site are refused. The `Host` header is deliberately not checked, because sessions on a remote host may reach the panel through a proxy.
- Git is run with an argument list, never a shell string. Refs are resolved to SHAs first, paths are passed literally after `--`, and external diff and text-conversion programs are disabled.
- A path is staged, unstaged or read as untracked only if git itself reports it in that state.
- The page's content security policy allows only its own scripts and connections. Repository text is always inserted as text.

## Open questions for the owner

1. Does this match the original mockup's intent? If not, that mockup wins.
2. Should pull and push be added behind a confirmation?
