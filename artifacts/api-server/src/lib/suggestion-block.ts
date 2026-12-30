import { jsonrepair } from "jsonrepair";

const START = "---SUGGESTION---";
/** The model sometimes cuts the end marker short ("---END_SUGGESTION"), so the last dashes are optional. */
const END = /-{2,}\s*END_SUGGESTION-*/;

/** The first complete {...} object in the text (braces inside strings do not count), or null. */
function firstObject(text: string): string | null {
  const start = text.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

/**
 * Finds the change proposal in an agent answer.
 *
 * Returns null when there is no proposal. `payload` is null when there is one that cannot be read.
 * Models often get the JSON right but not what surrounds it: a literal \n after the closing brace, a
 * code fence, or an incomplete end marker. The object itself decides, not its surroundings.
 * An answer that stops in the middle of the JSON is never repaired: half a program must not replace
 * the student's file.
 */
export function readSuggestionBlock(fullText: string): { cleanText: string; payload: unknown } | null {
  const startIdx = fullText.indexOf(START);
  if (startIdx === -1) return null;
  const cleanText = fullText.slice(0, startIdx).trim();
  const rest = fullText.slice(startIdx + START.length);

  const object = firstObject(rest);
  if (object) {
    try {
      return { cleanText, payload: JSON.parse(object) };
    } catch {
      // Not valid JSON: try to repair it below.
    }
  }

  const end = rest.match(END);
  if (!end) return { cleanText, payload: null };
  const block = rest
    .slice(0, end.index)
    .trim()
    .replace(/^```(?:json)?\s*/, "")
    .replace(/(?:\\n|\s|`)+$/, "");
  try {
    return { cleanText, payload: JSON.parse(jsonrepair(block)) };
  } catch {
    return { cleanText, payload: null };
  }
}
