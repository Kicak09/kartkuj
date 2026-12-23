import { toast } from './ui/toast';

interface InstallPrompt extends Event {
  prompt(): Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let installPrompt: InstallPrompt | null = null;
const listeners = new Set<() => void>();

export const canPromptInstall = (): boolean => installPrompt !== null;

export function onInstallChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export async function promptInstall(): Promise<void> {
  const prompt = installPrompt;
  installPrompt = null;
  await prompt?.prompt();
  listeners.forEach((listener) => listener());
}

let waiting: ServiceWorker | null = null;

/** Nowa wersja czeka na spokojną chwilę: pasek jest tylko na półce i w galerii, nigdy w aparacie ani podczas eksportu. */
export function offerUpdate(): void {
  const worker = waiting;
  if (!worker || !/^#\/(ksiazka\/[^/]+)?$/.test(location.hash)) return;
  toast('Jest nowa wersja aplikacji.', {
    sticky: true,
    action: {
      label: 'Odśwież',
      run: () => {
        navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
        worker.postMessage('SKIP_WAITING');
      },
    },
  });
}

export function startPwa(): void {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    installPrompt = event as InstallPrompt;
    listeners.forEach((listener) => listener());
  });
  window.addEventListener('appinstalled', () => {
    installPrompt = null;
    listeners.forEach((listener) => listener());
  });
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    window.addEventListener('load', () => void register());
  }
}

async function register(): Promise<void> {
  try {
    const registration = await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });
    const offer = (worker: ServiceWorker): void => {
      waiting = worker;
      offerUpdate();
    };
    if (registration.waiting && navigator.serviceWorker.controller) offer(registration.waiting);
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      worker?.addEventListener('statechange', () => {
        // Bez kontrolera to pierwsza instalacja, a nie aktualizacja.
        if (worker.state === 'installed' && navigator.serviceWorker.controller) offer(worker);
      });
    });
  } catch (error) {
    console.warn('Tryb offline niedostępny:', error);
  }
}
