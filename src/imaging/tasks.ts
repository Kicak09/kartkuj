import type { MasterProfile, ProcessedImage, Rotation } from '../types';
import type { Filters, Output } from './filters';
import type { Outline } from './geometry';
import { buildMaster, context, release, type CanvasKit } from './master';
import { findOutline, renderPhoto, toImageData } from './render';
import { textPages, trialStrips, type Box } from './reading';

export type Source = Blob | ImageBitmap;

export interface MasterJob {
  kind: 'master';
  source: Source;
  profile: MasterProfile;
}
export interface RenderJob {
  kind: 'render';
  source: Source;
  rotation: Rotation;
  spread: boolean;
  outline: Outline | null;
  filters: Filters;
  output: Output;
  before: boolean;
}
export interface OutlineJob {
  kind: 'outline';
  source: Source;
  rotation: Rotation;
  spread: boolean;
}
/** Ten sam pas tekstu w kilku wersjach filtrów, do porównania czytelności. */
export interface TrialJob {
  kind: 'trial';
  source: Source;
  rotation: Rotation;
  spread: boolean;
  outline: Outline | null;
  side: 0 | 1;
  candidates: Filters[];
  output: Output;
}
/** Strony przygotowane do rozpoznania tekstu. */
export interface TextJob {
  kind: 'text';
  source: Source;
  rotation: Rotation;
  spread: boolean;
  outline: Outline | null;
  filters: Filters;
}
export type Job = MasterJob | RenderJob | OutlineJob | TrialJob | TextJob;

export interface TextPage {
  /** Strona z zamalowanymi rycinami i tabelami. */
  text: Blob;
  /** Ta sama strona w kolorze, z łagodną obróbką: z niej wycinamy ryciny. null = bez rycin. */
  soft: Blob | null;
  figures: Box[];
  width: number;
  height: number;
}

export interface PageImage {
  image: Blob;
  before: Blob | null;
  width: number;
  height: number;
}
export interface JobResult {
  master: ProcessedImage;
  render: PageImage[];
  outline: { outline: Outline; found: boolean };
  trial: Blob[];
  text: TextPage[];
}

/** Rozpakowane zdjęcie wraz z orientacją EXIF, której dekoder nie uwzględnił. */
export interface Decoded {
  image: CanvasImageSource;
  width: number;
  height: number;
  orientation: number;
}

/** Wykonuje zadanie na rozpakowanym zdjęciu. Ten sam kod działa w Workerze i w wątku głównym. */
export async function runJob(kit: CanvasKit, job: Job, decoded: Decoded): Promise<JobResult[Job['kind']]> {
  const { image, width, height, orientation } = decoded;
  if (job.kind === 'master') return buildMaster(kit, image, width, height, orientation, job.profile);

  const pixels = readRotated(kit, image, width, height, job.rotation);
  if (job.kind === 'outline') return findOutline(pixels, job.spread);

  if (job.kind === 'trial') {
    const strips: Blob[] = [];
    for (const strip of trialStrips(pixels, job)) strips.push(await encode(kit, toImageData(strip), job.output.quality / 100));
    return strips;
  }
  if (job.kind === 'text') {
    const pages: TextPage[] = [];
    for (const { text, soft, figures } of textPages(pixels, job)) {
      pages.push({
        text: await encode(kit, toImageData(text), 0.92),
        soft: soft && (await encode(kit, toImageData(soft), 0.85)),
        figures,
        width: text.width,
        height: text.height,
      });
    }
    return pages;
  }

  const pages: PageImage[] = [];
  for (const { after, before } of renderPhoto(pixels, job)) {
    pages.push({
      image: await encode(kit, toImageData(after), job.output.quality / 100),
      before: before && (await encode(kit, toImageData(before), 0.8)),
      width: after.width,
      height: after.height,
    });
  }
  return pages;
}

function readRotated(kit: CanvasKit, image: CanvasImageSource, width: number, height: number, rotation: Rotation): ImageData {
  const sideways = rotation % 180 !== 0;
  const canvas = kit.create(sideways ? height : width, sideways ? width : height);
  const ctx = context(canvas, true);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.drawImage(image, -width / 2, -height / 2);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  release(canvas);
  return pixels;
}

async function encode(kit: CanvasKit, pixels: ImageData, quality: number): Promise<Blob> {
  const canvas = kit.create(pixels.width, pixels.height);
  context(canvas, true).putImageData(pixels, 0, 0);
  const blob = await kit.toJpeg(canvas, quality);
  release(canvas);
  return blob;
}
