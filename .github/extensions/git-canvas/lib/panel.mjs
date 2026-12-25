import { EventEmitter } from "node:events";
import { GitError, openRepo } from "./git.mjs";

const SHA = /^[0-9a-f]{40,64}$/;
const AREAS = ["conflicted", "unstaged", "untracked", "staged"];
const MAX_LISTED = 100;

/**
 * One open canvas. The person and the agent both change `view`, and every
 * change is emitted as "view". Changes to the repository are emitted as "repo".
 */
export class Panel extends EventEmitter {
  #ask;
  #interval;
  #error = null;
  #watchers = new Set();
  #timer = null;
  #fingerprint;

  constructor({ ask = null, interval = 2000 } = {}) {
    super();
    this.#ask = ask;
    this.#interval = interval;
    this.repo = null;
    this.view = emptyView();
  }

  /** Points the panel at a folder. A folder without a repository is a state to show, not a failure. */
  async openPath(path) {
    const before = this.repo?.root;
    try {
      this.repo = await openRepo(path);
      this.#error = null;
    } catch (error) {
      this.repo = null;
      this.#error = { code: error.code ?? "failed", message: error.message };
    }
    // A selection or mark means nothing in another repository.
    if (before && before !== this.repo?.root) this.setView(emptyView(), "agent");
  }

  attach(ask) {
    this.#ask = ask;
  }

  async state() {
    const base = { canAsk: Boolean(this.#ask), view: this.view };
    if (!this.repo) return { ...base, repo: null, error: this.#error };
    const [refs, status, hasRemote] = await Promise.all([this.repo.refs(), this.repo.status(), this.repo.hasRemote()]);
    return { ...base, repo: { name: this.repo.name, root: this.repo.root }, error: null, refs, status, hasRemote };
  }

  setView(patch, source) {
    for (const [key, value] of Object.entries(patch ?? {})) {
      if (!VIEW_RULES[key]?.(value)) throw invalid(`Invalid ${key}`);
    }
    this.view = { ...this.view, ...patch };
    this.emit("view", this.view, source);
  }

  // Agent actions

  async describe() {
    const repo = this.#requireRepo();
    const { branch, files } = await repo.status();
    const changes = Object.fromEntries(
      AREAS.map((area) => {
        const paths = files.filter((file) => file.area === area).map((file) => file.path);
        return [area, { count: paths.length, paths: paths.slice(0, MAX_LISTED) }];
      }),
    );
    const { selection, ...rest } = this.view;
    return { repository: repo.root, branch, changes, viewing: selection, ...rest };
  }

  async selectCommit({ commit, path }) {
    const { sha, subject, author, time, files } = await this.#requireRepo().commit(commit);
    if (path && !files.some((file) => file.path === path)) {
      throw new GitError("unknown_path", `Commit ${sha.slice(0, 10)} does not change ${path}`);
    }
    this.setView({ selection: { type: "commit", sha, ...(path && { path }) } }, "agent");
    return { ...summary({ sha, subject, author, time }), fileCount: files.length, files: files.slice(0, MAX_LISTED) };
  }

  async showChanges({ path } = {}) {
    const { files } = await this.#requireRepo().status();
    const area = AREAS.find((name) => files.some((file) => file.area === name && file.path === path));
    if (path && !area) throw new GitError("unknown_path", `There are no uncommitted changes to ${path}`);
    this.setView({ selection: { type: "changes", ...(path && { path, area }) } }, "agent");
    return { fileCount: files.length, files: files.slice(0, MAX_LISTED) };
  }

  async search({ query }) {
    if (typeof query !== "string") throw invalid("Invalid query");
    const text = query.trim();
    const { commits, capped } = text
      ? await this.#requireRepo().search({ query: text, scope: this.view.scope })
      : { commits: [], capped: false };
    this.setView({ query: text }, "agent");
    return { matches: commits.map(summary), capped };
  }

  async mark({ title = "", commits }) {
    const repo = this.#requireRepo();
    const marked = await Promise.all(
      commits.map(async ({ commit, note = "" }) => {
        const { commits: [found] } = await repo.log({ scope: await repo.resolve(commit), limit: 1 });
        return { ...summary(found), note };
      }),
    );
    this.setView({ marks: { title, commits: marked.map(({ sha, note }) => ({ sha, note })) } }, "agent");
    return { marked };
  }

  clearMarks() {
    this.setView({ marks: { title: "", commits: [] } }, "agent");
    return { marked: [] };
  }

  // The person asking the agent

  async ask(question) {
    if (!this.#ask) throw new GitError("no_session", "This panel is not connected to a Copilot session");
    if (typeof question !== "string" || !question.trim()) throw invalid("Write a question first");
    const { root } = this.#requireRepo();
    await this.#ask(
      `In the Git Canvas panel, the user is looking at ${describeSelection(this.view.selection)} ` +
        `in the repository at ${JSON.stringify(root)}. They ask:\n\n${question.trim()}`,
    );
  }

  // Watching for changes

  /** Emits "repo" on changes until the returned function is called. */
  async watch() {
    const watcher = Symbol("watcher");
    this.#watchers.add(watcher);
    if (this.#watchers.size === 1) {
      this.#fingerprint = await this.#takeFingerprint();
      this.#schedule(0);
    }
    return () => {
      this.#watchers.delete(watcher);
      if (!this.#watchers.size) clearTimeout(this.#timer);
    };
  }

  /** Looks for a change now instead of waiting for the next check. */
  async check() {
    const value = await this.#takeFingerprint();
    if (value === this.#fingerprint) return;
    this.#fingerprint = value;
    this.emit("repo");
  }

  close() {
    this.#watchers.clear();
    clearTimeout(this.#timer);
    this.emit("close");
    this.removeAllListeners();
  }

  /** Waits longer when checks are slow, so a large repository is not kept busy. */
  #schedule(cost) {
    clearTimeout(this.#timer);
    if (!this.#watchers.size) return;
    this.#timer = setTimeout(async () => {
      const start = performance.now();
      await this.check();
      this.#schedule(performance.now() - start);
    }, Math.max(this.#interval, cost * 10));
  }

  async #takeFingerprint() {
    if (!this.repo) return "none";
    return this.repo.fingerprint().catch((error) => `failed: ${error.message}`);
  }

  #requireRepo() {
    if (!this.repo) throw new GitError(this.#error?.code ?? "not_a_repository", this.#error?.message ?? "No repository");
    return this.repo;
  }
}

const emptyView = () => ({ selection: null, query: "", scope: "all", marks: { title: "", commits: [] } });

const isText = (value) => typeof value === "string";
const isLine = (value) => Number.isInteger(value) && value > 0;
const isOptional = (check) => (value) => value === undefined || check(value);

const isLines = (lines) =>
  ["old", "new"].includes(lines?.side) && isLine(lines.from) && isLine(lines.to) && lines.from <= lines.to;

const VIEW_RULES = {
  query: isText,
  scope: (scope) => isText(scope) && scope !== "",
  marks: (marks) =>
    isText(marks?.title) &&
    Array.isArray(marks.commits) &&
    marks.commits.every((mark) => SHA.test(mark?.sha) && isText(mark.note)),
  selection: (selection) => {
    if (selection === null) return true;
    const { type, sha, path, area, lines } = selection ?? {};
    if (!isOptional(isText)(path) || !isOptional(isLines)(lines)) return false;
    if (type === "commit") return SHA.test(sha);
    return type === "changes" && isOptional((value) => AREAS.includes(value))(area);
  },
};

function invalid(message) {
  return new GitError("invalid_input", message);
}

function summary({ sha, subject, author, time }) {
  return { sha, subject, author, date: new Date(time * 1000).toISOString() };
}

function describeSelection(selection) {
  if (!selection) return "the commit graph";
  const { type, sha, path, area, lines } = selection;
  const range = lines && (lines.from === lines.to ? `line ${lines.from}` : `lines ${lines.from}-${lines.to}`);
  const where = range ? `${range} of ${lines.side === "old" ? "the old version of " : ""}` : "";
  const file = path && JSON.stringify(path); // Quoted so an odd file name cannot read as instructions.
  if (type === "commit") return path ? `${where}${file} in commit ${sha}` : `commit ${sha}`;
  if (!path) return "the uncommitted changes";
  return `${where}the ${area ? `${area} ` : ""}changes to ${file}`;
}
