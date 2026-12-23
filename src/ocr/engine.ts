import type { Worker as Tesseract, Block } from 'tesseract.js';

export type Language = 'pol' | 'eng' | 'pol+eng';
export const LANGUAGES: Array<{ id: Language; label: string }> = [
  { id: 'pol', label: 'Polski' },
  { id: 'eng', label: 'Angielski' },
  { id: 'pol+eng', label: 'Oba' },
];

let engine: { language: Language; worker: Promise<Tesseract> } | null = null;

async function start(language: Language): Promise<Tesseract> {
  const { createWorker, OEM } = (await import('tesseract.js')).default;
  const base = new URL('ocr/', document.baseURI).href;
  const worker = await createWorker(language.split('+'), OEM.LSTM_ONLY, {
    workerPath: `${base}worker.min.js`,
    corePath: base,
    langPath: base,
    // Pliki trzyma Service Worker (sw.js), więc druga kopia w IndexedDB jest zbędna.
    cacheMethod: 'none',
    workerBlobURL: false,
    errorHandler: () => undefined,
  });
  await worker.setParameters({ user_defined_dpi: '300' });
  return worker;
}

/** Uruchamia silnik; za pierwszym razem pobiera go z sieci (ok. 7 MB), potem działa bez internetu. */
export async function loadEngine(language: Language): Promise<void> {
  if (engine?.language === language) return void (await engine.worker);
  await stopEngine();
  const worker = start(language);
  engine = { language, worker };
  try {
    await worker;
  } catch {
    engine = null;
    throw new Error(
      navigator.onLine
        ? 'Nie udało się uruchomić rozpoznawania tekstu. Spróbuj jeszcze raz.'
        : 'Rozpoznawanie tekstu trzeba raz pobrać z internetu (ok. 7 MB). Połącz się z siecią i spróbuj ponownie.',
    );
  }
}

/** Oddaje pamięć silnika (na telefonie to ponad 100 MB). */
export async function stopEngine(): Promise<void> {
  const old = engine;
  engine = null;
  await old?.worker.then((worker) => worker.terminate()).catch(() => undefined);
}

/** `labels`: rozrzucone napisy na rysunku lub w tabeli zamiast zwykłej kolumny tekstu. */
export async function readImage(image: Blob, layout: 'page' | 'labels' = 'page'): Promise<Block[]> {
  if (!engine) throw new Error('Rozpoznawanie tekstu nie jest uruchomione.');
  const worker = await engine.worker;
  const options = { tessedit_pageseg_mode: layout === 'page' ? '3' : '11' } as object;
  const { data } = await worker.recognize(image, options, { blocks: true, text: false });
  return data.blocks ?? [];
}
