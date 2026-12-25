import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { colorLines, hasColors } from "./color.mjs";
import { LOG_FORMAT, REF_FORMAT, parseChanges, parseDiff, parseLog, parseRefs, parseStatus } from "./parse.mjs";

const READ_TIMEOUT = 30_000;
const WRITE_TIMEOUT = 10 * 60_000; // Commit hooks can run a whole test suite.
const MAX_OUTPUT = 64 * 1024 * 1024;
const MAX_PATCH = 4 * 1024 * 1024;
const WHOLE_FILE = 1_000_000; // Lines of context, more than any file that gets colored has.
const MAX_WATCHED_FILES = 500;
const HOOK_GRACE = 250;

const DIFF_OPTIONS = ["--no-color", "--no-ext-diff", "--no-textconv", "--submodule=short", "-M"];
const LIST_OPTIONS = ["--raw", "--numstat", "-z", "--no-abbrev", ...DIFF_OPTIONS];
const FROM_STDIN = ["--pathspec-from-file=-", "--pathspec-file-nul"];
const SWITCH = ["switch", "-q", "--no-overwrite-ignore"]; // By default git replaces ignored files such as .env.

const CONFLICTS = {
  DD: "Deleted on both branches.",
  AU: "Added here only, as part of a conflicting rename.",
  UA: "Added on the other branch only, as part of a conflicting rename.",
  UD: "Changed here but deleted on the other branch.",
  DU: "Deleted here but changed on the other branch.",
};

export class GitError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "GitError";
    this.code = code;
  }
}

/** Finds the repository that contains `path`. */
export async function openRepo(path) {
  let root;
  try {
    root = (await run(path, ["rev-parse", "--show-toplevel"])).text.replace(/\r?\n$/, "");
  } catch (error) {
    throw new GitError("not_a_repository", `${path} is not inside a git working tree. ${error.message}`);
  }
  return new Repo(root);
}

class Repo {
  #writes = Promise.resolve();

  constructor(root) {
    this.root = root;
    this.name = basename(root);
  }

  async refs() {
    const { text } = await this.#read([
      "for-each-ref", "--sort=-creatordate", `--format=${REF_FORMAT}`, "refs/heads", "refs/remotes", "refs/tags",
    ]);
    return parseRefs(text);
  }

  /** Resolves a revision to a commit SHA. Everything else in this class works on SHAs. */
  async resolve(revision) {
    const fail = () => new GitError("unknown_revision", `Unknown revision: ${revision}`);
    if (typeof revision !== "string" || !revision || revision.startsWith("-") || /[\0\n]/.test(revision)) throw fail();
    try {
      return (await this.#read(["rev-parse", "--verify", "--quiet", `${revision}^{commit}`])).text.trim();
    } catch {
      throw fail();
    }
  }

  /** `scope` is "all" or a revision. */
  async log({ scope = "all", skip = 0, limit = 300 } = {}) {
    const { text } = await this.#read([
      "log", "-z", `--format=${LOG_FORMAT}`, "--no-show-signature", "--topo-order",
      `--skip=${skip}`, `--max-count=${limit + 1}`, ...(await this.#scope(scope)), "--",
    ]);
    const commits = parseLog(text);
    return { commits: commits.slice(0, limit), more: commits.length > limit };
  }

  async search({ query, scope = "all", limit = 200 }) {
    const revisions = await this.#scope(scope);
    const find = async (filter) => {
      const { text } = await this.#read([
        "log", "-z", `--format=${LOG_FORMAT}`, "--no-show-signature", "--fixed-strings", "--regexp-ignore-case",
        `--max-count=${limit + 1}`, `--${filter}=${query}`, ...revisions, "--",
      ]);
      return parseLog(text);
    };
    const results = await Promise.all([find("grep"), find("author"), this.#bySha(query)]);
    const found = new Map(results.flat().map((commit) => [commit.sha, commit]));
    const commits = [...found.values()].sort((a, b) => b.time - a.time);
    return { commits: commits.slice(0, limit), capped: commits.length > limit };
  }

  async commit(revision) {
    const sha = await this.resolve(revision);
    const { text } = await this.#read([
      "log", "-1", "--no-show-signature", "--format=%P%x1f%an%x1f%ae%x1f%at%x1f%cn%x1f%ct%x1f%s%x1f%b", sha, "--",
    ]);
    const [parents, author, email, time, committer, commitTime, subject, ...body] = text.split("\x1f");
    const changes = await this.#read([
      "diff", ...LIST_OPTIONS, await this.#base(sha), sha, "--",
    ]);
    return {
      sha,
      parents: parents ? parents.split(" ") : [],
      author,
      email,
      time: Number(time),
      committer,
      commitTime: Number(commitTime),
      subject,
      body: body.join("\x1f").trim(),
      files: parseChanges(changes.text),
    };
  }

  /**
   * What someone needs to know before replacing the last commit: its whole message, and a remote
   * branch that already has it, if there is one. Returns null before the first commit.
   */
  async lastCommit() {
    const sha = await this.resolve("HEAD").catch(() => null);
    if (!sha) return null;
    const [message, remotes] = await Promise.all([
      this.#read(["log", "-1", "--no-show-signature", "--format=%B", sha, "--"]),
      this.#read(["for-each-ref", "--contains", sha, "--format=%(symref)%1f%(refname:lstrip=2)", "refs/remotes"]),
    ]);
    const names = remotes.text.split("\n").filter((line) => line.startsWith("\x1f")); // Others are aliases such as origin/HEAD.
    return { sha, message: message.text.trimEnd(), remote: names[0]?.slice(1) ?? null };
  }

  /** `staged` identifies exactly what a commit would contain now. Pass it to `commitStaged`. */
  async status() {
    const [raw, stagedList, unstagedList] = await Promise.all([
      this.#rawStatus(),
      this.#read(["diff", ...LIST_OPTIONS, "--cached"]),
      this.#read(["diff", ...LIST_OPTIONS]),
    ]);
    const byPath = ({ text }) => new Map(parseChanges(text).map((change) => [change.path, change]));
    const counts = { staged: byPath(stagedList), unstaged: byPath(unstagedList) };
    const status = parseStatus(raw);
    for (const file of status.files) {
      const change = counts[file.area]?.get(file.path);
      if (change) Object.assign(file, { added: change.added, deleted: change.deleted, binary: change.binary });
    }
    return { ...status, staged: stagedId(status.branch, stagedList.text) };
  }

  /** Reads one file's patch, from a commit (`sha`) or from the working tree (`area`). */
  async diff({ sha, area, path, oldPath }) {
    const paths = oldPath ? [oldPath, path] : [path];
    let start = ["diff"];
    let end;
    if (sha) {
      const commit = await this.resolve(sha);
      end = [await this.#base(commit), commit, "--", ...paths];
    } else if (area === "untracked") {
      await this.#requireUntracked(path);
      if (path.endsWith("/")) return note("This folder is a separate git repository.");
      if ((await lstat(join(this.root, path))).isSymbolicLink()) {
        const target = await readlink(join(this.root, path));
        return parseDiff(`@@ -0,0 +1 @@ link to\n+${target.replaceAll("\n", " ")}\n`);
      }
      start = ["diff", "--no-index"];
      end = ["--", "/dev/null", `./${path}`];
    } else {
      end = [...(area === "staged" ? ["--cached"] : []), "--", ...paths];
    }
    const patch = (context) => this.#read([...start, `-U${context}`, ...DIFF_OPTIONS, ...end], {
      maxBytes: MAX_PATCH, truncate: true, okCodes: area === "untracked" ? [0, 1] : [0],
    });
    const { text, truncated } = await patch(3);
    const diff = parseDiff(text);
    diff.truncated ||= truncated;
    if (area === "conflicted" && !diff.hunks.length) {
      const { files } = parseStatus(await this.#rawStatus());
      const reason = CONFLICTS[files.find((file) => file.path === path)?.conflict];
      if (reason) return note(`${reason} Marking it resolved keeps whatever is on disk now, or removes it if nothing is.`);
    }
    if (area !== "conflicted" && diff.hunks.length && hasColors(path)) addColors(diff, path, await patch(WHOLE_FILE));
    return diff;
  }

  stage(paths) {
    return this.#write(async () => {
      const files = await this.#requireChanged(paths, ["unstaged", "untracked", "conflicted"]);
      const present = [];
      const gone = files.flatMap((file) => file.oldPath ?? []);
      for (const file of files) {
        const missing = file.area === "conflicted" && !(await lstat(join(this.root, file.path)).catch(() => null));
        (missing || file.status === "D" ? gone : present).push(file.path);
      }
      // "git add" keeps file modes and the spelling of folders. It is forced because it
      // refuses tracked files in ignored folders, and git has already listed these paths.
      if (present.length) await this.#change(["add", "-f", "--sparse", ...FROM_STDIN], present.join("\0"));
      // For a deleted file, "git add" would also take everything in a folder that replaced it.
      if (gone.length) await this.#change(["update-index", "--force-remove", "-z", "--stdin"], gone.join("\0"));
    });
  }

  unstage(paths) {
    return this.#write(async () => {
      const names = (await this.#requireChanged(paths, ["staged"])).flatMap((file) => [file.path, file.oldPath ?? []].flat());
      const { files } = parseStatus(await this.#rawStatus());
      const inside = files.find((file) =>
        file.area === "staged" && !names.includes(file.path) && names.some((name) => file.path.startsWith(`${name}/`)));
      if (inside) throw new GitError("blocked", `Unstage ${inside.path} first. It is in a folder that replaced this file.`);
      await this.#change(["reset", "-q", ...FROM_STDIN], names.join("\0"));
    });
  }

  /**
   * Commits only if the staged files and the last commit are still the ones `status` described.
   * `amend` replaces the last commit, and also works with nothing staged.
   */
  commitStaged({ message, staged, amend = false }) {
    return this.#write(async () => {
      if (typeof message !== "string" || !message.trim()) {
        throw new GitError("empty_message", "Write a commit message first");
      }
      if ((await this.status()).staged !== staged) {
        throw new GitError("changed", "The staged files or the branch changed since you last saw them. Check them and commit again.");
      }
      await this.#change(["commit", "-q", ...(amend ? ["--amend"] : []), "-F", "-"], message);
      return { sha: await this.resolve("HEAD") };
    });
  }

  /**
   * Runs the person's own `git fetch` and reports whether it brought anything new.
   * It does not touch the index or any file, so it does not hold up other changes.
   */
  async fetch() {
    const refs = async () => (await this.#read([
      "for-each-ref", "--format=%(refname) %(objectname)", "refs/remotes", "refs/tags",
    ])).text;
    const before = await refs();
    await this.#change(["fetch", "-q"]);
    return { changed: (await refs()) !== before };
  }

  async hasRemote() {
    return (await this.#read(["remote"])).text !== "";
  }

  switchBranch(name) {
    return this.#write(async () => {
      if (await this.#hasRef(`refs/heads/${name}`)) await this.#change([...SWITCH, name]);
      else if (await this.#hasRef(`refs/remotes/${name}`)) await this.#change([...SWITCH, "--track", name]);
      else throw new GitError("unknown_revision", `Unknown branch: ${name}`);
    });
  }

  createBranch({ name, at = "HEAD", checkout = false }) {
    return this.#write(async () => {
      await this.#requireBranchName(name);
      const sha = await this.resolve(at);
      await this.#change(checkout ? [...SWITCH, "--no-track", "-c", name, sha] : ["branch", "--no-track", name, sha]);
    });
  }

  /** A value that changes whenever refs, remotes, the index or a changed file changes, and differs between folders. */
  async fingerprint() {
    const [remotes, refs, status] = await Promise.all([
      this.#read(["remote"]),
      this.#read(["for-each-ref", "--format=%(refname) %(objectname)"]),
      this.#rawStatus(),
    ]);
    const hash = createHash("sha256").update(this.root).update(remotes.text).update(refs.text).update(status);
    const files = parseStatus(status).files.filter((file) => file.area !== "staged").slice(0, MAX_WATCHED_FILES);
    const stats = await Promise.all(files.map((file) => lstat(join(this.root, file.path)).catch(() => null)));
    for (const stat of stats) hash.update(stat ? `${stat.mtimeMs}:${stat.size};` : "missing;");
    return hash.digest("base64");
  }

  async #rawStatus() {
    // Copies are reported as new files, because a copy can be staged without its original.
    return (await this.#read([
      "-c", "status.renames=true", "status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all",
    ])).text;
  }

  async #scope(scope) {
    if (scope !== "all") return [await this.resolve(scope)];
    const head = await this.resolve("HEAD").catch(() => null);
    return ["--branches", "--remotes", "--tags", ...(head ? [head] : [])];
  }

  async #bySha(query) {
    if (!/^[0-9a-f]{4,64}$/i.test(query)) return [];
    const sha = await this.resolve(query).catch(() => null);
    return sha ? (await this.log({ scope: sha, limit: 1 })).commits : [];
  }

  /** The tree a commit is compared with: its first parent, or the empty tree for a root commit. */
  async #base(sha) {
    try {
      return await this.resolve(`${sha}^1`);
    } catch {
      return (await this.#read(["hash-object", "-t", "tree", "--stdin"])).text.trim();
    }
  }

  async #hasRef(ref) {
    return this.#read(["show-ref", "--verify", "--quiet", ref]).then(() => true, () => false);
  }

  async #requireBranchName(name) {
    const fail = () => new GitError("invalid_branch", `"${name}" is not a valid branch name`);
    if (typeof name !== "string" || !name || name.startsWith("-")) throw fail();
    const checked = await this.#read(["check-ref-format", "--branch", name]).catch(() => null);
    if (checked?.text.trim() !== name) throw fail(); // Shorthand such as @{-1} expands to something else.
  }

  async #requireUntracked(path) {
    const { text } = path
      ? await this.#read(["ls-files", "--others", "--exclude-standard", "-z", "--", path]).catch(() => ({ text: "" }))
      : { text: "" };
    if (!text.split("\0").includes(path) || !path) throw unknownPath(path);
  }

  async #requireChanged(paths, areas) {
    const { files } = parseStatus(await this.#rawStatus());
    const changed = new Map(files.filter((file) => areas.includes(file.area)).map((file) => [file.path, file]));
    const missing = paths.find((path) => !changed.has(path));
    if (missing !== undefined || !paths.length) throw unknownPath(missing);
    return paths.map((path) => changed.get(path));
  }

  #read(args, options) {
    return run(this.root, args, options);
  }

  #change(args, input) {
    return run(this.root, args, { input, write: true });
  }

  /** Runs one change at a time so two clicks cannot collide on the index lock. */
  #write(task) {
    const result = this.#writes.then(task);
    this.#writes = result.catch(() => {});
    return result;
  }
}

/**
 * Adds `parts` to the lines of a diff, read from the same diff with the whole file around it.
 * The lines alone are not enough, because they can start inside a long comment or string.
 */
function addColors(diff, path, { text, truncated }) {
  if (truncated) return;
  const linesOf = ({ hunks }) => hunks.flatMap((hunk) => hunk.lines);
  const whole = linesOf(parseDiff(text, { maxLines: Infinity }));
  for (const side of ["new", "old"]) {
    const shown = linesOf(diff).filter((line) => (side === "new" ? line.new : line.kind === "del"));
    const file = whole.filter((line) => line[side]);
    const colored = shown.length ? colorLines(file.map((line) => line.text), path) : null;
    if (!colored) continue;
    for (const line of shown) {
      const index = line[side] - 1;
      // The file can change between the two reads. A line that no longer matches stays plain.
      const matches = file[index]?.text === line.text;
      if (matches && colored[index].some(([group]) => group)) line.parts = colored[index];
    }
  }
}

const note = (text) => ({ ...parseDiff(""), notes: [text] });

function stagedId({ oid, name }, list) {
  return createHash("sha256").update(JSON.stringify([oid, name, list])).digest("base64");
}

function unknownPath(path) {
  return new GitError("unknown_path", `Git does not report this file as changed: ${path}`);
}

const TAKES_PATHS = new Set(["add", "diff", "ls-files", "reset"]);

function environment(command, write) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  // Hooks inherit this, and it would stop their own patterns such as '*.js' from matching.
  if (TAKES_PATHS.has(command)) env.GIT_LITERAL_PATHSPECS = "1";
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX"]) delete env[name];
  if (write) env.GIT_EDITOR = "true";
  else Object.assign(env, { GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" });
  return env;
}

function run(cwd, args, { input, write = false, maxBytes = MAX_OUTPUT, truncate = false, okCodes = [0] } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, {
      cwd, env: environment(args[0], write), windowsHide: true, timeout: write ? WRITE_TIMEOUT : READ_TIMEOUT,
    });
    const output = [];
    let errors = "";
    let size = 0;
    let truncated = false;
    let done = false;

    child.on("error", (error) => reject(new GitError("git_failed", error.message)));
    child.stdin.on("error", () => {}); // Git may exit before it reads all of its input.
    child.stdin.end(input ?? "");
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      if (errors.length < 20_000) errors += chunk;
    });
    child.stdout.on("data", (chunk) => {
      if (truncated || done) return;
      size += chunk.length;
      output.push(chunk);
      if (size > maxBytes) {
        truncated = true;
        child.kill();
      }
    });
    const finish = (code, signal) => {
      if (done) return;
      done = true;
      const text = Buffer.concat(output).toString("utf8");
      if (okCodes.includes(code) && !truncated) resolve({ text, truncated });
      else if (truncated && truncate) resolve({ text: text.slice(0, text.lastIndexOf("\n") + 1), truncated });
      else if (truncated) reject(new GitError("too_large", `git ${args[0]} returned too much output`));
      else if (signal) reject(new GitError("timeout", `git ${args[0]} took too long and was stopped`));
      else reject(new GitError("git_failed", errors.trim() || text.trim() || `git ${args[0]} failed`));
    };
    child.on("close", finish);
    // A hook can leave a process behind that keeps the output open long after git is done.
    if (write) child.on("exit", (code, signal) => setTimeout(finish, HOOK_GRACE, code, signal));
  });
}
