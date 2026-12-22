import { detectOutline } from '../vision/detect';
import { splitChannels, type Gray } from '../vision/gray';
import { bendAt, estimateBend, estimateSkew, type Bend } from '../vision/lines';
import type { Filters, Output } from './filters';
import { distance, fullFrame, pageQuads, warpPage, type Outline, type Quad, type Raster } from './geometry';
import { applyTone } from './tone';

export interface RenderOptions {
  spread: boolean;
  /** null = wykryj automatycznie. */
  outline: Outline | null;
  filters: Filters;
  output: Output;
  /** Dołącz tę samą geometrię bez filtrów, do porównania. */
  before: boolean;
}

export interface RenderedPage {
  after: Raster;
  before: Raster | null;
}

const DETECT_EDGE = 640;

/** Wykrywa obrys na zmniejszonej kopii zdjęcia. */
export function findOutline(pixels: ImageData, spread: boolean): { outline: Outline; found: boolean } {
  const step = Math.max(1, Math.floor(Math.max(pixels.width, pixels.height) / DETECT_EDGE));
  const width = Math.floor(pixels.width / step);
  const height = Math.floor(pixels.height / step);
  const small = new Uint8ClampedArray(width * height * 4);
  for (let y = 0, o = 0; y < height; y++) {
    for (let x = 0; x < width; x++, o += 4) {
      // Średnia z 2x2 wystarcza, bo detektor i tak dalej zmniejsza.
      const i = (y * step * pixels.width + x * step) * 4;
      const j = i + (step > 1 ? (pixels.width + 1) * 4 : 0);
      for (let c = 0; c < 3; c++) small[o + c] = (pixels.data[i + c]! + pixels.data[j + c]!) >> 1;
      small[o + 3] = 255;
    }
  }
  const { paper, luma } = splitChannels({ data: small, width, height });
  return detectOutline([paper, luma], spread);
}

function toRaster({ data, width, height }: ImageData, color: boolean): Raster {
  const n = width * height;
  if (color) {
    const out = new Uint8ClampedArray(n * 3);
    for (let i = 0, p = 0, o = 0; i < n; i++, p += 4, o += 3) {
      out[o] = data[p]!;
      out[o + 1] = data[p + 1]!;
      out[o + 2] = data[p + 2]!;
    }
    return { data: out, width, height, channels: 3 };
  }
  const out = new Uint8ClampedArray(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) out[i] = (data[p]! * 77 + data[p + 1]! * 150 + data[p + 2]! * 29) >> 8;
  return { data: out, width, height, channels: 1 };
}

/** Zdjęcie -> jedna lub dwie gotowe strony. */
export function renderPhoto(pixels: ImageData, options: RenderOptions): RenderedPage[] {
  const { filters, output, spread } = options;
  let outline = options.outline ?? findOutline(pixels, spread).outline;
  if (!filters.straighten) {
    // Bez prostowania: cały kadr, rozcięty pionowo w miejscu grzbietu.
    const spine = outline.length === 6 ? (outline[1]!.x + outline[4]!.x) / 2 : 0.5;
    outline = fullFrame(spread, spine);
  }
  const source = toRaster(pixels, filters.mode === 'color');
  const quads = pageQuads(outline, pixels.width, pixels.height);
  return quads.map((quad, index) => {
    const spineSide = quads.length === 1 ? 'none' : index === 0 ? 'right' : 'left';
    return renderPage(source, quad, spineSide, filters, output, options.before);
  });
}

function renderPage(
  source: Raster,
  quad: Quad,
  spineSide: 'left' | 'right' | 'none',
  filters: Filters,
  output: Output,
  wantBefore: boolean,
): RenderedPage {
  const trim = filters.straighten ? 0.006 : 0;
  const gutter = filters.gutter / 100;
  const insetLeft = spineSide === 'left' ? gutter : trim;
  const insetRight = spineSide === 'right' ? gutter : trim;
  const naturalWidth = ((distance(quad[0], quad[1]) + distance(quad[3], quad[2])) / 2) * (1 - insetLeft - insetRight);
  const naturalHeight = ((distance(quad[0], quad[3]) + distance(quad[1], quad[2])) / 2) * (1 - 2 * trim);
  const margin = filters.margin / 100;
  // Margines mieści się w zadanym rozmiarze; zdjęcia nie są powiększane ponad to, co widział aparat.
  const scale = Math.min(1, (output.longEdge * (1 - 2 * margin)) / Math.max(naturalWidth, naturalHeight));
  const width = Math.max(16, Math.round(naturalWidth * scale));
  const height = Math.max(16, Math.round(naturalHeight * scale));
  const base = { quad, insetLeft, insetRight, insetY: trim };

  const ratio = 560 / Math.max(naturalWidth, naturalHeight);
  const sample = { ...base, width: Math.max(16, Math.round(naturalWidth * ratio)), height: Math.max(16, Math.round(naturalHeight * ratio)) };
  const look = (skew: number, bend: Bend | null): Gray =>
    toGray(warpPage(source, { ...sample, skew, bend: bend ? (u) => bendAt(bend, u) : undefined }));
  let skew = filters.deskew ? estimateSkew(look(0, null)) : 0;
  const bend = filters.unbend
    ? estimateBend(look(skew, null), spineSide === 'none' ? ['left', 'right'] : [spineSide])
    : null;
  // Wygięcie zawyża zmierzony przechył, więc po wyprostowaniu łuku mierzymy resztę jeszcze raz.
  if (bend && filters.deskew) skew += estimateSkew(look(skew, bend));

  const flat = warpPage(source, { ...base, width, height, skew, bend: bend ? (u) => bendAt(bend, u) : undefined });
  const border = Math.round(Math.max(width, height) * margin);
  return {
    after: frame(applyTone(flat, filters), border),
    before: wantBefore ? frame(flat, border) : null,
  };
}

function toGray({ data, width, height, channels }: Raster): Gray {
  if (channels === 1) return { data, width, height };
  const out = new Uint8ClampedArray(width * height);
  for (let i = 0, p = 0; i < out.length; i++, p += 3) out[i] = (data[p]! + data[p + 1]! * 2 + data[p + 2]!) >> 2;
  return { data: out, width, height };
}

function frame({ data, width, height, channels }: Raster, border: number): Raster {
  if (border === 0) return { data: new Uint8ClampedArray(data), width, height, channels };
  const w = width + 2 * border;
  const h = height + 2 * border;
  const out = new Uint8ClampedArray(w * h * channels).fill(255);
  for (let y = 0; y < height; y++) {
    out.set(data.subarray(y * width * channels, (y + 1) * width * channels), ((y + border) * w + border) * channels);
  }
  return { data: out, width: w, height: h, channels };
}

export function toImageData({ data, width, height, channels }: Raster): ImageData {
  const pixels = new ImageData(width, height);
  const out = pixels.data;
  for (let i = 0, p = 0; p < out.length; i += channels, p += 4) {
    out[p] = data[i]!;
    out[p + 1] = data[channels === 1 ? i : i + 1]!;
    out[p + 2] = data[channels === 1 ? i : i + 2]!;
    out[p + 3] = 255;
  }
  return pixels;
}

