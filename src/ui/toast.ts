import { h, iconButton } from './dom';

interface ToastOptions {
  action?: { label: string; run: () => void };
  /** Ważny komunikat: zostaje pod nagłówkiem ekranu, dopóki użytkownik go nie zamknie. */
  sticky?: boolean;
  /** Dotyczy ekranu, na który aplikacja właśnie przechodzi, więc przeżywa jedną zmianę ekranu. */
  travels?: boolean;
  /** Dłuższa treść, więcej czasu na przeczytanie. */
  long?: boolean;
}

const region = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
/** Miejsce na ważne komunikaty. Każdy ekran wstawia je u siebie, więc niczego nie zasłaniają. */
export const noticeSlot = (): HTMLElement => h('div', { class: 'notices', role: 'status', 'aria-live': 'polite' });

const travelling = new WeakSet<Element>();
const messages = (): NodeListOf<HTMLElement> => document.querySelectorAll<HTMLElement>('.toast');

/** Komunikat należy do ekranu, na którym się pojawił, i znika razem z nim. */
export function clearNotes(keepSticky = false): void {
  messages().forEach((el) => {
    if (keepSticky && el.classList.contains('sticky')) return;
    if (!travelling.delete(el)) el.remove();
  });
}

/** Ustawia komunikat tuż nad dolnymi przyciskami (a poziomo obok nich), żeby żadnego nie zasłonił. */
export function place(): void {
  if (!region.isConnected || region.childElementCount === 0) return;
  region.style.right = region.style.bottom = '';
  const dock = [...document.querySelectorAll<HTMLElement>('#app [data-dock]')].filter((el) => el.offsetWidth > 0).at(-1);
  if (!dock) return;
  const box = dock.getBoundingClientRect();
  if (box.left > innerWidth * 0.3) region.style.right = `${innerWidth - box.left + 12}px`;
  else region.style.bottom = `${innerHeight - box.top + 10}px`;
}
window.addEventListener('resize', place);

export function toast(message: string, { action, sticky, travels, long }: ToastOptions = {}): void {
  // Ten sam komunikat nie pojawia się dwa razy, a zwykłe zastępują się nawzajem.
  messages().forEach((el) => {
    if (!el.classList.contains('sticky') || el.dataset.message === message) el.remove();
  });
  const el = h('div', { class: sticky ? 'toast sticky' : 'toast', 'data-message': message }, h('p', {}, message));
  if (travels) travelling.add(el);
  if (action) {
    el.append(
      h(
        'button',
        {
          type: 'button',
          onclick: () => {
            el.remove();
            action.run();
          },
        },
        action.label,
      ),
    );
  }
  const slot = sticky ? document.querySelector('.notices') : null;
  if (sticky) el.append(iconButton('close', 'Zamknij komunikat', () => el.remove()));
  if (slot) {
    if (slot.childElementCount > 1) slot.firstElementChild!.remove();
    slot.append(el);
    return;
  }
  if (!region.isConnected) document.body.append(region);
  region.append(el);
  place();
  if (!sticky) setTimeout(() => el.remove(), action || long ? 7000 : 3500);
}
