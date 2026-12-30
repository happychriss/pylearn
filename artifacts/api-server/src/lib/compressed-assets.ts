import * as fs from "fs";
import * as path from "path";
import { promisify } from "util";
import { gzip } from "zlib";
import type { RequestHandler } from "express";

const gzipAsync = promisify(gzip);
const TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};

/**
 * Serves /assets/*.js, *.css and *.svg gzipped. The app bundle is several MB; gzip cuts it to
 * roughly a quarter, which matters on weak Wi-Fi. Each file is compressed once and kept, so a
 * whole class opening the page at the same time does not cost CPU time for every download.
 */
export function compressedAssets(staticDir: string): RequestHandler {
  const assetsDir = path.join(staticDir, "assets");
  const cache = new Map<string, Promise<Buffer>>();
  return (req, res, next) => {
    const name = /^\/assets\/([\w.-]+)$/.exec(req.path)?.[1];
    const type = name && TYPES[path.extname(name)];
    if (!name || !type || (req.method !== "GET" && req.method !== "HEAD") || !req.acceptsEncodings("gzip")) {
      next();
      return;
    }
    let body = cache.get(name);
    if (!body) {
      body = fs.promises.readFile(path.join(assetsDir, name)).then((raw) => gzipAsync(raw, { level: 9 }));
      cache.set(name, body);
      body.catch(() => cache.delete(name));
    }
    body.then((data) => {
      res.set({
        "Content-Type": type,
        "Content-Encoding": "gzip",
        "Cache-Control": "public, max-age=31536000, immutable",
        Vary: "Accept-Encoding",
      });
      res.send(data);
    }, () => next());
  };
}
