import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { GitError } from "./git.mjs";
import { Panel } from "./panel.mjs";

const WEB = new URL("../web/", import.meta.url);
const MAX_BODY = 8 * 1024 * 1024;
const TYPES = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
};
const HEADERS = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
// The app adds its theme with inline styles, so those have to stay allowed.
const POLICY =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src data:; " +
  "base-uri 'none'; form-action 'none'";

const READS = {
  state: (panel) => panel.state(),
  log: ({ repo }, query) =>
    repo.log({ scope: query.get("scope") ?? "all", skip: count(query, "skip", 0), limit: count(query, "limit", 300) }),
  commit: ({ repo }, query) => repo.commit(query.get("sha")),
  "last-commit": ({ repo }) => repo.lastCommit(),
  search: ({ repo }, query) => repo.search({ query: query.get("q") ?? "", scope: query.get("scope") ?? "all" }),
  diff: ({ repo }, query) =>
    repo.diff({
      sha: query.get("sha") ?? undefined,
      area: query.get("area") ?? undefined,
      path: query.get("path") ?? "",
      oldPath: query.get("oldPath") ?? undefined,
    }),
};

const WRITES = {
  stage: ({ repo }, { paths }) => repo.stage(pathList(paths)),
  unstage: ({ repo }, { paths }) => repo.unstage(pathList(paths)),
  commit: ({ repo }, { message, staged, amend }) => repo.commitStaged({ message, staged, amend: amend === true }),
  fetch: ({ repo }) => repo.fetch(),
  switch: ({ repo }, { branch }) => repo.switchBranch(branch),
  branch: ({ repo }, { name, at, checkout }) => repo.createBranch({ name, at, checkout: checkout === true }),
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Serves any number of panels, each below its own unguessable path. */
export async function createCanvasServer({ interval, port = 0 } = {}) {
  const panels = new Map();
  const byToken = new Map();

  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      if (response.headersSent) return response.destroy();
      const status = error.status ?? (error instanceof GitError ? 422 : 500);
      sendJson(response, status, { error: { code: error.code ?? "failed", message: error.message } });
    });
  });

  async function handle(request, response) {
    const { pathname, searchParams } = new URL(request.url, "http://localhost");
    const [, token, ...rest] = pathname.split("/");
    const panel = byToken.get(token)?.panel;
    if (!panel || !rest.length) throw new HttpError(404, "Not found");

    const route = rest.join("/");
    if (request.method === "GET" && !/^(api\/|events$)/.test(route)) return sendFile(response, route || "index.html");

    const site = request.headers["sec-fetch-site"];
    if (site && site !== "same-origin") throw new HttpError(403, "Requests from other sites are not allowed");
    if (request.method === "GET" && route === "events") return stream(request, response, panel);

    const name = route.slice("api/".length);
    if (request.method === "GET" && Object.hasOwn(READS, name)) {
      if (name !== "state") requireRepo(panel);
      return sendJson(response, 200, await READS[name](panel, searchParams));
    }
    if (request.method !== "POST") throw new HttpError(404, "Not found");

    const body = await readJson(request);
    if (name === "view") panel.setView(body, String(request.headers["x-client"] ?? ""));
    else if (name === "ask") await panel.ask(body.question);
    else if (Object.hasOwn(WRITES, name)) {
      requireRepo(panel);
      // A refused change can still have altered something, for example through a hook.
      const result = await Promise.resolve(WRITES[name](panel, body)).finally(() => panel.check());
      return sendJson(response, 200, result ?? {});
    } else throw new HttpError(404, "Not found");
    sendJson(response, 200, {});
  }

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;

  return {
    /** Opens a panel, or points an open one at another folder without changing its address. */
    async open(id, { path, ask = null }) {
      let entry = panels.get(id);
      if (!entry) {
        const token = randomBytes(24).toString("base64url");
        entry = { token, panel: new Panel({ interval }) };
        panels.set(id, entry);
        byToken.set(token, entry);
      }
      entry.panel.attach(ask);
      await entry.panel.openPath(path);
      await entry.panel.check();
      return { url: `${origin}/${entry.token}/`, panel: entry.panel };
    },
    get: (id) => panels.get(id)?.panel,
    close(id) {
      const entry = panels.get(id);
      if (!entry) return;
      panels.delete(id);
      byToken.delete(entry.token);
      entry.panel.close();
    },
    async stop() {
      for (const id of [...panels.keys()]) this.close(id);
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function stream(request, response, panel) {
  response.writeHead(200, { ...HEADERS, "Content-Type": "text/event-stream" });
  const send = (name, data) => response.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
  const onView = (view, source) => send("view", { source, view });
  const onRepo = () => send("repo", {});
  const onClose = () => response.end();
  panel.on("view", onView).on("repo", onRepo).on("close", onClose);
  const keepAlive = setInterval(() => response.write(":\n\n"), 15_000);

  // The page loads its data after "ready", when changes are already being watched.
  const watching = panel.watch();
  response.on("close", async () => {
    clearInterval(keepAlive);
    panel.off("view", onView).off("repo", onRepo).off("close", onClose);
    (await watching)();
  });
  await watching;
  send("ready", {});
}

async function sendFile(response, name) {
  const type = TYPES[name.split(".").pop()];
  if (!type || !/^[a-z-]+\.[a-z]+$/.test(name)) throw new HttpError(404, "Not found");
  const content = await readFile(new URL(name, WEB)).catch(() => {
    throw new HttpError(404, "Not found");
  });
  response.writeHead(200, { ...HEADERS, "Content-Type": type, "Content-Security-Policy": POLICY });
  response.end(content);
}

function sendJson(response, status, value) {
  response.writeHead(status, { ...HEADERS, "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(value));
}

async function readJson(request) {
  if (!/^application\/json\b/.test(request.headers["content-type"] ?? "")) {
    throw new HttpError(415, "Send JSON");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, "Too much data");
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Invalid JSON");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new HttpError(400, "Send a JSON object");
  return body;
}

function requireRepo(panel) {
  if (!panel.repo) throw new GitError("not_a_repository", "This folder is not a git repository");
}

function pathList(paths) {
  if (!Array.isArray(paths) || !paths.every((path) => typeof path === "string")) {
    throw new HttpError(400, "paths must be a list of file names");
  }
  return paths;
}

function count(query, name, fallback) {
  const value = Number(query.get(name) ?? fallback);
  if (!Number.isInteger(value) || value < 0) throw new HttpError(400, `Invalid ${name}`);
  return value;
}
