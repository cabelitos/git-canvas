/**
 * Works out which lines a click on a line number selects. `extend` is true for a Shift-click.
 * `area` is the part of the file the line is in, and is undefined in a commit. `anchor` is where a
 * range starts, and `picked` is the current selection; both are null at first.
 * Returns the new anchor and lines, with null lines to clear the selection, or null for a line without a number.
 */
export function pickLine({ line, area, extend, anchor, picked }) {
  const isHere = (other) => other !== null && other.area === area;
  const extending = extend && isHere(anchor) && line[anchor.side] !== null;
  const side = extending ? anchor.side : line.new !== null ? "new" : "old";
  const number = line[side];
  if (!number) return null;

  const start = extending ? anchor : { side, number, area };
  const lines = { side, from: Math.min(start.number, number), to: Math.max(start.number, number) };
  const again = !extending && isHere(picked) && picked.lines.side === side && picked.lines.from === number && picked.lines.to === number;
  return { anchor: start, lines: again ? null : lines };
}
