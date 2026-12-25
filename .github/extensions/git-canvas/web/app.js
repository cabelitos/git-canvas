import { client, get, post } from "./api.js";
import { keepSelection } from "./changes.js";
import { DetailView } from "./detail-view.js";
import { byId, h } from "./dom.js";
import { plural, shortSha } from "./format.js";
import { layoutGraph } from "./graph.js";
import { GraphView, WORKTREE } from "./graph-view.js";
import { followTheme } from "./theme.js";

const PAGE = 300;
const SEARCH_PAGE = 10_000;
const MAX_SEARCHED = 100_000;
const MAX_LANE = 10;

let state = null;
let view = { selection: null, query: "", scope: "all", marks: { title: "", commits: [] } };
let viewChanges = 0;
let connected = false; // Whether the view was read since the connection opened.
let commits = [];
let commitsFrom = ""; // What the loaded commits depend on, see historyKey.
let more = false;
let matches = null;
let loadingMore = null;
let refreshing = null;
let refreshAgain = false;
let detailTimer = 0;
let fetching = false;

const graph = new GraphView(byId("graph"), {
  onSelect: (sha) => select(sha === WORKTREE ? { type: "changes" } : { type: "commit", sha }),
  onNearEnd: () => more && loadMore(),
});
const detail = new DetailView(byId("detail"), { select, write, notify });

// Loading

/** Reloads everything that can change. Calls made during a reload cause one more. */
function refresh() {
  if (refreshing) {
    refreshAgain = true;
    return refreshing;
  }
  refreshing = (async () => {
    do {
      refreshAgain = false;
      await load();
    } while (refreshAgain);
  })()
    .catch((error) => notify(error.message, "error"))
    .finally(() => (refreshing = null));
  return refreshing;
}

async function load() {
  const changesBefore = viewChanges;
  const queryBefore = view.query;
  const next = await get("state");
  const first = state?.repo.root !== next.repo?.root;
  // Later changes to the view arrive as events. This copy can be older than a click made while it loaded.
  if ((first || !connected) && viewChanges === changesBefore) view = next.view;
  connected = true;
  state = next;
  if (next.repo && viewChanges === changesBefore) {
    const selection = keepSelection(view.selection, next.status.files);
    if (selection !== view.selection) setView({ selection });
  }
  byId("app").hidden = !next.repo;
  byId("blank").hidden = Boolean(next.repo);
  if (!next.repo) {
    state = null;
    renderBlank(next.error);
    return;
  }
  document.title = `${next.repo.name} - Git Canvas`;
  if (first) {
    commits = [];
    commitsFrom = "";
    detail.reset();
  }

  const changed = commitsFrom !== historyKey();
  if (changed) await loadCommits();
  if (first && !view.selection) {
    const sha = next.status.branch.oid ?? commits[0]?.sha;
    if (next.status.files.length) setView({ selection: { type: "changes" } });
    else if (sha) setView({ selection: { type: "commit", sha } });
  }
  const searched = view.query !== queryBefore;
  if (searched) byId("search").value = view.query;
  if (changed || searched) await runSearch();
  render();
  showDetail({ reveal: first });
  if (first) await revealSelection();
}

/** History only changes with refs, HEAD or the scope. Editing files does not reload it. */
function historyKey() {
  return JSON.stringify([view.scope, state.status.branch.oid, state.refs]);
}

async function loadCommits() {
  const page = (scope) => get("log", { scope, limit: Math.max(PAGE, commits.length) });
  let result;
  try {
    result = await page(view.scope);
  } catch (error) {
    if (error.code !== "unknown_revision" || view.scope === "all") throw error;
    setView({ scope: "all" }); // The branch being shown was deleted.
    result = await page("all");
  }
  ({ commits, more } = result);
  commitsFrom = historyKey();
}

function loadMore(limit = PAGE, draw = renderGraph) {
  loadingMore ??= (async () => {
    const before = commits;
    const result = await get("log", { scope: view.scope, skip: before.length, limit });
    if (commits !== before) return; // A reload replaced the list in the meantime.
    const known = new Set(before.map((commit) => commit.sha));
    commits = [...before, ...result.commits.filter((commit) => !known.has(commit.sha))];
    more = result.more;
    draw();
  })()
    .catch((error) => {
      more = false;
      notify(error.message, "error");
    })
    .finally(() => (loadingMore = null));
  return loadingMore;
}

/** Loads history until `test` finds a commit, and returns it. */
async function findCommit(test) {
  const before = commits;
  let found = commits.find(test);
  while (!found && more && commits.length < MAX_SEARCHED) {
    await loadMore(SEARCH_PAGE, () => {});
    found = commits.find(test);
  }
  if (commits !== before) renderGraph();
  return found;
}

// The shared view

function setView(patch) {
  viewChanges++;
  view = { ...view, ...patch };
  post("view", patch).catch((error) => notify(error.message, "error"));
}

/** Applies a change made by the agent or another window. */
async function receiveView(next) {
  const before = view;
  viewChanges++;
  view = next;
  if (!state) return;
  if (before.query !== next.query || before.scope !== next.scope) {
    byId("search").value = next.query;
    if (before.scope !== next.scope) await loadCommits();
    await runSearch();
  }
  render();
  const moved = JSON.stringify(before.selection) !== JSON.stringify(next.selection);
  showDetail({ reveal: moved });
  const newMarks = JSON.stringify(before.marks) !== JSON.stringify(next.marks);
  const onMark = next.marks.commits.some(({ sha }) => sha === next.selection?.sha);
  if (moved) await revealSelection();
  else if (newMarks && next.marks.commits.length && !onMark) stepMark(1);
}

function select(selection, { reveal = false } = {}) {
  const changed = selectedRow(selection) !== selectedRow(view.selection);
  setView({ selection });
  renderGraph();
  renderAsk();
  // Holding an arrow key moves through many commits. Only the one it stops on is loaded.
  clearTimeout(detailTimer);
  if (changed) detailTimer = setTimeout(showDetail, 60);
  else showDetail();
  if (changed && !reveal) graph.reveal(selectedRow(selection));
  if (reveal) revealSelection();
}

async function revealSelection() {
  const row = selectedRow(view.selection);
  const find = () => findCommit((commit) => commit.sha === row);
  let shown = !row || row === WORKTREE || (await find());
  if (!shown && view.scope !== "all") {
    setView({ scope: "all" });
    commits = [];
    await loadCommits();
    render();
    shown = await find();
  }
  if (shown) graph.reveal(row);
  else notify(`${shortSha(row)} is not in the graph. It is either very old or not on any branch.`);
}

function selectedRow(selection) {
  return selection?.type === "changes" ? WORKTREE : selection?.sha;
}

function showDetail({ reveal = false } = {}) {
  const mark = view.marks.commits.find(({ sha }) => sha === view.selection?.sha)?.note;
  detail.show(view.selection, { status: state.status, mark, reveal: reveal && Boolean(view.selection?.path) });
}

// Changes to the repository. The server announces them, which reloads the page.

/** Makes a change and shows its effect. Returns the server's answer, or null if it was refused. */
async function write(name, body) {
  let result = null;
  try {
    result = await post(name, body);
  } catch (error) {
    notify(error.message, "error");
  }
  await refresh();
  return result;
}

byId("fetch").addEventListener("click", async () => {
  if (fetching) return;
  fetching = true;
  renderFetch();
  const result = await write("fetch", {});
  fetching = false;
  renderFetch();
  if (result) notify(describeFetch(result.changed));
});

function describeFetch(changed) {
  const { name, upstream, behind } = state?.status.branch ?? {};
  if (!changed) return "Nothing new to fetch.";
  if (behind) return `Fetched. ${name} is ${plural(behind, "commit")} behind ${upstream}.`;
  return "Fetched updates to other branches or tags.";
}

// Drawing

function render() {
  renderToolbar();
  renderMarks();
  renderGraph();
  renderAsk();
}

function renderToolbar() {
  const { branch } = state.status;
  byId("branch").textContent = branch.name ?? `Detached at ${shortSha(branch.oid)}`;
  byId("branch").title = branch.name ?? "";
  byId("sync").textContent = [branch.ahead && `${branch.ahead} ahead`, branch.behind && `${branch.behind} behind`].filter(Boolean).join(", ");
  byId("sync").title = branch.upstream ? `Compared with ${branch.upstream}, as last fetched` : "";

  renderFetch();

  const option = (value, label) => h("option", { value }, label);
  const group = (label, kind) => {
    const refs = state.refs.filter((ref) => ref.kind === kind);
    return refs.length > 0 && h("optgroup", { label }, refs.map((ref) => option(ref.ref, ref.name)));
  };
  const scope = byId("scope");
  scope.replaceChildren(
    ...[option("all", "All branches"), branch.oid && option("HEAD", "Current branch"), group("Branches", "branch"), group("Remote branches", "remote")].filter(Boolean));
  scope.value = view.scope;
  renderBranches();
}

function renderFetch() {
  const button = byId("fetch");
  button.hidden = !state?.hasRemote;
  button.textContent = fetching ? "Fetching…" : "Fetch";
  button.setAttribute("aria-disabled", String(fetching)); // Still focusable, unlike a disabled button.
}

function renderBranches() {
  const menu = byId("branches");
  const filter = menu.querySelector("input")?.value.toLowerCase() ?? "";
  const current = state.status.branch.name;
  const list = (title, kind) => {
    const refs = state.refs.filter((ref) => ref.kind === kind && ref.name.toLowerCase().includes(filter));
    return refs.length ? [
      h("h2", {}, title),
      ...refs.map(({ name }) => {
        const isCurrent = kind === "branch" && name === current;
        return h("button", { type: "button", disabled: isCurrent, onclick: () => switchTo(name) },
          h("span", {}, name), isCurrent && h("span", { class: "muted" }, "Current"));
      }),
    ] : [];
  };
  const items = [...list("Switch to a branch", "branch"), ...list("Switch to a remote branch", "remote")];
  if (!items.length) items.push(h("h2", {}, filter ? "No branch matches" : "No branches yet"));
  if (menu.firstChild) menu.lastChild.replaceChildren(...items);
  else menu.append(h("input", { placeholder: "Find a branch", "aria-label": "Find a branch", autofocus: true, autocomplete: "off", oninput: renderBranches }), h("div", {}, items));
}

byId("branches").addEventListener("toggle", (event) => {
  if (event.newState !== "closed") return;
  byId("branches").querySelector("input").value = "";
  renderBranches();
});

async function switchTo(name) {
  byId("branches").hidePopover();
  if (await write("switch", { branch: name })) notify(`Switched to ${state.status.branch.name}`);
}

function renderMarks() {
  const { title, commits: marked } = view.marks;
  const bar = byId("marks");
  bar.hidden = !marked.length;
  if (!marked.length) return;
  const button = (label, onclick) => h("button", { class: "btn quiet small", type: "button", onclick }, label);
  bar.replaceChildren(
    h("mark", {}, `${marked.length} marked`),
    h("span", { title }, title),
    ...(marked.length > 1 ? [button("Previous", () => stepMark(-1)), button("Next", () => stepMark(1))] : [button("Show", () => stepMark(1))]),
    button("Clear", () => {
      setView({ marks: { title: "", commits: [] } });
      render();
      showDetail();
    }),
  );
}

/** Moves through the marks in the order the agent listed them. */
function stepMark(step) {
  const marked = view.marks.commits;
  const current = marked.findIndex(({ sha }) => sha === view.selection?.sha);
  const next = current === -1 ? (step > 0 ? 0 : marked.length - 1) : (current + step + marked.length) % marked.length;
  select({ type: "commit", sha: marked[next].sha }, { reveal: true });
}

function renderGraph() {
  const { files, branch } = state.status;
  const showsHead = branch.oid && (view.scope === "all" || commits.some((commit) => commit.sha === branch.oid));
  const worktree = { sha: WORKTREE, count: new Set(files.map((file) => file.path)).size, parents: showsHead ? [branch.oid] : [] };
  const items = files.length ? [worktree, ...commits] : commits;
  graph.update({
    items,
    layout: layoutOf(items),
    refs: refsBySha(),
    selected: selectedRow(view.selection),
    matches,
    marks: new Map(view.marks.commits.map(({ sha, note }) => [sha, note])),
  });
}

let lastLayout = { key: null, commits: null, rows: [] };

/** Selecting or marking a commit redraws the graph but leaves its lanes as they were. */
function layoutOf(items) {
  const key = items[0]?.sha === WORKTREE ? `worktree ${items[0].parents}` : "";
  if (lastLayout.commits !== commits || lastLayout.key !== key) {
    lastLayout = { key, commits, rows: layoutGraph(items, MAX_LANE) };
  }
  return lastLayout.rows;
}

function refsBySha() {
  const { name, oid, detached } = state.status.branch;
  const refs = new Map(detached ? [[oid, [{ kind: "detached", name: "HEAD", head: true }]]] : []);
  const order = ["branch", "remote", "tag"];
  const sorted = state.refs
    .map((ref) => ({ ...ref, head: ref.kind === "branch" && ref.name === name }))
    .sort((a, b) => b.head - a.head || order.indexOf(a.kind) - order.indexOf(b.kind));
  for (const ref of sorted) refs.set(ref.sha, [...(refs.get(ref.sha) ?? []), ref]);
  return refs;
}

function renderBlank({ code, message }) {
  const missing = code === "not_a_repository";
  byId("blank").replaceChildren(
    h("h1", {}, missing ? "This folder is not a git repository" : "Git Canvas could not read this repository"),
    h("p", { class: "muted" }, missing ? "Open a session in a repository, or ask Copilot to run git init here. The panel updates when you open it again." : ""),
    h("code", { class: "muted" }, message));
}

// Search

let searchTimer = 0;
let searchRequest = 0;

async function runSearch() {
  const request = ++searchRequest;
  const query = view.query.trim();
  if (!query) {
    matches = null;
    byId("matches").value = "";
    return;
  }
  const result = await get("search", { q: query, scope: view.scope });
  if (request !== searchRequest) return;
  matches = new Set(result.commits.map((commit) => commit.sha));
  byId("matches").value = result.capped ? `${matches.size}+` : String(matches.size);
}

/** Selects the next or previous match in graph order, loading more history if needed. */
async function stepMatch(step) {
  if (!matches?.size) return;
  const from = commits.findIndex((commit) => commit.sha === view.selection?.sha);
  const isMatch = (commit) => matches.has(commit.sha);
  const found = step > 0
    ? await findCommit((commit) => isMatch(commit) && commits.indexOf(commit) > from)
    : commits.slice(0, Math.max(0, from)).findLast(isMatch);
  const target = found ?? (step > 0 ? commits.find(isMatch) : commits.findLast(isMatch));
  if (target) select({ type: "commit", sha: target.sha }, { reveal: true });
}

byId("search").addEventListener("input", (event) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(async () => {
    setView({ query: event.target.value.trim() });
    await runSearch().catch((error) => notify(error.message, "error"));
    renderGraph();
  }, 200);
});
byId("search").addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  stepMatch(event.shiftKey ? -1 : 1);
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "/" || event.metaKey || event.ctrlKey || event.target.closest("input, textarea, select")) return;
  event.preventDefault();
  byId("search").focus();
});

byId("scope").addEventListener("change", async (event) => {
  setView({ scope: event.target.value });
  commits = [];
  byId("graph").scrollTop = 0;
  await refresh();
});

// Ask

const question = h("input", { "aria-label": "Question for Copilot", autocomplete: "off" });
const subject = h("code");
const send = h("button", { class: "btn primary", type: "submit" }, "Ask");
byId("ask").append(subject, question, send);
question.addEventListener("input", () => (send.disabled = !question.value.trim()));
byId("ask").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (send.disabled) return;
  send.disabled = true;
  try {
    // Sent together, so the agent hears about what is on screen now.
    await post("view", { selection: view.selection });
    await post("ask", { question: question.value });
    question.value = "";
    notify("Sent to Copilot. The answer appears in the chat.");
  } catch (error) {
    notify(error.message, "error");
  }
  send.disabled = !question.value.trim();
});

function renderAsk() {
  byId("ask").hidden = !state.canAsk;
  const { selection } = view;
  const { path, lines, sha, type } = selection ?? {};
  const range = lines ? `:${lines.from}${lines.to > lines.from ? `-${lines.to}` : ""}` : "";
  // The mark keeps punctuation in place, because the label is cut off at its start.
  subject.textContent = `\u200e${path ? path + range : sha ? shortSha(sha) : type ? "uncommitted changes" : "history"}\u200e`;
  subject.title = path ?? sha ?? "";
  question.placeholder = lines ? `Ask about ${plural(lines.to - lines.from + 1, "line")}` : path ? "Ask about this file" : sha ? "Ask about this commit" : "Ask Copilot";
  send.disabled = !question.value.trim();
}

// Notices

function notify(message, kind = "info") {
  const notice = h("div", { class: `notice ${kind}` }, h("div", {}, message),
    h("button", { class: "btn quiet small", type: "button", onclick: () => notice.remove() }, "Close"));
  const notices = byId("notices");
  if (kind === "error") for (const old of notices.querySelectorAll(".error")) old.remove();
  notices.append(notice);
  if (kind !== "error") setTimeout(() => notice.remove(), 4000);
}

// Live updates

followTheme();
const events = new EventSource(`events?client=${client}`);
let offline = null;
events.addEventListener("ready", () => {
  offline?.remove();
  offline = null;
  connected = false;
  refresh();
});
events.addEventListener("repo", refresh);
events.addEventListener("view", (event) => {
  const { source, view: next } = JSON.parse(event.data);
  if (source !== client) receiveView(next).catch((error) => notify(error.message, "error"));
});
events.addEventListener("error", () => {
  if (offline) return;
  offline = h("div", { class: "notice error" }, h("div", {}, "Not connected, so this may be out of date. Trying again…"));
  byId("notices").append(offline);
});
