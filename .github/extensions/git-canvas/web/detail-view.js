import { get } from "./api.js";
import { h } from "./dom.js";
import { FileCard } from "./file-card.js";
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
  #status = null;
  #committing = false;

  /** `actions` holds select, write, notify and askSelection from app.js. */
  constructor(root, actions) {
    this.#root = root;
    this.#actions = actions;
  }

  /** Forgets what is shown, for when the panel moves to another repository. */
  reset() {
    this.#shown = null;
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
    for (const [key, card] of this.#cards) {
      const current = Boolean(selection?.path) && key === cardKey(selection.area, selection.path);
      card.pick(current ? selection.lines : null);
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
    const options = (file) => this.#cardOptions(file, { type: "commit", sha }, []);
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
    message.value = readDraft();
    const submit = h("button", { class: "btn primary", type: "submit" });
    const form = h("form", { class: "commit-box" }, message, submit);
    const sections = h("div");
    message.addEventListener("input", () => {
      saveDraft(message.value);
      this.#updateSubmit();
    });
    message.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) form.requestSubmit();
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (submit.disabled) return;
      // `staged` is what the page showed, so nothing else can slip into the commit.
      const request = { message: message.value, staged: this.#status.staged };
      this.#committing = true;
      this.#updateSubmit();
      const done = await this.#actions.write("commit", request);
      this.#committing = false;
      if (done && message.value === request.message) {
        message.value = "";
        saveDraft("");
      }
      this.#updateSubmit();
      if (done) this.#actions.notify("Committed");
    });
    this.#changes = { message, submit, sections, lists: new Map() };
    this.#root.replaceChildren(h("h1", {}, "Uncommitted changes"), form, sections);
  }

  #fillChanges() {
    const { sections, lists } = this.#changes;
    const { files } = this.#status;
    const groups = [
      { title: "Conflicts", areas: ["conflicted"], action: "stage", verb: "Mark resolved" },
      { title: "Staged", areas: ["staged"], action: "unstage", verb: "Unstage", all: "Unstage all" },
      { title: "Not staged", areas: ["unstaged", "untracked"], action: "stage", verb: "Stage", all: "Stage all" },
    ].map((group) => ({ ...group, files: files.filter((file) => group.areas.includes(file.area)) }));

    const kept = new Set(files.map((file) => cardKey(file.area, file.path)));
    for (const key of [...this.#cards.keys()]) if (!kept.has(key)) this.#cards.delete(key);

    const visible = groups.filter((group) => group.files.length);
    const titles = visible.map((group) => group.title).join();
    if (sections.dataset.titles !== titles) {
      sections.dataset.titles = titles;
      lists.clear();
      sections.replaceChildren(...visible.map(({ title }) => {
        const list = { header: h("div", { class: "section" }), files: h("div") };
        lists.set(title, list);
        return h("section", { "aria-label": title }, list.header, list.files);
      }));
      if (!visible.length) sections.append(h("p", { class: "muted" }, "Nothing to commit. Every change is saved in history."));
    }

    for (const { title, files: listed, action, verb, all } of visible) {
      const list = lists.get(title);
      const change = (paths) => (event) =>
        this.#busy(event.currentTarget.parentElement, () => this.#actions.write(action, { paths }));
      list.header.replaceChildren(
        h("h2", {}, `${title} (${listed.length})`),
        ...(all ? [h("button", { class: "btn small", type: "button", onclick: change(listed.map((file) => file.path)) }, all)] : []));
      this.#fillList(list.files, listed, (file) =>
        this.#cardOptions(file, { type: "changes", area: file.area }, [
          h("button", { class: "btn quiet small", type: "button", "aria-label": `${verb} ${file.path}`, onclick: change([file.path]) }, verb),
        ]));
    }
    for (const card of this.#cards.values()) card.refresh();
    this.#updateSubmit();
  }

  #updateSubmit() {
    const { message, submit } = this.#changes;
    const { branch, files } = this.#status;
    const staged = files.filter((file) => file.area === "staged").length;
    submit.disabled = this.#committing || !staged || !message.value.trim();
    if (this.#committing) submit.textContent = "Committing…";
    else if (staged) submit.textContent = `Commit ${plural(staged, "staged file")} to ${branch.name ?? "a detached HEAD"}`;
    else submit.textContent = "Stage files to commit them";
  }

  #cardOptions(file, base, buttons) {
    const selection = { ...base, path: file.path };
    const { type, ...source } = base;
    return {
      file,
      buttons,
      load: () => get("diff", { ...source, path: file.path, oldPath: file.oldPath }),
      onToggle: (open) => this.#actions.select(open ? selection : type === "commit" ? base : { type }),
      onPick: (lines) => this.#actions.select(lines ? { ...selection, lines } : selection),
    };
  }

  /** Fills a list with cards, keeping the ones that are already there. */
  #fillList(list, files, options) {
    const limit = this.#limits.get(list) ?? PAGE;
    const cards = files.slice(0, limit).map((file) => {
      const key = cardKey(file.area, file.path);
      const card = this.#cards.get(key);
      if (card) card.update(options(file));
      else this.#cards.set(key, new FileCard(options(file)));
      return this.#cards.get(key).element;
    });
    if (files.length > limit) {
      cards.push(h("button", { class: "btn", type: "button", onclick: () => {
        this.#limits.set(list, limit + PAGE);
        this.#fillList(list, files, options);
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

const cardKey = (area, path) => `${area ?? ""}:${path}`;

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
