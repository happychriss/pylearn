import { pgTable, integer, text, timestamp } from "drizzle-orm/pg-core";
import { filesTable } from "./files";

/** Edit history (a Yjs document, base64) of files that were edited together. The text itself is in project_files. */
export const fileSyncStateTable = pgTable("file_sync_state", {
  fileId: integer("file_id").primaryKey().references(() => filesTable.id, { onDelete: "cascade" }),
  epoch: text("epoch").notNull(),
  state: text("state").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
