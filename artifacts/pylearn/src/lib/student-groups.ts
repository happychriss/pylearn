import type { StudentAccountInfo } from '@workspace/api-client-react';

/** The teacher's own workspace account: no student, gets the whole library by itself. */
export const TEACHER_DEMO_ID = 'teacher-demo';

export const DEFAULT_CREDITS = 10;
export const MAX_CREDITS = 100; // same limit as in openapi.yaml

/** Credits typed by the teacher, or null if it is not a whole number in the allowed range. */
export function parseCredits(text: string): number | null {
  const value = Number(text);
  return text.trim() !== '' && Number.isInteger(value) && value >= 0 && value <= MAX_CREDITS ? value : null;
}

export interface StudentGroup {
  /** null: accounts that were created one by one */
  name: string | null;
  accounts: StudentAccountInfo[];
}

/** Accounts by group, sorted by name; accounts without a group come last. */
export function groupAccounts(accounts: StudentAccountInfo[]): StudentGroup[] {
  const groups = new Map<string | null, StudentAccountInfo[]>();
  for (const account of accounts) {
    const name = account.groupName ?? null;
    groups.set(name, [...(groups.get(name) ?? []), account]);
  }
  return [...groups]
    .map(([name, members]) => ({
      name,
      accounts: members.sort((a, b) => a.displayName.localeCompare(b.displayName, 'de')),
    }))
    .sort((a, b) => {
      if (a.name === null) return 1;
      if (b.name === null) return -1;
      return a.name.localeCompare(b.name, 'de', { numeric: true });
    });
}
