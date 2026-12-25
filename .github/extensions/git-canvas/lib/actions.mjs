/** Handlers for the actions declared in extension.json. None of them changes the repository. */
export const actions = {
  get_state: (panel) => panel.describe(),
  select_commit: (panel, input) => panel.selectCommit(input),
  show_changes: (panel, input) => panel.showChanges(input),
  search_commits: (panel, input) => panel.search(input),
  mark_commits: (panel, input) => panel.mark(input),
  clear_marks: (panel) => panel.clearMarks(),
};
