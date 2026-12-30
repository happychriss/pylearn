/**
 * Small, dependency-free safety helpers for untrusted client input.
 * Kept pure and side-effect-free so they can be unit-tested in isolation.
 */

/**
 * Reduce a client-supplied filename to a safe basename that can never escape
 * the working directory. Drops any directory components (handles "../", "/abs",
 * "C:\\win"), restricts to a conservative allow-list, and strips leading dots.
 * Falls back to `fallback` when nothing usable remains.
 */
export function safeScriptFilename(name: unknown, fallback = "script.py"): string {
  if (typeof name !== "string") return fallback;
  // Take the basename only — split on both slash styles and keep the last segment.
  let base = name.replace(/\\/g, "/").split("/").pop() ?? "";
  // Letters of any language (so "import rätsel" works) and digits; everything else becomes "_".
  // NFKC is what Python uses for names in an import.
  base = base.normalize("NFKC").replace(/[^\p{L}\p{M}\p{N}._-]/gu, "_");
  // Strip leading dots so "..", "...", ".hidden" can't sneak through.
  base = base.replace(/^\.+/, "");
  if (base.length > 100) {
    const ext = /\.[^.]{1,10}$/.exec(base)?.[0] ?? "";
    base = [...base.slice(0, base.length - ext.length)].slice(0, 80).join("") + ext;
  }
  return base.length > 0 ? base : fallback;
}

/**
 * Names on disk for all files of one run. Different files never share a name: the program
 * being run comes first, then files whose name needed no change, and the rest get a number.
 */
export function runFilenames(names: string[], activeName: string): { names: string[]; activeIndex: number } {
  const safe = names.map((n) => safeScriptFilename(n));
  const activeIndex = names.indexOf(activeName);
  const rank = (i: number) => (i === activeIndex ? 0 : safe[i] === names[i] ? 1 : 2);
  const order = names.map((_, i) => i).sort((a, b) => rank(a) - rank(b) || a - b);
  const used = new Set<string>();
  for (const i of order) {
    let name = safe[i];
    for (let n = 2; used.has(name); n++) name = safe[i].replace(/(\.[^.]*)?$/, `_${n}$1`);
    used.add(name);
    safe[i] = name;
  }
  return { names: safe, activeIndex };
}

/**
 * True when a single path segment (e.g. a userId used to build a filesystem
 * path) is unsafe to interpolate into a path. Rejects empty, separators, null
 * bytes, and any traversal sequence.
 */
export function isUnsafePathSegment(seg: unknown): boolean {
  return (
    typeof seg !== "string" ||
    seg.length === 0 ||
    seg.includes("/") ||
    seg.includes("\\") ||
    seg.includes("\0") ||
    seg === "." ||
    seg === ".." ||
    seg.includes("..")
  );
}

/**
 * Validate an OAuth/return-to redirect target. Only same-origin absolute paths
 * are allowed; anything that could become an off-site redirect ("//evil.com",
 * "http://…", non-string) collapses to "/".
 */
export function getSafeReturnTo(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/")) return "/";
  // Read it the way a browser does: "/\\evil.com" and "/<tab>/evil.com" lead to another site too.
  const base = "http://same-origin.invalid";
  let url: URL;
  try { url = new URL(value, base); } catch { return "/"; }
  if (url.origin !== base || url.pathname.startsWith("//")) return "/";
  return url.pathname + url.search + url.hash;
}

/**
 * Module names a student file must not use. A file called `random.py` or
 * `pylearn.py` in the workspace is imported instead of the real module (the
 * script's folder comes first on sys.path), giving confusing errors such as
 * "module 'random' has no attribute 'randint'".
 */
const SHADOWED_MODULES = new Set([
  "pylearn", "turtle", "random", "math", "time", "datetime", "string", "json",
  "re", "os", "sys", "statistics", "itertools", "collections", "functools",
  "copy", "csv", "calendar", "fractions", "decimal", "typing", "enum",
  "dataclasses", "pathlib", "secrets", "textwrap", "operator", "heapq",
  "bisect", "array", "queue", "threading", "abc", "io", "types", "base64",
  "hashlib", "inspect", "keyword", "numbers", "pprint", "struct", "unittest",
  "uuid", "warnings", "weakref", "zlib", "code", "token", "this", "antigravity",
]);

/** Returns the shadowed module name (e.g. "random") or null if the filename is safe. */
export function shadowedModuleName(filename: unknown): string | null {
  if (typeof filename !== "string") return null;
  const m = /^([A-Za-z_][A-Za-z0-9_]*)\.py$/.exec(filename.trim());
  if (!m) return null;
  const mod = m[1].toLowerCase();
  return SHADOWED_MODULES.has(mod) ? mod : null;
}
