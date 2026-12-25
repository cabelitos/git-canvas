# Git Canvas

A panel for the GitHub Copilot app that shows your repository's history and uncommitted changes, and that Copilot can point at things in.

![A commit graph with three commits highlighted by Copilot, above the diff of the selected commit](docs/screenshot.png)

- **See** the commit graph with branches, tags and uncommitted work, and read any diff. It updates as files and branches change.
- **Change** with stage, unstage, commit, switch branch and create branch.
- **Ask** about what you have selected. Click a line number, then Shift-click another to pick a range.
- **Be shown.** Copilot can open a commit, run a search, or highlight several commits with a note on each.

## Use it

In this repository the panel is already installed. Open a session here in the Copilot app and ask Copilot to "open the git canvas".

To have it in every repository, copy the folder to your own extensions and start a new session:

```sh
mkdir -p ~/.copilot/extensions
cp -R .github/extensions/git-canvas ~/.copilot/extensions/
```

Then try questions like:

- "Mark the commits that changed how uploads retry, and say why each one matters."
- "Explain this commit" while one is selected.

### Keyboard

| Key | Does |
|---|---|
| Up, Down, Page Up, Page Down, Home, End | Move through commits |
| `/` | Search |
| Enter, Shift+Enter in search | Next match, previous match |
| Cmd+Enter or Ctrl+Enter in the message | Commit |

## What it will not do

There is no discard, reset, rebase, merge, push or pull. Those can lose work or change a remote, so they stay in the terminal, where the app asks for permission. For the same reason, Copilot can use the panel to show you things but not to change the repository.

Switching branch fails, with git's own explanation, if it would overwrite uncommitted work.

## Develop

Needs Node 20.10 or later and git 2.34 or later. There is nothing to install or build.

```sh
npm test
npm start -- /path/to/a/repository   # opens the panel in a browser, without Copilot
```

If your machine rejects commits that lack a certain trailer, set `TEST_COMMIT_TRAILER` to that line before running the tests.

The design and its reasoning are in [the spec](docs/superpowers/specs/2026-12-25-git-canvas-design.md).
