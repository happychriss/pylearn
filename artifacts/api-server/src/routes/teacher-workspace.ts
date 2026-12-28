import { Router, type IRouter, type Request, type Response } from "express";
import { GetTeacherLibraryResponse, ResetTeacherFileParams, ResetTeacherFileResponse } from "@workspace/api-zod";
import { listLibrary, resetTeacherFile, TEACHER_DEMO_ID } from "../lib/teacher-library";

const router: IRouter = Router();

/** The teacher's workspace runs in a student session, so check for that one account. */
function requireTeacherWorkspace(req: Request, res: Response): boolean {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Not authenticated" });
    return false;
  }
  if (req.user.id !== TEACHER_DEMO_ID) {
    res.status(403).json({ error: "Only available in the teacher workspace" });
    return false;
  }
  return true;
}

router.get("/teacher-workspace/library", async (req, res): Promise<void> => {
  if (!requireTeacherWorkspace(req, res)) return;
  res.json(GetTeacherLibraryResponse.parse(await listLibrary()));
});

router.post("/teacher-workspace/files/:id/reset", async (req, res): Promise<void> => {
  if (!requireTeacherWorkspace(req, res)) return;
  const params = ResetTeacherFileParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const file = await resetTeacherFile(params.data.id);
  if (!file) {
    res.status(404).json({ error: "No library file with this name" });
    return;
  }
  res.json(ResetTeacherFileResponse.parse(file));
});

export default router;
