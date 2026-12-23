import { clearRenders, clearTexts, getBook, getRenders, getThumbs, keepRetake, listPages, listRenders, replacePage, setCuts, trashPages, updateBook } from '../db';
import { keepAwake } from '../device';
import { partFileName, partLabel } from '../export/names';
import { buildPdf } from '../export/pdf';
import { partBytes, planParts } from '../export/plan';
import { buildTextPdf, readRecognized, readTexts, recognize, TEXT_FILE_OVERHEAD, textBytes } from '../export/text';
import type { FigureMode, TextSettings } from '../export/text-settings';
import { mendBreaks, vocabularyOf } from '../ocr/page';
import { LANGUAGES, stopEngine, type Language } from '../ocr/engine';
import { averagePageBytes, prepare, readPrepared } from '../export/prepare';
import { importFiles } from '../import';
import { startJob } from '../job';
import { allSaved, onSaved, savesLeft } from '../saving';
import { placeRetake } from '../retake';
import { countPages, isSpread, numberPages, numbersText } from '../spread';
import type { Book, PageMeta, RenderInfo, TextRecord } from '../types';
import { errorText, formatBytes, pagesText, photosText, plural } from '../util';
import { segments } from './controls';
import { confirmAction, numberInput } from './dialogs';
import { fold, h, iconButton } from './dom';
import { deliveryButtons, namingControls, partList, splitControls, splitText, type PartView } from './split-controls';
import { noticeSlot, toast } from './toast';
import type { View } from './view';

const HEAVY_BYTES = 150e6;
/** Miejsce przewinięcia: po obejrzeniu słabej strony wraca się do tego samego fragmentu ekranu. */
const scrolled = new Map<string, number>();

const FIGURE_MODES: Array<{ id: FigureMode; label: string; hint: string }> = [
  { id: 'image', label: 'Wstaw jako obrazy', hint: 'Rycina, zdjęcie lub tabela trafia w swoje miejsce między akapitami.' },
  { id: 'labels', label: 'Tylko napisy z rycin', hint: 'Bez obrazów. Zostają opisy schematów i zawartość tabel, jeśli da się je pewnie odczytać.' },
  { id: 'none', label: 'Pomiń ryciny', hint: 'Sam tekst książki, razem z podpisami typu „Rys. 1”.' },
];

/** Numery stron książki, od których zaczynają się nowe części. */
export function cutStarts(pages: PageMeta[]): number[] {
  const numbers = numberPages(pages);
  return pages.flatMap((page, i) => {
    const { from, to } = numbers[i]!;
    return [...(page.cuts & 1 ? [from] : []), ...(page.cuts & 2 && to > from ? [to] : [])];
  });
}

export function exportView(bookId: string, go: (hash: string, replace?: boolean) => void, leave: (parent: string) => void): View {
  let book: Book | null = null;
  let pages: PageMeta[] = [];
  /** Ponowne zdjęcia czekające na dopasowanie do stron. */
  let retakes: PageMeta[] = [];
  /** Zdjęcia, przy których trzeba zapytać, z podpowiedziami. */
  let unplaced = new Map<string, { guesses: PageMeta[]; thumb: string | null }>();
  let replaced: Array<{ old: PageMeta; next: PageMeta }> = [];
  let prepared: Array<RenderInfo[] | null> = [];
  let recognized: Array<TextRecord[] | null> = [];
  let average: number | null = null;
  /** Strony były już przygotowane, ale z innymi filtrami. */
  let outdated = false;
  let running: AbortController | null = null;
  let fitting = false;
  let alive = true;
  const base = `#/ksiazka/${bookId}`;
  const estimating = new AbortController();

  /* ---------- Elementy ---------- */

  const summary = h('p', {});
  /** Stały pasek na dole: główne działanie jest zawsze pod kciukiem, bez przewijania. */
  const dockText = h('p', {});
  /** Zapowiedź podziału, zanim ktoś zrobi kilkanaście plików zamiast jednego. */
  const dockSplit = h('button', { type: 'button', class: 'link', onclick: () => openSplit() });
  const dockButtons = h('div', { class: 'button-row' });
  let views: PartView[] = [];
  const splitValue = h('span', { class: 'fold-value' });
  const namingValue = h('span', { class: 'fold-value' });
  const status = h('p', { class: 'prepare-status', role: 'status' });
  const doubts = h('div', { class: 'doubts' });
  const retakeBox = h('div', { class: 'retakes' });
  const picker = h('input', {
    type: 'file',
    accept: 'image/jpeg,image/png,image/webp',
    multiple: true,
    hidden: true,
    onchange: () => {
      const files = [...(picker.files ?? [])];
      picker.value = '';
      if (files.length > 0) void addRetakes(files);
    },
  });
  const progress = h('progress', { max: 1, value: 0 });
  const prepareButton = h('button', { type: 'button', class: 'button primary large', onclick: () => void toggle() });
  const clearButton = h('button', { type: 'button', class: 'link', onclick: () => void clear() }, 'Usuń przygotowane strony, żeby zwolnić miejsce');

  const contentButtons = segments<Book['content']>(
    'Rodzaj pliku',
    [{ id: 'photos', label: 'Zdjęcia stron' }, { id: 'text', label: 'Tekst (OCR)' }],
    (content) => {
      if (!book || running) return;
      book.content = content;
      void updateBook(bookId, { content }).catch((error) => toast(errorText(error)));
      renderAll();
    },
  );
  const contentHint = h('p', {});
  const changeText = async (part: Partial<TextSettings>): Promise<void> => {
    if (!book || running) return;
    book.text = { ...book.text, ...part };
    await updateBook(bookId, { text: book.text }).catch((error) => toast(errorText(error)));
    if (part.language) recognized = await readRecognized(book, pages);
    if (alive) renderAll();
  };
  const languageButtons = segments<Language>('Język książki', LANGUAGES, (language) => void changeText({ language }));
  const figureChoices = FIGURE_MODES.map(({ id, label, hint }) => {
    const input = h('input', { type: 'radio', name: 'figures', onchange: () => void changeText({ figures: id }) });
    return { id, input, element: h('label', { class: 'choice' }, input, h('span', {}, h('strong', {}, label), h('small', {}, hint))) };
  });
  const textSection = h(
    'section',
    { class: 'export-section' },
    h('h2', {}, 'Ryciny, zdjęcia i tabele'),
    h('div', { class: 'figure-modes', role: 'radiogroup', 'aria-label': 'Co zrobić z rycinami' }, ...figureChoices.map((c) => c.element)),
    h('p', {}, 'Wybór możesz zmienić także później, bez czytania od nowa.'),
    h('h2', {}, 'Język książki'),
    languageButtons.element,
  );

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

  const splitFold = fold('Podział na pliki', splitValue, splitting.element);
  function openSplit(): void {
    splitFold.open = true;
    splitFold.scrollIntoView({ behavior: 'smooth' });
  }
  const resultSection = h('section', { class: 'export-section' }, status, retakeBox, doubts, picker);
  const settings = h(
    'div',
    { class: 'export-settings' },
    h('section', { class: 'export-section' }, h('h2', {}, 'Co ma być w pliku'), contentButtons.element, contentHint),
    textSection,
    resultSection,
    h(
      'section',
      { class: 'export-section folds' },
      splitFold,
      fold('Nazwy plików', namingValue, naming.element),
    ),
  );
  const partsSection = h('section', { class: 'export-section export-parts' }, partsTitle, warning, parts, clearButton);
  const body = h(
    'div',
    { class: 'export-body', onscroll: () => scrolled.set(bookId, body.scrollTop) },
    settings,
    partsSection,
  );
  const dock = h('div', { class: 'export-dock', 'data-dock': '' }, dockText, dockSplit, progress, prepareButton, dockButtons);
  const element: HTMLElement = h(
    'main',
    { class: 'export' },
    h(
      'header',
      { class: 'bar' },
      iconButton('back', 'Wróć do książki', () => leave(base)),
      h('div', { class: 'bar-title' }, h('h1', {}, 'PDF'), summary),
    ),
    noticeSlot(),
    body,
    dock,
  );

  /* ---------- Rysowanie ---------- */

  /** Kolejne strony książki; null tam, gdzie strona nie jest jeszcze przygotowana. */
  const flat = (): Array<RenderInfo | null> =>
    pages.flatMap((page, i): Array<RenderInfo | null> => prepared[i] ?? (isSpread(page) ? [null, null] : [null]));

  const isText = (): boolean => book?.content === 'text';

  function renderAll(): void {
    if (!book) return;
    contentButtons.set(book.content);
    contentHint.textContent = isText()
      ? 'Lekki PDF z samymi znakami: można go przeszukiwać, kopiować i podać modelowi językowemu. Akapity, których nie da się odczytać, zostają obrazkami.'
      : 'PDF ze zdjęciami oczyszczonych stron.';
    textSection.hidden = !isText();
    languageButtons.set(book.text.language);
    figureChoices.forEach(({ id, input }) => (input.checked = id === book!.text.figures));
    renderStatus();
    renderParts();
  }

  /** Jeden główny przycisk: zrób PDF, przerwij, a na końcu udostępnij gotowy plik. */
  function renderDock(done: number, left = ''): void {
    const ready = pages.length > 0 && done === pages.length;
    // W trakcie pracy zmiana ustawień nie działa, więc niech to będzie widać.
    settings.querySelectorAll<HTMLButtonElement | HTMLInputElement>('.segments button, .figure-modes input').forEach((el) => (el.disabled = running !== null));
    prepareButton.hidden = ready && !running;
    prepareButton.className = `button large ${running ? 'quiet' : 'primary'}`;
    prepareButton.disabled = running?.signal.aborted === true;
    status.hidden = fitting;
    if (running?.signal.aborted) prepareButton.textContent = 'Przerywam…';
    dockSplit.hidden = ready || running !== null || views.length < 2;
    dockSplit.textContent = `${plural(views.length, 'plik', 'pliki', 'plików')} zamiast jednego. Zmień podział`;
    progress.hidden = !running || fitting;
    dockButtons.hidden = !ready || running !== null;
    dockText.hidden = !running && !ready && unplaced.size === 0;
    if (running) dockText.textContent = fitting ? 'Dopasowuję nowe zdjęcia do stron' : `${done} z ${pages.length} zdjęć${left}. Zostań na tym ekranie.`;
    else if (ready) {
      const weak = isText() ? recognized.flatMap((records) => records ?? []).filter((record) => record.doubtful).length : 0;
      dockText.textContent = `${views.length === 1 ? `Gotowe: ${views[0]!.info.split(', ').at(-1)}` : `Gotowe pliki: ${views.length}`}${weak === 0 ? '' : `. Do sprawdzenia: ${pagesText(weak)}`}`;
    }
    if (!running && unplaced.size > 0) dockText.textContent = `${unplaced.size === 1 ? '1 nowe zdjęcie czeka' : `Nowe zdjęcia (${unplaced.size}) czekają`} na wskazanie strony, wyżej na tym ekranie.`;
    // Wynik i słabe strony stoją na samej górze, zanim ktoś wyśle plik.
    resultSection.classList.toggle('first', ready || running !== null || retakes.length > 0);
    dockButtons.replaceChildren(
      ...(!ready
        ? []
        : views.length === 1
          ? deliveryButtons(views, ' PDF', true, true)
          : [
              deliveryButtons(views, ' wszystkie', true, true)[0]!,
              h('button', { type: 'button', class: 'button quiet large', onclick: () => partsSection.scrollIntoView({ behavior: 'smooth' }) }, 'Pokaż listę'),
            ]),
    );
  }

  /** Strony, które warto obejrzeć i w razie potrzeby sfotografować jeszcze raz. */
  function renderDoubts(): void {
    const numbers = numberPages(pages);
    const weak = isText() && !running
      ? pages.flatMap((page, i) => (recognized[i] ?? []).filter((record) => record.doubtful).map(({ side }) => ({ page, number: numbers[i]!.from + side })))
      : [];
    doubts.hidden = weak.length === 0;
    doubts.replaceChildren(
      h('p', {}, 'Te strony odczytały się słabo albo coś je zasłania, na przykład palec lub cień. Obejrzyj je i w razie potrzeby sfotografuj ponownie, w dowolnej kolejności. Nowe zdjęcia same trafią na swoje miejsce.'),
      h(
        'div',
        { class: 'chips' },
        ...weak.map(({ page, number }) => h('button', { type: 'button', class: 'chip', 'aria-label': `Pokaż stronę ${number}`, onclick: () => go(`${base}/${page.id}`) }, String(number))),
      ),
      h('button', { type: 'button', class: 'button primary', onclick: () => go(`${base}/aparat/ponownie`) }, 'Sfotografuj ponownie'),
      h('button', { type: 'button', class: 'link', onclick: () => picker.click() }, 'Wybierz ponowne zdjęcia z galerii'),
    );
  }

  let startedAt = 0;
  let startedWith = 0;
  function renderTextStatus(done: number): void {
    const total = pages.length;
    const ready = done === total;
    summary.textContent = `${book!.title}, ${pagesText(countPages(pages))}`;
    progress.max = total;
    progress.value = done;
    clearButton.hidden = done === 0 || running !== null;
    clearButton.textContent = 'Usuń rozpoznany tekst i zacznij od nowa';
    prepareButton.textContent = running ? 'Przerwij' : done > 0 ? 'Dokończ czytanie' : 'Zrób PDF z tekstem';
    let short = '';
    if (ready) {
      const items = recognized.flatMap((records) => records ?? []).flatMap((record) => record.items);
      const figures = items.filter((item) => item.kind === 'figure').length;
      const unsure = items.filter((item) => item.kind === 'unsure').length;
      const found = `Ryciny, zdjęcia i tabele: ${figures}.`;
      const unread =
        unsure === 0
          ? 'Wszystkie akapity udało się odczytać.'
          : `${plural(unsure, 'fragment jest nieczytelny', 'fragmenty są nieczytelne', 'fragmentów jest nieczytelnych')} i ${unsure === 1 ? 'zostaje' : 'zostają'} ${book!.text.figures === 'image' ? 'jako obraz' : 'oznaczone w tekście'}.`;
      status.textContent = `Tekst jest gotowy. ${found} ${unread}`;
    } else if (running) {
      const read = done - startedWith;
      const left = read > 1 ? (((Date.now() - startedAt) / read) * (total - done)) / 60_000 : null;
      const time = left === null ? '' : left < 1 ? ' Została mniej niż minuta.' : ` Zostało około ${Math.ceil(left)} min.`;
      short = left === null ? '' : left < 1 ? ', mniej niż minuta' : `, około ${Math.ceil(left)} min`;
      status.textContent = `Czytam: ${done} z ${total} zdjęć.${time} Zostań na tym ekranie. Możesz przerwać, a odczytane strony zostaną.`;
    } else if (done > 0) status.textContent = `Odczytane ${done} z ${total} zdjęć.`;
    else status.textContent = 'Czytanie odbywa się na tym urządzeniu, zdjęcia nigdzie nie są wysyłane. Za pierwszym razem pobiera się silnik (ok. 7 MB), potem działa bez internetu.';
    renderDock(done, short);
  }

  function renderStatus(done?: number): void {
    if (!book) return;
    renderDoubts();
    renderRetakes();
    if (isText()) return renderTextStatus(done ?? recognized.filter(Boolean).length);
    done ??= prepared.filter(Boolean).length;
    clearButton.textContent = 'Usuń przygotowane strony, żeby zwolnić miejsce';
    const total = pages.length;
    const ready = done === total;
    const count = pagesText(countPages(pages));
    summary.textContent = `${book.title}, ${count}`;
    progress.max = total;
    progress.value = done;
    clearButton.hidden = done === 0 || running !== null;
    prepareButton.textContent = running ? 'Przerwij' : done > 0 ? 'Dokończ PDF' : 'Zrób PDF';
    const bytes = prepared.reduce((sum, infos) => sum + (infos?.reduce((s, info) => s + info.bytes, 0) ?? 0), 0);
    if (ready) status.textContent = `Wszystkie strony są gotowe (${formatBytes(bytes)}). Podział możesz teraz zmieniać dowolnie, bez czekania.`;
    else if (running) status.textContent = `Prostuję i filtruję: ${done} z ${total} zdjęć. Możesz przerwać, a gotowe zdjęcia zostaną.`;
    else {
      const guess = average === null ? '' : ` Cała książka zajmie około ${formatBytes(average * countPages(pages))}.`;
      status.textContent = done > 0 ? `Gotowe ${done} z ${total} zdjęć.${guess}` : outdated
              ? `Filtry albo zdjęcia zmieniły się od ostatniego PDF-a, więc trzeba go zrobić ponownie.${guess}`
              : `Aplikacja wyprostuje i oczyści zdjęcia. Robi się to raz.${guess}`;
    }
    renderDock(done);
  }

  function renderParts(): void {
    if (!book) return;
    const { title, split, naming: names } = book;
    const text = isText();
    const all = flat();
    const texts = pages.flatMap((page, i): Array<TextRecord | null> => recognized[i] ?? (isSpread(page) ? [null, null] : [null]));
    const { figures } = book.text;
    const ready = (text ? texts : all).every(Boolean);
    const sizes = text
      ? texts.map((record) => (record ? textBytes(record.items, figures) : 4000))
      : all.map((info) => info?.bytes ?? average ?? 200_000);
    const words = (): Set<string> => vocabularyOf(texts.map((record) => record?.items ?? []));
    const overhead = text ? TEXT_FILE_OVERHEAD : undefined;
    const fileTitle = text ? `${title} tekst` : title;
    const starts = cutStarts(pages);
    renderCuts(starts, all.length);
    const plan = planParts(sizes, split, starts, overhead);
    const sent = new Set(book.sent);
    partsTitle.textContent = plan.length === 1 ? 'Plik' : `Pliki: ${plan.length}`;
    splitValue.textContent = `${splitText(split)}${split.mode === 'whole' ? '' : `, pliki: ${plan.length}`}`;
    namingValue.textContent = names.ascii ? 'bez polskich znaków' : names.pageRange ? 'z zakresem stron' : 'według tytułu';

    const heaviest = Math.max(0, ...plan.map((range) => partBytes(sizes, range, overhead)));
    const tooBig = split.mode === 'size' && heaviest > split.megabytes * 1e6;
    const together = plan.reduce((sum, range) => sum + partBytes(sizes, range, overhead), 0);
    const heavyTogether = plan.length > 1 && heaviest < HEAVY_BYTES && together >= HEAVY_BYTES;
    warning.hidden = heaviest < HEAVY_BYTES && !tooBig && !heavyTogether;
    warning.textContent = tooBig
      ? text
        ? 'Limit jest za mały: same czcionki w pliku zajmują około 0,4 MB. Zwiększ limit.'
        : 'Pojedyncza strona jest cięższa niż limit. Zwiększ limit albo zmniejsz jakość w filtrach.'
      : heavyTogether
        ? `Wszystkie pliki razem mają ${formatBytes(together)}. Bezpieczniej udostępniać je z listy, po jednym.`
        : `Plik ma ponad ${formatBytes(HEAVY_BYTES)}. Udostępnianie takiego pliku zużywa dużo pamięci telefonu, bezpieczniej podzielić książkę na części.`;

    views = plan.map((range, i): PartView => {
      const key = `${text ? 'tekst ' : ''}${range.from}-${range.to}`;
      const about = ready && !text ? '' : 'około ';
      return {
        label: partLabel(title, i, plan.length),
        fileName: partFileName(fileTitle, i, plan.length, range, all.length, names),
        info: `${range.from === range.to ? `Strona ${range.from}` : `Strony ${range.from}–${range.to}`}, ${about}${formatBytes(partBytes(sizes, range, overhead))}`,
        ready,
        build: async () => {
          if (text) {
            const items = texts.slice(range.from - 1, range.to).map((record) => record!.items);
            return buildTextPdf(partLabel(title, i, plan.length), range.from, mendBreaks(items, words()), figures);
          }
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
    });
    // Lista pojawia się z gotowymi plikami; wcześniej same nieczynne przyciski byłyby tylko do przewijania.
    const total = sizes.reduce((sum, bytes) => sum + bytes, 0);
    parts.replaceChildren(ready ? partList(views, true) : h('p', {}, `Tu pojawi się gotowy PDF${plan.length === 1 ? '' : ` w ${plan.length} plikach`}, razem około ${formatBytes(total)}.`));
    // W trakcie pracy prawdziwy stan pokazuje pasek postępu, a nie strony wczytane przed startem.
    renderDock(running && !fitting ? progress.value : (text ? recognized : prepared).filter(Boolean).length);
  }

  function renderCuts(starts: number[], total: number): void {
    cutInput.max = String(total);
    cutList.replaceChildren(
      ...starts.filter((page) => page > 1).map((page) =>
        h(
          'li',
          {},
          `Od strony ${page}`,
          iconButton('close', `Usuń cięcie przed stroną ${page}`, () => {
            void toggleCut(page, false);
            toast('Cięcie usunięte.', { action: { label: 'Cofnij', run: () => void (alive && toggleCut(page, true)) } });
          }),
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

  /* ---------- Ponowne zdjęcia ---------- */

  const placeText = (page: PageMeta): string => numbersText(numberPages(pages)[pages.findIndex(({ id }) => id === page.id)]!);

  function renderRetakes(): void {
    const waiting = retakes.filter(({ id }) => !unplaced.has(id));
    const shown = replaced.filter(({ next }) => pages.some(({ id }) => id === next.id));
    retakeBox.hidden = retakes.length === 0 && shown.length === 0;
    retakeBox.replaceChildren(
      ...(waiting.length === 0
        ? []
        : fitting
          ? [h('p', {}, `Rozpoznaję, których stron dotyczą nowe zdjęcia (${waiting.length}).`)]
          : [
              h('p', {}, `Na dopasowanie czeka ${photosText(waiting.length)}.`),
              h('button', { type: 'button', class: 'button primary', disabled: running !== null, onclick: () => void fitRetakes() }, 'Dopasuj nowe zdjęcia'),
            ]),
      ...(shown.length === 0
        ? []
        : [
            h('h3', {}, 'Podmienione strony'),
            h(
              'ul',
              {},
              ...shown.map((change) =>
                h(
                  'li',
                  {},
                  h('button', { type: 'button', class: 'link', onclick: () => go(`${base}/${change.next.id}`) }, `${isSpread(change.next) ? 'Strony' : 'Strona'} ${placeText(change.next)}`),
                  h('button', { type: 'button', class: 'button quiet', disabled: running !== null, 'aria-label': `Cofnij podmianę strony ${placeText(change.next)}`, onclick: () => void undoReplace(change) }, 'Cofnij'),
                ),
              ),
            ),
          ]),
      ...retakes.filter(({ id }) => unplaced.has(id)).map(renderUnplaced),
    );
  }

  /** Zdjęcie, którego miejsca nie da się ustalić z pewnością: pytamy zamiast zgadywać. */
  function renderUnplaced(retake: PageMeta): HTMLElement {
    const { guesses, thumb } = unplaced.get(retake.id)!;
    const number = numberInput(1, countPages(pages), 1);
    number.value = '';
    const choose = (action: () => Promise<void>): void => void settle(action);
    return h(
      'div',
      { class: 'retake' },
      h('p', {}, isSpread(retake) ? 'Nie mam pewności, które strony są na tym zdjęciu. Wskaż je:' : 'Nie mam pewności, która strona jest na tym zdjęciu. Wskaż ją:'),
      thumb && h('img', { src: thumb, alt: 'Ponowne zdjęcie', style: `transform: rotate(${retake.rotation}deg)` }),
      h(
        'div',
        { class: 'chips' },
        ...guesses
          .filter((page) => pages.some(({ id }) => id === page.id))
          .map((page) => h('button', { type: 'button', class: 'chip', onclick: () => choose(() => replace(page, retake)) }, placeText(page))),
      ),
      h(
        'form',
        {
          class: 'chips',
          onsubmit: (event: Event) => {
            event.preventDefault();
            const at = numberPages(pages).findIndex(({ from, to }) => number.valueAsNumber >= from && number.valueAsNumber <= to);
            const page = pages[at];
            if (!page) return;
            if (isSpread(page) !== isSpread(retake)) {
              toast(isSpread(page) ? 'W książce to miejsce zajmuje zdjęcie dwóch stron. Sfotografuj ponownie obie strony naraz.' : 'W książce to miejsce zajmuje zdjęcie jednej strony. Sfotografuj ponownie tylko tę stronę.');
              return;
            }
            choose(() => replace(page, retake));
          },
        },
        'Inna strona',
        number,
        h('button', { type: 'submit', class: 'button quiet' }, 'Podmień'),
      ),
      h(
        'div',
        { class: 'chips' },
        h('button', { type: 'button', class: 'button quiet', onclick: () => choose(() => keepRetake(bookId, retake.id)) }, 'Dodaj jako nową stronę na końcu'),
        h('button', { type: 'button', class: 'button quiet', onclick: () => choose(() => trashPages(bookId, [retake.id])) }, 'Do kosza'),
      ),
    );
  }

  async function replace(old: PageMeta, next: PageMeta): Promise<void> {
    await replacePage(bookId, old.id, next.id);
    // Drugie zdjęcie tej samej strony: cofnięcie ma przywrócić to sprzed całej serii.
    const earlier = replaced.find((change) => change.next.id === old.id);
    replaced = [...replaced.filter((change) => change !== earlier), { old: earlier?.old ?? old, next }];
  }

  const undoReplace = ({ old, next }: { old: PageMeta; next: PageMeta }): Promise<void> => settle(() => replacePage(bookId, next.id, old.id));

  async function settle(action: () => Promise<void>): Promise<void> {
    if (running) return;
    try {
      await action();
    } catch (error) {
      toast(errorText(error));
    }
    await reload();
  }

  /** Czyta strony z bazy od nowa po podmianie zdjęć. */
  async function reload(): Promise<void> {
    if (!book) return;
    const all = await listPages(bookId);
    retakes = all.filter((page) => page.retake);
    pages = all.filter((page) => !page.retake);
    for (const [id, { thumb }] of unplaced) {
      if (retakes.some((page) => page.id === id)) continue;
      if (thumb) URL.revokeObjectURL(thumb);
      unplaced.delete(id);
    }
    [prepared, recognized] = await Promise.all([readPrepared(book, pages), readRecognized(book, pages)]);
    if (alive) renderAll();
  }

  /** Zdjęcie doszło do książki przy otwartym ekranie, np. po „Przywróć”; w trakcie pracy czeka na jej koniec. */
  let arrived = false;
  async function takeArrived(): Promise<void> {
    if (!arrived || !alive || !book || running) return;
    arrived = false;
    await reload();
    await fitRetakes();
  }
  const stopSaving = onSaved(() => {
    if (!book || savesLeft(bookId) > 0) return;
    arrived = true;
    void takeArrived().catch((error) => toast(errorText(error)));
  });

  async function addRetakes(files: File[]): Promise<void> {
    if (!book || running) return;
    await startJob(book, (b, onProgress, signal) => importFiles(b, files, onProgress, signal, true));
    if (!alive) return;
    await reload();
    await fitRetakes();
  }

  /** Czyta nowe zdjęcia i każde wstawia na miejsce strony, którą pokazuje. */
  async function fitRetakes(): Promise<void> {
    const waiting = retakes.filter(({ id }) => !unplaced.has(id));
    if (!book || running || waiting.length === 0) return;
    const controller = (running = new AbortController());
    const release = keepAwake();
    fitting = true;
    startedAt = Date.now();
    startedWith = 0;
    renderAll();
    try {
      await recognize(book, waiting, () => undefined, controller.signal);
      if (controller.signal.aborted) return;
      const texts = await readTexts(bookId);
      const thumbs = await getThumbs(waiting.map(({ id }) => id));
      for (const retake of waiting) {
        const { target, guesses } = placeRetake(retake, pages, texts);
        if (target) {
          await replace(target, retake);
          // Kolejne zdjęcie tej samej strony ma zastąpić już to nowe.
          pages = pages.map((page) => (page === target ? { ...retake, order: target.order, cuts: target.cuts, retake: false } : page));
        } else {
          const thumb = thumbs.get(retake.id);
          unplaced.set(retake.id, { guesses, thumb: thumb ? URL.createObjectURL(thumb) : null });
        }
      }
    } catch (error) {
      toast(errorText(error), { sticky: true });
    } finally {
      release();
      running = null;
      fitting = false;
      void stopEngine();
      if (alive) await reload();
      void takeArrived().catch((error) => toast(errorText(error)));
    }
  }

  /* ---------- Przygotowanie stron ---------- */

  async function toggle(): Promise<void> {
    if (running) {
      running.abort();
      renderStatus(progress.value);
      return;
    }
    if (!book) return;
    const controller = (running = new AbortController());
    const release = keepAwake();
    const text = isText();
    startedAt = Date.now();
    startedWith = recognized.filter(Boolean).length;
    renderStatus();
    try {
      if (text) await recognize(book, pages, (done) => alive && renderStatus(done), controller.signal);
      else await prepare(book, pages, (done) => alive && renderStatus(done), controller.signal);
    } catch (error) {
      toast(errorText(error), { sticky: true });
    } finally {
      release();
      running = null;
      if (text) void stopEngine();
      if (alive && book) {
        body.scrollTop = 0;
        if (text) recognized = await readRecognized(book, pages);
        else prepared = await readPrepared(book, pages);
        renderStatus();
        renderParts();
        void takeArrived().catch((error) => toast(errorText(error)));
      }
    }
  }

  async function clear(): Promise<void> {
    const text = isText();
    const done = (text ? recognized : prepared).filter(Boolean).length;
    const sure = await confirmAction(
      text ? 'Usunąć rozpoznany tekst?' : 'Usunąć przygotowane strony?',
      `Dotyczy ${plural(done, 'zdjęcia', 'zdjęć', 'zdjęć')}. Same zdjęcia zostaną, ale ${text ? 'czytanie' : 'przygotowanie'} trzeba będzie powtórzyć.`,
      'Usuń',
    );
    if (!sure || !alive) return;
    await (text ? clearTexts : clearRenders)(bookId).catch((error) => toast(errorText(error)));
    if (text) recognized = pages.map(() => null);
    else prepared = pages.map(() => null);
    renderStatus();
    renderParts();
  }

  return {
    element,
    async refresh() {
      if (book) return;
      if (savesLeft(bookId) > 0) {
        summary.textContent = 'Zapisuję ostatnie zdjęcia z aparatu…';
        body.hidden = dock.hidden = true;
        await allSaved(bookId);
        body.hidden = dock.hidden = false;
        if (!alive || book) return;
      }
      const [nextBook, nextPages] = await Promise.all([getBook(bookId), listPages(bookId)]);
      if (!alive) return;
      if (!nextBook || nextPages.length === 0) return leave(nextBook ? base : '#/');
      book = nextBook;
      pages = nextPages.filter((page) => !page.retake);
      retakes = nextPages.filter((page) => page.retake);
      document.title = `PDF – ${book.title}`;
      [prepared, recognized] = await Promise.all([readPrepared(book, pages), readRecognized(book, pages)]);
      outdated = prepared.every((infos) => infos === null) && (await listRenders(bookId)).length > 0;
      splitting.set(book.split);
      naming.set(book.naming, book.title);
      const top = scrolled.get(bookId) ?? 0;
      renderAll();
      body.scrollTop = top;
      void fitRetakes();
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
      stopSaving();
      if (running && !fitting) toast(progress.value > 0 ? `Przerwano. Gotowe zdjęcia: ${progress.value} z ${progress.max}, resztę dokończysz w PDF.` : 'Przerwano robienie PDF.', { long: true });
      running?.abort();
      estimating.abort();
      for (const { thumb } of unplaced.values()) if (thumb) URL.revokeObjectURL(thumb);
    },
  };
}
