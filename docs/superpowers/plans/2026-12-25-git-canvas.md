# Git Canvas implementation plan

Spec: [`../specs/2026-12-25-git-canvas-design.md`](../specs/2026-12-25-git-canvas-design.md)

Every task writes its tests first, sees them fail, then makes them pass with `npm test`. No dependencies are added.

## 1. Lane layout: `web/graph.js`

`layoutGraph(commits)` takes `[{ sha, parents }]`, newest first, and returns one row per commit: `{ lane, color, width, segments: [{ from, to, half, color }] }`.

Tests: linear history; branch and merge; two tips sharing a parent; a merge whose second parent already has a lane; octopus merge; unrelated roots; a parent that is not loaded yet; a freed lane is reused.

## 2. Parsers: `lib/parse.mjs`

`parseLog`, `parseRefs`, `parseStatus`, `parseChanges` (raw + numstat), `parseDiff`.

Tests: names with spaces, newlines and non-ASCII characters; renames; binary files; conflicts; combined diffs; "no newline at end of file"; truncation.

## 3. Repository access: `lib/git.mjs`

`openRepo(path)` returns an object with `info`, `log`, `commit`, `status`, `diff`, `search`, `stage`, `unstage`, `commitStaged`, `switchBranch`, `createBranch`, `resolve` and `fingerprint`.

Tests, against temporary repositories: empty repository; root commit; merge commit; rename; untracked file; stage and unstage before the first commit; commit message with leading dashes; refusal to overwrite work on switch, ignored files included; refusal to commit anything the panel did not show; option-like refs and paths outside the repository are rejected.

## 4. Panel and server: `lib/panel.mjs`, `lib/server.mjs`

`Panel` holds one open panel's repository, view state and agent actions, and watches for changes while someone is looking. `createCanvasServer()` returns `{ open(id, options), close(id), stop() }` and gives each panel its own secret path and event stream.

Tests: a wrong token or cross-site request is refused; writes need JSON; view changes reach the event stream; an outside change to the repository produces a `repo` event; marks reject unknown commits; ask describes the selection and is unavailable without a session.

## 5. Panel: `web/`

`index.html`, `styles.css`, `dom.js`, `format.js`, `theme.js`, `api.js`, `graph-view.js`, `file-card.js`, `detail-view.js`, `app.js`. Styles come from the mockup.

Checked in a browser at 560px and 1200px, in light and dark, with keyboard only, and with an empty repository, a folder that is not a repository, and a long history.

## 6. Extension: `extension.json`, `extension.mjs`, `serve.mjs`

Test: every declared action has a handler and every handler is declared.

Checked in the real Copilot runtime: the canvas is discovered, opens, serves its page, and each action works.

## 7. README

What it does, how to use it in this repository and in others, development commands, limits.
