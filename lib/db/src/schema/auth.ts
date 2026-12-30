import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, timestamp, varchar } from "drizzle-orm/pg-core";

export const sessionsTable = pgTable(
  "sessions",
  {
    sid: varchar("sid").primaryKey(),
    sess: jsonb("sess").notNull(),
    expire: timestamp("expire").notNull(),
  },
  (table) => [index("IDX_session_expire").on(table.expire)],
);

export const usersTable = pgTable("users", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  email: varchar("email").unique(),
  firstName: varchar("first_name"),
  lastName: varchar("last_name"),
  profileImageUrl: varchar("profile_image_url"),
  role: varchar("role").notNull().default("student"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const studentAccountsTable = pgTable("student_accounts", {
  id: varchar("id").primaryKey(),
  displayName: varchar("display_name").notNull(),
  // Accounts created together share a group name. Null for accounts created one by one.
  groupName: varchar("group_name"),
  pinHash: varchar("pin_hash").notNull(),
  pinPlain: varchar("pin_plain").notNull(),
  isPaused: boolean("is_paused").notNull().default(false),
  aiCredits: integer("ai_credits").notNull().default(10),
  createdByAdminId: varchar("created_by_admin_id").notNull().references(() => usersTable.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type UpsertUser = typeof usersTable.$inferInsert;
export type User = typeof usersTable.$inferSelect;
export type StudentAccount = typeof studentAccountsTable.$inferSelect;
