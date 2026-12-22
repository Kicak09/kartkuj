import type { MasterProfile, ProcessedImage } from '../types';
import { readOrientation, withOrientation } from './exif';
import { buildMaster, type CanvasKit } from './master';

export interface WorkerRequest {
  id: number;
  source: Blob | ImageBitmap;
  profile: MasterProfile;
}
export type WorkerReply =
  | { kind: 'ready'; supported: boolean }
  | { kind: 'done'; id: number; image: ProcessedImage }
  | { kind: 'failed'; id: number; message: string };

const scope = self as unknown as {
  postMessage(message: WorkerReply): void;
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
};

const kit: CanvasKit = {
  create: (width, height) => new OffscreenCanvas(width, height),
  toJpeg: (canvas, quality) => (canvas as OffscreenCanvas).convertToBlob({ type: 'image/jpeg', quality }),
};

const decode = (file: Blob): Promise<ImageBitmap> => createImageBitmap(file, { imageOrientation: 'from-image' });

/** Przeglądarki różnie traktują EXIF w Workerze, więc sprawdzamy to na małym obrazku zamiast zgadywać. */
async function decoderAppliesExif(): Promise<boolean> {
  const canvas = new OffscreenCanvas(16, 8);
  canvas.getContext('2d')!.fillRect(0, 0, 16, 8);
  const bitmap = await decode(await withOrientation(await canvas.convertToBlob({ type: 'image/jpeg' }), 6));
  const applied = bitmap.width === 8;
  bitmap.close();
  return applied;
}

const exifHandled = decoderAppliesExif();
exifHandled.then(
  () => scope.postMessage({ kind: 'ready', supported: true }),
  () => scope.postMessage({ kind: 'ready', supported: false }),
);

async function handle({ id, source, profile }: WorkerRequest): Promise<void> {
  let bitmap: ImageBitmap | null = null;
  try {
    let orientation = 1;
    if (source instanceof Blob) {
      if (!(await exifHandled)) orientation = await readOrientation(source);
      bitmap = await decode(source);
    } else {
      bitmap = source;
    }
    const image = await buildMaster(kit, bitmap, bitmap.width, bitmap.height, orientation, profile);
    scope.postMessage({ kind: 'done', id, image });
  } catch (error) {
    scope.postMessage({ kind: 'failed', id, message: error instanceof Error ? error.message : String(error) });
  } finally {
    bitmap?.close();
  }
}

// Jedno zdjęcie naraz: 48-megapikselowa klatka to po rozpakowaniu ok. 190 MB RAM.
let queue: Promise<void> = Promise.resolve();
scope.onmessage = (event) => {
  queue = queue.then(() => handle(event.data));
};
