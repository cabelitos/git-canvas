import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_NOSYSTEM = "1";

/**
 * Adds the trailer from TEST_COMMIT_TRAILER, for machines whose signing policy
 * rejects commits without one. Every commit a test makes must use this.
 */
export function message(text) {
  const trailer = process.env.TEST_COMMIT_TRAILER;
  return trailer ? `${text}\n\n${trailer}` : text;
}

export function tempDir(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "git-canvas-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Creates an empty repository that is removed when the test ends. */
export function tempRepo(t) {
  const root = tempDir(t);
  let clock = 1700000000;
  const git = (...args) => {
    const date = `${clock++} +0000`;
    return execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    }).trimEnd();
  };
  const write = (path, content) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  const commit = (text, files = {}) => {
    for (const [path, content] of Object.entries(files)) write(path, content);
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", message(text));
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test Person");
  git("config", "user.email", "test@example.com");
  return { root, git, write, commit };
}
