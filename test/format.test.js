import assert from "node:assert/strict";
import { test } from "node:test";
import { initials, longAge, shortAge } from "../.github/extensions/git-canvas/web/format.js";

test("ages use the largest whole unit and never go negative", () => {
  const now = 1_800_000_000;
  const ages = [-60, 59, 60, 7199, 86400, 29 * 86400, 31 * 86400, 800 * 86400].map((seconds) => shortAge(now - seconds, now));
  assert.deepEqual(ages, ["now", "now", "1m", "1h", "1d", "29d", "1mo", "2y"]);
  assert.equal(longAge(now - 3600, now), "1 hour ago");
  assert.equal(longAge(now - 7200, now), "2 hours ago");
});

test("initials cope with one name, many names, emoji and nothing", () => {
  assert.deepEqual(["Mara", "ana maria de souza", "🦊 Fox", " "].map(initials), ["M", "AS", "🦊F", ""]);
});
