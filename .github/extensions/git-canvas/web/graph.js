/**
 * Assigns each commit to a lane and lists the line segments that cross its row.
 *
 * `commits` is `[{ sha, parents }]`, newest first, with parents after children.
 * A segment covers half a row: "top" ends at the node, "bottom" starts at it.
 * Lanes past `maxLane` share its column, which keeps very wide histories readable.
 */
export function layoutGraph(commits, maxLane = Infinity) {
  let lanes = [];
  let colors = 0;

  return commits.map(({ sha, parents }) => {
    const before = lanes;
    const after = before.map((lane) => (lane?.sha === sha ? null : lane));
    const reserved = before.findIndex((lane) => lane?.sha === sha);
    const lane = reserved === -1 ? firstFree(after) : reserved;
    const color = reserved === -1 ? colors++ : before[reserved].color;
    const segments = [];
    const drawn = new Set();
    const draw = (start, end, half, lineColor) => {
      const from = Math.min(start, maxLane);
      const to = Math.min(end, maxLane);
      if (from === maxLane || to === maxLane) {
        const key = `${from}>${to}${half}`;
        if (drawn.has(key)) return;
        drawn.add(key);
      }
      segments.push({ from, to, half, color: lineColor });
    };

    before.forEach((line, index) => {
      if (line) draw(index, line.sha === sha ? lane : index, "top", line.color);
    });
    after.forEach((line, index) => {
      if (line) draw(index, index, "bottom", line.color);
    });

    // The first parent continues this lane even if another lane already waits for
    // it, so the two lines meet at the parent and show where the branch began.
    parents.forEach((parent, order) => {
      let target = order === 0 ? lane : after.findIndex((line) => line?.sha === parent);
      if (order === 0) after[lane] = { sha: parent, color };
      else if (target === -1) {
        target = firstFree(after);
        after[target] = { sha: parent, color: colors++ };
      }
      draw(lane, target, "bottom", after[target].color);
    });

    while (after.length && !after.at(-1)) after.pop();
    lanes = after;
    const width = Math.min(Math.max(before.length, after.length, lane + 1), maxLane + 1);
    return { lane: Math.min(lane, maxLane), color, segments, width };
  });
}

function firstFree(lanes) {
  const index = lanes.findIndex((lane) => !lane);
  return index === -1 ? lanes.length : index;
}
