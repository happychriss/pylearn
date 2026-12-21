import { useCallback, useState } from 'react';

const AI_MODES = new Set(['suggestion', 'chat', 'agent']);

/** True only for a known AI mode, so a config that has not loaded yet never triggers the check. */
export function isAiMode(mode: string | null | undefined): boolean {
  return !!mode && AI_MODES.has(mode);
}

/** Calendar day on the student's own clock (not UTC), e.g. "2026-3-9". */
function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

// Keyed by user: classroom laptops are shared, and every student should see the check.
const storageKey = (userId: string) => `pylearn-ai-privacy-check:${userId}`;

// Used when localStorage is blocked, so the check does not come back on every render.
const acknowledgedInMemory = new Map<string, string>();

function lastAcknowledged(userId: string): string | null {
  const inMemory = acknowledgedInMemory.get(userId);
  if (inMemory) return inMemory;
  try {
    return localStorage.getItem(storageKey(userId));
  } catch {
    return null;
  }
}

/** Tracks whether the student has already done today's AI privacy check in this browser. */
export function useDailyAiPrivacyCheck(userId: string | undefined) {
  const [, rerender] = useState(0);

  const acknowledge = useCallback(() => {
    if (!userId) return;
    const day = today();
    acknowledgedInMemory.set(userId, day);
    try {
      localStorage.setItem(storageKey(userId), day);
    } catch {
      // Storage blocked: the in-memory entry covers this page load.
    }
    rerender((n) => n + 1);
  }, [userId]);

  return { isDue: !!userId && lastAcknowledged(userId) !== today(), acknowledge };
}
