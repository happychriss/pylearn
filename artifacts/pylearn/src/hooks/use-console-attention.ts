import { useCallback, useEffect, useRef } from 'react';

const PROMPT_QUIET_MS = 500;

/**
 * Next to a drawing or a scene the console is folded away. Calls `open` when there is something in
 * it that must be seen: an error message, or a question (text without a line end, then silence:
 * that is what input("...") looks like).
 */
export function useConsoleAttention(open: () => void) {
  const openRef = useRef(open);
  openRef.current = open;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const started = useCallback(() => clearTimeout(timer.current), []);
  const output = useCallback((data: string) => {
    clearTimeout(timer.current);
    if (/[^\r\n]$/.test(data)) timer.current = setTimeout(() => openRef.current(), PROMPT_QUIET_MS);
  }, []);
  const ended = useCallback((exitCode: number) => {
    clearTimeout(timer.current);
    if (exitCode > 0) openRef.current();
  }, []);
  useEffect(() => started, [started]);

  return { started, output, ended };
}
