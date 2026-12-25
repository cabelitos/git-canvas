import assert from "node:assert/strict";
import { chmodSync, readFileSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openRepo } from "../.github/extensions/git-canvas/lib/git.mjs";
import { message, tempDir, tempRepo } from "./helpers.js";

const areas = (status) => status.files.map((file) => `${file.area} ${file.status} ${file.path}`).sort();
const commitShown = async (repo, text) => repo.commitStaged({ message: text, staged: (await repo.status()).staged });
const text = (diff) => diff.hunks.flatMap((hunk) => hunk.lines.map((line) => `${line.kind} ${line.text}`));

test("opening a folder outside any repository fails with a clear code", async (t) => {
  await assert.rejects(openRepo(tempDir(t)), { code: "not_a_repository" });
  await assert.rejects(openRepo("/does/not/exist"), { code: "not_a_repository" });
});

test("opening a subfolder finds the repository root", async (t) => {
  const { root, commit } = tempRepo(t);
  commit("one", { "deep/er/file.txt": "x\n" });
  assert.equal((await openRepo(join(root, "deep/er"))).root, root);
});

test("a repository without commits lists nothing and can stage, unstage and commit", async (t) => {
  const { root, write, git } = tempRepo(t);
  const repo = await openRepo(root);
  assert.deepEqual(await repo.log(), { commits: [], more: false });
  assert.deepEqual(await repo.search({ query: "x" }), { commits: [], capped: false });

  write("a.txt", "hello\n");
  await repo.stage(["a.txt"]);
  assert.deepEqual(areas(await repo.status()), ["staged A a.txt"]);
  assert.deepEqual(text(await repo.diff({ area: "staged", path: "a.txt" })), ["add hello"]);
  await repo.unstage(["a.txt"]);
  assert.deepEqual(areas(await repo.status()), ["untracked A a.txt"]);

  await repo.stage(["a.txt"]);
  const written = message("--amend is not an option\n\n# kept");
  const { sha } = await commitShown(repo, written);
  assert.equal(git("log", "-1", "--format=%B"), written);
  assert.equal(sha, git("rev-parse", "HEAD"));
});

test("log pages through history, follows scope and reports whether more remains", async (t) => {
  const { root, git, commit } = tempRepo(t);
  const one = commit("one");
  git("switch", "-q", "-c", "side");
  const side = commit("side");
  git("switch", "-q", "main");
  const two = commit("two");
  const repo = await openRepo(root);

  const all = await repo.log();
  assert.deepEqual(new Set(all.commits.map((c) => c.sha)), new Set([one, side, two]));
  assert.equal(all.more, false);
  const first = await repo.log({ limit: 2 });
  assert.equal(first.commits.length, 2);
  assert.equal(first.more, true);
  const rest = await repo.log({ skip: 2, limit: 2 });
  assert.deepEqual(rest.commits.map((c) => c.sha), [one]);
  assert.deepEqual((await repo.log({ scope: "HEAD" })).commits.map((c) => c.sha), [two, one]);
  assert.deepEqual((await repo.log({ scope: "refs/heads/side" })).commits.map((c) => c.sha), [side, one]);
});

test("commit detail covers a root commit, a rename, a binary file and a merge", async (t) => {
  const { root, git, commit } = tempRepo(t);
  const body = "line\n".repeat(20);
  const first = commit("root\n\nWith a body.\n\nTwo paragraphs.", { "old name.txt": body, "pic.bin": "\0\x01\x02" });
  const repo = await openRepo(root);

  const detail = await repo.commit(first);
  assert.equal(detail.subject, "root");
  assert.equal(detail.body, message("With a body.\n\nTwo paragraphs."));
  assert.deepEqual(detail.files.map((f) => [f.status, f.path, f.added, f.binary]), [
    ["A", "old name.txt", 20, false],
    ["A", "pic.bin", 0, true],
  ]);

  renameSync(join(root, "old name.txt"), join(root, "néw.txt"));
  const renamed = commit("rename", { "néw.txt": `${body}more\n` });
  const [file] = (await repo.commit(renamed)).files;
  assert.deepEqual([file.status, file.oldPath, file.path, file.added], ["R", "old name.txt", "néw.txt", 1]);
  const diff = await repo.diff({ sha: renamed, path: file.path, oldPath: file.oldPath });
  assert.ok(text(diff).includes("add more"));
  assert.ok(!text(diff).some((line) => line.startsWith("del")));

  git("switch", "-q", "-c", "side", first);
  commit("side", { "side.txt": "s\n" });
  git("switch", "-q", "main");
  git("merge", "-q", "--no-ff", "-m", message("merge"), "side");
  const merge = await repo.commit("HEAD");
  assert.equal(merge.parents.length, 2);
  assert.deepEqual(merge.files.map((f) => f.path), ["side.txt"]);
});

test("status counts lines and reads every kind of working tree change", async (t) => {
  const { root, git, write, commit } = tempRepo(t);
  commit("one", { "both.txt": "1\n2\n", "gone.txt": "bye\n" });
  write("both.txt", "1\n2\n3\n");
  git("add", "both.txt");
  write("both.txt", "1\n2\n3\n4\n5\n");
  rmSync(join(root, "gone.txt"));
  write("-new file.txt", "new\n");
  symlinkSync("/etc/hostname", join(root, "link"));
  symlinkSync("/etc", join(root, "folder link"));

  const repo = await openRepo(root);
  const status = await repo.status();
  assert.deepEqual(areas(status), [
    "staged M both.txt",
    "unstaged D gone.txt",
    "unstaged M both.txt",
    "untracked A -new file.txt",
    "untracked A folder link",
    "untracked A link",
  ]);
  const both = status.files.filter((file) => file.path === "both.txt");
  assert.deepEqual(both.map((file) => [file.area, file.added]), [["staged", 1], ["unstaged", 2]]);
  assert.deepEqual(text(await repo.diff({ area: "staged", path: "both.txt" })).slice(-1), ["add 3"]);
  assert.deepEqual(text(await repo.diff({ area: "unstaged", path: "both.txt" })).slice(-2), ["add 4", "add 5"]);
  assert.deepEqual(text(await repo.diff({ area: "untracked", path: "-new file.txt" })), ["add new"]);
  assert.equal(text(await repo.diff({ area: "untracked", path: "link" }))[0], "add /etc/hostname");
  assert.equal(text(await repo.diff({ area: "untracked", path: "folder link" }))[0], "add /etc");
});

test("staging treats names literally and unstaging a rename restores both sides", async (t) => {
  const { root, git, write, commit } = tempRepo(t);
  commit("one", { "a.txt": "same content here\n", "b.txt": "b\n" });
  write("*.txt", "star\n");
  write("b.txt", "changed\n");
  const repo = await openRepo(root);
  await repo.stage(["*.txt"]);
  assert.deepEqual(areas(await repo.status()), ["staged A *.txt", "unstaged M b.txt"]);
  await repo.unstage(["*.txt"]);

  git("mv", "a.txt", "moved.txt");
  await repo.unstage(["moved.txt"]);
  assert.deepEqual(areas(await repo.status()), [
    "unstaged D a.txt", "unstaged M b.txt", "untracked A *.txt", "untracked A moved.txt",
  ]);
});

test("staging one path leaves files in a folder of the same name alone", async (t) => {
  const { root, git, write, commit } = tempRepo(t);
  commit("one", { "docs": "a file\n", "b.txt": "b\n" });
  rmSync(join(root, "docs"));
  write("docs/a.md", "a\n");
  write("docs/b.md", "b\n");
  const repo = await openRepo(root);
  await repo.stage(["docs"]);
  assert.deepEqual(areas(await repo.status()), ["staged D docs", "untracked A docs/a.md", "untracked A docs/b.md"]);
  await repo.stage(["docs/a.md"]);
  await assert.rejects(repo.unstage(["docs"]), /docs\/a\.md/);
  assert.equal(git("diff", "--cached", "--name-only"), "docs\ndocs/a.md");
  await repo.unstage(["docs", "docs/a.md"]);
  assert.equal(git("diff", "--cached", "--name-only"), "");
});

test("a tracked file in an ignored folder and a nested repository can be staged", async (t) => {
  const { root, git, write, commit } = tempRepo(t);
  commit("one", { ".vscode/settings.json": "{}\n" });
  write(".git/info/exclude", ".vscode/\n");
  write(".vscode/settings.json", "{ }\n");
  git("clone", "-q", ".", "nested");
  const repo = await openRepo(root);
  assert.deepEqual(areas(await repo.status()), ["unstaged M .vscode/settings.json", "untracked A nested/"]);
  assert.match((await repo.diff({ area: "untracked", path: "nested/" })).notes[0], /separate git repository/);
  await repo.stage([".vscode/settings.json", "nested/"]);
  assert.equal(git("diff", "--cached", "--name-only"), ".vscode/settings.json\nnested");
});

test("staging keeps the spelling of a folder and handles a folder that became a link", async (t) => {
  const { root, git, write, commit } = tempRepo(t);
  commit("one", { "src/a.js": "a\n", "lib/b.js": "b\n" });
  git("config", "core.ignorecase", "true"); // The default on macOS and Windows.
  write("Src/new.js", "new\n");
  renameSync(join(root, "lib"), join(root, "moved"));
  symlinkSync("moved", join(root, "lib"));
  const repo = await openRepo(root);
  const { files } = await repo.status();
  await repo.stage(files.map((file) => file.path));
  assert.equal(git("ls-files"), "lib\nmoved/b.js\nsrc/a.js\nsrc/new.js");
});

test("resolving a conflict keeps a script executable where the disk cannot say so", async (t) => {
  const { root, git, write, commit } = tempRepo(t);
  write("run.sh", "1\n");
  chmodSync(join(root, "run.sh"), 0o755);
  commit("one");
  git("switch", "-q", "-c", "side");
  commit("side", { "run.sh": "side\n" });
  git("switch", "-q", "main");
  commit("main", { "run.sh": "main\n" });
  assert.throws(() => git("merge", "side"));
  git("config", "core.fileMode", "false"); // The default on Windows.
  write("run.sh", "resolved\n");
  const repo = await openRepo(root);
  await repo.stage(["run.sh"]);
  assert.match(git("ls-files", "--stage"), /^100755 \S+ 0\trun\.sh$/);
});

test("a copy is treated as a new file, so unstaging it leaves the original staged", async (t) => {
  const { root, git, write, commit } = tempRepo(t);
  const body = "line\n".repeat(20);
  commit("one", { "a.txt": body });
  git("config", "status.renames", "copies");
  write("a.txt", `${body}changed\n`);
  write("copy.txt", body);
  git("add", "-A");
  const repo = await openRepo(root);
  assert.deepEqual(areas(await repo.status()), ["staged A copy.txt", "staged M a.txt"]);
  await repo.unstage(["copy.txt"]);
  assert.deepEqual(areas(await repo.status()), ["staged M a.txt", "untracked A copy.txt"]);
});

test("conflicts say what happened, and staging resolves them", async (t) => {
  const { root, git, write, commit } = tempRepo(t);
  commit("one", { "both.txt": "1\n", "gone.txt": "1\n" });
  git("switch", "-q", "-c", "side");
  rmSync(join(root, "gone.txt"));
  commit("side", { "both.txt": "side\n" });
  git("switch", "-q", "main");
  commit("main", { "both.txt": "main\n", "gone.txt": "2\n" });
  assert.throws(() => git("merge", "side"));
  const repo = await openRepo(root);
  const { files } = await repo.status();
  assert.deepEqual(files.map((file) => [file.area, file.path, file.conflict]), [
    ["conflicted", "both.txt", "UU"], ["conflicted", "gone.txt", "UD"],
  ]);
  assert.ok(text(await repo.diff({ area: "conflicted", path: "both.txt" })).includes("add main"));
  assert.match((await repo.diff({ area: "conflicted", path: "gone.txt" })).notes[0], /deleted on the other branch/);
  write("both.txt", "resolved\n");
  await repo.stage(["both.txt", "gone.txt"]);
  assert.deepEqual(areas(await repo.status()), ["staged M both.txt"]);
});

const lineOf = (diff, start) => diff.hunks.flatMap((hunk) => hunk.lines).find((line) => line.text.startsWith(start));

test("lines are colored as part of the whole file, on both sides of a change", async (t) => {
  const { root, git, write, commit } = tempRepo(t);
  const comment = (end) => `/*\n${"filler\n".repeat(20)}inside ${end}\n*/\nlet x = 1;\n`;
  const first = commit("one", { "a.js": comment("old"), "gone.js": "let y;\n" });
  write("a.js", comment("new"));
  rmSync(join(root, "gone.js"));
  write("fresh.js", "let z;\n");
  const repo = await openRepo(root);
  const isComment = (line) => line.parts.every(([group]) => group === "comment");

  const unstaged = await repo.diff({ area: "unstaged", path: "a.js" });
  assert.ok(isComment(lineOf(unstaged, "inside old")) && isComment(lineOf(unstaged, "inside new")));
  assert.equal(lineOf(await repo.diff({ area: "untracked", path: "fresh.js" }), "let").parts[0][0], "keyword");
  assert.equal(lineOf(await repo.diff({ area: "unstaged", path: "gone.js" }), "let").parts[0][0], "keyword");
  git("add", "-A");
  assert.ok(isComment(lineOf(await repo.diff({ area: "staged", path: "a.js" }), "inside new")));
  assert.equal(lineOf(await repo.diff({ sha: first, path: "a.js" }), "let").parts[0][0], "keyword");
});

test("coloring leaves Windows line endings alone and skips conflicts", async (t) => {
  const { root, git, write, commit } = tempRepo(t);
  commit("one", { "a.js": "let a;\r\nlet b;\r\n", "both.js": "let a;\n" });
  write("a.js", "let a;\r\nlet c;\r\n");
  const repo = await openRepo(root);
  const line = lineOf(await repo.diff({ area: "unstaged", path: "a.js" }), "let c");
  assert.equal(line.text, "let c;\r");
  assert.equal(line.parts.map(([, piece]) => piece).join(""), line.text);

  git("restore", "a.js");
  git("switch", "-q", "-c", "side");
  commit("side", { "both.js": "let side;\n" });
  git("switch", "-q", "main");
  commit("main", { "both.js": "let main;\n" });
  assert.throws(() => git("merge", "side"));
  assert.equal(lineOf(await repo.diff({ area: "conflicted", path: "both.js" }), "let main").parts, undefined);
});

test("paths git does not report as changed are refused", async (t) => {
  const { root, commit } = tempRepo(t);
  commit("one", { "a.txt": "a\n" });
  const repo = await openRepo(root);
  for (const path of ["a.txt", ".", "../outside", "/etc/passwd", ""]) {
    await assert.rejects(repo.stage([path]), { code: "unknown_path" }, path);
    await assert.rejects(repo.diff({ area: "untracked", path }), { code: "unknown_path" }, path);
  }
});

test("revisions that look like options are refused", async (t) => {
  const { root, commit } = tempRepo(t);
  commit("one");
  const repo = await openRepo(root);
  for (const revision of ["--output=/tmp/pwned", "-p", "", "nope", "main\nother"]) {
    await assert.rejects(repo.resolve(revision), { code: "unknown_revision" }, revision);
    await assert.rejects(repo.log({ scope: revision }), { code: "unknown_revision" }, revision);
  }
});

test("search matches messages, authors and SHA prefixes without regular expressions", async (t) => {
  const { root, git, commit } = tempRepo(t);
  const plain = commit("Fix parser (again)");
  const other = commit("Other work");
  const author = git("log", "-1", "--format=%an");
  const repo = await openRepo(root);
  const find = async (query) => (await repo.search({ query })).commits.map((c) => c.sha);
  assert.deepEqual(await find("PARSER (again)"), [plain]);
  assert.deepEqual(await find(author.toUpperCase()), [other, plain]);
  assert.deepEqual(await find(plain.slice(0, 7)), [plain]);
  assert.deepEqual(await find("pars.r"), []);
  assert.deepEqual(await find("--all"), []);
});

test("switching branches keeps uncommitted work and reports git's refusal", async (t) => {
  const { root, git, write, commit } = tempRepo(t);
  commit("one", { "a.txt": "a\n" });
  git("switch", "-q", "-c", "side");
  commit("two", { "a.txt": "side\n" });
  git("switch", "-q", "main");
  write("a.txt", "my work\n");
  const repo = await openRepo(root);
  await assert.rejects(repo.switchBranch("side"), /would be overwritten/);
  assert.equal((await repo.status()).branch.name, "main");
  git("checkout", "-q", "--", "a.txt");
  await repo.switchBranch("side");
  assert.equal((await repo.status()).branch.name, "side");
  await assert.rejects(repo.switchBranch("--detach"), { code: "unknown_revision" });
});

test("switching branches does not overwrite an ignored file that the other branch tracks", async (t) => {
  const { root, git, write, commit } = tempRepo(t);
  const one = commit("one", { "a.txt": "a\n" });
  git("switch", "-q", "-c", "side");
  commit("two", { ".env": "theirs\n" });
  git("switch", "-q", "main");
  write(".git/info/exclude", ".env\n");
  write(".env", "my secret\n");
  const repo = await openRepo(root);
  await assert.rejects(repo.switchBranch("side"), /would be overwritten/);
  await assert.rejects(repo.createBranch({ name: "new", at: "side", checkout: true }), /would be overwritten/);
  assert.equal(readFileSync(join(root, ".env"), "utf8"), "my secret\n");
  assert.equal(git("rev-parse", "HEAD"), one);
});

test("a commit is refused when the staged files or the branch are not the ones shown", async (t) => {
  const { root, git, write, commit } = tempRepo(t);
  const one = commit("one");
  write("a.txt", "a\n");
  git("add", "a.txt");
  const repo = await openRepo(root);
  const { staged } = await repo.status();
  const attempt = () => assert.rejects(repo.commitStaged({ message: message("two"), staged }), { code: "changed" });

  write("a.txt", "different\n");
  git("add", "a.txt");
  await attempt();
  write("a.txt", "a\n");
  git("add", "a.txt");
  git("switch", "-q", "-c", "side");
  await attempt();
  git("switch", "-q", "main");
  await assert.rejects(repo.commitStaged({ message: message("two") }), { code: "changed" });
  assert.equal(git("rev-parse", "HEAD"), one);

  write("a.txt", "not staged\n"); // Unstaged edits do not matter.
  await repo.commitStaged({ message: message("two"), staged });
  assert.equal(git("show", "HEAD:a.txt"), "a");
});

test("hooks can use pathspec patterns and may leave a process running", async (t) => {
  const { root, git, write, commit } = tempRepo(t);
  commit("one");
  write(".git/hooks/pre-commit", "#!/bin/sh\ngit diff --cached --name-only -- '*.js' > \"$(git rev-parse --git-dir)/seen\"\nsleep 5 &\n");
  chmodSync(join(root, ".git/hooks/pre-commit"), 0o755);
  write("a.js", "a\n");
  git("add", "a.js");
  const repo = await openRepo(root);
  const start = Date.now();
  await commitShown(repo, message("two"));
  assert.ok(Date.now() - start < 4000, "did not wait for the background process");
  assert.equal(readFileSync(join(root, ".git/seen"), "utf8"), "a.js\n");
});

test("switching to a remote branch creates a local one that tracks it", async (t) => {
  const upstream = tempRepo(t);
  upstream.commit("one");
  upstream.git("branch", "feature");
  const { root, git } = tempRepo(t);
  git("remote", "add", "origin", upstream.root);
  git("fetch", "-q", "origin");
  const repo = await openRepo(root);
  await repo.switchBranch("origin/feature");
  const { branch } = await repo.status();
  assert.deepEqual([branch.name, branch.upstream], ["feature", "origin/feature"]);
});

test("amending replaces the last commit with its staged additions and new message", async (t) => {
  const { root, git, write, commit } = tempRepo(t);
  const first = commit("one", { "a.txt": "a\n" });
  commit("two", { "b.txt": "b\n" });
  git("commit", "-q", "--amend", "--no-edit", "--author=Someone Else <else@example.com>");
  write("c.txt", "c\n");
  write("d.txt", "left out\n");
  const repo = await openRepo(root);
  await repo.stage(["c.txt"]);
  const { staged } = await repo.status();
  const { sha } = await repo.commitStaged({ message: message("two, with c"), staged, amend: true });
  assert.equal(git("rev-parse", "HEAD"), sha);
  assert.equal(git("rev-parse", "HEAD^"), first);
  assert.equal(git("log", "-1", "--format=%an: %s"), "Someone Else: two, with c");
  assert.equal(git("show", "--format=", "--name-only", "HEAD"), "b.txt\nc.txt");
  assert.deepEqual(areas(await repo.status()), ["untracked A d.txt"]);
});

test("amending can change only the message, and is refused if the last commit is not the one shown", async (t) => {
  const { root, git, commit } = tempRepo(t);
  commit("one", { "a.txt": "a\n" });
  const repo = await openRepo(root);
  const { staged } = await repo.status();
  await repo.commitStaged({ message: message("better"), staged, amend: true });
  assert.equal(git("log", "--format=%s"), "better");
  await assert.rejects(repo.commitStaged({ message: message("again"), staged, amend: true }), { code: "changed" });
  assert.equal(git("log", "--format=%s"), "better");
});

test("the last commit comes with its exact message and the remote branch that has it", async (t) => {
  const { root, git, commit, upstream } = trackingRepo(t);
  const repo = await openRepo(root);
  assert.deepEqual(await repo.lastCommit(), {
    sha: upstream.git("rev-parse", "HEAD"), message: message("one"), remote: "origin/main",
  });
  const text = "two lines\nof subject\n\n- body\n\n# not a comment";
  commit(text, { "b.txt": "b\n" });
  git("remote", "set-head", "origin", "main");
  assert.deepEqual(await repo.lastCommit(), { sha: git("rev-parse", "HEAD"), message: message(text), remote: null });
  assert.equal(await (await openRepo(tempRepo(t).root)).lastCommit(), null);
});

/** A repository on main that tracks another one, which `upstream` can commit to. */
function trackingRepo(t) {
  const upstream = tempRepo(t);
  upstream.commit("one", { "a.txt": "a\n" });
  const local = tempRepo(t);
  local.git("remote", "add", "origin", upstream.root);
  local.git("fetch", "-q");
  local.git("reset", "-q", "--hard", "origin/main");
  local.git("branch", "-q", "--set-upstream-to=origin/main");
  return { ...local, upstream };
}

test("fetch brings in remote commits and changes nothing else", async (t) => {
  const { root, git, write, upstream } = trackingRepo(t);
  write("a.txt", "edited\n");
  write("b.txt", "b\n");
  git("add", "b.txt");
  const repo = await openRepo(root);
  const before = await repo.status();
  assert.deepEqual(await repo.fetch(), { changed: false });

  const sha = upstream.commit("two");
  assert.deepEqual(await repo.fetch(), { changed: true });
  assert.equal(git("rev-parse", "origin/main"), sha);
  const after = await repo.status();
  assert.equal(after.branch.behind, 1);
  assert.deepEqual({ ...after, branch: { ...after.branch, behind: 0 } }, before);
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "edited\n");
});

test("a fetch that cannot reach the remote says why", async (t) => {
  const { root, git } = trackingRepo(t);
  git("remote", "set-url", "origin", "/does/not/exist");
  await assert.rejects((await openRepo(root)).fetch(), { code: "git_failed", message: /does\/not\/exist/ });
});

test("a commit does not wait for a slow fetch", { timeout: 20_000 }, async (t) => {
  const { root, git, write, upstream } = trackingRepo(t);
  const go = join(root, ".git/go");
  write(".git/slow", `#!/bin/sh\nwhile [ ! -e "${go}" ]; do sleep 0.05; done\nexec git-upload-pack "$@"\n`);
  chmodSync(join(root, ".git/slow"), 0o755);
  git("config", "remote.origin.uploadpack", join(root, ".git/slow"));
  upstream.commit("two");
  write("b.txt", "b\n");
  git("add", "b.txt");
  const repo = await openRepo(root);
  const fetching = repo.fetch();
  await commitShown(repo, message("mine"));
  write(".git/go", "");
  assert.deepEqual(await fetching, { changed: true });
});

test("creating a branch validates the name and can start at an older commit", async (t) => {
  const { root, git, commit } = tempRepo(t);
  const one = commit("one");
  commit("two");
  const repo = await openRepo(root);
  await repo.createBranch({ name: "from-one", at: one });
  assert.equal(git("rev-parse", "from-one"), one);
  assert.equal((await repo.status()).branch.name, "main");
  await repo.createBranch({ name: "work", at: one, checkout: true });
  assert.equal((await repo.status()).branch.name, "work");
  for (const name of ["-d", "bad name", "a..b", "@{-1}", ""]) {
    await assert.rejects(repo.createBranch({ name, at: one }), { code: "invalid_branch" }, name);
  }
});

test("a failing hook blocks the commit and its output is reported", async (t) => {
  const { root, git, write, commit } = tempRepo(t);
  commit("one");
  write(".git/hooks/pre-commit", "#!/bin/sh\necho 'lint failed' >&2\nexit 1\n");
  chmodSync(join(root, ".git/hooks/pre-commit"), 0o755);
  write("a.txt", "a\n");
  git("add", "a.txt");
  const repo = await openRepo(root);
  await assert.rejects(commitShown(repo, message("two")), /lint failed/);
  assert.equal(git("log", "-1", "--format=%s"), "one");
  await assert.rejects(commitShown(repo, "  \n"), { code: "empty_message" });
});

test("personal git configuration does not change what is read", async (t) => {
  const { root, git, write, commit } = tempRepo(t);
  commit("one", { "a.txt": "a\n" });
  for (const [key, value] of [
    ["color.ui", "always"], ["diff.noprefix", "true"], ["diff.external", "false"],
    ["log.showSignature", "true"], ["diff.context", "0"], ["status.branch", "true"],
  ]) git("config", key, value);
  write("a.txt", "a\nb\n");
  const repo = await openRepo(root);
  assert.equal((await repo.log()).commits[0].subject, "one");
  assert.deepEqual(text(await repo.diff({ area: "unstaged", path: "a.txt" })), ["context a", "add b"]);
});

test("the fingerprint changes with edits, staging, commits and branches, and only then", async (t) => {
  const { root, git, write, commit } = tempRepo(t);
  commit("one", { "a.txt": "a\n" });
  const repo = await openRepo(root);
  const seen = new Set();
  const differs = async (label) => {
    const value = await repo.fingerprint();
    assert.ok(!seen.has(value), label);
    seen.add(value);
    assert.equal(await repo.fingerprint(), value, `${label}, unchanged`);
  };
  await differs("start");
  write("a.txt", "ab\n");
  await differs("edit");
  write("a.txt", "abc\n");
  await differs("second edit of a changed file");
  git("add", "a.txt");
  await differs("stage");
  git("commit", "-q", "-m", message("two"));
  await differs("commit");
  git("branch", "side");
  await differs("branch");
});
