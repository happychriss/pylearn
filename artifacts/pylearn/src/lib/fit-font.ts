/** Below this, code gets hard to read for children, so longer lines may still wrap. */
export const MIN_CODE_FONT_SIZE = 11;
const STEP = 0.5;
/** Lines longer than this many times the panel (at the smallest font) do not count. */
const OUTLIER_FACTOR = 1.25;

/**
 * Largest font size (between MIN_CODE_FONT_SIZE and `max`) at which the text lines fit into `width`.
 * Lines far too long even for the smallest size are ignored: they wrap anyway,
 * and shrinking everything else for them would only cost readability.
 *
 * @param charWidthRatio width of one character divided by the font size (monospace font)
 */
export function fitFontSize(lineLengths: Iterable<number>, width: number, charWidthRatio: number, max: number): number {
  if (!(width > 0) || !(charWidthRatio > 0)) return max;
  const maxColumns = Math.floor(width / (MIN_CODE_FONT_SIZE * charWidthRatio));
  let longest = 0;
  for (const length of lineLengths) {
    if (length <= maxColumns * OUTLIER_FACTOR && length > longest) longest = length;
  }
  if (longest === 0) return max;
  const size = Math.floor(width / (longest * charWidthRatio) / STEP) * STEP;
  return Math.min(max, Math.max(MIN_CODE_FONT_SIZE, size));
}
