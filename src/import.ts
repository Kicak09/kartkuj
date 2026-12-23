import { addPage, clearImportMark } from './db';
import { keepAwake } from './device';
import { processImage } from './imaging/client';
import { QUALITY } from './quality';
import { spreadProfile } from './spread';
import type { Book } from './types';
import { errorText } from './util';

export interface Progress {
  done: number;
  total: number;
}
export interface ImportResult {
  added: number;
  failed: string[];
  /** Powód zatrzymania przed końcem (brak miejsca, przerwanie przez użytkownika). */
  stopped: string | null;
}

type Source = { name: string; load: () => Blob | Promise<ImageBitmap> };

/**
 * Jedna strona naraz: przetwórz, zapisz, zapomnij. Zużycie RAM nie zależy od liczby zdjęć,
 * a po przerwaniu w książce zostaje wszystko, co zdążyło się zapisać.
 */
async function addAll(
  book: Book,
  sources: Source[],
  onProgress: (progress: Progress) => void,
  signal: AbortSignal,
  retake = false,
): Promise<ImportResult> {
  const { profile: single } = QUALITY[book.quality];
  const profile = book.capture === 'spread' ? spreadProfile(single) : single;
  const result: ImportResult = { added: 0, failed: [], stopped: null };
  const release = keepAwake();
  const total = sources.length;
  try {
    for (let i = 0; i < total; i++) {
      if (signal.aborted) {
        result.stopped = 'Dodawanie przerwane.';
        break;
      }
      const source = sources[i]!;
      try {
        const image = await processImage(await source.load(), profile);
        await addPage(book.id, image, source.name, { done: i + 1, total, lastName: source.name }, null, retake);
        result.added++;
      } catch (error) {
        if (error instanceof DOMException && error.name === 'QuotaExceededError') {
          result.stopped = errorText(error);
          break;
        }
        console.warn(source.name, error);
        result.failed.push(source.name);
      }
      onProgress({ done: i + 1, total });
    }
  } finally {
    release();
    await clearImportMark(book.id).catch(() => undefined);
  }
  return result;
}

const byName = new Intl.Collator('pl', { numeric: true, sensitivity: 'base' });

/** Numery w nazwach (IMG_0999, IMG_1000) wyznaczają kolejność; przy powtórzonych nazwach zostaje kolejność wyboru. */
function inOrder(files: File[]): File[] {
  const distinct = new Set(files.map((f) => f.name)).size === files.length;
  return distinct ? [...files].sort((a, b) => byName.compare(a.name, b.name)) : files;
}

export const importFiles = (
  book: Book,
  files: File[],
  onProgress: (progress: Progress) => void,
  signal: AbortSignal,
  retake = false,
): Promise<ImportResult> =>
  addAll(
    book,
    inOrder(files).map((file) => ({ name: file.name, load: () => file })),
    onProgress,
    signal,
    retake,
  );

/** Sztuczne strony z polskim tekstem: test dużej sesji bez fotografowania setek kartek. */
export const addTestPages = (
  book: Book,
  pageCount: number,
  onProgress: (progress: Progress) => void,
  signal: AbortSignal,
): Promise<ImportResult> => {
  const perPhoto = book.capture === 'spread' ? 2 : 1;
  const first = book.pageCount + 1;
  return addAll(
    book,
    Array.from({ length: Math.ceil(pageCount / perPhoto) }, (_, i) => {
      const number = first + i * perPhoto;
      return { name: `Test ${number}`, load: () => drawTestPhoto(number, perPhoto) };
    }),
    onProgress,
    signal,
  );
};

const SENTENCES = [
  'Źdźbła trawy gięły się pod ciężarem rosy, a mgła powoli odsłaniała łąkę.',
  'Każdą kartkę należy docisnąć, żeby wiersze tekstu pozostały równe.',
  'W późniejszych rozdziałach wracamy do pojęć, które tu tylko zaznaczono.',
  'Pięćdziesiąt sześć ksiąg stało na półce, lecz żadna nie miała już okładki.',
  'Następny przykład pokazuje, jak drobna różnica światła zmienia czytelność.',
  'Można też zacząć od końca i dopiero później wrócić do wstępu.',
];

const PAGE = { width: 1650, height: 2200 };

function drawTestPhoto(number: number, perPhoto: 1 | 2): Promise<ImageBitmap> {
  const canvas = document.createElement('canvas');
  canvas.width = PAGE.width * perPhoto;
  canvas.height = PAGE.height;
  const ctx = canvas.getContext('2d')!;
  for (let i = 0; i < perPhoto; i++) {
    ctx.save();
    ctx.translate(PAGE.width * i, 0);
    // Na lewej stronie rozkładówki cień grzbietu pada z prawej.
    drawTestPage(ctx, number + i, perPhoto === 2 && i === 0);
    ctx.restore();
  }
  return createImageBitmap(canvas).finally(() => {
    canvas.width = canvas.height = 0;
  });
}

function drawTestPage(ctx: CanvasRenderingContext2D, number: number, spineOnRight: boolean): void {
  const { width, height } = PAGE;
  const paper = spineOnRight ? ctx.createLinearGradient(width, 0, 0, 400) : ctx.createLinearGradient(0, 0, width, 400);
  paper.addColorStop(0, '#a89f88');
  paper.addColorStop(0.03, '#cfc8b4');
  paper.addColorStop(0.12, '#efe9da');
  paper.addColorStop(1, '#f6f1e4');
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#26221d';
  let y = 230;
  const line = (text: string, size: number, step: number): void => {
    ctx.font = `${size}px Georgia, serif`;
    let row = '';
    for (const word of text.split(' ')) {
      if (ctx.measureText(`${row} ${word}`).width > 1270) {
        ctx.fillText(row, 190, y);
        y += step;
        row = word;
      } else row = row ? `${row} ${word}` : word;
    }
    ctx.fillText(row, 190, y);
    y += step;
  };
  if (number % 20 === 1) {
    y = 420;
    line(`Rozdział ${Math.ceil(number / 20)}`, 84, 150);
  }
  for (let i = 0; y < 1780; i++) {
    line([0, 1, 2, 3].map((k) => SENTENCES[(number * 5 + i * 3 + k) % SENTENCES.length]).join(' '), 38, 58);
    y += 20;
  }
  ctx.fillRect(190, 1920, 380, 3);
  y = 1960;
  line(`${number}. Przypis drobnym drukiem: ą ć ę ł ń ó ś ź ż, Ą Ć Ę Ł Ń Ó Ś Ź Ż.`, 25, 36);
  ctx.font = '40px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.fillText(String(number), 825, 2110);
}
