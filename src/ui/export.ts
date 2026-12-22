import { clearRenders, getBook, getRenders, listPages, setCuts, updateBook } from '../db';
import { keepAwake } from '../device';
import { partFileName, partLabel } from '../export/names';
import { buildPdf } from '../export/pdf';
import { partBytes, planParts } from '../export/plan';
import { averagePageBytes, prepare, readPrepared } from '../export/prepare';
import { countPages, isSpread, numberPages } from '../spread';
import type { Book, PageMeta, RenderInfo } from '../types';
import { errorText, formatBytes, pagesText } from '../util';
import { numberInput } from './dialogs';
import { h, iconButton } from './dom';
import { namingControls, partList, splitControls, type PartView } from './split-controls';
import { toast } from './toast';
import type { View } from './view';

const HEAVY_BYTES = 150e6;

/** Numery stron książki, od których zaczynają się nowe części. */
export function cutStarts(pages: PageMeta[]): number[] {
  const numbers = numberPages(pages);
  return pages.flatMap((page, i) => {
    const { from, to } = numbers[i]!;
    return [...(page.cuts & 1 ? [from] : []), ...(page.cuts & 2 && to > from ? [to] : [])];
  });
}

export function exportView(bookId: string, go: (hash: string, replace?: boolean) => void): View {
  let book: Book | null = null;
  let pages: PageMeta[] = [];
  let prepared: Array<RenderInfo[] | null> = [];
  let average: number | null = null;
  let running: AbortController | null = null;
  let alive = true;
  const base = `#/ksiazka/${bookId}`;
  const estimating = new AbortController();

  /* ---------- Elementy ---------- */

  const summary = h('p', {});
  const status = h('p', { class: 'prepare-status', role: 'status' });
  const progress = h('progress', { max: 1, value: 0 });
  const prepareButton = h('button', { type: 'button', class: 'button primary large', onclick: () => void toggle() });
  const clearButton = h('button', { type: 'button', class: 'link', onclick: () => void clear() }, 'Usuń przygotowane strony, żeby zwolnić miejsce');

  const cutInput = numberInput(2, 2, 2);
  const cutList = h('ul', { class: 'cut-list' });
  const manual = h(
    'div',
    { class: 'manual-cuts' },
    h(
      'form',
      {
        class: 'chips',
        onsubmit: (event: Event) => {
          event.preventDefault();
          void toggleCut(cutInput.valueAsNumber, true);
        },
      },
      'Nowa część od strony',
      cutInput,
      h('button', { type: 'submit', class: 'button quiet' }, 'Dodaj cięcie'),
    ),
    cutList,
    h('p', {}, 'Cięcia możesz też wstawić w galerii: zaznacz zdjęcie i dotknij „Nowa część”.'),
  );
  const splitting = splitControls(manual, (split) => {
    if (!book) return;
    book.split = split;
    void updateBook(bookId, { split }).catch((error) => toast(errorText(error)));
    renderParts();
  });
  const naming = namingControls((value) => {
    if (!book) return;
    book.naming = value;
    void updateBook(bookId, { naming: value }).catch((error) => toast(errorText(error)));
    renderParts();
  });
  const warning = h('p', { class: 'warning' });
  const partsTitle = h('h2', {}, 'Pliki');
  const parts = h('div', {});

  const element = h(
    'main',
    { class: 'export' },
    h(
      'header',
      { class: 'bar' },
      iconButton('back', 'Wróć do książki', () => go(base)),
      h('div', { class: 'bar-title' }, h('h1', {}, 'Eksport do PDF'), summary),
    ),
    h(
      'div',
      { class: 'export-body' },
      h(
        'div',
        { class: 'export-settings' },
        h('section', { class: 'export-section' }, h('h2', {}, 'Strony'), status, progress, prepareButton, clearButton),
        h('section', { class: 'export-section' }, h('h2', {}, 'Podział'), splitting.element),
        h('section', { class: 'export-section' }, h('h2', {}, 'Nazwy plików'), naming.element),
      ),
      h('section', { class: 'export-section export-parts' }, partsTitle, warning, parts),
    ),
  );

  /* ---------- Rysowanie ---------- */

  /** Kolejne strony książki; null tam, gdzie strona nie jest jeszcze przygotowana. */
  const flat = (): Array<RenderInfo | null> =>
    pages.flatMap((page, i): Array<RenderInfo | null> => prepared[i] ?? (isSpread(page) ? [null, null] : [null]));

  function renderStatus(done = prepared.filter(Boolean).length): void {
    if (!book) return;
    const total = pages.length;
    const ready = done === total;
    const count = pagesText(countPages(pages));
    summary.textContent = `${book.title}, ${count}`;
    progress.max = total;
    progress.value = done;
    progress.hidden = ready || (done === 0 && !running);
    clearButton.hidden = done === 0 || running !== null;
    prepareButton.hidden = ready;
    prepareButton.textContent = running ? 'Przerwij' : done > 0 ? 'Przygotuj pozostałe strony' : 'Przygotuj strony';
    const bytes = prepared.reduce((sum, infos) => sum + (infos?.reduce((s, info) => s + info.bytes, 0) ?? 0), 0);
    if (ready) status.textContent = `Wszystkie strony są gotowe (${formatBytes(bytes)}). Podział możesz teraz zmieniać dowolnie, bez czekania.`;
    else if (running) status.textContent = `Prostuję i filtruję: ${done} z ${total} zdjęć. Możesz przerwać i wrócić później.`;
    else {
      const guess = average === null ? '' : ` Cała książka zajmie około ${formatBytes(average * countPages(pages))}.`;
      status.textContent = done > 0 ? `Gotowe ${done} z ${total} zdjęć.${guess}` : `Najpierw trzeba wyprostować i przefiltrować zdjęcia. Robi się to raz.${guess}`;
    }
  }

  function renderParts(): void {
    if (!book) return;
    const { title, split, naming: names } = book;
    const all = flat();
    const ready = all.every(Boolean);
    const sizes = all.map((info) => info?.bytes ?? average ?? 200_000);
    const starts = cutStarts(pages);
    renderCuts(starts, all.length);
    const plan = planParts(sizes, split, starts);
    const sent = new Set(book.sent);
    partsTitle.textContent = plan.length === 1 ? 'Plik' : `Pliki: ${plan.length}`;

    const heaviest = Math.max(0, ...plan.map((range) => partBytes(sizes, range)));
    const tooBig = split.mode === 'size' && heaviest > split.megabytes * 1e6;
    warning.hidden = heaviest < HEAVY_BYTES && !tooBig;
    warning.textContent = tooBig
      ? 'Pojedyncza strona jest cięższa niż limit. Zwiększ limit albo zmniejsz jakość w filtrach.'
      : `Plik ma ponad ${formatBytes(HEAVY_BYTES)}. Udostępnianie takiego pliku zużywa dużo pamięci telefonu, bezpieczniej podzielić książkę na części.`;

    parts.replaceChildren(
      partList(
        plan.map((range, i): PartView => {
          const key = `${range.from}-${range.to}`;
          const about = ready ? '' : 'około ';
          return {
            label: partLabel(title, i, plan.length),
            fileName: partFileName(title, i, plan.length, range, all.length, names),
            info: `${range.from === range.to ? `Strona ${range.from}` : `Strony ${range.from}–${range.to}`}, ${about}${formatBytes(partBytes(sizes, range))}`,
            ready,
            build: async () => {
              const infos = all.slice(range.from - 1, range.to) as RenderInfo[];
              const images = await getRenders(infos.map((info) => info.id));
              return buildPdf(
                partLabel(title, i, plan.length),
                infos.map(({ width, height }, k) => ({ image: images[k]!, width, height })),
                range.from,
              );
            },
            sent: {
              on: sent.has(key),
              toggle: (on) => {
                if (on) sent.add(key);
                else sent.delete(key);
                book!.sent = [...sent];
                void updateBook(bookId, { sent: book!.sent }).catch((error) => toast(errorText(error)));
              },
            },
          };
        }),
      ),
    );
  }

  function renderCuts(starts: number[], total: number): void {
    cutInput.max = String(total);
    cutList.replaceChildren(
      ...starts.filter((page) => page > 1).map((page) =>
        h(
          'li',
          {},
          `Od strony ${page}`,
          iconButton('close', `Usuń cięcie przed stroną ${page}`, () => void toggleCut(page, false)),
        ),
      ),
    );
  }

  async function toggleCut(number: number, on: boolean): Promise<void> {
    const index = numberPages(pages).findIndex(({ from, to }) => number >= from && number <= to);
    const page = pages[index];
    if (!page) return;
    const bit = number === numberPages(pages)[index]!.from ? 1 : 2;
    page.cuts = on ? page.cuts | bit : page.cuts & ~bit;
    renderParts();
    await setCuts(bookId, new Map([[page.id, page.cuts]])).catch((error) => toast(errorText(error)));
  }

  /* ---------- Przygotowanie stron ---------- */

  async function toggle(): Promise<void> {
    if (running) {
      running.abort();
      return;
    }
    if (!book) return;
    const controller = (running = new AbortController());
    const release = keepAwake();
    renderStatus();
    try {
      await prepare(book, pages, (done) => alive && renderStatus(done), controller.signal);
    } catch (error) {
      toast(errorText(error), { sticky: true });
    } finally {
      release();
      running = null;
      if (alive && book) {
        prepared = await readPrepared(book, pages);
        renderStatus();
        renderParts();
      }
    }
  }

  async function clear(): Promise<void> {
    await clearRenders(bookId).catch((error) => toast(errorText(error)));
    prepared = pages.map(() => null);
    renderStatus();
    renderParts();
  }

  return {
    element,
    async refresh() {
      if (book) return;
      const [nextBook, nextPages] = await Promise.all([getBook(bookId), listPages(bookId)]);
      if (!alive) return;
      if (!nextBook || nextPages.length === 0) return go(nextBook ? base : '#/', true);
      book = nextBook;
      pages = nextPages;
      document.title = `PDF – ${book.title}`;
      prepared = await readPrepared(book, pages);
      splitting.set(book.split);
      naming.set(book.naming, book.title);
      renderStatus();
      renderParts();
      if (prepared.some((p) => p === null)) {
        average = await averagePageBytes(book, pages, estimating.signal).catch(() => null);
        if (alive && !running) {
          renderStatus();
          renderParts();
        }
      }
    },
    destroy() {
      alive = false;
      running?.abort();
      estimating.abort();
    },
  };
}
