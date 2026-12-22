import type { MasterProfile, ProcessedImage } from '../types';
import { buildMaster, type CanvasKit } from './master';
import type { WorkerReply, WorkerRequest } from './worker';

const TIMEOUT_MS = 45_000;

interface Pending {
  resolve(image: ProcessedImage): void;
  reject(error: Error): void;
  timer: number;
}

let worker: Worker | null = null;
let ready: Promise<boolean> | null = null;
let nextId = 1;
const pending = new Map<number, Pending>();

function stopWorker(reason: string): void {
  worker?.terminate();
  worker = null;
  ready = null;
  for (const { reject, timer } of pending.values()) {
    clearTimeout(timer);
    reject(new Error(reason));
  }
  pending.clear();
}

function startWorker(): Promise<boolean> {
  ready ??= new Promise<boolean>((resolve) => {
    if (typeof OffscreenCanvas === 'undefined' || typeof Worker === 'undefined') return resolve(false);
    try {
      worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    } catch {
      return resolve(false);
    }
    worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
      if (data.kind === 'ready') return resolve(data.supported);
      const job = pending.get(data.id);
      if (!job) return;
      pending.delete(data.id);
      clearTimeout(job.timer);
      if (data.kind === 'done') job.resolve(data.image);
      else job.reject(new Error(data.message));
    };
    worker.onerror = () => {
      resolve(false);
      stopWorker('Przetwarzanie zdjęcia zostało przerwane.');
    };
  });
  return ready;
}

function inWorker(source: Blob | ImageBitmap, profile: MasterProfile): Promise<ProcessedImage> {
  return new Promise((resolve, reject) => {
    if (!worker) return reject(new Error('Worker nie działa.'));
    const id = nextId++;
    const timer = window.setTimeout(() => stopWorker('Przetwarzanie zdjęcia trwało zbyt długo.'), TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    const request: WorkerRequest = { id, source, profile };
    worker.postMessage(request, source instanceof Blob ? [] : [source]);
  });
}

const domKit: CanvasKit = {
  create(width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  },
  toJpeg: (canvas, quality) =>
    new Promise((resolve, reject) =>
      (canvas as HTMLCanvasElement).toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('Nie udało się zapisać JPEG-a.'))),
        'image/jpeg',
        quality,
      ),
    ),
};

async function onMainThread(source: Blob | ImageBitmap, profile: MasterProfile): Promise<ProcessedImage> {
  if (!(source instanceof Blob)) {
    try {
      return await buildMaster(domKit, source, source.width, source.height, 1, profile);
    } finally {
      source.close();
    }
  }
  const url = URL.createObjectURL(source);
  const image = new Image();
  try {
    // <img> sam uwzględnia orientację EXIF i czyta formaty systemowe (np. HEIC w Safari).
    image.src = url;
    await image.decode().catch(() => {
      throw new Error('Nieobsługiwany lub uszkodzony plik.');
    });
    return await buildMaster(domKit, image, image.naturalWidth, image.naturalHeight, 1, profile);
  } finally {
    image.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}

/**
 * Zamienia zdjęcie na mastera i miniaturę. ImageBitmap jest przekazywany bez kopiowania i zamykany po użyciu.
 * Najpierw Worker; gdy go nie ma albo nie zna formatu pliku - wątek główny.
 */
export async function processImage(source: Blob | ImageBitmap, profile: MasterProfile): Promise<ProcessedImage> {
  if (!(await startWorker())) return onMainThread(source, profile);
  try {
    return await inWorker(source, profile);
  } catch (error) {
    if (source instanceof Blob) return onMainThread(source, profile);
    throw error;
  }
}
