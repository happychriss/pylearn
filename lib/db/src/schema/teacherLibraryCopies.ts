import { pgTable, integer, text } from "drizzle-orm/pg-core";
import { filesTable } from "./files";

/**
 * Marks files in the teacher's own workspace that were copied from the program and
 * prompt library, with the library text they were copied from. A copy that still has
 * that text follows library updates; a copy the teacher edited is left alone.
 */
export const teacherLibraryCopiesTable = pgTable("teacher_library_copies", {
  fileId: integer("file_id").primaryKey().references(() => filesTable.id, { onDelete: "cascade" }),
  filename: text("filename").notNull(),
  sourceContent: text("source_content").notNull(),
});
