import { createBook, listBooks } from '../db';
import { isAppleMobile, isInstalled, readStorage, requestPersistence } from '../device';
import { currentJob, onJobChange } from '../job';
import { canPromptInstall, onInstallChange, promptInstall } from '../pwa';
import { onSaved } from '../saving';
import { readCapture, readFlag, writeCapture, writeFlag } from '../resume';
import type { Book } from '../types';
import { formatBytes, formatWhen, pagesText } from '../util';
import type { View } from './view';
import { ask, bookFields } from './dialogs';
import { h, icon, iconButton } from './dom';
import { noticeSlot, toast } from './toast';

const CLOTHS = ['cloth-teal', 'cloth-plum', 'cloth-moss', 'cloth-slate'];

export function homeView(go: (hash: string) => void): View {
  const pile = h('div', { class: 'pile' });
  const storage = h('p', { class: 'storage' });
  const hint = h('div', { class: 'hint-slot' });

  const newBook = async (): Promise<void> => {
    const fields = bookFields({ title: '', capture: readCapture(), quality: 'high' });
    const values = await ask({ title: 'Nowa książka', body: fields.nodes, confirm: 'Utwórz książkę', typing: true, read: fields.read });
    if (!values) return;
    const book = await createBook(values.title, values.quality, values.capture);
    writeCapture(values.capture);
    void requestPersistence();
    go(`#/ksiazka/${book.id}`);
  };

  const refresh = async (): Promise<void> => {
    const books = await listBooks();
    pile.replaceChildren(...(books.length > 0 ? books.map((book) => slab(book, go)) : [emptyPile()]));
    storage.replaceChildren(await storageText(books));
    renderHint(hint, books.length > 0);
  };
  const stopInstall = onInstallChange(() => void refresh());
  const stopSaving = onSaved(() => void refresh().catch(() => undefined));
  let lastRefresh = 0;
  const stopJob = onJobChange((job) => {
    if (job && Date.now() - lastRefresh < 1000) return;
    lastRefresh = Date.now();
    void refresh().catch(() => undefined);
  });

  const element = h(
    'main',
    { class: 'home' },
    h('header', { class: 'home-head' }, h('h1', {}, 'Kartkuj')),
    noticeSlot(),
    hint,
    pile,
    storage,
    h(
      'footer',
      { class: 'home-foot', 'data-dock': '' },
      h('button', { type: 'button', class: 'button primary large', onclick: newBook }, icon('add'), 'Nowa książka'),
      h('button', { type: 'button', class: 'link', onclick: () => go('#/rozdziel') }, 'Rozdziel gotowy PDF'),
    ),
  );
  return { element, refresh, destroy: () => (stopInstall(), stopJob(), stopSaving()) };
}

/** Książka leżąca na stosie: grubość bloku kartek odpowiada liczbie stron. */
function slab(book: Book, go: (hash: string) => void): HTMLElement {
  const cloth = CLOTHS[[...book.id].reduce((sum, char) => sum + char.charCodeAt(0), 0) % CLOTHS.length]!;
  const thickness = Math.round(6 + Math.min(90, book.pageCount * 0.11));
  const size = book.bytes > 0 ? `, ${formatBytes(book.bytes)}` : '';
  const job = currentJob();
  const status = job?.bookId === book.id ? `Dodawanie: ${job.done} z ${job.total}` : formatWhen(book.updatedAt);
  return h(
    'a',
    {
      class: `slab ${cloth}`,
      href: `#/ksiazka/${book.id}`,
      onclick: (event: Event) => {
        event.preventDefault();
        go(`#/ksiazka/${book.id}`);
      },
    },
    h('span', { class: 'slab-cover' }, h('strong', {}, book.title)),
    h('span', { class: 'slab-pages', style: `height:${thickness}px`, 'aria-hidden': 'true' }),
    h('span', { class: 'slab-back', 'aria-hidden': 'true' }),
    h('span', { class: 'slab-info' }, h('span', {}, `${pagesText(book.pageCount)}${size}`), h('span', {}, status)),
  );
}

const emptyPile = (): HTMLElement =>
  h(
    'div',
    { class: 'pile-empty' },
    h('p', {}, 'Nie ma tu jeszcze żadnej książki.'),
    h('p', {}, 'Utwórz pierwszą i wpisz tytuł. Od niego powstaną później nazwy plików PDF.'),
  );

async function storageText(books: Book[]): Promise<string> {
  const state = await readStorage();
  const used = books.reduce((sum, b) => sum + b.bytes + b.trashBytes, 0);
  const parts = [`Książki zajmują ${formatBytes(used)}.`];
  if (state.available !== null) parts.push(`Przeglądarka udostępnia jeszcze około ${formatBytes(state.available)}.`);
  if (state.persisted === true) parts.push('Dane są chronione przed automatycznym usunięciem.');
  else if (state.persisted === false && books.length > 0) {
    parts.push('Przeglądarka może usunąć dane przy braku miejsca. Dodanie aplikacji do ekranu zmniejsza to ryzyko.');
  }
  return parts.join(' ');
}

function renderHint(slot: HTMLElement, started: boolean): void {
  slot.replaceChildren();
  if (isInstalled() || readFlag('hintClosed')) return;
  if (!isAppleMobile && !canPromptInstall()) return;
  const close = iconButton('close', 'Ukryj podpowiedź', () => {
    writeFlag('hintClosed');
    slot.replaceChildren();
  });
  const text = isAppleMobile
    ? h(
        'p',
        {},
        h('strong', {}, started ? 'Dodaj Kartkuj do ekranu początkowego. ' : 'Dodaj Kartkuj do ekranu początkowego, zanim zaczniesz książkę. '),
        started
          ? 'W Safari dotknij Udostępnij, potem „Do ekranu początkowego”. Obecne książki zostaną w Safari, aplikacja z ekranu ma osobną pamięć.'
          : 'W Safari dotknij Udostępnij, potem „Do ekranu początkowego”. Książki z Safari się tam nie przenoszą.',
      )
    : h('p', {}, h('strong', {}, 'Zainstaluj Kartkuj. '), 'Otworzy się na pełnym ekranie i będzie działać bez internetu.');
  slot.append(
    h(
      'aside',
      { class: 'hint' },
      text,
      canPromptInstall() &&
        h(
          'button',
          {
            type: 'button',
            class: 'button quiet',
            onclick: () => void promptInstall().catch(() => toast('Zainstaluj aplikację z menu przeglądarki.')),
          },
          'Zainstaluj',
        ),
      close,
    ),
  );
}
