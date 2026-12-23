import { findBestFilters } from '../auto';
import { keepAwake } from '../device';
import { getBook, listPages, setFilters, setOutline, updateBook } from '../db';
import { averagePageBytes, filtersFor, renderPage } from '../export/prepare';
import { PRESET_IDS, PRESETS, presetOf, SHAPE_CONTROLS, TONE_CONTROLS, type ColorMode, type Filters, type Output, type PresetId } from '../imaging/filters';
import type { PageImage } from '../imaging/tasks';
import { countPages, isSpread, numberPages, numbersText } from '../spread';
import type { Book, PageMeta } from '../types';
import { stopEngine } from '../ocr/engine';
import { errorText, formatBytes, plural } from '../util';
import { Compare } from './compare';
import { check, segments, slider } from './controls';
import { previous as cameFrom, rename, returnTo } from '../nav';
import { h, iconButton } from './dom';
import { editOutline } from './outline-editor';
import { clearNotes, noticeSlot, toast } from './toast';
import type { View } from './view';

type Scope = 'book' | 'page';
type Tab = 'preset' | 'tone' | 'shape' | 'file';

export function studioView(bookId: string, startPage: string | null, exit: (parent: string) => void): View {
  let book: Book | null = null;
  let pages: PageMeta[] = [];
  let current = startPage;
  /** Z podglądu strony zmienia się tylko ta strona, z galerii cała książka. */
  /** Podgląd, z którego otwarto filtry; null, gdy otwarto je z galerii. */
  const origin = startPage && cameFrom() === `#/ksiazka/${bookId}/${startPage}` ? cameFrom() : null;
  let scope: Scope = origin ? 'page' : 'book';
  let side = 0;
  let images: PageImage[] = [];
  let alive = true;

  const base = `#/ksiazka/${bookId}`;
  const page = (): PageMeta | undefined => pages.find((p) => p.id === current) ?? pages[0];
  /** Ustawienia, które zmieniają suwaki: całej książki albo tylko tego zdjęcia. */
  const edited = (): Filters => (scope === 'page' && page()?.filters) || book!.filters;

  /* ---------- Elementy ---------- */

  const compare = new Compare();
  const title = h('h1', {});
  const weight = h('p', {});
  const estimate = h('p', { class: 'estimate' });
  const sideButtons = segments<'0' | '1'>('Strona rozkładówki', [{ id: '0', label: 'Lewa' }, { id: '1', label: 'Prawa' }], (id) => {
    side = Number(id);
    showImage();
  });
  const previous = iconButton('back', 'Poprzednie zdjęcie', () => step(-1));
  const next = iconButton('next', 'Następne zdjęcie', () => step(1));

  const scopeButtons = segments<Scope>(
    'Zakres zmian',
    [{ id: 'book', label: 'Cała książka' }, { id: 'page', label: 'To zdjęcie' }],
    (id) => {
      scope = id;
      renderControls();
      schedule();
    },
  );
  const scopeNote = h('div', { class: 'scope-note' });

  const presetButtons = PRESET_IDS.map((id) => ({
    id,
    button: h(
      'button',
      { type: 'button', class: 'preset', onclick: () => usePreset(id) },
      h('strong', {}, PRESETS[id].label),
      h('small', {}, PRESETS[id].hint),
    ),
  }));
  const autoText = h('p', { role: 'status' });
  const autoProgress = h('progress', { max: 1, value: 0 });
  const autoButton = h('button', { type: 'button', class: 'button primary', onclick: () => void auto() });
  const autoBox = h('div', { class: 'auto-box' }, autoText, autoProgress, autoButton);
  /** Preset, od którego zaczęły się ręczne zmiany w zakładce Obraz. */
  let basePreset: PresetId = 'standard';
  const resetText = h('p', {});
  const resetRow = h(
    'div',
    { class: 'reset-row' },
    resetText,
    h('button', { type: 'button', class: 'button quiet', onclick: () => usePreset(basePreset) }, 'Przywróć zestaw'),
  );
  const modeButtons = segments<ColorMode>(
    'Kolor',
    [{ id: 'gray', label: 'Szarość' }, { id: 'color', label: 'Kolor' }, { id: 'binary', label: 'Czerń i biel' }],
    (mode) => void change({ mode }),
  );
  const modeNote = h('p', { class: 'warning' }, 'Czerń i biel to tryb eksperymentalny: może ucinać ogonki ą i ę. Sprawdź przyciskiem „Litery”.');
  const sliders = [...TONE_CONTROLS, ...SHAPE_CONTROLS].map((control) => ({
    key: control.key,
    ...slider(control, (value) => void change({ [control.key]: value })),
  }));
  const pick = (keys: Array<{ key: string }>): HTMLElement[] =>
    keys.map(({ key }) => sliders.find((s) => s.key === key)!.element);
  const straighten = check('Prostuj perspektywę i przytnij do kartki', (on) => void change({ straighten: on }));
  const deskew = check('Wyrównaj przechył wierszy', (on) => void change({ deskew: on }));
  const unbend = check('Prostuj wiersze wygięte przy grzbiecie', (on) => void change({ unbend: on }));
  const cornersNote = h('p', {});
  const longEdge = slider({ label: 'Dłuższy bok strony', min: 1200, max: 3200, step: 100, unit: ' px' }, (value) => void changeOutput({ longEdge: value }));
  const outputPresets: Array<{ label: string; hint: string; output: Output }> = [
    { label: 'Lekki', hint: 'dla modelu językowego, 1400 px', output: { longEdge: 1400, quality: 60 } },
    { label: 'Do OCR', hint: 'drobny druk i przypisy, 2200 px', output: { longEdge: 2200, quality: 78 } },
    { label: 'Najlepszy', hint: 'archiwum, 3200 px', output: { longEdge: 3200, quality: 85 } },
  ];
  const outputButtons = outputPresets.map(({ label, hint, output }) =>
    h(
      'button',
      { type: 'button', class: 'preset', onclick: () => void changeOutput({ ...output }) },
      h('strong', {}, label),
      h('small', {}, hint),
    ),
  );
  const sourceNote = h('p', {});
  const quality = slider({ label: 'Jakość JPEG', min: 50, max: 85, step: 1 }, (value) => void changeOutput({ quality: value }));

  const section = (tab: Tab, label: string, ...children: Array<Node | false>): HTMLElement =>
    h('section', { class: 'studio-section', 'data-tab': tab }, h('h2', {}, label), ...children);
  const tabs = segments<Tab>(
    'Ustawienia',
    [{ id: 'preset', label: 'Zestawy' }, { id: 'tone', label: 'Obraz' }, { id: 'shape', label: 'Kształt' }, { id: 'file', label: 'Plik' }],
    (id) => openTab(id),
  );
  const panel = h(
    'div',
    { class: 'studio-panel', 'data-dock': '' },
    h('div', { class: 'studio-scope' }, scopeButtons.element, scopeNote),
    h('div', { class: 'studio-tabs' }, tabs.element),
    h(
      'div',
      { class: 'studio-sections' },
      section('preset', 'Zestawy', autoBox, ...presetButtons.map((p) => p.button)),
      section('tone', 'Obraz', resetRow, modeButtons.element, modeNote, ...pick(TONE_CONTROLS)),
      section(
        'shape',
        'Kształt',
        straighten.element,
        deskew.element,
        unbend.element,
        ...pick(SHAPE_CONTROLS),
        cornersNote,
        h('button', { type: 'button', class: 'button quiet', onclick: () => void corners() }, 'Popraw rogi i grzbiet tego zdjęcia'),
      ),
      section('file', 'Plik', ...outputButtons, longEdge.element, quality.element, sourceNote, estimate, h('p', {}, 'Rozmiar i jakość dotyczą zawsze całej książki.')),
    ),
  );

  const sections = panel.querySelector<HTMLElement>('.studio-sections')!;
  const element = h(
    'main',
    { class: 'studio' },
    h(
      'section',
      { class: 'studio-preview' },
      h(
        'header',
        { class: 'bar' },
        iconButton('back', 'Wróć do książki', () => exit(base)),
        h('div', { class: 'bar-title' }, title, weight),
        previous,
        next,
      ),
      noticeSlot(),
      compare.element,
    ),
    panel,
  );

  compare.bar.append(sideButtons.element);

  function openTab(tab: Tab): void {
    element.dataset.tab = tab;
    tabs.set(tab);
  }
  openTab('preset');

  /* ---------- Zmiany ---------- */

  let saveTimer = 0;
  let unsaved: (() => Promise<void>) | null = null;
  /** Suwak wysyła dziesiątki zmian na sekundę; do bazy trafia ostatnia. */
  function save(action: () => Promise<void>): void {
    unsaved = action;
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(flush, 300);
  }
  function flush(): void {
    clearTimeout(saveTimer);
    const action = unsaved;
    unsaved = null;
    void action?.().catch((error) => toast(errorText(error)));
  }

  function change(part: Partial<Filters>): void {
    const target = page();
    if (!book || !target) return;
    const filters = { ...edited(), ...part };
    if (scope === 'page') {
      target.filters = filters;
      save(() => setFilters(bookId, [target.id], filters));
    } else {
      book.filters = filters;
      save(() => updateBook(bookId, { filters }));
    }
    renderControls();
    schedule();
  }

  /** Preset zawsze zaczyna od zera: ręczne zmiany obrazu i kształtu znikają, ale można je cofnąć. */
  function usePreset(id: PresetId): void {
    if (!book) return;
    const old = edited();
    if (presetOf(old) === id) return;
    const target = page()!;
    const own = target.filters;
    const wide = scope === 'book';
    basePreset = id;
    change({ ...PRESETS[id].filters });
    toast(wide ? 'Zmieniono całą książkę.' : 'Zmieniono tylko to zdjęcie.', {
      action: {
        label: 'Cofnij',
        run: () => {
          if (!alive || !book) return;
          if (wide) {
            book.filters = old;
            save(() => updateBook(bookId, { filters: old }));
          } else {
            target.filters = own;
            save(() => setFilters(bookId, [target.id], own));
          }
          renderControls();
          schedule();
        },
      },
    });
  }

  let searching: AbortController | null = null;
  async function auto(): Promise<void> {
    if (searching) return searching.abort();
    if (!book) return;
    flush();
    const controller = (searching = new AbortController());
    const release = keepAwake();
    renderAuto(0, 0);
    try {
      const result = await findBestFilters(book, pages, renderAuto, controller.signal);
      if (!alive || controller.signal.aborted) return;
      if (!result) {
        toast('Na wylosowanych zdjęciach nie ma tekstu, więc nie da się porównać ustawień.');
        return;
      }
      const percent = (value: number): string => `${Math.round(value * 100)}%`;
      if (result.after === result.before) {
        toast('Obecne ustawienia czytają się najlepiej, niczego nie zmieniam.');
        return;
      }
      const old = book.filters;
      scope = 'book';
      change(result.filters);
      flush();
      toast(`Zmieniono całą książkę na podstawie ${plural(result.photos, 'zdjęcia', 'zdjęć', 'zdjęć')}. Czytelność: ${percent(result.before)} → ${percent(result.after)}.`, {
        sticky: true,
        action: {
          label: 'Cofnij',
          run: () => {
            if (!alive) return;
            scope = 'book';
            change(old);
          },
        },
      });
    } catch (error) {
      toast(errorText(error), { sticky: true });
    } finally {
      release();
      searching = null;
      void stopEngine();
      if (alive) renderAuto(0, 0);
    }
  }

  function renderAuto(done: number, total: number): void {
    const running = searching !== null;
    // Wynik nadpisze ustawienia, więc w trakcie szukania nie da się ich zmieniać ani zgubić postępu w innej zakładce.
    panel?.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input').forEach((el) => (el.disabled = running && el !== autoButton));
    autoButton.textContent = running ? 'Przerwij' : 'Dobierz automatycznie';
    autoProgress.hidden = !running;
    autoProgress.max = total || 1;
    autoProgress.value = done;
    autoText.textContent = !running
      ? 'Aplikacja odczyta próbkę do 10 losowych zdjęć i wybierze ustawienia, przy których tekst czyta się najlepiej.'
      : total === 0
        ? 'Uruchamiam rozpoznawanie tekstu…'
        : `Porównuję ustawienia: ${done} z ${total}. Zostań na tym ekranie.`;
  }
  renderAuto(0, 0);

  function changeOutput(part: Partial<Output>): void {
    if (!book) return;
    const output = { ...book.output, ...part };
    book.output = output;
    save(() => updateBook(bookId, { output }));
    renderControls();
    schedule();
  }

  /** Zapamiętuje filtry książki i podanych zdjęć; zwrócona funkcja przywraca je po „Cofnij”. */
  function remember(changed: PageMeta[]): () => void {
    const whole = book!.filters;
    const range = scope;
    const own = changed.map((p) => p.filters);
    return () =>
      void (async () => {
        if (!alive || !book) return;
        flush();
        book.filters = whole;
        scope = range;
        await updateBook(bookId, { filters: whole });
        for (const [i, p] of changed.entries()) {
          p.filters = own[i]!;
          await setFilters(bookId, [p.id], p.filters);
        }
        renderControls();
        schedule();
      })().catch((error) => toast(errorText(error)));
  }

  async function useForWholeBook(): Promise<void> {
    const target = page();
    if (!book || !target?.filters) return;
    flush();
    const undo = remember([target]);
    const filters = target.filters;
    book.filters = filters;
    target.filters = null;
    scope = 'book';
    await updateBook(bookId, { filters });
    await setFilters(bookId, [target.id], null);
    renderControls();
    schedule();
    toast('Ustawienia działają teraz w całej książce.', { action: { label: 'Cofnij', run: undo } });
  }

  /** Usuwa własne ustawienia zdjęć: odtąd obowiązują je filtry całej książki. */
  async function dropOwn(targets: PageMeta[]): Promise<void> {
    if (!book || targets.length === 0) return;
    flush();
    const undo = remember(targets);
    targets.forEach((p) => (p.filters = null));
    await setFilters(bookId, targets.map((p) => p.id), null);
    renderControls();
    schedule();
    toast(targets.length === 1 ? 'To zdjęcie ma znów ustawienia całej książki.' : 'Wszystkie zdjęcia mają ustawienia całej książki.', { action: { label: 'Cofnij', run: undo } });
  }

  async function corners(): Promise<void> {
    const target = page();
    if (!target) return;
    const outline = await editOutline(target);
    if (outline === undefined) return;
    target.outline = outline;
    await setOutline(bookId, target.id, outline);
    renderControls();
    schedule();
  }

  /* ---------- Rysowanie ---------- */

  function renderControls(): void {
    const target = page();
    if (!book || !target) return;
    const filters = edited();
    // Automat dobiera ustawienia całej książki, więc przy jednym zdjęciu go nie ma.
    autoBox.hidden = scope === 'page' && !searching;
    const top = sections.offsetTop;
    scopeButtons.set(scope);
    scopeNote.replaceChildren();
    if (target.filters) {
      scopeNote.append(
        h('p', {}, scope === 'book' ? 'To zdjęcie ma własne ustawienia, więc zmiany książki go nie obejmują.' : 'To zdjęcie ma własne ustawienia.'),
        h('button', { type: 'button', class: 'link', onclick: () => void useForWholeBook() }, 'Zastosuj do całej książki'),
        h('button', { type: 'button', class: 'link', onclick: () => void dropOwn([target]) }, 'Usuń własne'),
      );
    } else if (scope === 'book') {
      const own = pages.filter((p) => p.filters);
      if (own.length > 0) {
        scopeNote.append(
          h('p', {}, `Własne ustawienia ma ${plural(own.length, 'zdjęcie', 'zdjęcia', 'zdjęć')}.`),
          h('button', { type: 'button', class: 'link', onclick: () => void dropOwn(own) }, 'Usuń własne'),
        );
      }
    }
    // Wiersz z zakresem zmienia wysokość: lista zostaje w miejscu, żeby drugie dotknięcie trafiło tam, gdzie pierwsze.
    sections.scrollTop += sections.offsetTop - top;
    const preset = presetOf(filters);
    if (preset) basePreset = preset;
    resetRow.hidden = preset !== null;
    resetText.textContent = `Zmienione względem zestawu „${PRESETS[basePreset].label}”.`;
    presetButtons.forEach(({ id, button }) => button.setAttribute('aria-pressed', String(id === preset)));
    modeButtons.set(filters.mode);
    modeNote.hidden = filters.mode !== 'binary';
    sliders.forEach((s) => s.set(filters[s.key]));
    straighten.set(filters.straighten);
    deskew.set(filters.deskew);
    unbend.set(filters.unbend);
    cornersNote.textContent = target.outline ? 'Rogi tego zdjęcia są ustawione ręcznie.' : 'Rogi są wykrywane automatycznie.';
    longEdge.set(book.output.longEdge);
    quality.set(book.output.quality);
    outputButtons.forEach((button, i) => {
      const { output } = outputPresets[i]!;
      button.setAttribute('aria-pressed', String(output.longEdge === book!.output.longEdge && output.quality === book!.output.quality));
    });
    // Na rozkładówce wysokość strony to krótszy bok zdjęcia.
    const source = isSpread(target) ? Math.min(target.width, target.height) : Math.max(target.width, target.height);
    sourceNote.className = source < book.output.longEdge ? 'warning' : '';
    sourceNote.textContent =
      source < book.output.longEdge
        ? `To zdjęcie ma ok. ${source} px na dłuższym boku strony. Większy rozmiar nie doda szczegółów, tylko zwiększy plik.`
        : `To zdjęcie ma ok. ${source} px na dłuższym boku strony.`;

    const index = pages.indexOf(target);
    const numbers = numberPages(pages);
    title.textContent = `Filtry: ${isSpread(target) ? 'strony' : 'strona'} ${numbersText(numbers[index]!)}`;
    previous.disabled = index <= 0;
    next.disabled = index >= pages.length - 1;
    sideButtons.element.hidden = !isSpread(target);
  }

  function showImage(): void {
    const image = images[Math.min(side, images.length - 1)];
    if (!image) return;
    sideButtons.set(side === 1 && images.length > 1 ? '1' : '0');
    compare.show(image);
    weight.textContent = `Zapisuje się samo · ${formatBytes(image.image.size)}`;
  }

  let renderTimer = 0;
  let rendering = false;
  let again = false;
  function schedule(): void {
    clearTimeout(renderTimer);
    renderTimer = window.setTimeout(() => void render(), 120);
  }

  /** Naraz trwa jedno przeliczanie; zmiany w trakcie uruchamiają jeszcze jedno, z najnowszymi ustawieniami. */
  async function render(): Promise<void> {
    if (rendering) {
      again = true;
      return;
    }
    const target = page();
    if (!book || !target || !alive) return;
    rendering = true;
    compare.setBusy(true);
    try {
      const result = await renderPage(target, filtersFor(book, target), book.output, true);
      if (alive && target === page()) {
        images = result;
        showImage();
      }
    } catch (error) {
      toast(errorText(error));
    } finally {
      rendering = false;
      if (alive) {
        if (again) {
          again = false;
          void render();
        } else {
          compare.setBusy(false);
          scheduleEstimate();
        }
      }
    }
  }

  let estimateTimer = 0;
  let estimating: AbortController | null = null;
  function scheduleEstimate(): void {
    clearTimeout(estimateTimer);
    estimating?.abort();
    estimateTimer = window.setTimeout(async () => {
      if (!book) return;
      const controller = (estimating = new AbortController());
      const average = await averagePageBytes(book, pages, controller.signal).catch(() => null);
      if (!alive || controller.signal.aborted || average === null) return;
      const total = countPages(pages);
      estimate.textContent = `Średnio ${formatBytes(average)} na stronę. Cała książka: około ${formatBytes(average * total)}.`;
    }, 1200);
  }

  function step(by: 1 | -1): void {
    const target = page();
    const other = target && pages[pages.indexOf(target) + by];
    if (!other) return;
    flush();
    current = other.id;
    // „Cofnij” dla całej książki zostaje, bo efekt sprawdza się właśnie na innych stronach.
    if (scope === 'page') clearNotes(true);
    rename(`${base}/filtry/${other.id}`);
    if (origin) returnTo(origin, `${base}/${other.id}`);
    renderControls();
    schedule();
  }

  const onKey = (event: KeyboardEvent): void => {
    if (document.querySelector('dialog[open]') || (event.target as HTMLElement).closest('input, [role=slider]')) return;
    if (event.key === 'ArrowLeft') step(-1);
    else if (event.key === 'ArrowRight') step(1);
    else if (event.key === 'Escape') exit(base);
  };
  document.addEventListener('keydown', onKey);

  return {
    element,
    async refresh() {
      if (book) return; // powrót z tła: stan jest w pamięci, a niezapisany suwak nie może przepaść
      const [nextBook, nextPages] = await Promise.all([getBook(bookId), listPages(bookId)]);
      if (!alive) return;
      if (!nextBook || nextPages.length === 0) return exit(nextBook ? base : '#/');
      book = nextBook;
      pages = nextPages;
      if (page()?.filters) scope = 'page';
      document.title = `Filtry – ${book.title}`;
      renderControls();
      await render();
    },
    destroy() {
      alive = false;
      if (searching) toast('Dobieranie ustawień przerwane. Zostały poprzednie.', { long: true });
      searching?.abort();
      flush();
      clearTimeout(renderTimer);
      clearTimeout(estimateTimer);
      estimating?.abort();
      compare.destroy();
      document.removeEventListener('keydown', onKey);
    },
  };
}
