/**
 * Historia ekranów. Przycisk „wróć” cofa historię, zamiast dopisywać do niej kolejny wpis,
 * więc gest wstecz na telefonie zawsze prowadzi o jeden poziom wyżej, a nie do zamkniętego ekranu.
 * Okna i tryby (np. zaznaczanie) też mają swój wpis: gest wstecz zamyka najpierw je.
 */
interface Entry {
  /** Adres poprzedniego wpisu; null, gdy aplikacja zaczęła się od tego ekranu. */
  prev: string | null;
  /** Ile okien jest otwartych nad ekranem. */
  layers: number;
}

interface Layer {
  close: () => void;
  pushed: boolean;
}

let render: () => void = () => undefined;
let shown: string | null = null;
let layers: Layer[] = [];
/** Trwające history.back(): przeglądarka kończy je dopiero zdarzeniem popstate. */
let returning: Promise<void> | null = null;
let returned: () => void = () => undefined;

const entry = (): Entry => (history.state as Entry | null) ?? { prev: null, layers: 0 };

/** Ekran nad spodem przeszedł do innej strony, więc powrót ma pokazać właśnie ją. */
let moved: { from: string; to: string } | null = null;

export function returnTo(from: string, to: string): void {
  moved = { from, to };
}

function show(): void {
  if (shown === location.hash) return;
  if (moved?.from === location.hash) history.replaceState(entry(), '', moved.to);
  moved = null;
  shown = location.hash;
  render();
}

/** Zmiany historii idą po kolei; bez trwającego cofania od razu. */
function whenSettled(action: () => void): void {
  if (returning) void returning.then(() => whenSettled(action));
  else action();
}

function back(): void {
  returning = new Promise((resolve) => {
    // Zapas na przeglądarkę, która pominie zdarzenie: nawigacja nie może się zawiesić.
    const timer = setTimeout(() => returned(), 600);
    returned = () => {
      clearTimeout(timer);
      returning = null;
      returned = () => undefined;
      resolve();
    };
  });
  history.back();
}

/** Zamyka okna i tryby otwarte nad ekranem, od ostatniego. */
function closeLayers(): void {
  while (layers.length > 0) {
    const top = layers.pop()!;
    if (top.pushed) whenSettled(back);
    top.close();
  }
}

/** Otwiera ekran. `replace` zostawia tę samą głębokość, np. przy przejściu do sąsiedniej strony. */
export function go(hash: string, replace = false): void {
  closeLayers();
  whenSettled(() => {
    if (location.hash === hash) return show();
    if (replace) history.replaceState(entry(), '', hash);
    else history.pushState({ prev: location.hash, layers: 0 } satisfies Entry, '', hash);
    show();
  });
}

/** Wraca na ekran, z którego użytkownik przyszedł, jeśli należy do `parent`; w innym wypadku otwiera `parent`. */
export function leave(parent: string): void {
  closeLayers();
  whenSettled(() => {
    const { prev } = entry();
    if (prev !== null && (prev === parent || prev.startsWith(`${parent}/`))) back();
    else if (location.hash !== parent) {
      history.replaceState(entry(), '', parent);
      show();
    }
  });
}

/** Adres ekranu, z którego użytkownik tu przyszedł. */
export const previous = (): string | null => entry().prev;

/** Podmienia adres bez rysowania: ekran sam już pokazuje nową treść. */
export function rename(hash: string): void {
  whenSettled(() => {
    history.replaceState(entry(), '', hash);
    shown = hash;
  });
}

/** Zgłasza otwarte okno lub tryb. Zwraca funkcję do wywołania, gdy zamknie się samo. */
export function layer(close: () => void): () => void {
  const mine: Layer = { close, pushed: false };
  layers.push(mine);
  whenSettled(() => {
    if (!layers.includes(mine)) return;
    mine.pushed = true;
    history.pushState({ prev: entry().prev, layers: layers.indexOf(mine) + 1 } satisfies Entry, '');
  });
  return () => {
    if (!layers.includes(mine)) return;
    layers = layers.filter((other) => other !== mine);
    if (mine.pushed) whenSettled(back);
  };
}

export function startNav(route: () => void, resume: string | null): void {
  render = route;
  // Zimny start bez adresu (ikona na ekranie, zamknięta przeglądarka): wracamy do ostatniej książki.
  if (!location.hash) {
    history.replaceState({ prev: null, layers: 0 } satisfies Entry, '', '#/');
    if (resume) history.pushState({ prev: '#/', layers: 0 } satisfies Entry, '', resume);
  }
  window.addEventListener('popstate', () => {
    const { layers: open } = entry();
    if (returning) returned();
    // „Dalej” do okna, którego już nie ma: pusty wpis pomijamy.
    else if (open > layers.length) back();
    else {
      while (layers.length > open) {
        const top = layers.pop()!;
        top.close();
      }
    }
    show();
  });
  // Odświeżenie strony przy otwartym oknie: okna już nie ma, więc jego wpis też znika.
  if (entry().layers > 0) history.go(-entry().layers);
  show();
}
