import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import sharp from "sharp";
import { ALLOWED_EXTENSIONS } from "./adventureStorage";

/**
 * Turns whatever a student found on the internet into a small picture every laptop can show.
 *
 * Every upload is decoded and written again as WebP, so the stored file is always a real,
 * complete image with a sane size: the file's content decides, never its extension.
 * One picture is processed at a time for the whole server, because decoding is what costs
 * memory and CPU, and student programs share both.
 */

// One thread per picture, and no cache of decoded pictures in memory.
sharp.concurrency(1);
sharp.cache(false);

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const MAX_IMAGES_PER_USER = 30;
/** Pictures the teacher shares with everyone. */
export const MAX_SHARED_IMAGES = 100;
const MAX_WAITING = 40;
const TIMEOUT_SECS = 20;

const STILL_BOX = { width: 1920, height: 1080 };
// Covers 108-megapixel phone photos; stops tiny files that unpack to gigabytes.
const MAX_STILL_PIXELS = 110_000_000;

const ANIMATION_BOX = 640;
const MAX_FRAMES = 150;
// All frames together. Longer animations are cut at the end instead of refused.
const MAX_ANIMATION_PIXELS = 250_000_000;
const MAX_FRAME_PIXELS = 25_000_000;
const MAX_ANIMATION_BYTES = 3 * 1024 * 1024;

export type ImageErrorCode = "too_large" | "too_many_pixels" | "not_an_image" | "unsupported" | "broken" | "too_many" | "busy";

export class ImageError extends Error {
  constructor(public readonly code: ImageErrorCode, message: string) {
    super(message);
  }
}

/**
 * The name a picture gets in code: "Süßer Drache (1).png" becomes "Suesser_Drache_1".
 * The browser does the same with the name in scene() and show_sprite()
 * (artifacts/pylearn/src/lib/image-names.ts), so keep both in sync.
 */
export function imageCodeName(filename: string): string {
  return filename
    .replace(/\.(jpe?g|jfif|png|gif|webp|avif|tiff?|bmp|svg|heic)$/i, "")
    .normalize("NFC")
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue")
    .replace(/Ä/g, "Ae").replace(/Ö/g, "Oe").replace(/Ü/g, "Ue").replace(/ß/g, "ss")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9-]+/g, "_")
    .slice(0, 40)
    .replace(/^[_-]+|[_-]+$/g, "");
}

/** Recognise the picture by its first bytes, before any decoder sees it. */
export function sniffImage(head: Buffer): "ok" | "unsupported" | "unknown" {
  const ascii = head.toString("latin1");
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "ok"; // JPEG
  if (ascii.startsWith("\x89PNG\r\n\x1a\n")) return "ok";
  if (ascii.startsWith("GIF87a") || ascii.startsWith("GIF89a")) return "ok";
  if (ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WEBP") return "ok";
  if (ascii.slice(4, 8) === "ftyp") return /avif|avis/.test(ascii.slice(8, 32)) ? "ok" : "unsupported"; // HEIC, MP4
  if (/^(II\*\0|MM\0\*|BM)/.test(ascii)) return "unsupported"; // TIFF, BMP
  if (/<svg[\s>]/i.test(ascii)) return "unsupported";
  return "unknown";
}

async function readHead(file: string): Promise<Buffer> {
  const handle = await fs.promises.open(file, "r");
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(1024), 0, 1024, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** Decode, shrink and re-encode one uploaded file. Throws ImageError when it cannot be used. */
export async function convertImage(file: string): Promise<Buffer> {
  const kind = sniffImage(await readHead(file));
  if (kind === "unknown") throw new ImageError("not_an_image", "This file is not a picture");
  if (kind === "unsupported") throw new ImageError("unsupported", "This picture format is not supported");

  try {
    // Only reads the header. The pixel limits are checked below, before anything is decoded.
    const meta = await sharp(file, { limitInputPixels: false }).metadata();
    const pixels = meta.width * (meta.pageHeight ?? meta.height);
    const pages = meta.format === "gif" || meta.format === "webp" ? meta.pages ?? 1 : 1;

    if (pages === 1) {
      if (pixels > MAX_STILL_PIXELS) throw new ImageError("too_many_pixels", "This picture has too many pixels");
      return await sharp(file, { limitInputPixels: MAX_STILL_PIXELS, failOn: "error" })
        .rotate() // phone photos store "turn me" as a note that the new file no longer has
        .resize({ ...STILL_BOX, fit: "inside", withoutEnlargement: true })
        .webp({ quality: 82, effort: 2 })
        .timeout({ seconds: TIMEOUT_SECS })
        .toBuffer();
    }

    if (pixels > MAX_FRAME_PIXELS) throw new ImageError("too_many_pixels", "This animation has too many pixels");
    const frames = Math.min(pages, MAX_FRAMES, Math.max(1, Math.floor(MAX_ANIMATION_PIXELS / pixels)));
    const animate = (box: number, count: number) =>
      sharp(file, { pages: count, limitInputPixels: false, failOn: "error" })
        .resize({ width: box, height: box, fit: "inside", withoutEnlargement: true })
        .webp({ quality: 70, effort: 0 })
        .timeout({ seconds: TIMEOUT_SECS })
        .toBuffer();
    const result = await animate(ANIMATION_BOX, frames);
    if (result.length <= MAX_ANIMATION_BYTES) return result;
    // Video-like animations: scale down by what is missing.
    const scale = Math.sqrt(MAX_ANIMATION_BYTES / result.length);
    const longSide = Math.min(ANIMATION_BOX, Math.max(meta.width, meta.pageHeight ?? meta.height));
    return await animate(Math.max(160, Math.floor(longSide * scale * 0.9)), frames);
  } catch (err) {
    if (err instanceof ImageError) throw err;
    if (err instanceof Error && /timeout/i.test(err.message)) {
      throw new ImageError("too_many_pixels", "This picture takes too long to convert");
    }
    throw new ImageError("broken", "This picture is damaged or incomplete");
  }
}

let queue: Promise<unknown> = Promise.resolve();
let waiting = 0;

/** Run jobs strictly one after the other. Also means two uploads never write the same name at once. */
function enqueue<T>(job: () => Promise<T>): Promise<T> {
  if (waiting >= MAX_WAITING) return Promise.reject(new ImageError("busy", "Too many uploads at the moment"));
  waiting++;
  const result = queue.then(job).finally(() => { waiting--; });
  queue = result.catch(() => {});
  return result;
}

export interface StoredImage {
  filename: string;
  size: number;
  /** Changes when the picture is replaced, so browsers do not show the old one. */
  version: number;
}

export function isImageFile(name: string): boolean {
  return !name.startsWith(".") && ALLOWED_EXTENSIONS.includes(path.extname(name).toLowerCase());
}

/** For names without a single usable letter, such as "图片.png": bild, bild2, bild3 … */
function freeDefaultName(existing: string[]): string {
  const taken = new Set(existing.map((f) => imageCodeName(f).toLowerCase()));
  for (let n = 1; ; n++) {
    const name = n === 1 ? "bild" : `bild${n}`;
    if (!taken.has(name)) return name;
  }
}

/** Convert an uploaded temp file and store it in `dir`. A picture with the same name is replaced. */
export function storeImage(tempFile: string, originalName: string, dir: string, maxImages = MAX_IMAGES_PER_USER): Promise<StoredImage> {
  return enqueue(async () => {
    const existing = (await fs.promises.readdir(dir)).filter(isImageFile);
    const name = imageCodeName(originalName) || freeDefaultName(existing);
    const replaced = existing.filter((f) => imageCodeName(f).toLowerCase() === name.toLowerCase());
    if (replaced.length === 0 && existing.length >= maxImages) {
      throw new ImageError("too_many", `No more than ${maxImages} pictures`);
    }

    const data = await convertImage(tempFile);

    // Write next to the target and rename, so nobody ever reads half a picture and the old
    // picture survives if anything goes wrong.
    const filename = `${name}.webp`;
    const target = path.join(dir, filename);
    const partial = path.join(dir, `.${crypto.randomUUID()}.part`);
    try {
      await fs.promises.writeFile(partial, data);
      await fs.promises.rename(partial, target);
    } catch (err) {
      await fs.promises.rm(partial, { force: true });
      throw err;
    }
    for (const old of replaced) {
      if (old !== filename) await fs.promises.rm(path.join(dir, old), { force: true });
    }
    const stats = await fs.promises.stat(target);
    return { filename, size: stats.size, version: Math.round(stats.mtimeMs) };
  });
}
