import * as db from '../db';
import { requestPersistence } from '../device';
import { addTestPages, importFiles } from '../import';
import { onSaved, savesLeft } from '../saving';
import { currentJob, onJobChange, startJob, type Job, type Task } from '../job';
import { readFlag, readPlace, writeCapture, writeFlag, writePlace } from '../resume';
import { PRESETS } from '../imaging/filters';
import { countPages, numberPages, numbersText } from '../spread';
import type { Book, PageMeta } from '../types';
import { errorText, formatBytes, pagesText, photosText } from '../util';
import { ask, askNumber, bookFields, confirmAction, numberInput } from './dialogs';
import { layer } from '../nav';
import { fold, h, icon, iconButton, tool } from './dom';
import { PageGrid } from './grid';
import { clearNotes, noticeSlot, toast } from './toast';
import type { View } from './view';
import { PageViewer } from './viewer';

export interface BookView extends View {
  openPage(pageId: string | null): void;
}

export function bookView(bookId: string, go: (hash: string, replace?: boolean) => void, leave: (parent: string) => void): BookView {
  let book: Book | null = null;
  let pages: PageMeta[] = [];
  let openId: string | null = null;
  let selecting = false;
  let selected = new Set<string>();
  let release = (): void => undefined;
  let alive = true;
  let restored = false;

  const base = `#/ksiazka/${bookId}`;
  const isWide = matchMedia('(min-width: 900px) and (min-height: 500px)');

  /* ---------- Elementy ---------- */

  const title = h('h1', {});
  const summary = h('p', {});
  const picker = h('input', {
    type: 'file',
    // Bez HEIC na liście iOS sam zamienia zdjęcia z biblioteki na JPEG.
    accept: 'image/jpeg,image/png,image/webp',
    multiple: true,
    hidden: true,
    onchange: () => {
      const files = [...(picker.files ?? [])];
      picker.value = '';
      if (files.length > 0) void add((b, progress, signal) => importFiles(b, files, progress, signal));
    },
  });
  const grid = new PageGrid({
    open: (page) => go(`${base}/${page.id}`, isWide.matches && openId !== null),
    toggle: (page) => {
      if (!selected.delete(page.id)) selected.add(page.id);
      renderSelection();
    },
    hold: (page) => {
      navigator.vibrate?.(15);
      startSelecting([page.id]);
      if (!readFlag('holdHint')) toast('Strona jest zaznaczona. „Przenieś” zmieni jej miejsce.', { long: true });
      writeFlag('holdHint');
    },
    scrolled: (index) => writePlace({ bookId, index }),
  });
  const viewer = new PageViewer({
    step: (by) => step(by),
    close: () => leave(base),
    move: () => openId && void moveTo([openId]),
    rotate: () => openId && void rotate([openId]),
    setSpread: (on) => openId && void setSpread(openId, on),
    trash: () => openId && void trash([openId]),
    filters: () => openId && go(`${base}/filtry/${openId}`),
  });

  const empty = h(
    'div',
    { class: 'book-empty' },
    h('p', {}, 'Ta książka nie ma jeszcze stron.'),
    h('p', {}, 'Włącz aparat: zdjęcia zrobią się same, a Ty tylko przewracasz kartki. Możesz też dodać gotowe zdjęcia z galerii, nawet kilkaset naraz.'),
  );

  const normalTools = h(
    'div',
    { class: 'tools', 'data-dock': '' },
    tool('select', 'Zaznacz', () => startSelecting([]), 'needs-pages'),
    tool('photos', 'Z galerii', () => picker.click()),
    h('button', { type: 'button', class: 'button primary large', onclick: () => go(`${base}/aparat`) }, icon('camera'), 'Aparat'),
    tool('filters', 'Filtry', () => go(`${base}/filtry/${openId ?? pages[grid.topIndex()]?.id ?? ''}`), 'needs-pages'),
    tool('pdf', 'PDF', () => go(`${base}/pdf`), 'needs-pages'),
  );
  const selectionCount = h('strong', {});
  const selectionTools = h(
    'div',
    { class: 'tools', 'data-dock': '' },
    tool('range', 'Zakres', () => void selectRange()),
    tool('move', 'Przenieś', () => void moveTo([...selected]), 'needs-selection'),
    tool('rotate', 'Obróć', () => void rotate([...selected]), 'needs-selection'),
    tool('color', 'Kolor', () => void toggleColor([...selected]), 'needs-selection'),
    tool('cut', 'Nowa część', () => void toggleCut([...selected]), 'needs-selection'),
    tool('trash', 'Usuń', () => void trash([...selected]), 'needs-selection'),
  );
  const selectionBar = h(
    'header',
    { class: 'bar selection-bar' },
    iconButton('close', 'Zakończ zaznaczanie', () => stopSelecting()),
    h('div', { class: 'bar-title' }, selectionCount),
    h(
      'button',
      {
        type: 'button',
        class: 'button quiet',
        onclick: () => {
          selected = selected.size === pages.length ? new Set() : new Set(pages.map((p) => p.id));
          renderSelection();
        },
      },
      'Wszystkie',
    ),
  );
  const progressBar = h('progress', { max: 1, value: 0 });
  const progressText = h('span', {});
  const stopButton = h('button', { type: 'button', class: 'button quiet', onclick: () => currentJob()?.stop() }, 'Przerwij');
  const working = h(
    'div',
    { class: 'working', role: 'status' },
    progressText,
    progressBar,
    stopButton,
  );

  const trashButton = iconButton('trash', 'Kosz', () => void openTrash());

  const element = h(
    'main',
    { class: 'book' },
    h(
      'section',
      { class: 'gallery' },
      h(
        'header',
        { class: 'bar book-bar' },
        iconButton('back', 'Wszystkie książki', () => leave('#/')),
        h('div', { class: 'bar-title' }, title, summary),
        trashButton,
        iconButton('settings', 'Ustawienia książki', () => void settings()),
      ),
      selectionBar,
      noticeSlot(),
      grid.element,
      empty,
      working,
      normalTools,
      selectionTools,
    ),
    viewer.element,
    picker,
  );

  /* ---------- Stan i rysowanie ---------- */

  async function refresh(): Promise<void> {
    const [nextBook, nextPages] = await Promise.all([db.getBook(bookId), db.listPages(bookId)]);
    if (!alive) return;
    if (!nextBook) {
      leave('#/');
      return;
    }
    book = nextBook;
    pages = nextPages;
    const known = new Set(pages.map((p) => p.id));
    selected = new Set([...selected].filter((id) => known.has(id)));
    title.textContent = book.title;
    document.title = `${book.title} – Kartkuj`;
    summary.textContent =
      pages.length === 0
        ? 'Brak stron'
        : [
            pagesText(book.pageCount),
            book.pageCount !== pages.length && photosText(pages.length),
            formatBytes(book.bytes),
          ]
            .filter(Boolean)
            .join(', ');
    trashButton.hidden = book.trashCount === 0;
    element.classList.toggle('no-pages', pages.length === 0);
    normalTools.querySelectorAll<HTMLButtonElement>('.needs-pages').forEach((b) => (b.disabled = pages.length === 0));
    grid.setPages(pages);
    if (!restored) {
      restored = true;
      const place = readPlace();
      const index = place?.bookId === bookId ? place.index : 0;
      grid.scrollTo(index);
      writePlace({ bookId, index });
      reportInterrupted();
    }
    renderSelection();
    renderViewer();
  }

  function reportInterrupted(): void {
    const mark = book?.importing;
    if (!mark || currentJob()?.bookId === bookId) return;
    void db.clearImportMark(bookId);
    toast(
      `Poprzednie dodawanie przerwało się po ${mark.done} z ${mark.total} zdjęć. Ostatnie zapisane: ${mark.lastName}. Dodaj pozostałe.`,
      { sticky: true },
    );
  }

  function renderSelection(): void {
    element.classList.toggle('selecting', selecting);
    selectionCount.textContent = selected.size > 0 ? `Zaznaczono: ${pagesText(countPages(pages.filter((p) => selected.has(p.id))))}` : 'Dotknij stron, które chcesz zaznaczyć';
    selectionTools.querySelectorAll<HTMLButtonElement>('.needs-selection').forEach((b) => (b.disabled = selected.size === 0));
    grid.setSelection(selecting, selected);
  }

  function renderViewer(): void {
    const index = pages.findIndex((p) => p.id === openId);
    if (openId !== null && index < 0 && book) {
      leave(base);
      return;
    }
    element.classList.toggle('viewing', index >= 0);
    void viewer.show(pages[index] ?? null, numberPages(pages), index);
    grid.setCurrent(openId);
  }

  function startSelecting(ids: string[]): void {
    if (pages.length === 0) return;
    if (!selecting) release = layer(stopSelecting);
    selecting = true;
    selected = new Set(ids);
    renderSelection();
  }

  function stopSelecting(): void {
    if (selecting) clearNotes(true);
    release();
    selecting = false;
    selected = new Set();
    renderSelection();
  }

  /** Każda zmiana: wykonaj, odśwież z bazy, a błąd pokaż zamiast go ukrywać. */
  async function change(action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch (error) {
      toast(errorText(error));
    }
    await refresh();
  }

  /* ---------- Działania ---------- */

  async function add(task: Task): Promise<void> {
    if (!book) return;
    void requestPersistence();
    await startJob(book, task);
  }

  let lastRefresh = 0;
  function renderJob(job: Job | null): void {
    const mine = job?.bookId === bookId;
    const saving = savesLeft(bookId);
    const ended = !mine && saving === 0 && element.classList.contains('busy');
    element.classList.toggle('busy', mine || saving > 0);
    stopButton.hidden = !mine;
    progressBar.hidden = !mine;
    if (mine) {
      progressText.textContent = job.total > 0 ? `Zapisano ${job.done} z ${job.total}` : 'Przygotowuję zdjęcia';
      progressBar.max = job.total || 1;
      progressBar.value = job.done;
    } else if (saving > 0) progressText.textContent = `Zapisuję ostatnie zdjęcia z aparatu: ${saving}`;
    // Galeria nadąża za dodawaniem, ale nie częściej niż raz na sekundę.
    if (ended || (mine && Date.now() - lastRefresh > 1000)) {
      lastRefresh = Date.now();
      void refresh().catch((error) => toast(errorText(error)));
    }
  }

  function step(by: 1 | -1): void {
    const next = pages[pages.findIndex((p) => p.id === openId) + by];
    if (openId && next) go(`${base}/${next.id}`, true);
  }

  /** Zmienia numery wszystkich dalszych stron, więc mówi o tym i daje się cofnąć. */
  async function setSpread(id: string, on: boolean): Promise<void> {
    const before = pages.find((p) => p.id === id)?.layout;
    if (!before) return;
    await change(() => db.setLayout(bookId, [id], on ? 'spread' : 'single'));
    toast(on ? 'To zdjęcie liczy się teraz jako dwie strony.' : 'To zdjęcie liczy się teraz jako jedna strona.', {
      action: { label: 'Cofnij', run: () => void change(() => db.setLayout(bookId, [id], before)) },
    });
  }

  /** Strona o jedno miejsce wcześniej lub później. */
  const shiftPage = (id: string, by: 1 | -1): Promise<void> =>
    change(async () => {
      const index = pages.findIndex((p) => p.id === id);
      if (index < 0 || !pages[index + by]) return;
      const snapshot = await db.movePages(bookId, [id], pages[by === 1 ? index + 2 : index - 1]?.id ?? null);
      if (selecting) stopSelecting();
      toast(by === 1 ? 'Przesunięto o jedno miejsce dalej.' : 'Przesunięto o jedno miejsce bliżej początku.', {
        action: { label: 'Cofnij', run: () => void change(() => db.restoreOrder(snapshot)) },
      });
    });

  async function moveTo(ids: string[]): Promise<void> {
    const moving = new Set(ids);
    const rest = pages.filter((p) => !moving.has(p.id));
    if (rest.length === 0) {
      toast('Zaznaczone są wszystkie strony, więc nie ma ich gdzie przenieść.');
      return;
    }
    const block = countPages(pages.filter((p) => moving.has(p.id)));
    const slots = numberPages(rest);
    const last = slots.at(-1)!.to + 1;
    let shift: 1 | -1 | null = null;
    const only = ids.length === 1 ? pages.findIndex((p) => p.id === ids[0]) : -1;
    const nudge = (by: 1 | -1, label: string): HTMLElement =>
      h(
        'button',
        {
          type: 'button',
          class: 'button quiet',
          disabled: !pages[only + by],
          onclick: (event: Event) => {
            shift = by;
            (event.target as HTMLElement).closest('dialog')!.close();
          },
        },
        label,
      );
    const position = await askNumber({
      title: `Przenieś ${pagesText(block)}`,
      label: `${block === 1 ? 'Nowy numer strony' : 'Numer, od którego mają się zaczynać'} (1–${last})`,
      confirm: 'Przenieś',
      min: 1,
      max: last,
      value: Math.min(last, numberPages(pages)[pages.findIndex((p) => moving.has(p.id))]!.from),
      ...(only >= 0 && { extra: h('div', { class: 'button-pair' }, nudge(-1, 'O jedno wcześniej'), nudge(1, 'O jedno dalej')) }),
    });
    if (shift !== null) return shiftPage(ids[0]!, shift);
    if (position === null) return;
    // Rozkładówki nie da się rozdzielić, więc numer z jej środka oznacza miejsce tuż za nią.
    const at = slots.findIndex((slot) => slot.from >= position);
    const from = at < 0 ? last : slots[at]!.from;
    await change(async () => {
      const snapshot = await db.movePages(bookId, ids, rest[at]?.id ?? null);
      stopSelecting();
      toast(`Przeniesione strony mają teraz numery ${numbersText({ from, to: from + block - 1 })}.`, {
        action: { label: 'Cofnij', run: () => void change(() => db.restoreOrder(snapshot)) },
      });
    });
  }

  /** Szybki przełącznik dla stron z wykresami i zdjęciami; reszta książki zostaje w szarości. */
  const toggleColor = (ids: string[]): Promise<void> =>
    change(async () => {
      if (!book) return;
      const chosen = pages.filter((p) => ids.includes(p.id));
      const allColor = chosen.every((p) => (p.filters ?? book!.filters).mode === 'color');
      await db.setFilters(bookId, ids, allColor ? null : PRESETS.color.filters);
      stopSelecting();
      toast(allColor ? 'Te strony mają znów ustawienia całej książki.' : 'Te strony zachowają kolor.', {
        action: {
          label: 'Cofnij',
          run: () =>
            void change(async () => {
              for (const p of chosen) await db.setFilters(bookId, [p.id], p.filters);
            }),
        },
      });
    });

  const toggleCut = (ids: string[]): Promise<void> =>
    change(async () => {
      const chosen = pages.filter((p) => ids.includes(p.id));
      const on = !chosen.every((p) => p.cuts & 1);
      const split = book?.split;
      await db.setCuts(bookId, new Map(chosen.map((p) => [p.id, on ? p.cuts | 1 : p.cuts & ~1])));
      if (on && book) await db.updateBook(bookId, { split: { ...book.split, mode: 'manual' } });
      stopSelecting();
      toast(on ? 'Od tych stron zaczną się nowe pliki PDF.' : 'Cięcia usunięte.', {
        action: {
          label: 'Cofnij',
          run: () =>
            void change(async () => {
              await db.setCuts(bookId, new Map(chosen.map((p) => [p.id, p.cuts])));
              if (split) await db.updateBook(bookId, { split });
            }),
        },
      });
    });

  const rotate = (ids: string[]): Promise<void> => change(() => db.rotatePages(bookId, ids, 90));

  const trash = (ids: string[]): Promise<void> =>
    change(async () => {
      const index = pages.findIndex((p) => p.id === openId);
      const removed = new Set(ids);
      const from = openId && removed.has(openId) ? openId : null;
      const count = countPages(pages.filter((p) => removed.has(p.id)));
      await db.trashPages(bookId, ids);
      if (openId && removed.has(openId)) {
        const next = pages.slice(index).find((p) => !removed.has(p.id)) ?? pages.slice(0, index).reverse().find((p) => !removed.has(p.id));
        openId = next?.id ?? null;
        if (next) go(`${base}/${next.id}`, true);
        else leave(base);
      }
      if (selecting) stopSelecting();
      toast(`${pagesText(count)} w koszu.`, {
        action: {
          label: 'Cofnij',
          run: () => {
            const viewing = openId !== null;
            // Usunięta z podglądu strona wraca na ekran, a nie tylko do książki.
            void change(() => db.restorePages(bookId, ids)).then(() => viewing && from !== null && go(`${base}/${from}`, true));
          },
        },
      });
    });

  async function selectRange(): Promise<void> {
    const numbers = numberPages(pages);
    const total = numbers.at(-1)!.to;
    const from = numberInput(1, total, 1);
    const to = numberInput(1, total, total);
    const range = await ask({
      title: 'Zaznacz zakres stron',
      body: [
        h('div', { class: 'field-pair' }, h('label', { class: 'field' }, h('span', {}, 'Od strony'), from), h('label', { class: 'field' }, h('span', {}, 'Do strony'), to)),
      ],
      confirm: 'Zaznacz',
      read: () => [from.valueAsNumber, to.valueAsNumber].sort((a, b) => a - b),
    });
    if (!range) return;
    pages.forEach((p, i) => {
      if (numbers[i]!.to >= range[0]! && numbers[i]!.from <= range[1]!) selected.add(p.id);
    });
    renderSelection();
  }

  /** Kosz ma własny przycisk w nagłówku, widoczny tylko wtedy, gdy coś w nim jest. */
  async function openTrash(): Promise<void> {
    if (!book) return;
    const { trashCount, trashBytes } = book;
    let erase = false;
    const restore = await ask({
      title: 'Kosz',
      body: [
        h('p', {}, `${pagesText(trashCount)}, ${formatBytes(trashBytes)}. Po przywróceniu strony wracają na swoje miejsca.`),
        h(
          'button',
          {
            type: 'button',
            class: 'button danger-text',
            style: 'justify-self:start',
            onclick: (event: Event) => {
              erase = true;
              (event.target as HTMLElement).closest('dialog')!.close();
            },
          },
          'Opróżnij kosz',
        ),
      ],
      confirm: 'Przywróć wszystkie',
      read: () => true,
    });
    if (restore) return change(() => db.restorePages(bookId));
    if (!erase) return;
    const sure = await confirmAction('Opróżnić kosz?', `Na zawsze: ${pagesText(trashCount)}, ${formatBytes(trashBytes)}.`, 'Opróżnij kosz');
    if (sure) await change(() => db.emptyTrash(bookId));
  }

  async function settings(): Promise<void> {
    if (!book) return;
    const fields = bookFields(book);
    let extra: (() => Promise<void>) | null = null;
    /** Zamyka okno i dopiero wtedy wykonuje działanie spoza formularza. */
    const closeAnd = (label: string, run: () => Promise<void>, cls = 'quiet'): HTMLElement =>
      h(
        'button',
        {
          type: 'button',
          class: `button ${cls}`,
          disabled: currentJob() !== null,
          onclick: (event: Event) => {
            extra = run;
            (event.target as HTMLElement).closest('dialog')!.close();
          },
        },
        label,
      );
    const body: Node[] = [...fields.nodes];
    body.push(
      h(
        'section',
        { class: 'panel' },
        closeAnd(
          'Usuń książkę',
          async () => {
            const sure = await confirmAction(
              'Usunąć książkę?',
              `„${book!.title}” (${pagesText(book!.pageCount)}) zniknie z tego urządzenia. Tego nie da się cofnąć.`,
              'Usuń książkę',
            );
            if (!sure) return;
            await db.deleteBook(bookId);
            leave('#/');
            toast('Książka usunięta.', { travels: true });
          },
          'danger-text',
        ),
      ),
      h(
        'section',
        {},
        fold('Test dużej książki', '',
        h('p', {}, 'Dodaje sztuczne strony z polskim tekstem, żeby sprawdzić szybkość i zużycie miejsca na tym urządzeniu.'),
        h(
          'div',
          { class: 'button-row' },
          ...[20, 600].map((n) =>
            closeAnd(`Dodaj ${pagesText(n)}`, () => add((b, progress, signal) => addTestPages(b, n, progress, signal))),
          ),
        ),
        ),
      ),
    );
    const values = await ask({ title: 'Ustawienia książki', body, confirm: 'Zapisz ustawienia', read: fields.read });
    if (values) {
      writeCapture(values.capture);
      await change(() => db.updateBook(bookId, values));
    }
    else await (extra as (() => Promise<void>) | null)?.();
  }

  /* ---------- Klawiatura i sprzątanie ---------- */

  const onKey = (event: KeyboardEvent): void => {
    if (document.querySelector('dialog[open]') || (event.target as HTMLElement).closest('[role=slider]')) return;
    if (event.key === 'Escape') {
      if (openId) leave(base);
      else if (selecting) stopSelecting();
    } else if (event.key === 'ArrowLeft') step(-1);
    else if (event.key === 'ArrowRight') step(1);
  };
  document.addEventListener('keydown', onKey);
  const stopWatching = onJobChange(renderJob);
  // Zdjęcia zrobione tuż przed wyjściem z aparatu dochodzą do galerii, gdy tylko się zapiszą.
  const stopSaving = onSaved(() => {
    renderJob(currentJob());
    if (savesLeft(bookId) > 0) return;
    void refresh().then(() => alive && openId === null && !selecting && grid.scrollTo(pages.length - 1)).catch((error) => toast(errorText(error)));
  });
  renderJob(currentJob());

  return {
    element,
    refresh,
    openPage(pageId) {
      openId = pageId;
      if (book) renderViewer();
    },
    destroy() {
      alive = false;
      grid.destroy();
      viewer.destroy();
      document.removeEventListener('keydown', onKey);
      stopWatching();
      stopSaving();
    },
  };
}
