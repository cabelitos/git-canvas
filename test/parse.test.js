import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseChanges,
  parseDiff,
  parseLog,
  parseRefs,
  parseStatus,
} from "../.github/extensions/git-canvas/lib/parse.mjs";

const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);

test("parseLog reads merges, roots and subjects that contain the separator", () => {
  const text = `${A}\x1f${B} ${C}\x1fMara\x1fm@x.io\x1f1700000000\x1fOdd \x1f subject\0${B}\x1f\x1fJo\x1f\x1f1600000000\x1f\0`;
  assert.deepEqual(parseLog(text), [
    { sha: A, parents: [B, C], author: "Mara", email: "m@x.io", time: 1700000000, subject: "Odd \x1f subject" },
    { sha: B, parents: [], author: "Jo", email: "", time: 1600000000, subject: "" },
  ]);
  assert.deepEqual(parseLog(""), []);
});

test("parseRefs sorts refs into kinds, peels tags and skips remote HEAD aliases", () => {
  const text = [
    `refs/heads/feat/x\x1f${A}\x1f\x1f`,
    `refs/remotes/origin/HEAD\x1f${A}\x1f\x1frefs/remotes/origin/main`,
    `refs/remotes/origin/main\x1f${A}\x1f\x1f`,
    `refs/tags/v1\x1f${C}\x1f${B}\x1f`,
    "",
  ].join("\n");
  assert.deepEqual(parseRefs(text), [
    { kind: "branch", name: "feat/x", ref: "refs/heads/feat/x", sha: A },
    { kind: "remote", name: "origin/main", ref: "refs/remotes/origin/main", sha: A },
    { kind: "tag", name: "v1", ref: "refs/tags/v1", sha: B },
  ]);
});

test("parseStatus splits a file that is both staged and edited again", () => {
  const status = parseStatus(
    [
      `# branch.oid ${A}`,
      "# branch.head main",
      "# branch.upstream origin/main",
      "# branch.ab +2 -1",
      `1 MM N... 100644 100644 100644 ${A} ${B} dir/with space.js`,
      `2 R. N... 100644 100644 100644 ${A} ${A} R100 new\nname.txt`,
      "old name.txt",
      `u UU N... 100644 100644 100644 100644 ${A} ${B} ${C} fight.txt`,
      "? nové.txt",
      "",
    ].join("\0"),
  );
  assert.deepEqual(status.branch, {
    oid: A, name: "main", detached: false, upstream: "origin/main", ahead: 2, behind: 1,
  });
  assert.deepEqual(status.files, [
    { area: "staged", status: "M", path: "dir/with space.js" },
    { area: "unstaged", status: "M", path: "dir/with space.js" },
    { area: "staged", status: "R", path: "new\nname.txt", oldPath: "old name.txt" },
    { area: "conflicted", status: "U", path: "fight.txt", conflict: "UU" },
    { area: "untracked", status: "A", path: "nové.txt" },
  ]);
});

test("parseStatus reports a repository without commits and a detached HEAD", () => {
  const empty = parseStatus("# branch.oid (initial)\0# branch.head main\0").branch;
  assert.deepEqual(empty, { oid: null, name: "main", detached: false, upstream: null, ahead: 0, behind: 0 });
  const detached = parseStatus(`# branch.oid ${A}\0# branch.head (detached)\0`).branch;
  assert.equal(detached.name, null);
  assert.equal(detached.detached, true);
});

test("parseChanges joins raw and numstat records, including renames and binaries", () => {
  const text = [
    `:100644 100644 ${A} ${B} M`, "src/a.js",
    `:100644 100644 ${A} ${B} R087`, "old.txt", "new.txt",
    `:000000 100644 ${A} ${B} A`, "logo.png",
    "3\t1\tsrc/a.js",
    "2\t0\t", "old.txt", "new.txt",
    "-\t-\tlogo.png",
    "",
  ].join("\0");
  assert.deepEqual(parseChanges(text), [
    { status: "M", path: "src/a.js", added: 3, deleted: 1, binary: false },
    { status: "R", path: "new.txt", oldPath: "old.txt", added: 2, deleted: 0, binary: false },
    { status: "A", path: "logo.png", added: 0, deleted: 0, binary: true },
  ]);
});

test("parseDiff numbers lines on both sides and keeps the no-newline marker", () => {
  const diff = parseDiff(
    ["diff --git a/f b/f", "--- a/f", "+++ b/f", "@@ -4,3 +4,3 @@ function go() {", " keep", "--- gone", "+++ here", "", "\\ No newline at end of file", ""].join("\n"),
  );
  assert.equal(diff.hunks.length, 1);
  assert.equal(diff.hunks[0].header, "@@ -4,3 +4,3 @@ function go() {");
  assert.deepEqual(diff.hunks[0].lines, [
    { kind: "context", old: 4, new: 4, text: "keep" },
    { kind: "del", old: 5, new: null, text: "-- gone" },
    { kind: "add", old: null, new: 5, text: "++ here" },
    { kind: "context", old: 6, new: 6, text: "" },
    { kind: "meta", old: null, new: null, text: "No newline at end of file" },
  ]);
  assert.equal(diff.truncated, false);
});

test("parseDiff reads combined diffs from conflicts", () => {
  const diff = parseDiff(["diff --cc f", "@@@ -1,1 -1,1 +1,3 @@@", "++<<<<<<< ours", " +mine", "- theirs", "  both", ""].join("\n"));
  assert.deepEqual(diff.hunks[0].lines.map((line) => [line.kind, line.text]), [
    ["add", "<<<<<<< ours"], ["add", "mine"], ["del", "theirs"], ["context", "both"],
  ]);
});

test("parseDiff reports binary files, mode changes and truncation", () => {
  assert.equal(parseDiff("diff --git a/x b/x\nBinary files a/x and b/x differ\n").binary, true);
  assert.deepEqual(parseDiff("diff --git a/x b/x\nold mode 100644\nnew mode 100755\n").notes, [
    "Mode changed from 100644 to 100755",
  ]);
  const long = parseDiff(`@@ -0,0 +1,5 @@\n${"+x\n".repeat(5)}`, { maxLines: 2 });
  assert.equal(long.hunks[0].lines.length, 2);
  assert.equal(long.truncated, true);
});
