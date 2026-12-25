import { h, svg } from "./dom.js";
import { fullDate, initials, plural, shortAge } from "./format.js";

export const WORKTREE = "worktree";
const ROW = 28;
const LANE = 14;
const LANE_COLORS = 8;
const OVERSCAN = 10;
const MAX_REFS = 3;

const laneX = (lane) => 10 + lane * LANE;
const laneColor = (color) => `var(--lane-${color % LANE_COLORS})`;

/** The scrolling list of commits. Only the rows near the visible area exist in the page. */
export class GraphView {
  #root;
  #rows = h("div", { class: "rows" });
  #data = { items: [], layout: [] };
  #handlers;
  #frame = 0;

  constructor(root, { onSelect, onNearEnd }) {
    this.#root = root;
    this.#handlers = { onSelect, onNearEnd };
    root.replaceChildren(this.#rows);
    root.addEventListener("scroll", () => this.#queue());
    root.addEventListener("keydown", (event) => this.#onKey(event));
    root.addEventListener("click", (event) => {
      const row = event.target.closest(".row");
      if (row) onSelect(this.#data.items[Number(row.dataset.index)].sha);
    });
    new ResizeObserver(() => this.#queue()).observe(root);
  }

  /** `data` holds items, layout, refs, selected, matches and marks. */
  update(data) {
    this.#data = data;
    this.#rows.style.height = `${data.items.length * ROW}px`;
    this.#draw();
  }

  reveal(sha) {
    const index = this.#data.items.findIndex((item) => item.sha === sha);
    if (index === -1) return;
    const top = index * ROW;
    const { scrollTop, clientHeight } = this.#root;
    if (top < scrollTop) this.#root.scrollTop = top;
    else if (top + ROW * 2 > scrollTop + clientHeight) this.#root.scrollTop = top - clientHeight / 2;
    this.#draw();
  }

  #queue() {
    cancelAnimationFrame(this.#frame);
    this.#frame = requestAnimationFrame(() => this.#draw());
  }

  #draw() {
    const { items } = this.#data;
    const first = Math.max(0, Math.floor(this.#root.scrollTop / ROW) - OVERSCAN);
    const last = Math.min(items.length, Math.ceil((this.#root.scrollTop + this.#root.clientHeight) / ROW) + OVERSCAN);
    this.#rows.replaceChildren(...items.slice(first, last).map((item, offset) => this.#row(item, first + offset)));

    const active = this.#rows.querySelector('[aria-selected="true"]');
    if (active) this.#root.setAttribute("aria-activedescendant", active.id);
    else this.#root.removeAttribute("aria-activedescendant");
    if (last > items.length - 50) this.#handlers.onNearEnd();
  }

  #row(item, index) {
    const { layout, refs, selected, matches, marks, items } = this.#data;
    const placed = layout[index];
    const mark = marks.get(item.sha);
    const isWorktree = item.sha === WORKTREE;
    const text = isWorktree ? plural(item.count, "uncommitted change") : item.subject || "(no message)";
    const names = refs.get(item.sha) ?? [];
    const subject = mark === undefined ? text : h("mark", {}, text);

    return h(
      "div",
      {
        class: `row${matches && !matches.has(item.sha) ? " dim" : ""}`,
        id: `row-${index}`,
        role: "option",
        "aria-selected": String(item.sha === selected),
        "aria-setsize": items.length,
        "aria-posinset": index + 1,
        "data-index": index,
        style: `top:${index * ROW}px;--lane:${laneColor(placed.color)}`,
      },
      h("span", { class: "lanes", "aria-hidden": "true" }, drawLanes(placed, isWorktree, names.some((ref) => ref.head))),
      names.length > 0 && h("span", { class: "refs" }, drawRefs(names)),
      h("span", { class: "subject", title: mark || text }, subject),
      !isWorktree && [
        h("span", { class: "who", title: item.author },
          h("span", { class: "initials" }, initials(item.author)), h("span", { class: "full" }, item.author)),
        h("span", { class: "when", title: fullDate(item.time) }, shortAge(item.time)),
      ],
    );
  }

  #onKey(event) {
    const { items, selected } = this.#data;
    if (!items.length) return;
    const page = Math.max(1, Math.floor(this.#root.clientHeight / ROW) - 1);
    const steps = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page, Home: -Infinity, End: Infinity };
    if (!(event.key in steps) || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    const current = items.findIndex((item) => item.sha === selected);
    const next = Math.min(items.length - 1, Math.max(0, current + steps[event.key]));
    this.#handlers.onSelect(items[next].sha);
  }
}

function drawLanes({ lane, color, segments, width }, isWorktree, isHead) {
  const middle = ROW / 2;
  const lines = segments.map(({ from, to, half, color: line }) => {
    const [start, end] = half === "top" ? [0, middle] : [middle, ROW];
    const bend = (start + end) / 2;
    const [a, b] = [laneX(from), laneX(to)];
    return svg("path", {
      d: a === b ? `M${a} ${start}V${end}` : `M${a} ${start}C${a} ${bend} ${b} ${bend} ${b} ${end}`,
      fill: "none", stroke: laneColor(line), "stroke-width": 2,
    });
  });
  const look = isWorktree
    ? { r: 4.5, fill: "var(--bg)", stroke: "var(--fg-muted)", "stroke-width": 1.5, "stroke-dasharray": "2.5 2" }
    : isHead
      ? { r: 5, fill: "var(--bg)", stroke: laneColor(color), "stroke-width": 3 }
      : { r: 4.5, fill: laneColor(color), stroke: "var(--bg)", "stroke-width": 1.5 };
  return svg("svg", { width: laneX(width - 1) + 10, height: ROW }, lines, svg("circle", { cx: laneX(lane), cy: middle, ...look }));
}

function drawRefs(names) {
  const shown = names.slice(0, MAX_REFS);
  const hidden = names.slice(MAX_REFS);
  return [
    ...shown.map((ref) =>
      h("span", { class: `ref ${ref.kind}${ref.head ? " head" : ""}`, title: `${REF_LABELS[ref.kind]} ${ref.name}` }, ref.name)),
    hidden.length > 0 && h("span", { class: "ref more", title: hidden.map((ref) => ref.name).join("\n") }, `+${hidden.length}`),
  ];
}

const REF_LABELS = { branch: "Branch", remote: "Remote branch", tag: "Tag", detached: "Detached" };
