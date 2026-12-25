import assert from "node:assert/strict";
import { test } from "node:test";
import { pickLine } from "../.github/extensions/git-canvas/web/lines.js";

const added = (number) => ({ old: null, new: number });
const lines = (from, to = from, side = "new") => ({ side, from, to });

test("a line in a commit, which has no area, can be picked, extended and picked again to clear", () => {
  const first = pickLine({ line: added(5), extend: false, anchor: null, picked: null });
  assert.deepEqual(first.lines, lines(5));
  assert.deepEqual(pickLine({ line: added(3), extend: true, ...first, picked: first }).lines, lines(3, 5));
  assert.equal(pickLine({ line: added(5), extend: false, ...first, picked: first }).lines, null);
  assert.deepEqual(pickLine({ line: added(4), extend: true, anchor: null, picked: null }).lines, lines(4));
});

test("a range stays within one part of a file and one side of the change", () => {
  const { anchor } = pickLine({ line: added(5), area: "staged", extend: false, anchor: null, picked: null });
  const other = pickLine({ line: added(9), area: "unstaged", extend: true, anchor, picked: { area: "staged", lines: lines(9) } });
  assert.deepEqual(other, { anchor: { side: "new", number: 9, area: "unstaged" }, lines: lines(9) });
  const removed = pickLine({ line: { old: 7, new: null }, area: "staged", extend: true, anchor, picked: null });
  assert.deepEqual(removed.lines, lines(7, 7, "old"));
});

test("a line without a number cannot be picked", () => {
  assert.equal(pickLine({ line: { old: null, new: null }, extend: false, anchor: null, picked: null }), null);
});
