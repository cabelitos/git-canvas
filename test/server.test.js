import assert from "node:assert/strict";
import { test } from "node:test";
import { createCanvasServer } from "../.github/extensions/git-canvas/lib/server.mjs";
import { message, tempRepo } from "./helpers.js";

async function start(t, options) {
  const repo = tempRepo(t);
  repo.commit("one", { "a.txt": "a\n" });
  const server = await createCanvasServer({ interval: 20 });
  t.after(() => server.stop());
  const { url, panel } = await server.open("panel-1", { path: repo.root, ...options });
  const send = (route, body, headers = {}) =>
    fetch(url + route, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const read = async (route) => (await fetch(url + route)).json();
  return { ...repo, server, url, panel, send, read };
}

/** Collects server-sent events as [name, data] pairs. */
async function listen(t, url) {
  const abort = new AbortController();
  t.after(() => abort.abort());
  const { body } = await fetch(`${url}events?client=me`, { signal: abort.signal });
  const events = [];
  (async () => {
    let buffer = "";
    for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      const parts = buffer.split("\n\n");
      buffer = parts.pop();
      for (const part of parts) {
        const [, name, data] = /^event: (.+)\ndata: (.*)$/.exec(part) ?? [];
        if (name) events.push([name, JSON.parse(data)]);
      }
    }
  })().catch(() => {});
  return async (name) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const index = events.findIndex((event) => event[0] === name);
      if (index !== -1) return events.splice(index, 1)[0][1];
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail(`no ${name} event arrived`);
  };
}

test("the page and its files load only through the secret path", async (t) => {
  const { url } = await start(t);
  const page = await fetch(url);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /default-src 'none'/);
  assert.equal(page.headers.get("referrer-policy"), "no-referrer");
  assert.equal((await fetch(`${url}graph.js`)).headers.get("content-type"), "text/javascript; charset=utf-8");

  const { origin } = new URL(url);
  for (const path of ["/", "/api/state", `/${"A".repeat(32)}/`, `/${"A".repeat(32)}/api/state`]) {
    assert.equal((await fetch(origin + path)).status, 404, path);
  }
  for (const path of ["../lib/git.mjs", "%2e%2e/lib/git.mjs", "..%2flib%2fgit.mjs", "nope.js"]) {
    assert.equal((await fetch(url + path)).status, 404, path);
  }
});

test("data requests from other sites and non-JSON writes are refused", async (t) => {
  const { url, send, git, write } = await start(t);
  write("a.txt", "changed\n");
  assert.equal((await fetch(`${url}api/state`, { headers: { "sec-fetch-site": "cross-site" } })).status, 403);
  assert.equal((await send("api/stage", { paths: ["a.txt"] }, { "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await send("api/stage", { paths: ["a.txt"] }, { "content-type": "text/plain" })).status, 415);
  assert.equal((await send("api/stage", "{nope")).status, 400);
  assert.equal((await send("api/stage", { paths: "a.txt" })).status, 400);
  assert.equal((await fetch(`${url}api/stage`)).status, 404);
  assert.equal(git("diff", "--cached", "--name-only"), "");
});

test("reads and writes go through to the repository", async (t) => {
  const { send, read, git, write } = await start(t);
  const { commits } = await read("api/log");
  assert.equal(commits[0].subject, "one");
  assert.equal((await read(`api/commit?sha=${commits[0].sha}`)).files[0].path, "a.txt");
  assert.equal((await read(`api/diff?sha=${commits[0].sha}&path=a.txt`)).hunks.length, 1);

  write("a.txt", "changed\n");
  assert.equal((await send("api/stage", { paths: ["a.txt"] })).status, 200);
  const { staged } = (await read("api/state")).status;
  assert.equal((await send("api/commit", { message: message("two") })).status, 422);
  assert.equal((await send("api/commit", { message: message("two"), staged })).status, 200);
  const last = await read("api/last-commit");
  assert.equal(last.message, message("two"));
  const now = (await read("api/state")).status.staged;
  assert.equal((await send("api/commit", { message: message("2"), staged: now, amend: true })).status, 200);
  assert.equal(git("log", "--format=%s"), "2\none");
  assert.equal((await send("api/branch", { name: "side", at: commits[0].sha })).status, 200);
  assert.equal((await send("api/switch", { branch: "side" })).status, 200);
  assert.equal(git("branch", "--show-current"), "side");

  const refused = await send("api/switch", { branch: "nope" });
  assert.equal(refused.status, 422);
  assert.deepEqual(await refused.json(), { error: { code: "unknown_revision", message: "Unknown branch: nope" } });
});

test("fetch is offered when there is a remote, and runs from the page", async (t) => {
  const { send, read, git } = await start(t);
  assert.equal((await read("api/state")).hasRemote, false);
  const upstream = tempRepo(t);
  upstream.commit("theirs");
  git("remote", "add", "origin", upstream.root);
  assert.equal((await read("api/state")).hasRemote, true);
  const response = await send("api/fetch", {});
  assert.deepEqual([response.status, await response.json()], [200, { changed: true }]);
  assert.ok((await read("api/state")).refs.some((ref) => ref.name === "origin/main"));
});

test("connected pages hear about outside changes, their own writes and the agent", async (t) => {
  const { url, git, panel, send, write } = await start(t);
  const next = await listen(t, url);
  await next("ready");
  git("branch", "outside");
  await next("repo");
  write("b.txt", "b\n");
  await next("repo");
  await send("api/stage", { paths: ["b.txt"] });
  await next("repo");

  await panel.showChanges({ path: "b.txt" });
  assert.deepEqual(await next("view"), {
    source: "agent",
    view: { selection: { type: "changes", path: "b.txt", area: "staged" }, query: "", scope: "all", marks: { title: "", commits: [] } },
  });
  await send("api/view", { query: "x" }, { "x-client": "me" });
  assert.equal((await next("view")).source, "me");
});

test("ask reaches the session and fails clearly when there is none", async (t) => {
  const asked = [];
  const withSession = await start(t, { ask: async (prompt) => asked.push(prompt) });
  assert.equal((await withSession.read("api/state")).canAsk, true);
  assert.equal((await withSession.send("api/ask", { question: "Why?" })).status, 200);
  assert.equal(asked.length, 1);
  const without = await start(t);
  assert.equal((await without.send("api/ask", { question: "Why?" })).status, 422);
});

test("reopening keeps the address and closing retires it", async (t) => {
  const { server, url, root } = await start(t);
  assert.equal((await server.open("panel-1", { path: root })).url, url);
  assert.notEqual((await server.open("panel-2", { path: root })).url, url);
  server.close("panel-1");
  assert.equal((await fetch(url)).status, 404);
});
