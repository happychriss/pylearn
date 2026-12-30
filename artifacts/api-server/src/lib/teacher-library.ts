import { and, eq, inArray, sql } from "drizzle-orm";
import { db, filesTable, programTemplatesTable, promptTemplatesTable, teacherLibraryCopiesTable } from "@workspace/db";
import { collab } from "./collab";
import { planLibrarySync, promptFilename, uniqueByFilename, type LibraryItem } from "./library-sync";

export const TEACHER_DEMO_ID = "teacher-demo";

/** Every library program and prompt under the file name it has in a workspace. */
export async function listLibrary(): Promise<LibraryItem[]> {
  const [programs, prompts] = await Promise.all([
    db.select().from(programTemplatesTable).orderBy(programTemplatesTable.filename, programTemplatesTable.id),
    db.select().from(promptTemplatesTable).orderBy(promptTemplatesTable.id),
  ]);
  return uniqueByFilename([
    ...programs.map(({ filename, content, teacherOnly }) => ({ filename, content, teacherOnly })),
    ...prompts.map(({ title, content }) => ({ filename: promptFilename(title), content, teacherOnly: false })),
  ]);
}

/**
 * Bring the teacher's workspace up to date with the library. Files the teacher edited
 * or created are never changed. Uses the same lock as assignFileOnce, so opening the
 * workspace in two tabs cannot create a file twice.
 */
export async function syncTeacherLibrary(): Promise<void> {
  const library = await listLibrary();
  // Typing that is not saved yet counts as edited by the teacher.
  await collab.flush(TEACHER_DEMO_ID);
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"assign:" + TEACHER_DEMO_ID}))`);
    const files = await tx.select().from(filesTable).where(eq(filesTable.userId, TEACHER_DEMO_ID));
    const copies = files.length
      ? await tx.select().from(teacherLibraryCopiesTable).where(inArray(teacherLibraryCopiesTable.fileId, files.map((f) => f.id)))
      : [];
    const plan = planLibrarySync(library, files, copies);
    const before = new Map(files.map((f) => [f.id, f.content]));
    // An autosave can land between reading and writing: only touch text that is still the one we read.
    const unchanged = (fileId: number) => and(eq(filesTable.id, fileId), eq(filesTable.content, before.get(fileId)!));

    for (const { fileId, content } of plan.update) {
      const updated = await tx.update(filesTable).set({ content }).where(unchanged(fileId)).returning({ id: filesTable.id });
      if (updated.length) {
        await tx.update(teacherLibraryCopiesTable).set({ sourceContent: content }).where(eq(teacherLibraryCopiesTable.fileId, fileId));
      }
    }
    for (const fileId of plan.remove) await tx.delete(filesTable).where(unchanged(fileId));
    if (plan.untrack.length) {
      await tx.delete(teacherLibraryCopiesTable).where(inArray(teacherLibraryCopiesTable.fileId, plan.untrack));
    }
    const created = plan.create.length
      ? await tx.insert(filesTable).values(plan.create.map(({ filename, content }) => ({ userId: TEACHER_DEMO_ID, filename, content }))).returning()
      : [];
    const tracked = [
      ...plan.track,
      ...created.map((f) => ({ fileId: f.id, filename: f.filename, sourceContent: f.content })),
    ];
    if (tracked.length) {
      await tx.insert(teacherLibraryCopiesTable).values(tracked).onConflictDoUpdate({
        target: teacherLibraryCopiesTable.fileId,
        set: { filename: sql`excluded.filename`, sourceContent: sql`excluded.source_content` },
      });
    }
  });
  await collab.refresh(TEACHER_DEMO_ID);
}

/** Put the current library text back into one of the teacher's files. Null if there is no such library file. */
export async function resetTeacherFile(fileId: number): Promise<typeof filesTable.$inferSelect | null> {
  const library = await listLibrary();
  const [reset] = await db.transaction(async (tx) => {
    const [file] = await tx.select().from(filesTable).where(and(eq(filesTable.id, fileId), eq(filesTable.userId, TEACHER_DEMO_ID)));
    const item = file && library.find(({ filename }) => filename === file.filename);
    if (!item) return [];
    const copy = { filename: item.filename, sourceContent: item.content };
    await tx.insert(teacherLibraryCopiesTable).values({ fileId, ...copy })
      .onConflictDoUpdate({ target: teacherLibraryCopiesTable.fileId, set: copy });
    return [item];
  });
  if (!reset) return null;
  await collab.write(fileId, reset.content);
  const [updated] = await db.select().from(filesTable).where(eq(filesTable.id, fileId));
  return updated ?? null;
}
