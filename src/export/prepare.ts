import { getMaster, listRenders, saveRenders } from '../db';
import type { Filters, Output } from '../imaging/filters';
import { renderPages } from '../imaging/client';
import type { PageImage } from '../imaging/tasks';
import { isSpread } from '../spread';
import type { Book, PageMeta, RenderInfo } from '../types';

/** Zwiększ po zmianie algorytmu, żeby stare przygotowane strony powstały od nowa. */
const ENGINE = 3;

export const filtersFor = (book: Book, page: PageMeta): Filters => page.filters ?? book.filters;

/** Skrót wszystkiego, co wpływa na wygląd strony. */
export function renderKey(book: Book, page: PageMeta): string {
  return hashText([ENGINE, page.rotation, isSpread(page), page.outline, filtersFor(book, page), book.output]);
}

export function hashText(parts: unknown[]): string {
  const text = JSON.stringify(parts);
  let hash = 0x811c9dc5;
  let second = 5381;
  for (let i = 0; i < text.length; i++) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
    second = (Math.imul(second, 33) + text.charCodeAt(i)) | 0;
  }
  return `${(hash >>> 0).toString(36)}${(second >>> 0).toString(36)}`;
}

export async function getMasterOrFail(pageId: string): Promise<Blob> {
  const source = await getMaster(pageId);
  if (!source) throw new Error('Nie udało się wczytać zdjęcia.');
  return source;
}

export async function renderPage(
  page: PageMeta,
  filters: Filters,
  output: Output,
  before: boolean,
): Promise<PageImage[]> {
  const source = await getMasterOrFail(page.id);
  return renderPages({ source, rotation: page.rotation, spread: isSpread(page), outline: page.outline, filters, output, before });
}

/** Gotowe strony w kolejności książki; null tam, gdzie zdjęcie trzeba dopiero przygotować. */
export async function readPrepared(book: Book, pages: PageMeta[]): Promise<Array<RenderInfo[] | null>> {
  const byPage = new Map<string, RenderInfo[]>();
  for (const info of await listRenders(book.id)) {
    const list = byPage.get(info.pageId) ?? [];
    list[info.side] = info;
    byPage.set(info.pageId, list);
  }
  return pages.map((page) => {
    const infos = byPage.get(page.id);
    const complete = infos?.length === (isSpread(page) ? 2 : 1) && infos.every((info) => info?.key === renderKey(book, page));
    return complete ? infos : null;
  });
}

/** Przygotowuje brakujące strony, po jednym zdjęciu. Przerwana praca zostaje i rusza dalej od tego miejsca. */
export async function prepare(
  book: Book,
  pages: PageMeta[],
  onProgress: (done: number, total: number) => void,
  signal: AbortSignal,
): Promise<void> {
  const ready = await readPrepared(book, pages);
  let done = ready.filter(Boolean).length;
  onProgress(done, pages.length);
  for (const [i, page] of pages.entries()) {
    if (ready[i]) continue;
    if (signal.aborted) return;
    const images = await renderPage(page, filtersFor(book, page), book.output, false);
    await saveRenders(book.id, page.id, renderKey(book, page), images);
    onProgress(++done, pages.length);
  }
}

const samples = new Map<string, number>();

/** Średnia waga strony na podstawie kilku zdjęć rozłożonych równo po książce. */
export async function averagePageBytes(book: Book, pages: PageMeta[], signal: AbortSignal): Promise<number | null> {
  if (pages.length === 0) return null;
  const count = Math.min(4, pages.length);
  let bytes = 0;
  let sides = 0;
  for (let i = 0; i < count; i++) {
    const page = pages[Math.floor(((i + 0.5) * pages.length) / count)]!;
    const key = `${page.id}:${renderKey(book, page)}`;
    let size = samples.get(key);
    if (size === undefined) {
      if (signal.aborted) return null;
      size = (await renderPage(page, filtersFor(book, page), book.output, false)).reduce((sum, p) => sum + p.image.size, 0);
      samples.set(key, size);
    }
    bytes += size;
    sides += isSpread(page) ? 2 : 1;
  }
  return bytes / sides;
}
