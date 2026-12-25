import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { actions } from "../.github/extensions/git-canvas/lib/actions.mjs";

test("every declared action has a handler and every handler is declared", async () => {
  const path = new URL("../.github/extensions/git-canvas/extension.json", import.meta.url);
  const [canvas] = JSON.parse(await readFile(path, "utf8")).canvases;
  assert.deepEqual(canvas.actions.map((action) => action.name).sort(), Object.keys(actions).sort());
});
