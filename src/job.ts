import type { ImportResult, Progress } from './import';
import type { Book } from './types';
import { toast } from './ui/toast';
import { errorText, photosText, plural } from './util';

/** Dodawanie zdjęć żyje poza widokami: wyjście z książki go nie przerywa. Naraz trwa najwyżej jedno. */
export interface Job extends Progress {
  bookId: string;
  stop(): void;
}

export type Task = (book: Book, onProgress: (progress: Progress) => void, signal: AbortSignal) => Promise<ImportResult>;

let job: Job | null = null;
const listeners = new Set<(job: Job | null) => void>();
const notify = (): void => listeners.forEach((listener) => listener(job));

export const currentJob = (): Job | null => job;

export function onJobChange(listener: (job: Job | null) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export async function startJob(book: Book, task: Task): Promise<void> {
  if (job) {
    toast('Trwa już dodawanie zdjęć. Poczekaj na koniec albo je przerwij.');
    return;
  }
  const controller = new AbortController();
  job = { bookId: book.id, done: 0, total: 0, stop: () => controller.abort() };
  notify();
  try {
    const { added, failed, stopped } = await task(
      book,
      (progress) => {
        if (job) Object.assign(job, progress);
        notify();
      },
      controller.signal,
    );
    const lines = [stopped, `Dodano ${photosText(added)}.`];
    if (failed.length > 0) {
      const names = failed.slice(0, 3).join(', ') + (failed.length > 3 ? ' i inne' : '');
      lines.push(`Nie udało się odczytać ${plural(failed.length, 'pliku', 'plików', 'plików')}: ${names}.`);
    }
    toast(lines.filter(Boolean).join(' '), {
      sticky: failed.length > 0 || (stopped !== null && !controller.signal.aborted),
    });
  } catch (error) {
    toast(errorText(error), { sticky: true });
  } finally {
    job = null;
    notify();
  }
}

window.addEventListener('beforeunload', (event) => {
  if (job) event.preventDefault();
});
