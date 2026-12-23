import { listTexts, saveTexts } from '../db';
import { textPages } from '../imaging/client';
import { loadEngine } from '../ocr/engine';
import type { TextPage } from '../imaging/tasks';
import { PRESETS, type Filters } from '../imaging/filters';
import { readPage, type ReadPage, type TextItem } from '../ocr/page';
import { isSpread } from '../spread';
import type { Book, PageMeta, TextRecord } from '../types';
import { getMasterOrFail, hashText, filtersFor } from './prepare';
import type { FigureMode } from './text-settings';
import type { TextReply, TextRequest } from './text.worker';

/** Zwiększ po zmianie rozpoznawania, żeby strony zostały odczytane od nowa. */
const READER = 2;
/** Dwie czcionki dołączone do każdego pliku. */
export const TEXT_FILE_OVERHEAD = 420_000;

const textKey = (book: Book, page: PageMeta): string =>
  hashText([READER, page.rotation, isSpread(page), page.outline, filtersFor(book, page), book.text.language]);

/** Rozpoznane strony w kolejności książki; null tam, gdzie zdjęcie trzeba dopiero odczytać. */
export async function readRecognized(book: Book, pages: PageMeta[]): Promise<Array<TextRecord[] | null>> {
  const byPage = new Map<string, TextRecord[]>();
  for (const record of await listTexts(book.id)) {
    const list = byPage.get(record.pageId) ?? [];
    list[record.side] = record;
    byPage.set(record.pageId, list);
  }
  return pages.map((page) => {
    const records = byPage.get(page.id);
    const complete = records?.length === (isSpread(page) ? 2 : 1) && records.every((r) => r?.key === textKey(book, page));
    return complete ? records : null;
  });
}

/** Wszystkie odczytane strony według zdjęcia, także odczytane ze starszymi ustawieniami. */
export async function readTexts(bookId: string): Promise<Map<string, TextRecord[]>> {
  const byPage = new Map<string, TextRecord[]>();
  for (const record of await listTexts(bookId)) byPage.set(record.pageId, [...(byPage.get(record.pageId) ?? []), record]);
  return byPage;
}

/** Rozpoznaje brakujące strony, po jednym zdjęciu. Każde zapisuje się od razu, więc przerwana praca nie przepada. */
export async function recognize(
  book: Book,
  pages: PageMeta[],
  onProgress: (done: number) => void,
  signal: AbortSignal,
): Promise<void> {
  const ready = await readRecognized(book, pages);
  let done = ready.filter(Boolean).length;
  onProgress(done);
  await loadEngine(book.text.language);
  const waiting = pages.filter((_, i) => !ready[i]);
  const straighten = async (page: PageMeta, filters = filtersFor(book, page)): Promise<TextPage[]> =>
    textPages({
      source: await getMasterOrFail(page.id),
      rotation: page.rotation,
      spread: isSpread(page),
      outline: page.outline,
      filters,
    });
  let next = waiting[0] && straighten(waiting[0]);
  for (const [i, page] of waiting.entries()) {
    const sides = await next!;
    if (signal.aborted) return;
    // Następne zdjęcie prostuje się w drugim wątku, kiedy ten czyta obecne. W pamięci są najwyżej dwa.
    const following = waiting[i + 1];
    next = following && straighten(following);
    next?.catch(() => undefined);
    const read: ReadPage[] = [];
    for (const side of sides) {
      if (signal.aborted) return;
      read.push(await readPage(side));
    }
    // Strona inna niż reszta książki: może przeczyta się lepiej z innym presetem.
    for (const filters of rescueFilters(filtersFor(book, page))) {
      if (!read.some(isWeak)) break;
      const again = await straighten(page, filters);
      for (const [k, side] of again.entries()) {
        if (signal.aborted) return;
        if (!isWeak(read[k]!)) continue;
        const other = await readPage(side);
        if (other.score > read[k]!.score * 1.02) read[k] = other;
      }
    }
    const result = read.map((side) => ({
      items: side.items,
      doubtful: side.covered || (side.sure !== null && side.sure < 75) || side.items.some((item) => item.kind === 'unsure'),
    }));
    await saveTexts(book.id, page.id, textKey(book, page), result);
    onProgress(++done);
  }
}

const isWeak = ({ sure }: ReadPage): boolean => sure !== null && sure < 86;

/** Inne wersje obrazu do wypróbowania na słabo odczytanej stronie; kształt strony zostaje bez zmian. */
function rescueFilters(used: Filters): Filters[] {
  const { straighten, deskew, unbend, gutter, margin } = used;
  return [PRESETS.thin, PRESETS.standard, PRESETS.old]
    .map(({ filters }): Filters => ({ ...filters, straighten, deskew, unbend, gutter, margin }))
    .filter(({ whitePoint }) => whitePoint !== used.whitePoint);
}

/** Przybliżona waga strony w PDF-ie z tekstem. */
export function textBytes(items: TextItem[], figures: FigureMode): number {
  return items.reduce((sum, item) => {
    if (item.kind === 'text') return sum + item.text.length * 1.6;
    if (figures === 'image') return sum + item.picture.image.size;
    return sum + (item.kind === 'figure' && figures === 'labels' ? item.labels.length * 1.6 : 0);
  }, 400);
}

let fonts: Promise<TextRequest['fonts']> | null = null;
function loadFonts(): Promise<TextRequest['fonts']> {
  const get = async (name: string): Promise<ArrayBuffer> => {
    const response = await fetch(new URL(`ocr/${name}.ttf`, document.baseURI));
    if (!response.ok) throw new Error('Nie udało się pobrać czcionki do pliku PDF.');
    return response.arrayBuffer();
  };
  fonts ??= Promise.all([get('DejaVuSerifCondensed'), get('DejaVuSerifCondensed-Bold')]).then(
    ([regular, bold]) => ({ regular, bold }),
    (error) => {
      fonts = null;
      throw error;
    },
  );
  return fonts;
}

export async function buildTextPdf(title: string, firstPage: number, pages: TextItem[][], mode: FigureMode): Promise<Blob> {
  const request: TextRequest = { title, firstPage, pages, mode, fonts: await loadFonts() };
  const worker = new Worker(new URL('./text.worker.ts', import.meta.url), { type: 'module' });
  try {
    const reply = await new Promise<TextReply>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<TextReply>) => resolve(data);
      worker.onerror = () => reject(new Error('Składanie pliku zostało przerwane. Spróbuj podzielić książkę na mniejsze części.'));
      worker.postMessage(request);
    });
    if ('error' in reply) throw new Error(reply.error);
    return new Blob([reply.bytes], { type: 'application/pdf' });
  } finally {
    worker.terminate();
  }
}
