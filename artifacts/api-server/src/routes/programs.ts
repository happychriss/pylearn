import { assignFileOnce } from "../lib/assign-file";
import { Router, type IRouter } from "express";
import { and, eq } from "drizzle-orm";
import { db, usersTable, filesTable, programTemplatesTable } from "@workspace/db";
import { requireAdmin } from "../middlewares/requireAdmin";
import { shadowedModuleName } from "../lib/safety";

const router: IRouter = Router();

router.get("/admin/programs", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const programs = await db
    .select()
    .from(programTemplatesTable)
    .orderBy(programTemplatesTable.filename, programTemplatesTable.id);
  res.json(programs);
});

router.post("/admin/programs", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const { filename, content, teacherOnly } = req.body;
  if (!filename || typeof filename !== "string") {
    res.status(400).json({ error: "filename is required" });
    return;
  }
  const trimmed = filename.trim();
  if (!trimmed.endsWith(".py")) {
    res.status(400).json({ error: "Only .py files are allowed" });
    return;
  }
  const shadowed = shadowedModuleName(trimmed);
  if (shadowed) {
    res.status(400).json({
      error: `"${trimmed}" would hide Python's own "${shadowed}" module (import ${shadowed} would load this file instead). Please choose another name.`,
    });
    return;
  }
  // Programs are given to students by name, so a second one could never be assigned.
  const [sameName] = await db.select({ id: programTemplatesTable.id }).from(programTemplatesTable)
    .where(eq(programTemplatesTable.filename, trimmed)).limit(1);
  if (sameName) {
    res.status(409).json({ error: "A program with this name already exists" });
    return;
  }
  const [program] = await db
    .insert(programTemplatesTable)
    .values({
      filename: trimmed,
      content: typeof content === "string" ? content : "",
      teacherOnly: teacherOnly === true,
      createdByAdminId: req.user!.id,
    })
    .returning();
  res.status(201).json(program);
});



router.put("/admin/programs/:id", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const id = Number(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const { content, teacherOnly } = req.body;
  const changes: { content?: string; teacherOnly?: boolean } = {};
  if (typeof content === "string") changes.content = content;
  if (typeof teacherOnly === "boolean") changes.teacherOnly = teacherOnly;
  if (Object.keys(changes).length === 0) { res.status(400).json({ error: "content or teacherOnly is required" }); return; }
  const [updated] = await db
    .update(programTemplatesTable)
    .set(changes)
    .where(eq(programTemplatesTable.id, id))
    .returning();
  if (!updated) { res.status(404).json({ error: "Program not found" }); return; }
  res.json(updated);
});

router.delete("/admin/programs/:id", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const id = Number(req.params.id);
  if (isNaN(id)) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  await db.delete(programTemplatesTable).where(eq(programTemplatesTable.id, id));
  res.json({ ok: true });
});

router.post("/admin/programs/:id/assign", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const id = Number(req.params.id);
  const { studentId } = req.body;
  if (isNaN(id) || !studentId || typeof studentId !== "string") {
    res.status(400).json({ error: "id and studentId are required" });
    return;
  }
  const [program] = await db
    .select()
    .from(programTemplatesTable)
    .where(eq(programTemplatesTable.id, id));
  if (!program) {
    res.status(404).json({ error: "Program not found" });
    return;
  }
  // The teacher's own account is no exception: it gets the library by itself.
  if (program.teacherOnly) {
    res.status(403).json({ error: "This program is for the teacher only and cannot be assigned" });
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
  // Don't create a second file with the same name (e.g. the teacher clicks
  // "All students" twice on slow WiFi): duplicates make it unclear which one
  // runs, and the student's own edits must never be overwritten.
  const { file, created } = await assignFileOnce(studentId, program.filename, program.content);
  if (!created) {
    res.status(200).json({ ...file, alreadyAssigned: true });
    return;
  }
  res.status(201).json(file);
});

export default router;
