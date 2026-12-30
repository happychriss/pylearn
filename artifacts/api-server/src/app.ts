import express, { type Express, type Request, type Response, type NextFunction } from "express";
import path from "path";
import cors from "cors";
import cookieParser from "cookie-parser";
import { authMiddleware } from "./middlewares/authMiddleware";
import router from "./routes";
import { compressedAssets } from "./lib/compressed-assets";

const app: Express = express();

// Allow only the configured deployment origin (APP_URL in prod, localhost in dev)
const allowedOrigin = process.env.APP_URL ?? "http://localhost:8080";
app.use(cors({ credentials: true, origin: allowedOrigin }));

// The page itself comes before the login check: it must load even while the database wakes up.
const staticDir = path.resolve(__dirname, "..", "..", "pylearn", "dist", "public");
if (process.env.NODE_ENV === "production") {
  app.use(compressedAssets(staticDir));
  // Versioned assets (content-hashed filenames) can be cached indefinitely.
  // Everything else (including index.html) must not be cached so browsers
  // always fetch the latest entry point after a deploy.
  app.use(express.static(staticDir, {
    setHeaders(res, filePath) {
      if (filePath.includes("/assets/")) {
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      } else {
        res.setHeader("Cache-Control", "no-store");
      }
    },
  }));
  // SPA fallback: index.html for every page address. A missing asset (an old tab after a
  // deploy) and unknown API addresses must stay errors instead of answering with HTML.
  app.get("/{*path}", (req, res, next) => {
    if (req.path === "/api" || req.path.startsWith("/api/")) return next();
    if (req.path.startsWith("/assets/")) { res.sendStatus(404); return; }
    res.setHeader("Cache-Control", "no-store");
    res.sendFile(path.join(staticDir, "index.html"));
  });
}

app.use(cookieParser());
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(authMiddleware);

app.use("/api", router);
app.use("/api", (_req, res) => { res.status(404).json({ error: "Not found" }); });

// Central error handler — Express 5 forwards async route rejections here. Without
// it an unhandled error in a route leaks a stack trace / hangs the request.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error("[unhandled]", err);
  if (res.headersSent) return;
  // Broken JSON, a body that is too big: the sender's mistake.
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status === "number" && status >= 400 && status < 500) {
    res.status(status).json({ error: "Invalid request" });
    return;
  }
  res.status(500).json({ error: "Internal server error" });
});

export default app;
