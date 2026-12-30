import { Router, type IRouter, type Response } from "express";
import { shadowedModuleName } from "../lib/safety";
import { eq, and } from "drizzle-orm";
import { db, filesTable, usersTable } from "@workspace/db";
import { collab, withLiveText } from "../lib/collab";
import {
  ListFilesQueryParams,
  ListFilesResponse,
  CreateFileBody,
  GetFileParams,
  GetFileResponse,
  UpdateFileParams,
  UpdateFileBody,
  UpdateFileResponse,
  DeleteFileParams,
} from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/files", async (req, res): Promise<void> => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Not authenticated" });
    return;
  }

  const params = ListFilesQueryParams.safeParse(req.query);
  let targetUserId = req.user.id;

  if (params.success && params.data.userId) {
    const [currentUser] = await db.select().from(usersTable).where(eq(usersTable.id, req.user.id));
    if (currentUser?.role !== "admin") {
      res.status(403).json({ error: "Only admin can view other students' files" });
      return;
    }
    targetUserId = params.data.userId;
  }

  const files = await db
    .select()
    .from(filesTable)
    .where(eq(filesTable.userId, targetUserId))
    .orderBy(filesTable.filename, filesTable.id);

  res.json(ListFilesResponse.parse(withLiveText(files)));
});


// A student file named like a real module (random.py, turtle.py, pylearn.py …)
// would be imported instead of that module and break every program that uses it.
function rejectShadowingName(filename: unknown, res: Response): boolean {
  const shadowed = shadowedModuleName(filename);
  if (!shadowed) return false;
  res.status(400).json({
    error: `"${String(filename).trim()}" would hide Python's own "${shadowed}" module (import ${shadowed} would load this file instead). Please choose another name.`,
  });
  return true;
}

/** Two files with one name: only one of them could be run or imported. */
async function rejectDuplicateName(userId: string, filename: string, res: Response): Promise<boolean> {
  const files = await db.select({ filename: filesTable.filename }).from(filesTable).where(eq(filesTable.userId, userId));
  if (!files.some((f) => f.filename.trim() === filename.trim())) return false;
  res.status(409).json({ error: "A file with this name already exists" });
  return true;
}

router.post("/files", async (req, res): Promise<void> => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Not authenticated" });
    return;
  }

  const parsed = CreateFileBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  if (rejectShadowingName(parsed.data.filename, res)) return;
  if (await rejectDuplicateName(req.user.id, parsed.data.filename, res)) return;

  const [file] = await db
    .insert(filesTable)
    .values({
      userId: req.user.id,
      filename: parsed.data.filename,
      content: parsed.data.content ?? "",
    })
    .returning();

  res.status(201).json(GetFileResponse.parse(file));
});

router.get("/files/:id", async (req, res): Promise<void> => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Not authenticated" });
    return;
  }

  const params = GetFileParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [file] = await db
    .select()
    .from(filesTable)
    .where(eq(filesTable.id, params.data.id));

  if (!file) {
    res.status(404).json({ error: "File not found" });
    return;
  }

  const [currentUser] = await db.select().from(usersTable).where(eq(usersTable.id, req.user.id));
  if (file.userId !== req.user.id && currentUser?.role !== "admin") {
    res.status(403).json({ error: "Access denied" });
    return;
  }

  res.json(GetFileResponse.parse(withLiveText([file])[0]));
});

router.patch("/files/:id", async (req, res): Promise<void> => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Not authenticated" });
    return;
  }

  const params = UpdateFileParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const body = UpdateFileBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.message });
    return;
  }

  const [existing] = await db.select().from(filesTable).where(eq(filesTable.id, params.data.id));
  if (!existing) {
    res.status(404).json({ error: "File not found" });
    return;
  }

  const [currentUser] = await db.select().from(usersTable).where(eq(usersTable.id, req.user.id));
  if (existing.userId !== req.user.id && currentUser?.role !== "admin") {
    res.status(403).json({ error: "Access denied" });
    return;
  }

  if (body.data.filename !== undefined && body.data.filename !== existing.filename) {
    if (rejectShadowingName(body.data.filename, res)) return;
    if (await rejectDuplicateName(existing.userId, body.data.filename, res)) return;
  }

  if (body.data.filename !== undefined) {
    await db.update(filesTable).set({ filename: body.data.filename }).where(eq(filesTable.id, params.data.id));
  }
  if (body.data.content !== undefined) await collab.write(params.data.id, body.data.content);

  const [updated] = await db.select().from(filesTable).where(eq(filesTable.id, params.data.id));
  if (!updated) {
    res.status(404).json({ error: "File not found" });
    return;
  }
  res.json(UpdateFileResponse.parse(withLiveText([updated])[0]));
});

router.delete("/files/:id", async (req, res): Promise<void> => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Not authenticated" });
    return;
  }

  const params = DeleteFileParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [existing] = await db.select().from(filesTable).where(eq(filesTable.id, params.data.id));
  if (!existing) {
    res.status(404).json({ error: "File not found" });
    return;
  }

  if (existing.userId !== req.user.id) {
    const [currentUser] = await db.select().from(usersTable).where(eq(usersTable.id, req.user.id));
    if (currentUser?.role !== "admin") {
      res.status(403).json({ error: "Access denied" });
      return;
    }
  }

  await db.delete(filesTable).where(eq(filesTable.id, params.data.id));
  collab.remove(params.data.id);
  res.sendStatus(204);
});

export default router;
