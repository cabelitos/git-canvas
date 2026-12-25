import { get } from "./api.js";
import { groupChanges } from "./changes.js";
import { h } from "./dom.js";
import { FileCard, setBox } from "./file-card.js";
import { fullDate, longAge, plural, shortSha } from "./format.js";

const PAGE = 200;
const AUTO_OPEN_FILES = 3;
const AUTO_OPEN_LINES = 400;
const DRAFT = `git-canvas-draft:${location.pathname}`;

/** The lower or right half of the panel: one commit, or the uncommitted changes. */
export class DetailView {
  #root;
  #actions;
  #shown = null;
  #request = 0;
  #cards = new Map();
  #limits = new Map();
  #changes = null;
  #rows = [];
  #pending = new Map(); // Ticks by path that git has not confirmed yet.
  #status = null;
  #committing = false;
  #draft = readDraft();
  #amending = null; // The last commit and its edited `text`, while it is being replaced.

  /** `actions` holds select, write and notify from app.js. */
  constructor(root, actions) {
    this.#root = root;
    this.#actions = actions;
  }

  /** Forgets what is shown, for when the panel moves to another repository. */
  reset() {
    this.#shown = null;
    this.#pending.clear();
  }

  /** Shows a selection. `mark` is the agent's note for a commit, if it marked this one. */
  async show(selection, { status, mark, reveal = false }) {
    this.#status = status;
    let open = reveal;
    const key = selection?.type === "commit" ? `${selection.sha} ${mark ?? ""}` : selection?.type;
    if (key !== this.#shown) {
      this.#shown = key;
      this.#cards.clear();
      this.#limits.clear();
      this.#root.scrollTop = 0;
      open = true;
      if (!selection) this.#root.replaceChildren(h("p", { class: "muted" }, "Select a commit to see what it changed."));
      else if (selection.type === "changes") this.#buildChanges();
      else if (!(await this.#buildCommit(selection, mark))) return;
    }
    if (selection?.type === "changes") this.#fillChanges();
    this.#syncCards(selection, { open, scroll: reveal });
  }

  /** Shows which file and lines are selected, and opens that file if asked to. */
  #syncCards(selection, { open, scroll }) {
    for (const [path, card] of this.#cards) {
      const current = path === selection?.path;
      card.pick(current && selection.lines ? selection : null);
      if (!current || !open) continue;
      const opened = card.isOpen ? Promise.resolve() : card.open();
      if (scroll) opened.then(() => card.element.scrollIntoView({ block: "nearest" }));
    }
  }

  async #buildCommit(selection, mark) {
    const request = ++this.#request;
    let commit;
    try {
      commit = await get("commit", { sha: selection.sha });
    } catch (error) {
      if (request !== this.#request) return false;
      this.#shown = null;
      this.#root.replaceChildren(h("p", {}, error.message));
      return false;
    }
    if (request !== this.#request) return false;

    const { sha, parents, author, committer, time, subject, body, files } = commit;
    const added = files.reduce((sum, file) => sum + file.added, 0);
    const deleted = files.reduce((sum, file) => sum + file.deleted, 0);
    const list = h("div");
    this.#root.replaceChildren(
      h("h1", {}, subject || "(no message)"),
      h("div", { class: "meta" },
        h("span", { title: fullDate(time) }, `${author}, ${longAge(time)}`),
        committer !== author && h("span", {}, `Committed by ${committer}`),
        h("code", { title: sha }, shortSha(sha)),
        parents.length > 0 && h("span", {}, parents.length > 1 ? "Parents " : "Parent ",
          parents.flatMap((parent, index) => [index > 0 && ", ",
            h("button", { class: "link", type: "button", onclick: () => this.#actions.select({ type: "commit", sha: parent }, { reveal: true }) },
              h("code", {}, shortSha(parent)))]))),
      ...(mark ? [h("p", {}, h("mark", {}, `Copilot: ${mark}`))] : []),
      ...(body ? [h("p", { class: "body" }, body)] : []),
      this.#commitActions(sha),
      h("div", { class: "section" },
        h("h2", {}, files.length ? `${plural(files.length, "file")} changed` : "No files changed"),
        parents.length > 1 && h("span", { class: "muted" }, "compared with the first parent"),
        added > 0 && h("span", { class: "plus" }, `+${added}`), deleted > 0 && h("span", { class: "minus" }, `-${deleted}`)),
      list,
    );
    const options = (file) => this.#cardOptions(file, { type: "commit", sha }, {
      diffs: [{ file, load: () => get("diff", { sha, path: file.path, oldPath: file.oldPath }) }],
    });
    this.#fillList(list, files, options);
    if (!selection.path && files.length <= AUTO_OPEN_FILES && added + deleted <= AUTO_OPEN_LINES) {
      for (const card of this.#cards.values()) card.open();
    }
    return true;
  }

  #commitActions(sha) {
    const name = h("input", { "aria-label": "New branch name", placeholder: "Branch name", autocomplete: "off", spellcheck: "false" });
    const checkout = h("input", { type: "checkbox", checked: true });
    const row = h("div", { class: "actions" });
    const form = h("form", { class: "actions", hidden: true },
      name, h("label", {}, checkout, "Switch to it"),
      h("button", { class: "btn primary", type: "submit" }, "Create branch"),
      h("button", { class: "btn quiet", type: "button", onclick: () => toggle(false) }, "Cancel"));
    const toggle = (editing) => {
      form.hidden = !editing;
      row.hidden = editing;
      (editing ? name : row.lastChild).focus();
    };
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const branch = name.value.trim();
      const done = await this.#busy(form, () => this.#actions.write("branch", { name: branch, at: sha, checkout: checkout.checked }));
      if (!done) return;
      name.value = "";
      toggle(false);
      this.#actions.notify(checkout.checked ? `Created ${branch} and switched to it` : `Created ${branch}`);
    });
    row.append(
      h("button", { class: "btn", type: "button", onclick: () => this.#copy(sha) }, "Copy SHA"),
      h("button", { class: "btn", type: "button", onclick: () => toggle(true) }, "Create branch here"),
    );
    return h("div", {}, row, form);
  }

  async #copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      this.#actions.notify("Copied the full SHA");
    } catch {
      this.#actions.notify(`Copying is blocked here. The SHA is ${text}`, "error");
    }
  }

  #buildChanges() {
    this.#request++;
    const message = h("textarea", { "aria-label": "Commit message", placeholder: "Commit message" });
    const amend = h("input", { type: "checkbox", onchange: () => (amend.checked ? this.#startAmend() : this.#stopAmend()) });
    const amendLabel = h("label", {}, amend, "Amend last commit");
    const warning = h("p", {});
    const submit = h("button", { class: "btn primary", type: "submit" });
    const form = h("form", { class: "commit-box" }, message, warning, amendLabel, submit);
    message.addEventListener("input", () => {
      if (this.#amending) this.#amending.text = message.value;
      else this.#setDraft(message.value);
      this.#updateSubmit();
    });
    message.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) form.requestSubmit();
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!submit.disabled) this.#commit(message.value);
    });

    const all = h("input", { type: "checkbox", onchange: () => this.#tickAll(all.checked) });
    const selectAll = h("label", {}, all, "Select all");
    const title = h("h2");
    const conflicts = h("div");
    const conflicted = h("section", { "aria-label": "Conflicts" }, h("div", { class: "section" }, title), conflicts);
    const list = h("section", { "aria-label": "Files to commit" });
    const empty = h("p", { class: "muted" }, "Nothing to commit. Every change is saved in history.");
    this.#changes = { message, amend, amendLabel, warning, submit, form, all, selectAll, title, conflicts, conflicted, list, empty };
    this.#root.replaceChildren(
      h("div", { class: "section top" }, h("h1", {}, "Uncommitted changes"), selectAll), empty, conflicted, list, form);
    this.#showMessage();
  }

  async #commit(message) {
    const amending = this.#amending;
    this.#committing = true;
    this.#updateSubmit();
    // `staged` is what the page showed, so nothing else can slip into the commit.
    const done = await this.#actions.write("commit", { message, staged: this.#status.staged, amend: Boolean(amending) });
    this.#committing = false;
    if (done && amending) this.#amending = null;
    else if (done && this.#draft === message) this.#setDraft("");
    this.#showMessage();
    if (done) this.#actions.notify(amending ? "Amended the last commit" : "Committed");
  }

  async #startAmend() {
    this.#updateSubmit(); // Off until the message arrives, so this cannot make a new commit by mistake.
    let last = null;
    try {
      last = await get("last-commit");
    } catch (error) {
      this.#actions.notify(error.message, "error");
    }
    if (!this.#changes.amend.checked) return;
    this.#amending = last && { ...last, text: last.message };
    this.#showMessage();
  }

  #stopAmend() {
    this.#amending = null;
    this.#showMessage();
  }

  /** Shows the message being written. A new commit and an amended one each keep their own. */
  #showMessage() {
    const { message, amend, warning } = this.#changes;
    const text = this.#amending?.text ?? this.#draft;
    if (message.value !== text) message.value = text;
    amend.checked = Boolean(this.#amending);
    const remote = this.#amending?.remote;
    warning.hidden = !remote;
    warning.textContent = `This commit is already on ${remote}. If you amend it, your next push has to be a force push.`;
    this.#updateSubmit();
  }

  #setDraft(text) {
    this.#draft = text;
    saveDraft(text);
  }

  #fillChanges() {
    const { form, amendLabel, selectAll, title, conflicts, conflicted, list, empty } = this.#changes;
    const { files, branch } = this.#status;
    const { conflicts: clashes, rows } = groupChanges(files);
    this.#rows = rows;
    amendLabel.hidden = !branch.oid;
    if (this.#amending && this.#amending.sha !== branch.oid && !this.#committing) {
      const { text, message } = this.#amending;
      if (!this.#draft && text !== message) this.#setDraft(text);
      this.#stopAmend();
      this.#actions.notify("There is a new last commit, so amending was turned off.");
    }

    const kept = new Set(files.map((file) => file.path));
    for (const path of [...this.#cards.keys()]) if (!kept.has(path)) this.#cards.delete(path);

    empty.hidden = files.length > 0;
    form.hidden = !files.length;
    selectAll.hidden = !rows.length;
    conflicted.hidden = !clashes.length;
    title.textContent = `Conflicts (${clashes.length})`;
    const diff = (file) => ({ file, load: () => get("diff", { area: file.area, path: file.path, oldPath: file.oldPath }) });

    this.#fillList(conflicts, clashes, (file) => {
      const resolve = (event) =>
        this.#busy(event.currentTarget.parentElement, () => this.#actions.write("stage", { paths: [file.path] }));
      return this.#cardOptions(file, { type: "changes", area: file.area }, {
        diffs: [diff(file)],
        buttons: [h("button", { class: "btn quiet small", type: "button", "aria-label": `Mark ${file.path} resolved`, onclick: resolve }, "Mark resolved")],
      });
    });
    this.#fillList(list, rows, (row) => {
      const split = row.parts.length > 1;
      return this.#cardOptions(row, { type: "changes", ...(!split && { area: row.parts[0].area }) }, {
        diffs: row.parts.map((part) => ({
          ...diff(part), title: split && (part.area === "staged" ? "In the commit" : "Not in the commit"),
        })),
        onTick: (ticked) => this.#tick([row.path], ticked),
      });
    });
    for (const card of this.#cards.values()) card.refresh();
    this.#updateTicks();
  }

  /** Stages or unstages files. Their boxes change at once, and go back if git refuses. */
  async #tick(paths, ticked) {
    const change = { ticked };
    for (const path of paths) this.#pending.set(path, change);
    this.#updateTicks();
    await this.#actions.write(ticked ? "stage" : "unstage", { paths });
    for (const path of paths) if (this.#pending.get(path) === change) this.#pending.delete(path);
    this.#updateTicks();
  }

  #tickAll(ticked) {
    const paths = this.#rows.filter((row) => this.#isTicked(row) !== ticked).map((row) => row.path);
    if (paths.length) this.#tick(paths, ticked);
  }

  #isTicked(row) {
    return this.#pending.get(row.path)?.ticked ?? row.ticked;
  }

  #updateTicks() {
    if (this.#shown !== "changes") return;
    const ticks = this.#rows.map((row) => this.#isTicked(row));
    this.#rows.forEach((row, index) => this.#cards.get(row.path)?.tick(ticks[index]));
    setBox(this.#changes.all, ticks.every((ticked) => ticked === true) || (ticks.some(Boolean) && "mixed"));
    this.#updateSubmit();
  }

  #updateSubmit() {
    const { message, amend, submit } = this.#changes;
    const { branch } = this.#status;
    const amending = this.#amending;
    const count = this.#rows.filter((row) => this.#isTicked(row)).length;
    const text = message.value.trim();
    const waiting = this.#committing || this.#pending.size > 0 || amend.checked !== Boolean(amending);
    const hasChange = count > 0 || (amending && text !== amending.message.trim());
    submit.disabled = waiting || !hasChange || !text;
    if (this.#committing) submit.textContent = amending ? "Amending…" : "Committing…";
    else if (amend.checked) submit.textContent = count ? `Amend with ${plural(count, "file")}` : "Amend message";
    else if (count) submit.textContent = `Commit ${plural(count, "file")} to ${branch.name ?? "a detached HEAD"}`;
    else submit.textContent = "Tick files to commit them";
  }

  /** `base` is the selection a file belongs to. `options` holds what is special about its card. */
  #cardOptions(file, base, options) {
    const selection = { ...base, path: file.path };
    return {
      file,
      buttons: [],
      onToggle: (open) => this.#actions.select(open ? selection : base.type === "commit" ? base : { type: base.type }),
      onPick: (lines, area) => this.#actions.select(lines ? { ...selection, ...(area && { area }), lines } : selection),
      ...options,
    };
  }

  /** Fills a list with cards, keeping the ones that are already there. */
  #fillList(list, files, options) {
    const limit = this.#limits.get(list) ?? PAGE;
    const cards = files.slice(0, limit).map((file) => {
      const card = this.#cards.get(file.path);
      if (card) card.update(options(file));
      else this.#cards.set(file.path, new FileCard(options(file)));
      return this.#cards.get(file.path).element;
    });
    if (files.length > limit) {
      cards.push(h("button", { class: "btn", type: "button", onclick: () => {
        this.#limits.set(list, limit + PAGE);
        this.#fillList(list, files, options);
        this.#updateTicks();
      } }, `Show more (${files.length - limit} left)`));
    }
    const same = cards.length === list.children.length && cards.every((card, index) => card === list.children[index]);
    if (!same) list.replaceChildren(...cards);
  }

  /** Blocks repeated clicks while a change runs. */
  async #busy(element, task) {
    const buttons = [...element.querySelectorAll("button")].filter((button) => !button.disabled);
    for (const button of buttons) button.disabled = true;
    try {
      return await task();
    } finally {
      for (const button of buttons) button.disabled = false;
    }
  }
}

// Storage can be blocked inside the app. The draft then lasts as long as the page.
function readDraft() {
  try {
    return sessionStorage.getItem(DRAFT) ?? "";
  } catch {
    return "";
  }
}

function saveDraft(text) {
  try {
    sessionStorage.setItem(DRAFT, text);
  } catch {}
}
