const UNITS = [
  ["y", "year", 365 * 86400],
  ["mo", "month", 30 * 86400],
  ["d", "day", 86400],
  ["h", "hour", 3600],
  ["m", "minute", 60],
];

function age(time, now) {
  const seconds = Math.max(0, now - time);
  const unit = UNITS.find(([, , size]) => seconds >= size);
  return unit && { short: unit[0], long: unit[1], count: Math.floor(seconds / unit[2]) };
}

/** "3d", for the graph. Times are in seconds. */
export function shortAge(time, now = Date.now() / 1000) {
  const value = age(time, now);
  return value ? `${value.count}${value.short}` : "now";
}

/** "3 days ago", for sentences. */
export function longAge(time, now = Date.now() / 1000) {
  const value = age(time, now);
  return value ? `${plural(value.count, value.long)} ago` : "just now";
}

export function plural(count, noun) {
  return `${count.toLocaleString("en")} ${noun}${count === 1 ? "" : "s"}`;
}

export function initials(name) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const picked = words.length > 1 ? [words[0], words.at(-1)] : words;
  return picked.map((word) => [...word][0].toUpperCase()).join("");
}

export const shortSha = (sha) => sha.slice(0, 7);

export const fullDate = (time) =>
  new Date(time * 1000).toLocaleString(undefined, { dateStyle: "full", timeStyle: "short" });
