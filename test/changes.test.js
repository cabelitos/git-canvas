import assert from "node:assert/strict";
import { test } from "node:test";
import { groupChanges, keepSelection } from "../.github/extensions/git-canvas/web/changes.js";

const file = (area, status, path, added = 0, deleted = 0, rest = {}) => ({ area, status, path, added, deleted, binary: false, ...rest });

test("each changed file is one row in path order, ticked by what is staged", () => {
  const { rows, conflicts } = groupChanges([
    file("staged", "M", "z.js", 1),
    file("staged", "A", "part.js", 9, 0),
    file("unstaged", "M", "part.js", 2, 1),
    file("conflicted", "U", "clash.js"),
    file("unstaged", "D", "old.js", 0, 4),
    file("untracked", "A", "a.js", 3),
  ]);
  assert.deepEqual(rows.map((row) => [row.path, row.status, row.ticked, row.added, row.deleted]), [
    ["a.js", "A", false, 3, 0],
    ["old.js", "D", false, 0, 4],
    ["part.js", "A", "mixed", 11, 1],
    ["z.js", "M", true, 1, 0],
  ]);
  assert.deepEqual(rows[2].parts.map((part) => part.area), ["staged", "unstaged"]);
  assert.deepEqual(conflicts.map((row) => row.path), ["clash.js"]);
});

test("a file staged one way and changed another shows what it is now", () => {
  const row = (...files) => groupChanges(files).rows[0];
  assert.equal(row(file("staged", "M", "a"), file("unstaged", "D", "a")).status, "D");
  assert.equal(row(file("staged", "D", "a"), file("untracked", "A", "a")).status, "M");
  assert.equal(row(file("staged", "R", "b", 0, 0, { oldPath: "a" }), file("unstaged", "M", "b")).oldPath, "a");
});

test("a selection keeps up with files that are ticked, edited again or committed", () => {
  const lines = { side: "new", from: 1, to: 2 };
  const picked = { type: "changes", path: "a", area: "unstaged", lines };
  const commit = { type: "commit", sha: "1", path: "a" };
  assert.equal(keepSelection(picked, [file("staged", "M", "a"), file("unstaged", "M", "a")]), picked);
  assert.deepEqual(keepSelection(picked, [file("staged", "M", "a")]), { type: "changes", path: "a", area: "staged" });
  assert.deepEqual(keepSelection(picked, [file("staged", "M", "b")]), { type: "changes" });
  const whole = { type: "changes", path: "a", area: "staged" };
  assert.equal(keepSelection(whole, [file("staged", "M", "a")]), whole);
  assert.deepEqual(keepSelection(whole, [file("staged", "M", "a"), file("unstaged", "M", "a")]), { type: "changes", path: "a" });
  for (const same of [null, commit, { type: "changes" }]) assert.equal(keepSelection(same, []), same);
});
