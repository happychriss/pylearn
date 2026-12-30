import { Router, type Request, type Response, type NextFunction } from "express";
import multer from "multer";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { eq } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";
import { getSharedUploadDir, getUserUploadDir, UPLOAD_BASE } from "../lib/adventureStorage";
import { ImageError, isImageFile, MAX_IMAGES_PER_USER, MAX_SHARED_IMAGES, MAX_UPLOAD_BYTES, storeImage, type StoredImage } from "../lib/imageProcessing";
import { isUnsafePathSegment } from "../lib/safety";
import { broadcastToStudents } from "../lib/websocket";
import { requireAdmin } from "../middlewares/requireAdmin";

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

async function storeUpload(req: Request, res: Response, dir: string, maxImages: number): Promise<boolean> {
  if (!req.file) {
    res.status(400).json({ error: "No file uploaded", code: "failed" });
    return false;
  }
  try {
    res.json(await storeImage(req.file.path, req.file.originalname, dir, maxImages));
    return true;
  } catch (err) {
    sendUploadError(res, err);
    return false;
  } finally {
    await fs.promises.rm(req.file.path, { force: true }).catch(() => {});
  }
}

function listImages(dir: string): StoredImage[] {
  try {
    return fs.readdirSync(dir).filter(isImageFile).map((f) => {
      const stats = fs.statSync(path.join(dir, f));
      return { filename: f, size: stats.size, version: Math.round(stats.mtimeMs) };
    });
  } catch {
    return [];
  }
}

const safeImageName = (name: string) => name.replace(/[^a-zA-Z0-9._-]/g, "_");

/** Returns true when the picture was deleted. */
function deleteImage(res: Response, dir: string, name: string): boolean {
  const filePath = path.join(dir, safeImageName(name));
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      res.json({ deleted: true });
      return true;
    }
    res.status(404).json({ error: "File not found" });
  } catch {
    res.status(500).json({ error: "Failed to delete file" });
  }
  return false;
}

function sendImage(res: Response, dir: string, name: string) {
  const filePath = path.join(dir, safeImageName(name));
  if (fs.existsSync(filePath)) {
    // Pictures from before uploads were checked may not be pictures at all.
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.sendFile(filePath);
  } else {
    res.status(404).json({ error: "File not found" });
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
  await storeUpload(req, res, getUserUploadDir(req.user!.id), MAX_IMAGES_PER_USER);
}, (err: unknown, _req: Request, res: Response, _next: NextFunction) => sendUploadError(res, err));

// Pictures for everyone: only a teacher changes them, every program can use them by name.
router.post("/adventure/shared-images", async (req: Request, res: Response, next: NextFunction) => {
  if (await requireAdmin(req, res)) next();
}, upload.single("image"), async (req: Request, res: Response) => {
  if (await storeUpload(req, res, getSharedUploadDir(), MAX_SHARED_IMAGES)) broadcastToStudents({ type: "images-changed" });
}, (err: unknown, _req: Request, res: Response, _next: NextFunction) => sendUploadError(res, err));

router.delete("/adventure/shared-images/:filename", async (req, res) => {
  if (!(await requireAdmin(req, res))) return;
  if (deleteImage(res, getSharedUploadDir(), req.params.filename)) broadcastToStudents({ type: "images-changed" });
});

router.get("/adventure/shared-images/:filename", (req, res) => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  sendImage(res, getSharedUploadDir(), req.params.filename);
});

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
  // Own pictures first: the browser takes the first match, so they win over a shared one.
  res.json([
    ...listImages(getUserUploadDir(userId)),
    ...listImages(getSharedUploadDir()).map((img) => ({ ...img, shared: true })),
  ]);
});

router.delete("/adventure/images/:filename", (req, res) => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  deleteImage(res, getUserUploadDir(req.user!.id), req.params.filename);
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
  sendImage(res, path.join(UPLOAD_BASE, userId), filename);
});

export default router;
