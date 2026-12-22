import { h } from './dom';

interface ToastOptions {
  action?: { label: string; run: () => void };
  /** Zostaje na ekranie, dopóki użytkownik go nie zamknie. */
  sticky?: boolean;
}

const region = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });

/** Krótkie komunikaty dotyczą ekranu, z którego użytkownik właśnie wyszedł. */
export function clearNotes(): void {
  region.querySelectorAll('.toast.note').forEach((el) => el.remove());
}

export function toast(message: string, { action, sticky }: ToastOptions = {}): void {
  if (!region.isConnected) document.body.append(region);
  // Zwykłe komunikaty zastępują się nawzajem, przypięte zostają.
  region.querySelectorAll('.toast:not(.sticky)').forEach((el) => el.remove());
  const el = h('div', { class: sticky ? 'toast sticky' : action ? 'toast' : 'toast note' }, h('p', {}, message));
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
  if (sticky) el.append(h('button', { type: 'button', onclick: () => el.remove() }, 'Zamknij'));
  region.append(el);
  if (!sticky) setTimeout(() => el.remove(), action ? 9000 : 4500);
}
