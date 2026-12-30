import { Router, type Request, type Response, type NextFunction } from "express";
import multer from "multer";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { eq } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";
import { getUserUploadDir, UPLOAD_BASE } from "../lib/adventureStorage";
import { ImageError, isImageFile, MAX_UPLOAD_BYTES, storeImage } from "../lib/imageProcessing";
import { isUnsafePathSegment } from "../lib/safety";

// Raw uploads wait here until they are converted. Only the server can read this folder.
const INCOMING_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "pylearn_incoming_"));

const upload = multer({
  dest: INCOMING_DIR,
  defParamCharset: "utf8", // file names with umlauts
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
});

function sendUploadError(res: Response, err: unknown) {
  if (err instanceof ImageError) {
    res.status(err.code === "busy" ? 503 : 400).json({ error: err.message, code: err.code });
  } else if (err instanceof multer.MulterError) {
    res.status(400).json({ error: err.message, code: err.code === "LIMIT_FILE_SIZE" ? "too_large" : "failed" });
  } else {
    console.error("[adventure] image upload failed:", err);
    res.status(500).json({ error: "Upload failed", code: "failed" });
  }
}

const router = Router();

router.post("/adventure/images", (req: Request, res: Response, next: NextFunction) => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  next();
}, upload.single("image"), async (req: Request, res: Response) => {
  if (!req.file) {
    res.status(400).json({ error: "No file uploaded", code: "failed" });
    return;
  }
  try {
    res.json(await storeImage(req.file.path, req.file.originalname, getUserUploadDir(req.user!.id)));
  } catch (err) {
    sendUploadError(res, err);
  } finally {
    await fs.promises.rm(req.file.path, { force: true }).catch(() => {});
  }
}, (err: unknown, _req: Request, res: Response, _next: NextFunction) => sendUploadError(res, err));

router.get("/adventure/images", async (req, res) => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  let userId = req.user!.id;
  const queryUserId = req.query.userId as string | undefined;
  if (queryUserId && queryUserId !== userId) {
    const [dbUser] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
    if (!dbUser || dbUser.role !== "admin") {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    userId = queryUserId;
  }
  if (isUnsafePathSegment(userId)) {
    res.status(400).json({ error: "Invalid user id" });
    return;
  }
  const dir = getUserUploadDir(userId);
  try {
    const files = fs.readdirSync(dir).filter(isImageFile);
    const fileList = files.map((f) => {
      const stats = fs.statSync(path.join(dir, f));
      return { filename: f, size: stats.size, version: Math.round(stats.mtimeMs) };
    });
    res.json(fileList);
  } catch {
    res.json([]);
  }
});

router.delete("/adventure/images/:filename", (req, res) => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const userId = req.user!.id;
  const filename = req.params.filename.replace(/[^a-zA-Z0-9._-]/g, "_");
  const filePath = path.join(getUserUploadDir(userId), filename);
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      res.json({ deleted: true });
    } else {
      res.status(404).json({ error: "File not found" });
    }
  } catch {
    res.status(500).json({ error: "Failed to delete file" });
  }
});

router.get("/adventure/uploads/:userId/:filename", async (req, res) => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const requestingUserId = req.user!.id;
  const { userId, filename } = req.params;
  if (isUnsafePathSegment(userId)) {
    res.status(400).json({ error: "Invalid user id" });
    return;
  }
  if (requestingUserId !== userId) {
    const [dbUser] = await db.select().from(usersTable).where(eq(usersTable.id, requestingUserId));
    if (!dbUser || dbUser.role !== "admin") {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
  }
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
  const filePath = path.join(UPLOAD_BASE, userId, safeName);
  if (fs.existsSync(filePath)) {
    // Pictures from before uploads were checked may not be pictures at all.
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.sendFile(filePath);
  } else {
    res.status(404).json({ error: "File not found" });
  }
});

export default router;
