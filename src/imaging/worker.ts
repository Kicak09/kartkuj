import { readOrientation, withOrientation } from './exif';
import type { CanvasKit } from './master';
import { runJob, type Job, type JobResult } from './tasks';

export interface WorkerRequest {
  id: number;
  job: Job;
}
export type WorkerReply =
  | { kind: 'ready'; supported: boolean }
  | { kind: 'done'; id: number; result: JobResult[Job['kind']] }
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

async function handle({ id, job }: WorkerRequest): Promise<void> {
  let bitmap: ImageBitmap | null = null;
  try {
    let orientation = 1;
    if (job.source instanceof Blob) {
      // Mastery zapisujemy już obrócone i bez nagłówka EXIF, więc dotyczy to tylko nowych zdjęć.
      if (job.kind === 'master' && !(await exifHandled)) orientation = await readOrientation(job.source);
      bitmap = await decode(job.source);
    } else {
      bitmap = job.source;
    }
    const result = await runJob(kit, job, { image: bitmap, width: bitmap.width, height: bitmap.height, orientation });
    scope.postMessage({ kind: 'done', id, result });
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
