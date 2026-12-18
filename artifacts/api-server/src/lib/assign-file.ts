import { and, eq, inArray, sql } from "drizzle-orm";
import { db, filesTable } from "@workspace/db";

type FileRow = typeof filesTable.$inferSelect;

/**
 * Give a student a file unless they already have one of `knownNames`.
 *
 * Check and insert run in one transaction under a per-student advisory lock, so two
 * overlapping requests (the teacher double-clicks "All students" on slow Wi-Fi, or
 * uses two tabs) can never both create the file. The student's own edits are never
 * overwritten.
 */
export async function assignFileOnce(
  userId: string,
  filename: string,
  content: string,
  knownNames: string[] = [filename],
): Promise<{ file: FileRow; created: boolean }> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"assign:" + userId}))`);
    const [existing] = await tx
      .select()
      .from(filesTable)
      .where(and(eq(filesTable.userId, userId), inArray(filesTable.filename, knownNames)));
    if (existing) return { file: existing, created: false };
    const [file] = await tx.insert(filesTable).values({ userId, filename, content }).returning();
    return { file, created: true };
  });
}
