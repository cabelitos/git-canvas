import assert from "node:assert/strict";
import { test } from "node:test";
import { colorLines, hasColors } from "../.github/extensions/git-canvas/lib/color.mjs";

const joined = (line) => line.map(([, text]) => text).join("");
const groupOf = (line, text) => line.find((piece) => piece[1].includes(text))?.[0];

test("a string or comment that spans lines is colored on each of them", () => {
  const lines = ["const a = `one", "two ${b + 1}`;", "/* start", "end */ return;"];
  const colored = colorLines(lines, "src/a.ts");
  assert.equal(colored.length, 4);
  assert.equal(groupOf(colored[0], "const"), "keyword");
  assert.equal(groupOf(colored[0], "one"), "string");
  assert.equal(groupOf(colored[1], "two"), "string");
  assert.equal(groupOf(colored[1], "b +"), "", "code inside a template string is not a string");
  assert.equal(groupOf(colored[2], "start"), "comment");
  assert.equal(groupOf(colored[3], "end"), "comment");
  assert.equal(groupOf(colored[3], "return"), "keyword");
});

test("the pieces join to exactly the original text", () => {
  const lines = ["if (a < b && c > 'd') x = \"<i>&amp;</i>\";\r", "", "\tconst é = '\u2028🙂'; // it's </span>", "return `"];
  for (const path of ["a.js", "a.html", "a.md", "a.css", "a.json"]) {
    assert.deepEqual(colorLines(lines, path).map(joined), lines, path);
  }
});

test("the language comes from the file name, and unknown or very large files stay plain", () => {
  for (const path of ["Makefile", "app/View.tsx", ".bashrc", "a.b/App.vue", "UPPER.PY", "legacy.m"]) {
    assert.equal(hasColors(path), true, path);
  }
  for (const path of ["LICENSE", "a.xyz", "dir.js/data", ".gitignore", "constructor", "a.constructor"]) {
    assert.equal(hasColors(path), false, path);
    assert.equal(colorLines(["if (a) return;"], path), null, path);
  }
  assert.equal(colorLines(["x".repeat(512 * 1024 + 1)], "a.js"), null);
});
