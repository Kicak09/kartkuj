/**
 * Zdjęcia z aparatu zapisują się w tle, także wtedy, gdy ekran aparatu jest już zamknięty.
 * Kolejka żyje poza widokami, żeby galeria i eksport wiedziały, że książka nie jest jeszcze kompletna.
 */
const queues = new Map<string, { left: number; last: Promise<void> }>();
const listeners = new Set<() => void>();
const notify = (): void => listeners.forEach((listener) => listener());

/** Dokłada zapis na koniec kolejki książki. Zadanie samo obsługuje swoje błędy. */
export function enqueueSave(bookId: string, task: () => Promise<void>): void {
  const queue = queues.get(bookId) ?? { left: 0, last: Promise.resolve() };
  queues.set(bookId, queue);
  queue.left++;
  queue.last = queue.last.then(task).finally(() => {
    if (--queue.left === 0) queues.delete(bookId);
    notify();
  });
}

export const savesLeft = (bookId: string): number => queues.get(bookId)?.left ?? 0;

/** Czeka, aż wszystkie zrobione zdjęcia znajdą się w książce. */
export const allSaved = (bookId: string): Promise<void> => queues.get(bookId)?.last ?? Promise.resolve();

export function onSaved(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

window.addEventListener('beforeunload', (event) => {
  if (queues.size > 0) event.preventDefault();
});
