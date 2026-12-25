import highlighter from "./vendor/highlight.mjs";

const MAX_LENGTH = 512 * 1024;

// File types that highlight.js reads well under another name.
const ALIASES = new Map(Object.entries({
  bash_profile: "bash", bashrc: "bash", cfg: "ini", conf: "ini", csproj: "xml", editorconfig: "ini", gitconfig: "ini",
  htm: "xml", m: "objectivec", mdx: "markdown", profile: "bash", pyi: "python", svelte: "xml", vue: "xml", zshrc: "bash",
}));

/** What highlight.js calls each piece of code, by the color it gets. Other pieces look like their surroundings. */
const GROUPS = new Map(Object.entries({
  comment: ["comment", "quote"],
  keyword: ["keyword", "name", "selector-tag"],
  string: ["string", "regexp", "char", "code", "link"],
  number: ["number", "literal", "symbol", "bullet"],
  title: ["title", "type", "built_in", "section"],
  attr: ["attr", "attribute", "property", "variable", "template-variable", "meta",
    "selector-attr", "selector-class", "selector-id", "selector-pseudo"],
  "": ["subst"],
}).flatMap(([group, kinds]) => kinds.map((kind) => [kind, group])));

const OUTPUT = /<span class="([^"]*)">|<\/span>|([^<]+)/g;
const ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#x27;": "'" };

export function hasColors(path) {
  return languageOf(path) !== undefined;
}

/**
 * Splits code into colored pieces, as a list of [group, text] for each line.
 * Returns null when the file type is unknown or there is too much code.
 */
export function colorLines(lines, path) {
  const language = languageOf(path);
  const code = lines.join("\n");
  if (!language || code.length > MAX_LENGTH) return null;

  // highlight.js returns markup. It is read back into text here, so the page never inserts markup.
  const { value } = highlighter.highlight(code, { language, ignoreIllegals: true });
  const result = [[]];
  const groups = [""];
  for (const [, kind, text] of value.matchAll(OUTPUT)) {
    if (kind !== undefined) groups.push(GROUPS.get(kind.replace("hljs-", "").split(" ")[0]) ?? groups.at(-1));
    else if (text === undefined) groups.pop();
    else {
      const plain = text.replace(/&(?:amp|lt|gt|quot|#x27);/g, (entity) => ENTITIES[entity]);
      plain.split("\n").forEach((piece, index) => {
        if (index) result.push([]);
        append(result.at(-1), groups.at(-1), piece);
      });
    }
  }
  return result;
}

function append(line, group, text) {
  if (!text) return;
  if (line.at(-1)?.[0] === group) line.at(-1)[1] += text;
  else line.push([group, text]);
}

function languageOf(path) {
  const type = path.slice(path.lastIndexOf("/") + 1).split(".").pop().toLowerCase();
  const name = ALIASES.get(type) ?? type;
  return highlighter.getLanguage(name) ? name : undefined;
}
