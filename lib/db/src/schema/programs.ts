import { pgTable, boolean, serial, text, varchar, timestamp } from "drizzle-orm/pg-core";
import { usersTable } from "./auth";

export const programTemplatesTable = pgTable("program_templates", {
  id: serial("id").primaryKey(),
  filename: text("filename").notNull(),
  content: text("content").notNull().default(""),
  /** For the teacher to show in class: in the teacher workspace, but never given to a student. */
  teacherOnly: boolean("teacher_only").notNull().default(false),
  createdByAdminId: varchar("created_by_admin_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export type ProgramTemplate = typeof programTemplatesTable.$inferSelect;
