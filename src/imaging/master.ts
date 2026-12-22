import type { MasterProfile, ProcessedImage } from '../types';

/** Wspólny kod dla Workera (OffscreenCanvas) i wątku głównego (zwykły canvas w starszym WebKicie). */
export type AnyCanvas = OffscreenCanvas | HTMLCanvasElement;
type Context = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

export interface CanvasKit {
  create(width: number, height: number): AnyCanvas;
  toJpeg(canvas: AnyCanvas, quality: number): Promise<Blob>;
}

const THUMB_EDGE = 420;

export function context(canvas: AnyCanvas, reading = false): Context {
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: reading }) as Context | null;
  if (!ctx) throw new Error('Za mało pamięci na przetworzenie zdjęcia.');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return ctx;
}

/** WebKit oddaje pamięć canvasu dopiero po wyzerowaniu wymiarów. */
export function release(canvas: AnyCanvas): void {
  canvas.width = 0;
  canvas.height = 0;
}

/** Zmniejsza kolejnymi połówkami, bo jednorazowe duże zmniejszenie gubi cienkie kreski liter. */
function halveUntil(
  kit: CanvasKit,
  source: CanvasImageSource,
  width: number,
  height: number,
  longEdge: number,
): { image: CanvasImageSource; width: number; height: number; canvas: AnyCanvas | null } {
  let image = source;
  let canvas: AnyCanvas | null = null;
  while (Math.max(width, height) >= longEdge * 2) {
    const w = Math.round(width / 2);
    const h = Math.round(height / 2);
    const next = kit.create(w, h);
    context(next).drawImage(image, 0, 0, w, h);
    if (canvas) release(canvas);
    canvas = next;
    image = next;
    width = w;
    height = h;
  }
  return { image, width, height, canvas };
}

/** Macierz obracająca surowe piksele zgodnie z orientacją EXIF (w, h = wymiary po obrocie). */
function orient(ctx: Context, orientation: number, w: number, h: number): void {
  switch (orientation) {
    case 2: return ctx.transform(-1, 0, 0, 1, w, 0);
    case 3: return ctx.transform(-1, 0, 0, -1, w, h);
    case 4: return ctx.transform(1, 0, 0, -1, 0, h);
    case 5: return ctx.transform(0, 1, 1, 0, 0, 0);
    case 6: return ctx.transform(0, 1, -1, 0, w, 0);
    case 7: return ctx.transform(0, -1, -1, 0, w, h);
    case 8: return ctx.transform(0, -1, 1, 0, 0, h);
  }
}

/** Dobiera jakość JPEG tak, żeby master zmieścił się w docelowej wadze. */
async function encodeWithin(kit: CanvasKit, canvas: AnyCanvas, profile: MasterProfile): Promise<Blob> {
  let quality = profile.startQuality;
  let blob = await kit.toJpeg(canvas, quality);
  for (let attempt = 0; attempt < 3 && blob.size > profile.targetBytes && quality > profile.minQuality; attempt++) {
    quality = Math.max(profile.minQuality, quality * Math.min(0.94, (profile.targetBytes / blob.size) ** 0.7));
    blob = await kit.toJpeg(canvas, quality);
  }
  return blob;
}

export async function buildMaster(
  kit: CanvasKit,
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  orientation: number,
  profile: MasterProfile,
): Promise<ProcessedImage> {
  const reduced = halveUntil(kit, source, sourceWidth, sourceHeight, profile.longEdge);
  const scale = Math.min(1, profile.longEdge / Math.max(reduced.width, reduced.height));
  const drawWidth = Math.max(1, Math.round(reduced.width * scale));
  const drawHeight = Math.max(1, Math.round(reduced.height * scale));
  const swapped = orientation >= 5;
  const width = swapped ? drawHeight : drawWidth;
  const height = swapped ? drawWidth : drawHeight;

  const canvas = kit.create(width, height);
  const ctx = context(canvas);
  orient(ctx, orientation, width, height);
  ctx.drawImage(reduced.image, 0, 0, drawWidth, drawHeight);
  if (reduced.canvas) release(reduced.canvas);

  const master = await encodeWithin(kit, canvas, profile);

  const small = halveUntil(kit, canvas, width, height, THUMB_EDGE);
  const thumbScale = Math.min(1, THUMB_EDGE / Math.max(small.width, small.height));
  const thumbCanvas = kit.create(
    Math.max(1, Math.round(small.width * thumbScale)),
    Math.max(1, Math.round(small.height * thumbScale)),
  );
  context(thumbCanvas).drawImage(small.image, 0, 0, thumbCanvas.width, thumbCanvas.height);
  const thumb = await kit.toJpeg(thumbCanvas, 0.7);

  if (small.canvas) release(small.canvas);
  release(thumbCanvas);
  release(canvas);
  return { master, thumb, width, height };
}
