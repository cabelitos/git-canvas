# Select files, amend, fetch and colored code

Status: approved by the owner on 2026-12-25. Amend was added the same day at the owner's request. Extends [the Git Canvas design](2026-12-25-git-canvas-design.md) and replaces it where they differ.

## Intent

The owner asked: "allow me to select files to be commited", "allow me to git fetch", and "the code should be colored", probably with a library. The aim, as we read it, is to review and commit an agent's work without leaving the app.

## Goals

1. Choose which changed files go into a commit with checkboxes.
2. Run `git fetch` from the panel and see the result in the graph.
3. Color code in every diff.
4. Amend the last commit.

## Non-goals

- Rebase, push, pull and comment threads on lines. The owner has asked for rebase and line comments before, but left them out of this change.
- Picking single lines or hunks to commit.

## Failure conditions

- A commit contains something that was not ticked when the person pressed Commit.
- Fetch changes a file, a local branch or the index, or hangs waiting for a password nobody can see.
- Repository text is inserted into the page as markup.

## Approaches

| Choice | Picked | Not picked |
|---|---|---|
| What a tick means | **The file is staged in git.** The person, the agent and the terminal share one selection, and part-staged files stay that way. Files start unticked. | A list kept in the panel, with files starting ticked. Quicker for committing everything, but it ignores what is already staged and sweeps in stray files. |
| Library | **highlight.js 11.13.0**, BSD-3-Clause. One 138 KB file with 36 languages, copied into the extension. | Shiki. VS Code's grammars, but 9.5 MB of them and a build step. |
| What gets colored | **The whole file, then the changed lines are shown.** | Only the visible lines. Wrong when they start inside a long comment or string. |

## Behavior

**Selecting files**

- "Uncommitted changes" is one list with one row per file, in path order. Conflicts stay in their own section above it with "Mark resolved".
- Ticking stages the file as it is now. Unticking unstages it.
- A file with both staged and unstaged edits shows a dash. Clicking it stages the rest. Its diff shows the two parts under "In the commit" and "Not in the commit".
- "Select all" stages everything in the list, or unstages everything when all of it is ticked.
- The commit button counts ticked files. The existing check still refuses a commit if the staged content changed since it was shown.

**Amending**

- "Amend last commit" sits beside the commit button. Ticking it shows the last commit's full message. Unticking it brings back the message being written before.
- The button reads "Amend with 2 files", or "Amend message" when nothing is ticked. It is off when nothing would change.
- If the commit is already on a remote branch, the panel says that the next push has to be a force push. It does not stop the person.
- Amending is refused if the last commit is not the one shown, and turns itself off when a new one appears.
- Only available while there are uncommitted changes, because that is where the message box is.

**Fetch**

- A Fetch button in the toolbar runs plain `git fetch`, so the person's own git settings decide the remote and pruning.
- It reads "Fetching…" and is disabled while it runs. Committing and staging stay available, because fetch does not use the index.
- The graph and the ahead and behind counts then update, and a notice says whether anything new arrived.
- Errors are shown as git wrote them. Password prompts are turned off, so a missing sign-in fails instead of hanging.
- The button is hidden when the repository has no remote.
- The agent gets no fetch action. It can already fetch in the shell, where the app asks for permission.

**Colored code**

- The language comes from the file name. Unknown types stay plain.
- Files over 512 KB, conflicts and binary files stay plain.
- Colors follow the panel's light or dark theme and stay readable on added and removed lines.

## Left to the builder

Where coloring runs, how colored pieces reach the page, and the exact colors.
