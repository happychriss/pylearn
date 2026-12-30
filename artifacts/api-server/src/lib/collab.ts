import { eq, sql } from "drizzle-orm";
import { db, filesTable, fileSyncStateTable } from "@workspace/db";
import { CollabHub, type SyncState } from "./collab-hub";

/** The history is only needed while a lesson runs. After a longer break it starts fresh, so it cannot grow forever. */
const HISTORY_MAX_AGE_MS = 12 * 60 * 60_000;

let onSaved: (file: { fileId: number; userId: string }) => void = () => {};
export function onFileSaved(fn: typeof onSaved): void { onSaved = fn; }

/**
 * A deploy must not depend on somebody pushing the schema first, so the table is created on
 * first use. Same definition as fileSyncStateTable: `pnpm --filter @workspace/db run push`
 * finds no difference.
 */
let table: Promise<unknown> | null = null;
function tableReady(): Promise<unknown> {
  table ??= db.execute(sql`
    create table if not exists file_sync_state (
      file_id integer primary key constraint file_sync_state_file_id_project_files_id_fk references project_files(id) on delete cascade,
      epoch text not null,
      state text not null,
      updated_at timestamp with time zone not null default now()
    )`).catch((err) => {
    table = null; // try again next time
    throw err;
  });
  return table;
}

async function writeSync(tx: Pick<typeof db, "insert">, fileId: number, sync: SyncState): Promise<void> {
  const values = { ...sync, updatedAt: new Date() };
  await tx.insert(fileSyncStateTable).values({ fileId, ...values })
    .onConflictDoUpdate({ target: fileSyncStateTable.fileId, set: values });
}

/** Every change of a file's text goes through this hub. Never update project_files.content past it. */
export const collab = new CollabHub({
  async load(fileId) {
    await tableReady();
    const [row] = await db
      .select({
        userId: filesTable.userId,
        content: filesTable.content,
        epoch: fileSyncStateTable.epoch,
        state: fileSyncStateTable.state,
        updatedAt: fileSyncStateTable.updatedAt,
      })
      .from(filesTable)
      .leftJoin(fileSyncStateTable, eq(fileSyncStateTable.fileId, filesTable.id))
      .where(eq(filesTable.id, fileId));
    if (!row) return null;
    const { userId, content, epoch, state, updatedAt } = row;
    const fresh = updatedAt && Date.now() - updatedAt.getTime() < HISTORY_MAX_AGE_MS;
    return { userId, content, sync: fresh && epoch && state ? { epoch, state } : null };
  },
  async save(fileId, content, sync) {
    return db.transaction(async (tx) => {
      const rows = await tx.update(filesTable).set({ content }).where(eq(filesTable.id, fileId)).returning({ id: filesTable.id });
      if (!rows.length) return false;
      await writeSync(tx, fileId, sync);
      return true;
    });
  },
  saveSync: (fileId, sync) => writeSync(db, fileId, sync),
}, { onSaved: (file) => onSaved(file) });

setInterval(() => collab.sweep(), 5 * 60_000).unref();

/** A file that is open somewhere can be a moment ahead of the database: show that text. */
export function withLiveText<T extends { id: number; content: string }>(files: T[]): T[] {
  return files.map((f) => ({ ...f, content: collab.liveText(f.id) ?? f.content }));
}
