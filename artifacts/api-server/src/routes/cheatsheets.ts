import { Router, type IRouter } from "express";
import { eq, asc } from "drizzle-orm";
import { db, cheatSheetsTable, usersTable } from "@workspace/db";

const router: IRouter = Router();

// Active sheets for students (also announced with cheatsheet-updated)
router.get("/cheatsheets/active", async (req, res): Promise<void> => {
  if (!req.isAuthenticated()) { res.status(401).json({ error: "Not authenticated" }); return; }
  const sheets = await db.select().from(cheatSheetsTable)
    .where(eq(cheatSheetsTable.isActive, true))
    .orderBy(asc(cheatSheetsTable.sortOrder), asc(cheatSheetsTable.id));
  res.json(sheets);
});

// Single sheet — used by the view page
router.get("/cheatsheets/:id", async (req, res): Promise<void> => {
  if (!req.isAuthenticated()) { res.status(401).json({ error: "Not authenticated" }); return; }
  const id = parseInt(req.params.id);
  if (Number.isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const [sheet] = await db.select().from(cheatSheetsTable).where(eq(cheatSheetsTable.id, id));
  if (sheet && !sheet.isActive) {
    // Hidden sheets (solutions, drafts) are for the teacher only.
    const [user] = await db.select({ role: usersTable.role }).from(usersTable).where(eq(usersTable.id, req.user.id));
    if (user?.role !== "admin") { res.status(404).json({ error: "Not found" }); return; }
  }
  if (!sheet) { res.status(404).json({ error: "Not found" }); return; }
  res.json(sheet);
});

export default router;
