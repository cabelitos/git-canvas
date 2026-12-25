import { h } from "./dom.js";
import { pickLine } from "./lines.js";

const KINDS = { M: "Modified", A: "Added", D: "Deleted", R: "Renamed", C: "Copied", U: "Conflict", T: "Type changed" };
const SIGNS = { add: "+", del: "-", context: " " };

/** One changed file: a header that opens to show its diffs, whose lines can be picked. */
export class FileCard {
  element = h("article", { class: "file" });
  isOpen = false;
  #options;
  #header = h("header");
  #box = null;
  #toggleButton = null;
  #body = h("div");
  #lines = [];
  #anchor = null;
  #picked = null;
  #loaded = "";
  #request = 0;

  /**
   * `options` holds file, buttons, diffs, onToggle, onPick and optionally onTick, which adds a checkbox.
   * Each of `diffs` has a load function and the file as it is in that diff, with a title if there are several.
   */
  constructor(options) {
    this.element.append(this.#header, this.#body);
    this.#body.addEventListener("click", (event) => this.#onClick(event));
    this.#body.addEventListener("keydown", (event) => this.#onKey(event));
    this.update(options);
  }

  update(options) {
    const focused = this.#header.contains(document.activeElement) && document.activeElement;
    this.#options = options;
    const { file, buttons, onTick } = options;
    // A conflict has no checkbox until it is resolved.
    if (!onTick) this.#box = null;
    else this.#box ??= h("input", {
      type: "checkbox", "aria-label": `Commit ${file.path}`, onchange: () => this.#options.onTick(this.#box.checked),
    });
    const split = file.path.lastIndexOf("/", file.path.length - 2) + 1;
    const toggle = h(
      "button",
      { class: "toggle", type: "button", "aria-expanded": String(this.isOpen), title: file.path, onclick: () => this.#toggle() },
      h("span", { class: `kind ${file.status}`, title: KINDS[file.status] ?? file.status }, file.status),
      h("span", { class: "path" }, h("span", { class: "folder" }, file.path.slice(0, split)), h("span", { class: "name" }, file.path.slice(split))),
      h("span", { class: "counts" },
        file.binary && h("span", { class: "muted" }, "binary"),
        file.added > 0 && h("span", { class: "plus" }, `+${file.added}`),
        file.deleted > 0 && h("span", { class: "minus" }, `-${file.deleted}`)),
    );
    this.#toggleButton = toggle;
    this.#header.replaceChildren(...(this.#box ? [this.#box] : []), toggle, ...buttons);
    if (focused) (focused === this.#box ? focused : toggle).focus();
  }

  /** `ticked` is true, false or "mixed". */
  tick(ticked) {
    if (this.#box) setBox(this.#box, ticked);
  }

  async open() {
    this.isOpen = true;
    this.#toggleButton.setAttribute("aria-expanded", "true");
    await this.refresh();
  }

  close() {
    this.isOpen = false;
    this.#request++;
    this.#loaded = "";
    this.#toggleButton.setAttribute("aria-expanded", "false");
    this.#body.replaceChildren();
  }

  /** Reloads an open diff. An unchanged diff is left alone, so scrolling and selected text survive. */
  async refresh() {
    if (!this.isOpen) return;
    const request = ++this.#request;
    let diffs;
    try {
      diffs = await Promise.all(this.#options.diffs.map(async ({ title, file, load }) => ({ title, file, diff: await load() })));
    } catch (error) {
      if (request === this.#request) this.#body.replaceChildren(note(error.message));
      this.#loaded = "";
      return;
    }
    const text = JSON.stringify(diffs);
    if (request !== this.#request || text === this.#loaded) return;
    this.#loaded = text;
    this.#render(diffs);
  }

  /** `picked` holds lines and the area they are in, or is null. */
  pick(picked) {
    this.#picked = picked;
    if (!picked) this.#anchor = null;
    for (const { line, area, element } of this.#lines) {
      const lines = picked?.area === area ? picked?.lines : null;
      const number = lines && line[lines.side];
      element.classList.toggle("picked", Boolean(number) && number >= lines.from && number <= lines.to);
    }
  }

  #toggle() {
    if (this.isOpen) this.close();
    else this.open();
    this.#options.onToggle(this.isOpen);
  }

  #render(diffs) {
    this.#lines = [];
    this.#body.replaceChildren(...diffs.flatMap(({ title, file, diff }) => [
      ...(title ? [h("h3", {}, title)] : []),
      ...this.#diff(diff, file),
    ]));
    const first = this.#lines[0]?.element.querySelector("button");
    if (first) first.tabIndex = 0;
    this.pick(this.#picked);
  }

  #diff(diff, file) {
    const notes = [...(file.oldPath ? [`${KINDS[file.status] ?? "Moved"} from ${file.oldPath}`] : []), ...diff.notes];
    if (diff.binary) notes.push("Binary file, no text to show");
    else if (!diff.hunks.length && !notes.length) notes.push("No text changes");

    const rows = diff.hunks.flatMap((hunk) => [
      h("div", { class: "hunk" }, hunk.header),
      ...hunk.lines.map((line) => this.#line(line, file.area)),
    ]);
    return [
      ...notes.map(note),
      ...(rows.length ? [h("div", { class: "diff" }, h("div", { class: "lines" }, rows))] : []),
      ...(diff.truncated ? [note("This diff is too long to show in full. The rest is left out.")] : []),
    ];
  }

  #line(line, area) {
    if (line.kind === "meta") return h("div", { class: "line meta" }, h("span", { class: "text" }, `        ${line.text}`));
    const number = line.new ?? line.old;
    const element = h(
      "div",
      { class: `line ${line.kind}` },
      h("button", { type: "button", tabindex: -1, "data-line": this.#lines.length, "aria-label": `Line ${number}, ${LABELS[line.kind]}` }, String(number ?? "")),
      h("span", { class: "sign" }, SIGNS[line.kind]),
      h("span", { class: "text" }, line.parts?.map(([group, text]) => (group ? h("span", { class: `code-${group}` }, text) : text)) ?? line.text),
    );
    this.#lines.push({ line, area, element });
    return element;
  }

  #onClick(event) {
    const button = event.target.closest("[data-line]");
    if (!button) return;
    const { line, area } = this.#lines[Number(button.dataset.line)];
    const result = pickLine({ line, area, extend: event.shiftKey, anchor: this.#anchor, picked: this.#picked });
    if (!result) return;
    this.#anchor = result.anchor;
    this.#options.onPick(result.lines, area);
  }

  #onKey(event) {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    const button = event.target.closest("[data-line]");
    if (!step || !button) return;
    event.preventDefault();
    const next = this.#lines[Number(button.dataset.line) + step]?.element.querySelector("button");
    if (!next) return;
    button.tabIndex = -1;
    next.tabIndex = 0;
    next.focus();
  }
}

const LABELS = { add: "added", del: "removed", context: "unchanged" };

/** Sets a checkbox to true, false or "mixed". Clicking a mixed one then ticks it. */
export function setBox(box, ticked) {
  box.checked = ticked === true;
  box.indeterminate = ticked === "mixed";
}

const note = (text) => h("div", { class: "note" }, text);
