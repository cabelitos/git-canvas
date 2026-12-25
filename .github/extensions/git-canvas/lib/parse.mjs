export const LOG_FORMAT = "%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s";
export const REF_FORMAT = "%(refname)%1f%(objectname)%1f%(*objectname)%1f%(symref)";

const MAX_LINE_LENGTH = 2000;
const REF_KINDS = [
  ["refs/heads/", "branch"],
  ["refs/remotes/", "remote"],
  ["refs/tags/", "tag"],
];

/** Reads `git log -z --format=LOG_FORMAT`. */
export function parseLog(text) {
  return text.split("\0").filter(Boolean).map((record) => {
    const [sha, parents, author, email, time, ...subject] = record.split("\x1f");
    return {
      sha,
      parents: parents ? parents.split(" ") : [],
      author,
      email,
      time: Number(time),
      subject: subject.join("\x1f"),
    };
  });
}

/** Reads `git for-each-ref --format=REF_FORMAT`. Tags resolve to the commit they point at. */
export function parseRefs(text) {
  return text.split("\n").flatMap((line) => {
    const [ref, sha, peeled, symref] = line.split("\x1f");
    const [prefix, kind] = REF_KINDS.find(([start]) => ref.startsWith(start)) ?? [];
    if (!kind || symref) return [];
    return [{ kind, name: ref.slice(prefix.length), ref, sha: peeled || sha }];
  });
}

/**
 * Reads `git status --porcelain=v2 --branch -z`. A file can appear once per area.
 * `conflict` says what each side did: "U" changed, "D" deleted, "A" added, ours first.
 */
export function parseStatus(text) {
  const branch = { oid: null, name: null, detached: false, upstream: null, ahead: 0, behind: 0 };
  const files = [];
  const records = text.split("\0");

  for (let index = 0; index < records.length; index++) {
    const record = records[index];
    const type = record[0];
    if (type === "#") readBranchHeader(branch, record);
    else if (type === "?") files.push({ area: "untracked", status: "A", path: record.slice(2) });
    else if (type === "u") files.push({ area: "conflicted", status: "U", path: afterFields(record, 10), conflict: record.slice(2, 4) });
    else if (type === "1" || type === "2") {
      const path = afterFields(record, type === "1" ? 8 : 9);
      const oldPath = type === "2" ? records[++index] : undefined;
      [["staged", record[2]], ["unstaged", record[3]]].forEach(([area, status]) => {
        if (status === ".") return;
        const moved = status === "R" || status === "C";
        files.push({ area, status, path, ...(moved && { oldPath }) });
      });
    }
  }
  return { branch, files };
}

function readBranchHeader(branch, record) {
  const [, key, ...rest] = record.split(" ");
  const value = rest.join(" ");
  if (key === "branch.oid") branch.oid = value === "(initial)" ? null : value;
  else if (key === "branch.head") {
    branch.detached = value === "(detached)";
    branch.name = branch.detached ? null : value;
  } else if (key === "branch.upstream") branch.upstream = value;
  else if (key === "branch.ab") {
    [branch.ahead, branch.behind] = rest.map((count) => Math.abs(Number(count)));
  }
}

function afterFields(record, count) {
  let position = 0;
  for (let field = 0; field < count; field++) position = record.indexOf(" ", position) + 1;
  return record.slice(position);
}

/** Reads `git diff --raw --numstat -z`: all raw records, then all numstat records. */
export function parseChanges(text) {
  const changes = new Map();
  const tokens = text.split("\0");

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.startsWith(":")) {
      const status = token.slice(token.lastIndexOf(" ") + 1)[0];
      const moved = status === "R" || status === "C";
      const oldPath = moved ? tokens[++index] : undefined;
      const path = tokens[++index];
      changes.set(path, { status, path, ...(moved && { oldPath }), added: 0, deleted: 0, binary: false });
    } else if (token) {
      const [added, deleted, ...name] = token.split("\t");
      let path = name.join("\t");
      if (!path) {
        index += 2;
        path = tokens[index];
      }
      const change = changes.get(path);
      if (!change) continue;
      change.binary = added === "-";
      change.added = Number(added) || 0;
      change.deleted = Number(deleted) || 0;
    }
  }
  return [...changes.values()];
}

/** Reads the patch of a single file, including the combined form git prints for conflicts. */
export function parseDiff(text, { maxLines = 3000 } = {}) {
  const result = { binary: false, notes: [], hunks: [], truncated: false };
  let hunk = null;
  let oldLine = 0;
  let newLine = 0;
  let markers = 1;
  let oldMode = "";
  let count = 0;

  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();

  for (const line of lines) {
    const header = /^(@@+) -(\d+)\S* .*?\+(\d+)\S* @@+/.exec(line);
    if (header) {
      hunk = { header: line, lines: [] };
      markers = header[1].length - 1;
      oldLine = Number(header[2]);
      newLine = Number(header[3]);
      result.hunks.push(hunk);
      continue;
    }
    if (hunk && (line === "" || /^[ +\-\\]/.test(line))) {
      if (count++ >= maxLines) {
        result.truncated = true;
        break;
      }
      if (line[0] === "\\") {
        hunk.lines.push({ kind: "meta", old: null, new: null, text: line.slice(2) });
        continue;
      }
      const prefix = line.slice(0, markers);
      const kind = prefix.includes("+") ? "add" : prefix.includes("-") ? "del" : "context";
      const body = line.slice(markers);
      hunk.lines.push({
        kind,
        old: kind === "add" || markers > 1 ? null : oldLine++,
        new: kind === "del" ? null : newLine++,
        text: body.length > MAX_LINE_LENGTH ? `${body.slice(0, MAX_LINE_LENGTH)}…` : body,
      });
      continue;
    }
    hunk = null;
    if (line.startsWith("Binary files ")) result.binary = true;
    else if (line.startsWith("old mode ")) oldMode = line.slice(9);
    else if (line.startsWith("new mode ")) result.notes.push(`Mode changed from ${oldMode} to ${line.slice(9)}`);
  }
  return result;
}
