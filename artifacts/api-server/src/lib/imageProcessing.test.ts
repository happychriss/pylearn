import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import sharp from "sharp";
import { convertImage, imageCodeName, ImageError, MAX_IMAGES_PER_USER, sniffImage, storeImage } from "./imageProcessing";

let dir: string;
let counter = 0;
before(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "pylearn-img-test-")); });
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const save = (data: Buffer | string) => {
  const file = path.join(dir, `upload${counter++}`);
  fs.writeFileSync(file, data);
  return file;
};
const folder = () => fs.mkdtempSync(path.join(dir, "user-"));
const plain = (width: number, height: number, background = "red") => sharp({ create: { width, height, channels: 3, background } });
/** Random blobs: compresses as badly as a real photo or video. */
const photo = (width: number, height: number) =>
  sharp(crypto.randomBytes(150 * 100 * 3), { raw: { width: 150, height: 100, channels: 3 } }).resize(width, height, { fit: "fill" });
const fails = (code: string) => (err: unknown) => err instanceof ImageError && err.code === code;
async function animation(width: number, height: number, frames: number, frame: (i: number) => sharp.Sharp) {
  const pages: Buffer[] = [];
  for (let i = 0; i < frames; i++) pages.push(await frame(i).resize(width, height, { fit: "fill" }).png().toBuffer());
  return sharp(pages, { join: { animated: true } });
}

test("a large photo is shrunk to the screen size", async () => {
  const out = await convertImage(save(await photo(4000, 3000).jpeg().toBuffer()));
  const meta = await sharp(out).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ["webp", 1440, 1080]);
  assert.ok(out.length < 1024 * 1024);
});

test("small pictures keep their size and transparency", async () => {
  const png = await sharp({ create: { width: 30, height: 20, channels: 4, background: "#ff000080" } }).png().toBuffer();
  const meta = await sharp(await convertImage(save(png))).metadata();
  assert.deepEqual([meta.width, meta.height, meta.hasAlpha], [30, 20, true]);
});

test("a phone photo is stored upright", async () => {
  const meta = await sharp(await convertImage(save(await plain(40, 20).jpeg().withMetadata({ orientation: 6 }).toBuffer()))).metadata();
  assert.deepEqual([meta.width, meta.height, meta.orientation], [20, 40, undefined]);
});

test("location and camera data are removed", async () => {
  const jpeg = await plain(40, 20).withExif({ IFD0: { Make: "Phone" }, IFD3: { GPSLatitude: "51/1 0/1 0/1" } }).jpeg().toBuffer();
  assert.ok((await sharp(jpeg).metadata()).exif);
  assert.equal((await sharp(await convertImage(save(jpeg))).metadata()).exif, undefined);
});

test("print colours (CMYK) and AVIF become normal pictures", async () => {
  for (const data of [await plain(40, 20).toColourspace("cmyk").jpeg().toBuffer(), await plain(40, 20).avif().toBuffer()]) {
    const meta = await sharp(await convertImage(save(data))).metadata();
    assert.deepEqual([meta.format, meta.space, meta.width], ["webp", "srgb", 40]);
  }
});

test("an animated GIF keeps moving at the same speed", async () => {
  const data = await (await animation(60, 40, 5, (i) => plain(60, 40, `hsl(${i * 60}, 90%, 50%)`))).gif({ delay: [80, 80, 80, 200, 80] }).toBuffer();
  const before = await sharp(data, { pages: -1 }).metadata();
  const after = await sharp(await convertImage(save(data)), { pages: -1 }).metadata();
  assert.deepEqual([after.pages, after.width, after.pageHeight, after.loop], [5, 60, 40, before.loop]);
  assert.deepEqual(after.delay, before.delay);
});

test("a video-like animation is made small enough", async () => {
  const video = await (await animation(480, 270, 60, () => photo(480, 270))).webp({ quality: 90, effort: 0 }).toBuffer();
  const out = await convertImage(save(video));
  const meta = await sharp(out, { pages: -1 }).metadata();
  assert.equal(meta.pages, 60);
  assert.ok(out.length <= 3 * 1024 * 1024, `${out.length} bytes`);
});

test("a very long GIF is cut", async () => {
  const out = await convertImage(save(await (await animation(20, 20, 200, (i) => plain(20, 20, i % 2 ? "black" : "white"))).gif().toBuffer()));
  assert.equal((await sharp(out, { pages: -1 }).metadata()).pages, 150);
});

test("files that are not usable pictures are refused with a reason", async () => {
  await assert.rejects(convertImage(save("")), fails("not_an_image"));
  await assert.rejects(convertImage(save("<!DOCTYPE html><html></html>")), fails("not_an_image"));
  await assert.rejects(convertImage(save('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>')), fails("unsupported"));
  await assert.rejects(convertImage(save("BM000000")), fails("unsupported"));
  const jpeg = await photo(1000, 800).jpeg().toBuffer();
  await assert.rejects(convertImage(save(jpeg.subarray(0, jpeg.length / 3))), fails("broken"));
  await assert.rejects(convertImage(save(Buffer.concat([jpeg.subarray(0, 20), crypto.randomBytes(5000)]))), fails("broken"));
});

test("a small file that unpacks to gigabytes is refused before decoding", async () => {
  const bomb = await sharp({ create: { width: 16000, height: 16000, channels: 3, background: "red" }, limitInputPixels: false }).png().toBuffer();
  const file = save(bomb);
  const start = Date.now();
  await assert.rejects(convertImage(file), fails("too_many_pixels"));
  assert.ok(Date.now() - start < 500);
});

test("the same name rule on the server and in the browser", async () => {
  // A computed path, because the browser code is not part of this TypeScript project.
  const { imageCodeName: browserCodeName } = await import(path.resolve(import.meta.dirname, "../../../pylearn/src/lib/image-names.ts"));
  const cases: [string, string][] = [
    ["drache.png", "drache"],
    ["Süßer Drache (1).png", "Suesser_Drache_1"],
    ["Su\u0308ß.JPG", "Suess"],
    ["../../etc/passwd", "etc_passwd"],
    ["café.jfif", "cafe"],
    ["v1.2 final.webp", "v1_2_final"],
    ["图片.png", ""],
    ["a".repeat(300) + ".png", "a".repeat(80)],
  ];
  for (const [file, name] of cases) {
    assert.equal(imageCodeName(file), name);
    assert.equal(browserCodeName(file), name);
    assert.equal(imageCodeName(name), name, "a name from the list finds the same picture again");
  }
});

test("a new picture with the same name replaces the old one, a broken one does not", async () => {
  const user = folder();
  fs.writeFileSync(path.join(user, "Held.png"), "from before");
  const red = await plain(10, 10).png().toBuffer();
  assert.equal((await storeImage(save(red), "held.jpg", user)).filename, "held.webp");
  assert.deepEqual(fs.readdirSync(user), ["held.webp"]);
  const stored = fs.readFileSync(path.join(user, "held.webp"));
  await assert.rejects(storeImage(save("nope"), "held.png", user), fails("not_an_image"));
  assert.deepEqual(fs.readFileSync(path.join(user, "held.webp")), stored);
  assert.deepEqual(fs.readdirSync(user), ["held.webp"]);
});

test("names without usable letters do not replace each other", async () => {
  const user = folder();
  const red = save(await plain(10, 10).png().toBuffer());
  await Promise.all(["图片.png", "🐉.png"].map((name) => storeImage(red, name, user)));
  assert.deepEqual(fs.readdirSync(user).sort(), ["bild.webp", "bild2.webp"]);
});

test("a student cannot store endless pictures, but can still replace one", async () => {
  const user = folder();
  const red = save(await plain(10, 10).png().toBuffer());
  for (let i = 0; i < MAX_IMAGES_PER_USER; i++) await storeImage(red, `p${i}.png`, user);
  await assert.rejects(storeImage(red, "more.png", user), fails("too_many"));
  await storeImage(red, "p3.png", user);
  await storeImage(red, "more.png", user, MAX_IMAGES_PER_USER + 1); // the shared store has more room
});

test("HEIC is recognised as unsupported, AVIF as fine", () => {
  assert.equal(sniffImage(Buffer.from("\0\0\0\x18ftypheic\0\0\0\0mif1heic", "latin1")), "unsupported");
  assert.equal(sniffImage(Buffer.from("\0\0\0\x18ftypavif\0\0\0\0mif1avif", "latin1")), "ok");
});
