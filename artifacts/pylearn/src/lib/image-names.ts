export interface UploadedImage {
  filename: string;
  size: number;
  version: number;
  /** From the teacher, for everyone. */
  shared?: boolean;
}

/** Keep in sync with MAX_UPLOAD_BYTES in artifacts/api-server/src/lib/imageProcessing.ts. */
export const MAX_UPLOAD_MB = 25;

/**
 * The name a picture has in code: "Süßer Drache (1).png" is "Suesser_Drache_1".
 * Keep in sync with imageCodeName in artifacts/api-server/src/lib/imageProcessing.ts.
 */
export function imageCodeName(filename: string): string {
  return filename
    .replace(/\.(jpe?g|jfif|png|gif|webp|avif|tiff?|bmp|svg|heic)$/i, '')
    .normalize('NFC')
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue')
    .replace(/Ä/g, 'Ae').replace(/Ö/g, 'Oe').replace(/Ü/g, 'Ue').replace(/ß/g, 'ss')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9-]+/g, '_')
    .slice(0, 80)
    .replace(/^[_-]+|[_-]+$/g, '');
}

/**
 * Finds the picture for scene("…") or show_sprite("…"), however the student wrote the name.
 * Own pictures come first in the list, so they win over a shared one with the same name.
 */
export function findImage(images: UploadedImage[], name: string): UploadedImage | undefined {
  const wanted = imageCodeName(name).toLowerCase();
  if (!wanted) return undefined;
  // Pictures uploaded before the limit was raised have their names cut after 40 letters.
  return images.find((img) => imageCodeName(img.filename).toLowerCase() === wanted)
    ?? images.find((img) => wanted.length > 40 && imageCodeName(img.filename).toLowerCase() === imageCodeName(wanted.slice(0, 40)));
}

export function imageUrl(userId: string | undefined, image: UploadedImage): string {
  const folder = image.shared ? 'shared-images' : `uploads/${userId}`;
  return `/api/adventure/${folder}/${encodeURIComponent(image.filename)}?v=${image.version}`;
}

/** Window event: the student's or the shared pictures changed, so an open scene loads the list again. */
export const IMAGES_CHANGED = 'pylearn-images-changed';
export const imagesChanged = () => window.dispatchEvent(new Event(IMAGES_CHANGED));
