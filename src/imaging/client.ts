import type { MasterProfile, ProcessedImage } from '../types';
import type { CanvasKit } from './master';
import { runJob, type Job, type JobResult, type OutlineJob, type PageImage, type RenderJob, type Source, type TextJob, type TextPage, type TrialJob } from './tasks';
import type { WorkerReply, WorkerRequest } from './worker';

const TIMEOUT_MS = 45_000;

type AnyResult = JobResult[Job['kind']];
interface Pending {
  resolve(result: AnyResult): void;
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
      if (data.kind === 'done') job.resolve(data.result);
      else job.reject(new Error(data.message));
    };
    worker.onerror = () => {
      resolve(false);
      stopWorker('Przetwarzanie zdjęcia zostało przerwane.');
    };
  });
  return ready;
}

function inWorker(job: Job): Promise<AnyResult> {
  return new Promise((resolve, reject) => {
    if (!worker) return reject(new Error('Worker nie działa.'));
    const id = nextId++;
    const timer = window.setTimeout(() => stopWorker('Przetwarzanie zdjęcia trwało zbyt długo.'), TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    const request: WorkerRequest = { id, job };
    worker.postMessage(request, job.source instanceof Blob ? [] : [job.source]);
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

async function onMainThread(job: Job): Promise<AnyResult> {
  const { source } = job;
  if (!(source instanceof Blob)) {
    try {
      return await runJob(domKit, job, { image: source, width: source.width, height: source.height, orientation: 1 });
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
    return await runJob(domKit, job, { image, width: image.naturalWidth, height: image.naturalHeight, orientation: 1 });
  } finally {
    image.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}

/** Najpierw Worker; gdy go nie ma albo nie zna formatu pliku - wątek główny. */
async function run(job: Job): Promise<AnyResult> {
  if (!(await startWorker())) return onMainThread(job);
  try {
    return await inWorker(job);
  } catch (error) {
    if (job.source instanceof Blob) return onMainThread(job);
    throw error;
  }
}

/** Zamienia zdjęcie na mastera i miniaturę. ImageBitmap jest przekazywany bez kopiowania i zamykany po użyciu. */
export const processImage = (source: Source, profile: MasterProfile): Promise<ProcessedImage> =>
  run({ kind: 'master', source, profile }) as Promise<ProcessedImage>;

/** Prostuje, rozcina i filtruje zapisane zdjęcie. */
export const renderPages = (job: Omit<RenderJob, 'kind'>): Promise<PageImage[]> =>
  run({ kind: 'render', ...job }) as Promise<PageImage[]>;

export const detectOutline = (job: Omit<OutlineJob, 'kind'>): Promise<JobResult['outline']> =>
  run({ kind: 'outline', ...job }) as Promise<JobResult['outline']>;

export const trialStrips = (job: Omit<TrialJob, 'kind'>): Promise<Blob[]> => run({ kind: 'trial', ...job }) as Promise<Blob[]>;

export const textPages = (job: Omit<TextJob, 'kind'>): Promise<TextPage[]> =>
  run({ kind: 'text', ...job }) as Promise<TextPage[]>;
