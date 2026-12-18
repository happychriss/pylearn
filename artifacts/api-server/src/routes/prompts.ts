import { assignFileOnce } from "../lib/assign-file";
import { Router, type IRouter } from "express";
import { and, eq } from "drizzle-orm";
import { db, usersTable, filesTable, promptTemplatesTable } from "@workspace/db";
import { requireAdmin } from "../middlewares/requireAdmin";

const router: IRouter = Router();

router.get("/admin/prompts", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const prompts = await db
    .select()
    .from(promptTemplatesTable)
    .orderBy(promptTemplatesTable.createdAt);
  res.json(prompts);
});

router.post("/admin/prompts", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const { title, content } = req.body;
  if (!title || typeof title !== "string" || !title.trim()) {
    res.status(400).json({ error: "title is required" });
    return;
  }
  const [prompt] = await db
    .insert(promptTemplatesTable)
    .values({
      title: title.trim(),
      content: typeof content === "string" ? content : "",
      createdByAdminId: req.user!.id,
    })
    .returning();
  res.status(201).json(prompt);
});

router.delete("/admin/prompts/:id", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const id = Number(req.params.id);
  if (isNaN(id)) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  await db.delete(promptTemplatesTable).where(eq(promptTemplatesTable.id, id));
  res.json({ ok: true });
});

router.post("/admin/prompts/:id/assign", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const id = Number(req.params.id);
  const { studentId } = req.body;
  if (isNaN(id) || !studentId || typeof studentId !== "string") {
    res.status(400).json({ error: "id and studentId are required" });
    return;
  }
  const [prompt] = await db
    .select()
    .from(promptTemplatesTable)
    .where(eq(promptTemplatesTable.id, id));
  if (!prompt) {
    res.status(404).json({ error: "Prompt not found" });
    return;
  }
  const [student] = await db
    .select()
    .from(usersTable)
    .where(eq(usersTable.id, studentId));
  if (!student || student.role !== "student") {
    res.status(404).json({ error: "Student not found" });
    return;
  }
  // Store as a .prompt file so the sidebar can differentiate. Slashes in the
  // title would turn into odd paths, so replace them.
  const filename = `${prompt.title.replace(/[\\/]/g, "-")}.prompt`;
  // Files assigned before titles were sanitized kept the slashes: treat those as
  // "already assigned" too, so the student never gets a second copy.
  const legacyName = `${prompt.title}.prompt`;
  const { file, created } = await assignFileOnce(studentId, filename, prompt.content, [filename, legacyName]);
  if (!created) {
    res.status(200).json({ ...file, alreadyAssigned: true });
    return;
  }
  res.status(201).json(file);
});

export default router;
