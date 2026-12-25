import { h } from "./dom.js";

const KINDS = { M: "Modified", A: "Added", D: "Deleted", R: "Renamed", C: "Copied", U: "Conflict", T: "Type changed" };
const SIGNS = { add: "+", del: "-", context: " " };

/** One changed file: a header that opens to show the diff, whose lines can be picked. */
export class FileCard {
  element = h("article", { class: "file" });
  isOpen = false;
  #options;
  #header = h("header");
  #body = h("div");
  #lines = [];
  #anchor = null;
  #picked = null;
  #loaded = "";
  #request = 0;

  /** `options` holds file, buttons, load, onToggle and onPick. */
  constructor(options) {
    this.element.append(this.#header, this.#body);
    this.#body.addEventListener("click", (event) => this.#onClick(event));
    this.#body.addEventListener("keydown", (event) => this.#onKey(event));
    this.update(options);
  }

  update(options) {
    const refocus = this.#header.contains(document.activeElement);
    this.#options = options;
    const { file, buttons } = options;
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
    this.#header.replaceChildren(toggle, ...buttons);
    if (refocus) toggle.focus();
  }

  async open() {
    this.isOpen = true;
    this.#header.firstChild.setAttribute("aria-expanded", "true");
    await this.refresh();
  }

  close() {
    this.isOpen = false;
    this.#request++;
    this.#loaded = "";
    this.#header.firstChild.setAttribute("aria-expanded", "false");
    this.#body.replaceChildren();
  }

  /** Reloads an open diff. An unchanged diff is left alone, so scrolling and selected text survive. */
  async refresh() {
    if (!this.isOpen) return;
    const request = ++this.#request;
    let diff;
    try {
      diff = await this.#options.load();
    } catch (error) {
      if (request === this.#request) this.#body.replaceChildren(note(error.message));
      this.#loaded = "";
      return;
    }
    const text = JSON.stringify(diff);
    if (request !== this.#request || text === this.#loaded) return;
    this.#loaded = text;
    this.#render(diff);
  }

  pick(lines) {
    this.#picked = lines ?? null;
    if (!lines) this.#anchor = null;
    for (const { line, element } of this.#lines) {
      const number = lines && line[lines.side];
      element.classList.toggle("picked", Boolean(number) && number >= lines.from && number <= lines.to);
    }
  }

  #toggle() {
    if (this.isOpen) this.close();
    else this.open();
    this.#options.onToggle(this.isOpen);
  }

  #render(diff) {
    const { file } = this.#options;
    this.#lines = [];
    const notes = [...(file.oldPath ? [`${KINDS[file.status] ?? "Moved"} from ${file.oldPath}`] : []), ...diff.notes];
    if (diff.binary) notes.push("Binary file, no text to show");
    else if (!diff.hunks.length && !notes.length) notes.push("No text changes");

    const rows = diff.hunks.flatMap((hunk) => [
      h("div", { class: "hunk" }, hunk.header),
      ...hunk.lines.map((line) => this.#line(line)),
    ]);
    this.#body.replaceChildren(
      ...notes.map(note),
      ...(rows.length ? [h("div", { class: "diff" }, h("div", { class: "lines" }, rows))] : []),
      ...(diff.truncated ? [note("This diff is too long to show in full. The rest is left out.")] : []),
    );
    const first = this.#lines[0]?.element.querySelector("button");
    if (first) first.tabIndex = 0;
    this.pick(this.#picked);
  }

  #line(line) {
    if (line.kind === "meta") return h("div", { class: "line meta" }, h("span", { class: "text" }, `        ${line.text}`));
    const number = line.new ?? line.old;
    const element = h(
      "div",
      { class: `line ${line.kind}` },
      h("button", { type: "button", tabindex: -1, "data-line": this.#lines.length, "aria-label": `Line ${number}, ${LABELS[line.kind]}` }, String(number ?? "")),
      h("span", { class: "sign" }, SIGNS[line.kind]),
      h("span", { class: "text" }, line.text),
    );
    this.#lines.push({ line, element });
    return element;
  }

  #onClick(event) {
    const button = event.target.closest("[data-line]");
    if (!button) return;
    const { line } = this.#lines[Number(button.dataset.line)];
    const extending = event.shiftKey && this.#anchor && line[this.#anchor.side] !== null;
    const side = extending ? this.#anchor.side : line.new !== null ? "new" : "old";
    const number = line[side];
    const same = this.#picked && this.#picked.side === side && this.#picked.from === number && this.#picked.to === number;
    if (!number) return;
    if (!extending) this.#anchor = { side, number };
    const from = Math.min(this.#anchor.number, number);
    const to = Math.max(this.#anchor.number, number);
    this.#options.onPick(same && !extending ? null : { side, from, to });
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
const note = (text) => h("div", { class: "note" }, text);
