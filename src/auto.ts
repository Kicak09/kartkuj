import { filtersFor, getMasterOrFail } from './export/prepare';
import { trialStrips } from './imaging/client';
import { PRESETS, type Filters } from './imaging/filters';
import { loadEngine, readImage } from './ocr/engine';
import { legibility } from './ocr/page';
import { isSpread } from './spread';
import type { Book, PageMeta } from './types';

const SAMPLE = 10;
/** O ile lepsza musi być poprawka presetu, żeby warto było od niego odejść. */
const WORTH = 0.004;

export interface AutoResult {
  filters: Filters;
  /** Czytelność w skali 0-1, przed i po, mierzona na tych samych fragmentach. */
  before: number;
  after: number;
  photos: number;
}

/** Po jednym losowym zdjęciu z każdego z równych odcinków książki: próbka obejmuje początek, środek i koniec. */
function sampleOf(pages: PageMeta[]): Array<{ page: PageMeta; side: 0 | 1 }> {
  const count = Math.min(SAMPLE, pages.length);
  return Array.from({ length: count }, (_, i) => {
    const from = Math.floor((i * pages.length) / count);
    const to = Math.floor(((i + 1) * pages.length) / count);
    const page = pages[from + Math.floor(Math.random() * (to - from))]!;
    return { page, side: isSpread(page) ? ((i % 2) as 0 | 1) : 0 };
  });
}

/**
 * Szuka ustawień, przy których OCR czyta najwięcej. Najpierw porównuje presety na losowych zdjęciach,
 * potem dostraja zwycięzcę. Zwraca null, gdy na próbce nie ma tekstu albo pracę przerwano.
 */
export async function findBestFilters(
  book: Book,
  pages: PageMeta[],
  onProgress: (done: number, total: number) => void,
  signal: AbortSignal,
): Promise<AutoResult | null> {
  const now = book.filters;
  // Zdjęcia z własnymi ustawieniami pomijamy: ktoś już dobrał je ręcznie.
  const own = pages.filter((page) => filtersFor(book, page) === now);
  const sample = sampleOf(own.length > 0 ? own : pages);
  const total = sample.length * 2;
  let done = 0;
  onProgress(0, total);
  await loadEngine(book.text.language);

  // Kształt strony i tryb koloru zostają takie, jak wybrał użytkownik; twarda czerń i biel wymaga ręcznej decyzji.
  const mode = now.mode === 'color' ? 'color' : 'gray';
  const { straighten, deskew, unbend, gutter, margin } = now;
  const tone = (filters: Filters): Filters => ({ ...filters, mode, straighten, deskew, unbend, gutter, margin });
  const presets = [...(mode === 'color' ? [PRESETS.color] : []), PRESETS.standard, PRESETS.thin, PRESETS.old].map((p) => tone(p.filters));

  /** Czytelność każdej wersji na każdym pasie próbki; wiersz = zdjęcie. */
  const measure = async (candidates: Filters[]): Promise<number[][] | null> => {
    const table: number[][] = [];
    for (const { page, side } of sample) {
      if (signal.aborted) return null;
      const strips = await trialStrips({
        source: await getMasterOrFail(page.id),
        rotation: page.rotation,
        spread: isSpread(page),
        outline: page.outline,
        side,
        candidates,
        output: book.output,
      });
      const row: number[] = [];
      for (const strip of strips) {
        if (signal.aborted) return null;
        row.push(legibility(await readImage(strip)));
      }
      table.push(row);
      onProgress(++done, total);
    }
    return table;
  };

  const first = await measure([now, ...presets]);
  if (!first) return null;
  const start = 1 + bestOf(first.map((row) => row.slice(1)), 0);
  const base = presets[start - 1]!;
  const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));
  const tweaks: Array<Partial<Filters>> = [
    { whitePoint: clamp(base.whitePoint - 14, 170, 245) },
    { whitePoint: clamp(base.whitePoint + 14, 170, 245) },
    { gamma: clamp(base.gamma + 25, 60, 180) },
    { sharpen: base.sharpen > 20 ? 5 : 40 },
  ];
  const second = await measure(tweaks.map((tweak) => ({ ...base, ...tweak })));
  if (!second) return null;

  const table = first.map((row, i) => [row[0]!, row[start]!, ...second[i]!]);
  const scores = averages(table);
  if (!scores) return null;
  let best = 1;
  for (let i = 2; i < scores.length; i++) if (scores[i]! > scores[best]! && scores[i]! > scores[1]! + WORTH) best = i;
  // Obecne ustawienia zostają, jeśli czytają się równie dobrze.
  if (scores[0]! >= scores[best]! - WORTH) return { filters: now, before: scores[0]!, after: scores[0]!, photos: sample.length };
  return {
    filters: best === 1 ? base : { ...base, ...tweaks[best - 2] },
    before: scores[0]!,
    after: scores[best]!,
    photos: sample.length,
  };
}

/** Średnia czytelność wersji; najlepsza wersja danego pasa to 1. null = nigdzie nie było tekstu. */
function averages(table: number[][]): number[] | null {
  const rows = table.map((row) => ({ row, top: Math.max(...row) })).filter(({ top }) => top > 20);
  if (rows.length === 0) return null;
  return rows[0]!.row.map((_, i) => rows.reduce((sum, { row, top }) => sum + Math.max(0, row[i]! / top), 0) / rows.length);
}

/** Przy remisie wygrywa wcześniejsza, czyli łagodniejsza wersja. */
function bestOf(table: number[][], fallback: number): number {
  const scores = averages(table);
  if (!scores) return fallback;
  let best = 0;
  for (let i = 1; i < scores.length; i++) if (scores[i]! > scores[best]! + WORTH) best = i;
  return best;
}
