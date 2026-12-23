import '@fontsource-variable/literata/wght.css';
import './styles.css';
import { startPwa } from './pwa';
import { readPlace, writePlace } from './resume';
import { bookView, type BookView } from './ui/book';
import { cameraView } from './ui/camera';
import { h } from './ui/dom';
import { exportView } from './ui/export';
import { homeView } from './ui/home';
import { splitPdfView } from './ui/split-pdf';
import { studioView } from './ui/studio';
import { clearNotes, toast } from './ui/toast';
import type { View } from './ui/view';
import { errorText } from './util';

const root = document.getElementById('app')!;
let view: View | null = null;
/** Otwarty widok książki: zmiana podglądanej strony nie buduje galerii od nowa. */
let openBook: { id: string; view: BookView } | null = null;

function go(hash: string, replace = false): void {
  if (location.hash === hash) return;
  if (replace) {
    history.replaceState(null, '', hash);
    void route();
  } else location.hash = hash;
}

function mount(next: View): Promise<void> {
  clearNotes();
  view?.destroy();
  view = next;
  root.replaceChildren(next.element);
  return next.refresh();
}

async function route(): Promise<void> {
  const [, section, bookId, part, pageId] = location.hash.split('/');
  try {
    if (section === 'ksiazka' && bookId && !['aparat', 'filtry', 'pdf'].includes(part ?? '')) {
      if (openBook?.id !== bookId) {
        const next = bookView(bookId, go);
        openBook = { id: bookId, view: next };
        next.openPage(part || null);
        await mount(next);
      } else openBook.view.openPage(part || null);
      return;
    }
    openBook = null;
    if (section === 'ksiazka' && bookId) {
      if (part === 'aparat') await mount(cameraView(bookId, go, pageId === 'ponownie'));
      else if (part === 'pdf') await mount(exportView(bookId, go));
      else await mount(studioView(bookId, pageId || null, go));
      return;
    }
    writePlace(null);
    document.title = 'Kartkuj';
    await mount(section === 'rozdziel' ? splitPdfView(go) : homeView(go));
  } catch (error) {
    showFailure(error);
  }
}

function showFailure(error: unknown): void {
  root.replaceChildren(
    h(
      'main',
      { class: 'failure' },
      h('h1', {}, 'Nie udało się otworzyć bazy książek'),
      h('p', {}, errorText(error)),
      h('p', {}, 'Jeśli to okno prywatne, otwórz Kartkuj w zwykłym. W innym wypadku wczytaj stronę ponownie: zapisane strony są nadal na urządzeniu.'),
      h('button', { type: 'button', class: 'button primary', onclick: () => location.reload() }, 'Wczytaj ponownie'),
    ),
  );
}

window.addEventListener('hashchange', () => void route());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void view?.refresh().catch((error) => toast(errorText(error)));
});

startPwa();
// Zimny start bez adresu (ikona na ekranie, zamknięta przeglądarka): wracamy do ostatniej książki.
const place = readPlace();
if (!location.hash && place) {
  history.replaceState(null, '', '#/');
  history.pushState(null, '', `#/ksiazka/${place.bookId}`);
}
void route();
