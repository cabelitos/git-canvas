# Select Files, Fetch and Colored Code Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the owner tick files to commit, run `git fetch`, and read colored code in Git Canvas.

**Architecture:** Ticks are git's own staging area, so `Repo.stage` and `Repo.unstage` stay as they are and only the page changes. Fetch is one new `Repo` method behind the existing write route. Coloring runs on the server, which sends each line as pieces of text with a color group, so the page still inserts repository text only as text.

**Tech Stack:** Node 20.10+, `node:test`, browser modules without a build step, highlight.js 11.13.0 copied into the extension.

**Spec:** [`../specs/2026-12-25-select-fetch-color-design.md`](../specs/2026-12-25-select-fetch-color-design.md)

## Global Constraints

- No install and no build step. The extension folder must work when copied elsewhere, so it has no `package.json` and its library file ends in `.mjs`.
- Repository text reaches the page as text, never as markup. The content security policy does not change.
- Files over 512 KB, conflicts and binary files stay plain.
- No new agent actions.
- The owner wants the result left uncommitted, so there are no commit steps.

## Review Focus

1. A ticked file is edited again: the box becomes a dash and the new edits stay out of the commit. (Task 3)
2. Code that contains `<`, `&` or quotes: the pieces join to exactly the original line. (Task 1)
3. A hunk that starts inside a long comment: it is colored as a comment. (Task 1)
4. A file with Windows line endings: colored, with its text unchanged. (Task 1)
5. An unreachable remote: fetch fails with git's message, and committing works while a fetch is still running. (Task 2)

---

### Task 1: Colored code

**Files:**
- Create: `.github/extensions/git-canvas/lib/vendor/highlight.mjs` (`es/highlight.min.js` from `@highlightjs/cdn-assets@11.13.0`, unchanged), `lib/vendor/highlight.LICENSE`, `lib/color.mjs`
- Modify: `lib/git.mjs` (`diff`), `web/file-card.js`, `web/styles.css`
- Test: `test/color.test.js`, `test/git.test.js`

**Interfaces:**
- Produces: `hasColors(path: string): boolean`, and `colorLines(lines: string[], path: string): [group: string, text: string][][] | null`, one entry per line, `null` when the type is unknown or the text is over 512 KB. Groups are `comment`, `keyword`, `string`, `number`, `title`, `attr` and `""`.
- Produces: diff lines gain an optional `parts` in that form.

- [x] Write failing tests for `colorLines`: a template string over two lines is `string` on both; `a < b && "<i>"` joins back to itself; `.xyz` and oversized text return `null`; `Makefile`, `.tsx` and `.bashrc` are recognized.
- [x] Write failing tests for `Repo.diff`: a hunk starting inside a block comment is `comment`; a CRLF file is colored and keeps its text; a conflict has no `parts`.
- [x] Run `node --test test/color.test.js test/git.test.js` and see them fail for the missing feature.
- [x] Implement `colorLines` by reading highlight.js's documented HTML output back into pieces, splitting at newlines.
- [x] In `Repo.diff`, read the same diff again with full context (`-U` larger than any file), color each side, and attach `parts` by line number where the text matches exactly.
- [x] Draw `parts` as spans in `FileCard`, with a light and a dark palette that has at least 4.5:1 contrast on plain, added and removed lines.
- [x] Run the tests again and see them pass.

### Task 2: Fetch

**Files:**
- Modify: `lib/git.mjs`, `lib/panel.mjs` (`state`), `lib/server.mjs` (`WRITES`), `web/index.html`, `web/app.js`
- Test: `test/git.test.js`, `test/server.test.js`

**Interfaces:**
- Produces: `Repo.fetch(): Promise<{ changed: boolean }>`, outside the write queue; `Repo.hasRemote(): Promise<boolean>`; `state().hasRemote`; `POST api/fetch`.

- [x] Write failing tests: fetch brings a new remote commit, reports `changed: true` then `false`, and leaves HEAD, the index and an edited file alone; an unreachable remote rejects with `git_failed` and git's text; a commit finishes while a fetch is held open; `POST api/fetch` works and `state().hasRemote` follows the remote.
- [x] Run them and see them fail for the missing feature.
- [x] Implement with `git fetch -q`, comparing `refs/remotes` and `refs/tags` before and after.
- [x] Add the button. Notices: "Nothing new to fetch.", "Fetched. main is 2 commits behind origin/main.", "Fetched updates to other branches or tags."
- [x] Run the tests again and see them pass.

### Task 3: Tick files to commit

**Files:**
- Create: `web/changes.js`, `web/lines.js` (which lines a click on a line number selects)
- Modify: `web/detail-view.js`, `web/file-card.js`, `web/app.js`, `web/styles.css`
- Test: `test/changes.test.js`, `test/lines.test.js`

**Interfaces:**
- Produces: `groupChanges(files): { conflicts: File[], rows: Row[] }`, where a `Row` is `{ path, oldPath?, status, added, deleted, binary, ticked: true | false | "mixed", parts: File[] }`, sorted by path, staged part first.
- Produces: `keepSelection(selection, files)`, which returns the same object when it still applies, or one without the file, area or lines that are gone.

- [x] Write failing tests: one row per path in path order; `ticked` for staged, unstaged, untracked and both; counts are added up; conflicts are separate; `keepSelection` drops lines when their area is gone and the file when it is no longer changed.
- [x] Run them and see them fail for the missing module.
- [x] Implement both functions.
- [x] Give `FileCard` an optional checkbox and several diffs under "In the commit" and "Not in the commit". Picking lines reports the area they belong to.
- [x] Rebuild the changes view: conflicts, "Select all" and the list, then the message and "Commit 2 files to main", which stays visible while the list scrolls. A tick shows at once, and Commit waits until it is saved.
- [x] Run `npm test` and see everything pass.

### Task 4: Check it and describe it

- [x] Update `README.md` and the first spec where they say there is no fetch, no dependency, or that files are staged with buttons.
- [x] Drive the panel in a real browser on a temporary repository with a remote: tick, untick, part-staged file, select all, commit, fetch, light and dark, wide and narrow. No console errors.
- [x] Reload the extension, reopen the canvas in the app, and fetch from the panel's own process to confirm the GitHub sign-in works.
