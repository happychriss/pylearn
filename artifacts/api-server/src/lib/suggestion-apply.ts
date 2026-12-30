/**
 * Pure logic for applying AI "old_text -> new_text" code suggestions to a file.
 * No I/O or external deps, so it can be unit-tested directly.
 */

export interface RawChange {
  old_text: string;
  new_text: string;
}

/** Outcome of locating an anchor in the file. "ambiguous" carries the occurrence
 *  count so callers can tell the user the anchor was found but not unique — a very
 *  different (and fixable) problem from a missing anchor. */
export type MatchResult =
  | { kind: "found"; index: number; length: number }
  | { kind: "ambiguous"; count: number }
  | { kind: "missing" };

/** Count non-overlapping occurrences of needle in haystack (needle assumed non-empty). */
function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let from = 0;
  for (;;) {
    const i = haystack.indexOf(needle, from);
    if (i === -1) return count;
    count++;
    from = i + needle.length;
  }
}

/** Collapse whitespace runs and case per line, remembering where each character came from. */
function normaliseWithMap(s: string): { text: string; from: number[] } {
  let text = "";
  const from: number[] = [];
  let lineStart = 0;
  for (const line of s.split("\n")) {
    if (lineStart > 0) { text += "\n"; from.push(lineStart - 1); }
    const start = line.length - line.trimStart().length;
    const end = line.trimEnd().length;
    for (let i = start; i < end; i++) {
      const isSpace = /\s/.test(line[i]);
      if (isSpace && /\s/.test(line[i - 1])) continue;
      const c = isSpace ? " " : line[i].toLowerCase();
      text += c;
      for (let k = 0; k < c.length; k++) from.push(lineStart + i);
    }
    lineStart += line.length + 1;
  }
  return { text, from };
}

/** Try to locate oldText in content using progressively looser matching. */
export function findMatch(content: string, oldText: string): MatchResult {
  // A blank anchor is found everywhere (and would make counting loop forever).
  if (!oldText.trim()) return { kind: "missing" };

  // 1. Exact match
  const exact = content.indexOf(oldText);
  if (exact !== -1) {
    const count = countOccurrences(content, oldText);
    if (count > 1) return { kind: "ambiguous", count };
    return { kind: "found", index: exact, length: oldText.length };
  }

  // 2. Normalised match: collapse runs of whitespace on each line, case-insensitive
  const norm = normaliseWithMap(content);
  const normOld = normaliseWithMap(oldText).text.replace(/^\n+|\n+$/g, "");
  const at = norm.text.indexOf(normOld);
  if (at === -1) return { kind: "missing" };
  const count = countOccurrences(norm.text, normOld);
  if (count > 1) return { kind: "ambiguous", count };

  let start = norm.from[at];
  const end = norm.from[at + normOld.length - 1] + 1;
  // An anchor written with indentation is replaced by text with indentation: take the
  // file's own indentation out too, or the first line would be indented twice.
  if (/^[^\S\n]/.test(oldText)) {
    const lineStart = content.lastIndexOf("\n", start - 1) + 1;
    if (!content.slice(lineStart, start).trim()) start = lineStart;
  }
  return { kind: "found", index: start, length: end - start };
}

/** Returns true when old and new differ only in leading/trailing whitespace per line
 *  (i.e. an indentation-only fix — no actual code was changed). */
export function isIndentOnly(oldText: string, newText: string): boolean {
  const ol = oldText.split('\n');
  const nl = newText.split('\n');
  return ol.length === nl.length && ol.every((l, i) => l.trim() === nl[i].trim());
}

/** Apply a list of old_text → new_text changes to fileContent.
 *  Each old_text must match exactly once — unless it is an indentation-only fix that
 *  appears multiple times, in which case all occurrences are patched at once. */
export function applyChanges(
  fileContent: string,
  changes: RawChange[],
): { ok: true; result: string } | { ok: false; error: string } {
  let content = fileContent.replace(/\r\n/g, '\n');

  for (const change of changes) {
    // The proposal comes from the AI: any shape is possible.
    if (typeof change?.old_text !== "string" || typeof change.new_text !== "string" || !change.old_text.trim()) {
      return { ok: false, error: "A change has no text to look for" };
    }
    const oldText = change.old_text.replace(/\r\n/g, '\n');
    const newText = change.new_text.replace(/\r\n/g, '\n');

    const match = findMatch(content, oldText);
    if (match.kind !== "found") {
      // Fallback: indentation-only fix that appears multiple times → patch all occurrences.
      // The AI correctly identifies the bad-indented line but can't provide a unique anchor
      // when the same line repeats (e.g. " t.penup()" appears 5× in one function block).
      // Safe to apply everywhere because the change is whitespace-only.
      if (isIndentOnly(oldText, newText) && content.includes(oldText)) {
        content = content.split(oldText).join(newText);
        continue;
      }
      const preview = oldText.split('\n')[0].trim().slice(0, 60);
      if (match.kind === "ambiguous") {
        // The anchor IS in the file but appears more than once, so we can't tell which
        // occurrence to change. Report it truthfully (not "could not find") so the user
        // can re-ask with more surrounding lines.
        return {
          ok: false,
          error: `Anchor "${preview}" appears ${match.count} times — needs more surrounding lines to identify which one to change`,
        };
      }
      return { ok: false, error: `Could not find: "${preview}"` };
    }

    content = content.slice(0, match.index) + newText + content.slice(match.index + match.length);
  }

  return { ok: true, result: content };
}
