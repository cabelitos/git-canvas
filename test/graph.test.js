import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutGraph } from "../.github/extensions/git-canvas/web/graph.js";

// "d:b,c" is commit d with parents b and c. Newest first, as git log prints them.
const layout = (text, maxLane) =>
  layoutGraph(
    text.split(" ").map((item) => {
      const [sha, parents] = item.split(":");
      return { sha, parents: parents ? parents.split(",") : [] };
    }),
    maxLane,
  );
const lanes = (rows) => rows.map((row) => row.lane);
const draw = (row, half) =>
  row.segments.filter((s) => s.half === half).map((s) => `${s.from}>${s.to}`).sort();

test("a linear history stays in one lane with one color", () => {
  const rows = layout("c:b b:a a:");
  assert.deepEqual(lanes(rows), [0, 0, 0]);
  assert.equal(new Set(rows.map((row) => row.color)).size, 1);
  assert.deepEqual(draw(rows[0], "top"), []);
  assert.deepEqual(draw(rows[1], "top"), ["0>0"]);
  assert.deepEqual(draw(rows[2], "bottom"), []);
});

test("a merged branch opens a lane at the merge and closes it at the fork", () => {
  const rows = layout("m:b,x x:a b:a a:");
  assert.deepEqual(lanes(rows), [0, 1, 0, 0]);
  assert.deepEqual(draw(rows[0], "bottom"), ["0>0", "0>1"]);
  assert.deepEqual(draw(rows[3], "top"), ["0>0", "1>0"]);
  assert.deepEqual(rows.map((row) => row.width), [2, 2, 2, 2]);
  assert.notEqual(rows[1].color, rows[0].color);
});

test("two branch tips keep separate lanes until their shared parent", () => {
  const rows = layout("x:a y:a a:");
  assert.deepEqual(lanes(rows), [0, 1, 0]);
  assert.deepEqual(draw(rows[2], "top"), ["0>0", "1>0"]);
});

test("a merge whose second parent already has a lane joins that lane", () => {
  const rows = layout("x:b m:a,b b:a a:");
  assert.deepEqual(lanes(rows), [0, 1, 0, 0]);
  assert.deepEqual(draw(rows[1], "bottom"), ["0>0", "1>0", "1>1"]);
  const join = rows[1].segments.find((s) => s.half === "bottom" && s.from === 1 && s.to === 0);
  assert.equal(join.color, rows[0].color);
});

test("an octopus merge opens one lane per extra parent", () => {
  const rows = layout("m:a,b,c c:r b:r a:r r:");
  assert.deepEqual(draw(rows[0], "bottom"), ["0>0", "0>1", "0>2"]);
  assert.deepEqual(lanes(rows), [0, 2, 1, 0, 0]);
});

test("unrelated histories do not connect and a freed lane is reused", () => {
  const rows = layout("b:a a: z:y y:");
  assert.deepEqual(lanes(rows), [0, 0, 0, 0]);
  assert.deepEqual(draw(rows[2], "top"), []);
  assert.notEqual(rows[2].color, rows[0].color);
});

test("a free inner lane is reused before a new outer one is added", () => {
  const rows = layout("p:o q: r:o t:s o: s:");
  assert.deepEqual(lanes(rows), [0, 1, 1, 2, 0, 2]);
});

test("a parent that is not loaded yet leaves its lane open", () => {
  const rows = layout("b:a");
  assert.deepEqual(draw(rows[0], "bottom"), ["0>0"]);
});

test("lanes past the limit share the last column and are drawn once", () => {
  const rows = layout("a:r b:r c:r d:r r:", 1);
  assert.deepEqual(lanes(rows), [0, 1, 1, 1, 0]);
  assert.deepEqual(draw(rows[3], "top"), ["0>0", "1>1"]);
  assert.deepEqual(draw(rows[4], "top"), ["0>0", "1>0"]);
  assert.equal(rows[3].width, 2);
});
