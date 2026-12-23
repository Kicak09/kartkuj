import { PRESETS, type Filters, type Output } from './filters';
import type { Outline, Raster } from './geometry';
import { shrinkTo } from '../vision/gray';
import { FIGURE_EDGE, findFigures, type Box } from './figures';
import { flattenPhoto, frame, toGray } from './render';
import { applyTone } from './tone';

export type { Box } from './figures';

/** Rozdzielczość dla OCR-u: drobne przypisy potrzebują więcej pikseli niż zwykły eksport. */
const TEXT_OUTPUT: Output = { longEdge: 2600, quality: 90 };
/** Małe zdjęcia powiększamy przed odczytem: OCR gubi litery niższe niż kilkanaście pikseli. */
const ENLARGE = 2.5;
/** Wysokość pasa próbki, ułamek strony. */
const STRIP = 0.24;

interface PhotoShape {
  spread: boolean;
  outline: Outline | null;
}

/** Pas z największą ilością druku, w każdej z wersji filtrów. Geometria liczy się raz. */
export function trialStrips(
  pixels: ImageData,
  { spread, outline, side, candidates, output }: PhotoShape & { side: 0 | 1; candidates: Filters[]; output: Output },
): Raster[] {
  const first = candidates[0]!;
  const pages = flattenPhoto(pixels, { spread, outline, filters: first, output }, first.mode === 'color');
  const { flat } = pages[Math.min(side, pages.length - 1)]!;
  const { width, height, channels } = flat;
  const top = textTop(flat);
  const rows = Math.round(height * STRIP);
  return candidates.map((filters) => {
    // Filtry patrzą na całą stronę, więc pas wycinamy dopiero po nich.
    const { data } = applyTone(flat, filters);
    const strip = { data: data.slice(top * width * channels, (top + rows) * width * channels), width, height: rows, channels };
    return frame(strip, Math.round(height * 0.012));
  });
}

/** Początek pasa, w którym jest najwięcej przejść druk-papier. */
function textTop(page: Raster): number {
  const { data, width, height } = toGray(page);
  const rows = new Float64Array(height + 1);
  const from = Math.round(width * 0.1);
  const to = Math.round(width * 0.9);
  for (let y = 0; y < height; y++) {
    let edges = 0;
    for (let x = from; x < to; x += 2) if (Math.abs(data[y * width + x]! - data[y * width + x + 2]!) > 36) edges++;
    rows[y + 1] = rows[y]! + edges;
  }
  const size = Math.round(height * STRIP);
  let best = 0;
  let most = -1;
  for (let y = Math.round(height * 0.04); y + size < height * 0.97; y += 8) {
    const edges = rows[y + size]! - rows[y]!;
    if (edges > most) {
      most = edges;
      best = y;
    }
  }
  return best;
}

/** Strony do rozpoznania: tekst osobno, ryciny i tabele osobno. `soft` powstaje tylko tam, gdzie jest co wycinać. */
export function textPages(
  pixels: ImageData,
  { spread, outline, filters }: PhotoShape & { filters: Filters },
): Array<{ text: Raster; soft: Raster | null; figures: Box[] }> {
  const gentle: Filters = { ...PRESETS.color.filters, flatten: 100, denoise: 0 };
  return flattenPhoto(pixels, { spread, outline, filters, output: TEXT_OUTPUT }, true, ENLARGE).map(({ flat, border }) => {
    const grayFlat: Raster = { ...toGray(flat), channels: 1 };
    const text = frame(applyTone(grayFlat, { ...filters, mode: filters.mode === 'color' ? 'gray' : filters.mode }), border);
    // Margines dopiero po filtrach: biała ramka udawałaby papier i strona wyglądałaby na zacienioną.
    const scale = Math.min(1, FIGURE_EDGE / Math.max(text.width, text.height));
    const edge = Math.round(border * scale);
    const small = shrinkTo(grayFlat, Math.round(Math.max(text.width, text.height) * scale) - 2 * edge);
    const raw = frame({ ...small, channels: 1 }, edge);
    const { figures, rules } = findFigures(toGray(text), toGray(frame(applyTone({ ...small, channels: 1 }, gentle), edge)), toGray(raw));
    for (const { x0, y0, x1, y1 } of [...figures, ...rules]) {
      for (let y = y0; y < y1; y++) text.data.fill(255, y * text.width + x0, y * text.width + x1);
    }
    return { text, soft: figures.length > 0 ? frame(applyTone(flat, gentle), border) : null, figures };
  });
}
