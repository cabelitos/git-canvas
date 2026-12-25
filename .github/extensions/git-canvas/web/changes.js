/**
 * Turns git's list of changes, where a part-staged file appears twice, into one row per file.
 * `ticked` says whether the next commit has all of a file's changes, none of them, or some ("mixed").
 */
export function groupChanges(files) {
  const conflicts = files.filter((file) => file.area === "conflicted");
  const byPath = new Map();
  for (const file of files) {
    if (file.area === "conflicted") continue;
    byPath.set(file.path, [...(byPath.get(file.path) ?? []), file]);
  }
  const rows = [...byPath].map(([path, found]) => {
    const parts = found.sort((a, b) => (b.area === "staged") - (a.area === "staged"));
    const staged = parts[0].area === "staged";
    return {
      path,
      oldPath: parts.find((part) => part.oldPath)?.oldPath,
      status: statusOf(parts),
      added: sum(parts, "added"),
      deleted: sum(parts, "deleted"),
      binary: parts.some((part) => part.binary),
      ticked: staged && parts.length > 1 ? "mixed" : staged,
      parts,
    };
  });
  return { conflicts, rows: rows.sort((a, b) => (a.path < b.path ? -1 : 1)) };
}

/** Compares the file on disk with the last commit, so a file deleted and then written again is modified. */
function statusOf([first, later]) {
  if (!later) return first.status;
  if (later.status === "D") return "D";
  return first.status === "D" ? "M" : first.status;
}

const sum = (parts, name) => parts.reduce((total, part) => total + (part[name] ?? 0), 0);

/** Drops the parts of a selection that no longer exist. Returns the same object if all of it does. */
export function keepSelection(selection, files) {
  if (selection?.type !== "changes" || !selection.path) return selection;
  const areas = files.filter((file) => file.path === selection.path).map((file) => file.area);
  if (!areas.length) return { type: "changes" };
  if (selection.lines && areas.includes(selection.area)) return selection;
  const area = areas.length === 1 ? areas[0] : undefined;
  if (!selection.lines && selection.area === area) return selection;
  return { type: "changes", path: selection.path, ...(area && { area }) };
}
