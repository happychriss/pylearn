import * as Y from "yjs";

/** Replace `from`..`to` with `insert`. Lists are sorted by position and never overlap. */
export interface TextEdit {
  from: number;
  to: number;
  insert: string;
}

/** Offsets are UTF-16 units. Never cut between the two halves of an emoji. */
const cutsPair = (s: string, i: number) =>
  i > 0 && i < s.length && s.charCodeAt(i - 1) >= 0xd800 && s.charCodeAt(i - 1) <= 0xdbff
  && s.charCodeAt(i) >= 0xdc00 && s.charCodeAt(i) <= 0xdfff;

function commonPrefix(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  while (cutsPair(a, i) || cutsPair(b, i)) i--;
  return i;
}

function commonSuffix(a: string, b: string, max: number): number {
  let i = 0;
  while (i < max && a.charCodeAt(a.length - 1 - i) === b.charCodeAt(b.length - 1 - i)) i++;
  while (i > 0 && (cutsPair(a, a.length - i) || cutsPair(b, b.length - i))) i--;
  return i;
}

const splitLines = (s: string) => s.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** Changed line ranges: lines aFrom..aTo of `a` became lines bFrom..bTo of `b`. */
interface Hunk { aFrom: number; aTo: number; bFrom: number; bTo: number }

function lineHunks(a: string[], b: string[]): Hunk[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  if (start === endA && start === endB) return [];
  const n = endA - start;
  const m = endB - start;
  // Too big to compare line by line: one hunk is still correct, only coarser.
  if (n === 0 || m === 0 || n * m > 1_000_000) return [{ aFrom: start, aTo: endA, bFrom: start, bTo: endB }];

  // Longest common subsequence, from the back.
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = a[start + i] === b[start + j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const hunks: Hunk[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[start + i] === b[start + j]) { i++; j++; continue; }
    const from = { i, j };
    while ((i < n || j < m) && !(i < n && j < m && a[start + i] === b[start + j])) {
      if (j >= m || (i < n && lcs[i + 1][j] >= lcs[i][j + 1])) i++;
      else j++;
    }
    hunks.push({ aFrom: start + from.i, aTo: start + i, bFrom: start + from.j, bTo: start + j });
  }
  return hunks;
}

/** Small edits that turn `a` into `b`, so cursors and undo survive in the unchanged parts. */
export function textEdits(a: string, b: string): TextEdit[] {
  if (a === b) return [];
  const linesA = splitLines(a);
  const linesB = splitLines(b);
  const edits: TextEdit[] = [];
  let line = 0;
  let offset = 0;
  const change = (from: number, to: number, after: string) => {
    while (line < from) offset += linesA[line++].length;
    const before = linesA.slice(from, to).join("");
    const pre = commonPrefix(before, after);
    const suf = commonSuffix(before, after, Math.min(before.length, after.length) - pre);
    edits.push({ from: offset + pre, to: offset + before.length - suf, insert: after.slice(pre, after.length - suf) });
  };
  for (const h of lineHunks(linesA, linesB)) {
    if (h.aTo - h.aFrom === h.bTo - h.bFrom) {
      // The same number of lines: most likely each one was edited in place.
      for (let i = h.aFrom; i < h.aTo; i++) {
        const after = linesB[h.bFrom + i - h.aFrom];
        if (after !== linesA[i]) change(i, i + 1, after);
      }
    } else {
      change(h.aFrom, h.aTo, linesB.slice(h.bFrom, h.bTo).join(""));
    }
  }
  return edits;
}

export function applyEdits(text: string, edits: TextEdit[]): string {
  let out = "";
  let at = 0;
  for (const e of edits) {
    out += text.slice(at, e.from) + e.insert;
    at = e.to;
  }
  return out + text.slice(at);
}

/** Change the shared text into `target` with small edits. */
export function applyText(ytext: Y.Text, target: string, origin?: unknown): void {
  const edits = textEdits(ytext.toString(), target);
  if (!edits.length) return;
  ytext.doc!.transact(() => {
    for (const e of edits.reverse()) {
      if (e.to > e.from) ytext.delete(e.from, e.to - e.from);
      if (e.insert) ytext.insert(e.from, e.insert);
    }
  }, origin);
}

/** Both sides changed the same lines. Nothing that anyone typed is dropped. */
function mergeSameLines(base: string, mine: string, theirs: string, overlap: boolean): string {
  if (!overlap) return mergeCharacters(base, mine, theirs);
  const pre = commonPrefix(mine, theirs);
  const suf = commonSuffix(mine, theirs, Math.min(mine.length, theirs.length) - pre);
  const head = mine.slice(0, pre);
  const tail = mine.slice(mine.length - suf);
  const mineRest = mine.slice(pre, mine.length - suf);
  const theirsRest = theirs.slice(pre, theirs.length - suf);
  if (!mineRest || !theirsRest) return head + (mineRest || theirsRest) + tail;

  const basePre = commonPrefix(base, head);
  const baseSuf = commonSuffix(base, tail, Math.min(base.length - basePre, tail.length));
  return head + mergeCharacters(base.slice(basePre, base.length - baseSuf), mineRest, theirsRest) + tail;
}

function mergeCharacters(base: string, mine: string, theirs: string): string {
  const start = new Y.Doc();
  start.clientID = 0;
  start.getText("t").insert(0, base);
  const docs = [mine, theirs].map((text, i) => {
    const doc = new Y.Doc();
    // Lower comes first. Mine before theirs, because the other person may be typing
    // at the end of theirs right now.
    doc.clientID = i + 1;
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(start));
    applyText(doc.getText("t"), text);
    return doc;
  });
  Y.applyUpdate(docs[0], Y.encodeStateAsUpdate(docs[1]));
  return docs[0].getText("t").toString();
}

/**
 * Three-way merge: `mine` and `theirs` were both made from `base`.
 * `overlap`: `theirs` may already contain a part of `mine`, which must not appear twice.
 */
export function merge3(base: string, mine: string, theirs: string, overlap = false): string {
  if (mine === theirs || mine === base) return theirs;
  if (theirs === base) return mine;
  const lines = { base: splitLines(base), mine: splitLines(mine), theirs: splitLines(theirs) };
  const a = lineHunks(lines.base, lines.mine);
  const b = lineHunks(lines.base, lines.theirs);
  let out = "";
  let at = 0;
  let i = 0;
  let j = 0;
  // Text of base lines from..to after applying one side's hunks (which lie within).
  const side = (hunks: Hunk[], other: string[], from: number, to: number) => {
    let text = "";
    let pos = from;
    for (const h of hunks) {
      text += lines.base.slice(pos, h.aFrom).join("") + other.slice(h.bFrom, h.bTo).join("");
      pos = h.aTo;
    }
    return text + lines.base.slice(pos, to).join("");
  };
  while (i < a.length || j < b.length) {
    const from = Math.min(a[i]?.aFrom ?? Infinity, b[j]?.aFrom ?? Infinity);
    let to = from;
    const mineHunks: Hunk[] = [];
    const theirHunks: Hunk[] = [];
    // Collect every hunk that touches this region; each one can make it longer.
    for (;;) {
      if (i < a.length && a[i].aFrom <= to) { to = Math.max(to, a[i].aTo); mineHunks.push(a[i++]); }
      else if (j < b.length && b[j].aFrom <= to) { to = Math.max(to, b[j].aTo); theirHunks.push(b[j++]); }
      else break;
    }
    out += lines.base.slice(at, from).join("");
    const m = side(mineHunks, lines.mine, from, to);
    const t = side(theirHunks, lines.theirs, from, to);
    if (!theirHunks.length || m === t) out += m;
    else if (!mineHunks.length) out += t;
    else out += mergeSameLines(lines.base.slice(from, to).join(""), m, t, overlap);
    at = to;
  }
  return out + lines.base.slice(at).join("");
}
