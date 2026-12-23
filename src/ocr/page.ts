import type { Block, Line, Paragraph, Word } from 'tesseract.js';
import type { Box } from '../imaging/figures';
import type { TextPage } from '../imaging/tasks';
import { readImage } from './engine';

export interface Picture {
  image: Blob;
  width: number;
  height: number;
  /** Szerokość względem szerokości strony, 0-1. */
  share: number;
}
export type TextItem =
  | { kind: 'text'; text: string; heading: boolean }
  /** Rycina, zdjęcie lub tabela; `labels` to pewnie odczytane napisy, po jednym wierszu. */
  | { kind: 'figure'; picture: Picture; labels: string }
  /** Akapit, którego nie udało się wiarygodnie odczytać. */
  | { kind: 'unsure'; picture: Picture };

/** Poniżej tej pewności akapit zostaje obrazkiem zamiast zamienić się w przypadkowe znaki. */
const SURE = 62;
/** Napisy na rysunkach muszą być odczytane pewniej, bo nie ma przy nich zdania, które zdradzi błąd. */
const SURE_LABEL = 72;

export interface ReadPage {
  items: TextItem[];
  /** Średnia pewność odczytu tekstu 0-100; null = na stronie nie ma tekstu. */
  sure: number | null;
  /** Suma pewnie odczytanych znaków, do porównania dwóch wersji tej samej strony. */
  score: number;
  /** Coś przy bocznym brzegu zasłania stronę: palec albo cień. */
  covered: boolean;
}

export async function readPage(page: TextPage): Promise<ReadPage> {
  let blocks = await readImage(page.text);
  const allWords = wordsOf(blocks);
  if (countLetters(allWords) > 25 && confidence(allWords) < 45) {
    // Wkładka sfotografowana bokiem.
    const turned = await readTurned(page.text, 'page');
    if (turned && legibility(turned.blocks) > legibility(blocks) + 40) {
      blocks = turned.blocks;
      page = { ...page, text: turned.image, width: page.height, height: page.width, figures: [], soft: null };
    }
  }
  const placed: Array<{ box: Box; item: TextItem }> = [];
  const paragraphs = blocks.flatMap((block) => block.paragraphs ?? []);
  const usual = median(paragraphs.flatMap((p) => p.lines.flatMap((line) => line.words.map(() => line.rowAttributes.rowHeight))));
  const points = await findPoints(page.text, paragraphs.flatMap((p) => p.lines));
  for (const paragraph of paragraphs) {
    const words = paragraph.lines.flatMap((line) => line.words).filter((word) => word.text.trim());
    const letters = words.reduce((sum, word) => sum + word.text.length, 0);
    if (letters === 0) continue;
    const sure = confidence(words);
    const box: Box = paragraph.bbox;
    if (sure >= SURE) {
      const height = median(paragraph.lines.map((line) => line.rowAttributes.rowHeight));
      const heading = paragraph.lines.length <= 3 && height > usual * 1.22 && letters > 3;
      for (const part of splitList(paragraph, points)) {
        const text = joinLines(part);
        const last = placed.at(-1)?.item;
        if (text.length === 1 && !/\d/.test(text)) continue; // paproch odczytany jako litera
        // Akapit przerwany w pół zdania: OCR podzielił go na dwa bloki.
        const continues = last?.kind === 'text' && !last.heading && !heading && /^\p{Ll}/u.test(text);
        if (continues && /\p{L}-$/u.test(last.text)) last.text = last.text.slice(0, -1) + text;
        else if (continues && /[\p{L},]$/u.test(last.text)) last.text += ` ${text}`;
        else placed.push({ box, item: { kind: 'text', text, heading } });
      }
    } else if (letters >= 6 && box.y1 - box.y0 >= usual * 0.6) {
      placed.push({ box, item: { kind: 'unsure', picture: (await cut(page.text, [widen(box, page, usual * 0.4)], page.width))[0]! } });
    }
    // Pojedyncze niepewne znaki to paprochy i resztki cienia.
  }

  const { figures, soft } = page;
  if (soft && figures.length > 0) {
    const pictures = await cut(soft, figures, page.width);
    for (const [i, box] of figures.entries()) {
      let picture = pictures[i]!;
      let labels = labelRows(await readImage(picture.image, 'labels'));
      if (!labels && picture.height > picture.width) {
        // Szeroka tabela wydrukowana bokiem: obracamy ją, jeśli wtedy da się ją przeczytać.
        const turned = await readTurned(picture.image, 'labels');
        const found = turned && labelRows(turned.blocks);
        if (turned && found) {
          labels = found;
          picture = { image: turned.image, width: picture.height, height: picture.width, share: 0.8 };
        }
      }
      const item: TextItem = { kind: 'figure', picture, labels };
      // Zaraz za ostatnim akapitem, który leży nad ryciną.
      let at = 0;
      placed.forEach((other, k) => {
        const overlaps = other.box.x0 < box.x1 && other.box.x1 > box.x0;
        if (overlaps && (other.box.y0 + other.box.y1) / 2 < (box.y0 + box.y1) / 2) at = k + 1;
      });
      placed.splice(at, 0, { box, item });
    }
  }
  const words = wordsOf(blocks);
  return {
    items: placed.map(({ item }) => item),
    sure: countLetters(words) < 10 ? null : confidence(words),
    score: legibility(blocks),
    covered: figures.some(({ x0, x1 }) => x1 - x0 < page.width * 0.75 && (x0 < page.width * 0.045 || x1 > page.width * 0.955)),
  };
}

const wordsOf = (blocks: Block[]): Word[] =>
  blocks.flatMap((b) => b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words))).filter((word) => word.text.trim());
const countLetters = (words: Word[]): number => words.reduce((sum, word) => sum + word.text.length, 0);

/** Czyta obraz obrócony w lewo i w prawo; zwraca czytelniejszą wersję. */
async function readTurned(source: Blob, layout: 'page' | 'labels'): Promise<{ image: Blob; blocks: Block[] } | null> {
  let best: { image: Blob; blocks: Block[] } | null = null;
  for (const angle of [90, -90]) {
    const bitmap = await createImageBitmap(source);
    const image = await draw(bitmap.height, bitmap.width, (ctx) => {
      ctx.translate(bitmap.height / 2, bitmap.width / 2);
      ctx.rotate((angle * Math.PI) / 180);
      ctx.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
    });
    bitmap.close();
    const blocks = await readImage(image, layout);
    if (!best || legibility(blocks) > legibility(best.blocks)) best = { image, blocks };
  }
  return best && legibility(best.blocks) > 0 ? best : null;
}

/** Znaki, którymi OCR oddaje kropkę wypunktowania. */
const BULLET = /^[•·▪■●«»©®°*+]$/;

/**
 * Wiersze zaczynające się kropką wypunktowania. OCR często ją gubi albo czyta jako przypadkowy znak,
 * więc szukamy na obrazie małego, pełnego kształtu przed pierwszym słowem. Wartość: ile pierwszych słów to sama kropka.
 */
async function findPoints(image: Blob, lines: Line[]): Promise<Map<Line, number>> {
  const points = new Map<Line, number>();
  const bitmap = await createImageBitmap(image);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  for (const line of lines) {
    const height = line.rowAttributes.rowHeight;
    const first = line.words[0];
    if (!first || line.words.length < 2 || !(height > 8)) continue;
    const left = Math.max(0, Math.round(first.bbox.x0 - height * 2.2));
    const right = Math.min(canvas.width, Math.round(first.bbox.x0 + height * 1.6));
    // Sama wysokość liter pierwszych słów: ramka całego wiersza bywa powiększona przez paproch.
    const base = line.words[1]!.bbox;
    const top = Math.max(0, Math.round(Math.min(first.bbox.y0, base.y0)));
    const bottom = Math.min(canvas.height, Math.round(Math.max(first.bbox.y1, base.y1)));
    if (right - left < 8 || bottom - top < 8) continue;
    const dot = firstShape(ctx.getImageData(left, top, right - left, bottom - top));
    if (!dot) continue;
    const width = dot.x1 - dot.x0;
    const tall = dot.y1 - dot.y0;
    const middle = (dot.y0 + dot.y1) / 2 / (bottom - top);
    const round = width > tall * 0.65 && width < tall * 1.5 && dot.ink > width * tall * 0.62;
    const small = tall > height * 0.12 && tall < height * 0.5;
    if (round && small && middle > 0.25 && middle < 0.78 && dot.gap > height * 0.2) {
      const end = left + dot.x1;
      points.set(line, first.bbox.x0 < end && first.bbox.x1 < end + dot.gap * 0.9 ? 1 : 0);
    }
  }
  canvas.width = canvas.height = 0;
  // Inne znaki (gwiazdka, romb): jeden na stronie to raczej przypis, kilka to lista.
  const marked = lines.filter((line) => !points.has(line) && line.words.length > 1 && BULLET.test(line.words[0]!.text));
  if (marked.length + points.size >= 2) marked.forEach((line) => points.set(line, 1));
  return points;
}

/** Pierwszy od lewej kształt oddzielony pustymi kolumnami; `gap` to przerwa za nim. */
function firstShape({ data, width, height }: ImageData): (Box & { ink: number; gap: number }) | null {
  let shape: (Box & { ink: number }) | null = null;
  for (let x = 0; x < width; x++) {
    let ink = 0;
    let top = height;
    let bottom = 0;
    for (let y = 0; y < height; y++) {
      if (data[(y * width + x) * 4]! >= 140) continue;
      ink++;
      top = Math.min(top, y);
      bottom = y + 1;
    }
    if (ink > 0) {
      if (shape && x > shape.x1) return { ...shape, gap: x - shape.x1 };
      shape ??= { x0: x, y0: top, x1: x, y1: bottom, ink: 0 };
      shape = { x0: shape.x0, y0: Math.min(shape.y0, top), x1: x + 1, y1: Math.max(shape.y1, bottom), ink: shape.ink + ink };
    }
  }
  return null;
}

/** Każdy punkt listy to osobny akapit, a jego znak jest zawsze taki sam. */
function splitList(paragraph: Paragraph, points: Map<Line, number>): Paragraph[] {
  const parts: Paragraph[] = [];
  for (const line of paragraph.lines) {
    const skip = points.get(line);
    if (skip !== undefined || parts.length === 0) parts.push({ ...paragraph, lines: [] });
    parts.at(-1)!.lines.push(skip === undefined ? line : { ...line, words: [{ ...line.words[0]!, text: '•' }, ...line.words.slice(skip)] });
  }
  return parts;
}

const median = (values: number[]): number => values.sort((a, b) => a - b)[values.length >> 1] ?? 0;

function confidence(words: Word[]): number {
  let sum = 0;
  let count = 0;
  for (const { text, confidence: value } of words) {
    sum += value * text.length;
    count += text.length;
  }
  return count === 0 ? 0 : sum / count;
}

/** Suma pewnie odczytanych znaków. Znaki odczytane na chybił trafił obniżają wynik. */
export function legibility(blocks: Block[]): number {
  let sum = 0;
  for (const block of blocks) {
    for (const paragraph of block.paragraphs) {
      for (const line of paragraph.lines) for (const word of line.words) sum += (word.text.length * (word.confidence - 50)) / 50;
    }
  }
  return sum;
}

/** Ślad po końcu wiersza, na którym łącznik mógł zostać odczytany jako inny znak. */
const DOUBT = '\u2028';

/**
 * „zapano.” + „wać” na końcu i początku wiersza to przeniesiony wyraz, jeśli całe słowo „zapanować”
 * występuje gdzie indziej w książce. W innym wypadku zostaje to, co odczytał OCR.
 */
export function mendBreaks(pages: TextItem[][], vocabulary: Set<string>): TextItem[][] {
  return pages.map((items) =>
    items.map((item) => {
      if (item.kind !== 'text' || !item.text.includes(DOUBT)) return item;
      const text = item.text.replace(/(\p{L}+)([:.”"»])\u2028(\p{Ll}+)/gu, (_, head: string, sign: string, tail: string) =>
        vocabulary.has((head + tail).toLowerCase()) && !vocabulary.has(head.toLowerCase()) ? head + tail : `${head}${sign} ${tail}`,
      );
      return { ...item, text: text.replaceAll(DOUBT, ' ') };
    }),
  );
}

export function vocabularyOf(pages: TextItem[][]): Set<string> {
  const words = new Set<string>();
  for (const items of pages) {
    for (const item of items) {
      if (item.kind !== 'text') continue;
      // Połówki niepewnych przeniesień nie są dowodem na istnienie słowa.
      const text = item.text.replace(/\p{L}+[:.”"»]\u2028\p{Ll}+/gu, ' ');
      for (const word of text.match(/\p{L}+/gu) ?? []) words.add(word.toLowerCase());
    }
  }
  return words;
}

/** Skleja wiersze akapitu i wyrazy przeniesione do następnego wiersza. */
function joinLines({ lines }: Paragraph): string {
  let text = '';
  for (const line of lines) {
    const next = line.words.map((word) => word.text).join(' ').trim();
    if (!next) continue;
    if (/\p{L}[-¬‐]$/u.test(text) && /^\p{Ll}/u.test(next)) text = text.slice(0, -1) + next;
    else if (/\p{L}{2}[:.”"»]$/u.test(text) && /^\p{Ll}/u.test(next)) text += DOUBT + next;
    else text += (text && ' ') + next;
  }
  return text;
}

/** Napisy z rysunku lub tabeli w układzie wierszy; pusty tekst, gdy większość to przypadkowe znaki. */
function labelRows(blocks: Block[]): string {
  const words = blocks.flatMap((b) => b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words))).filter((word) => word.text.trim());
  const good = words.filter((word) => word.confidence >= SURE_LABEL && /[\p{L}\p{N}]/u.test(word.text));
  const count = (list: Word[]): number => list.reduce((sum, word) => sum + word.text.length, 0);
  if (count(good) < 3 || count(good) < count(words) * 0.6) return '';
  const rows: Word[][] = [];
  for (const word of good.sort((a, b) => a.bbox.y0 + a.bbox.y1 - b.bbox.y0 - b.bbox.y1)) {
    const row = rows.at(-1);
    const first = row?.[0]?.bbox;
    const middle = (word.bbox.y0 + word.bbox.y1) / 2;
    if (first && middle < first.y1 && middle > first.y0) row!.push(word);
    else rows.push([word]);
  }
  // Komórki: słowa rozdzielone szeroką przerwą.
  const lines = rows.map((row) => {
    const cells: Array<{ x0: number; x1: number; text: string }> = [];
    for (const { text, bbox } of row.sort((a, b) => a.bbox.x0 - b.bbox.x0)) {
      const last = cells.at(-1);
      if (last && bbox.x0 - last.x1 <= (bbox.y1 - bbox.y0) * 0.9) {
        last.text += ` ${text}`;
        last.x1 = bbox.x1;
      } else cells.push({ x0: bbox.x0, x1: bbox.x1, text });
    }
    return cells;
  });
  const columns: Array<{ x0: number; x1: number }> = [];
  for (const cell of lines.flat().sort((a, b) => a.x0 - b.x0)) {
    const last = columns.at(-1);
    if (last && cell.x0 < last.x1) last.x1 = Math.max(last.x1, cell.x1);
    else columns.push({ x0: cell.x0, x1: cell.x1 });
  }
  const isTable = lines.length >= 3 && columns.length >= 2 && lines.flat().length >= lines.length * columns.length * 0.7;
  return lines
    .map((cells) => {
      if (!isTable) return cells.map(({ text }) => text).join(' | ');
      // Brakująca komórka dostaje znak zapytania, żeby reszta wiersza nie przesunęła się o kolumnę.
      return columns.map(({ x0, x1 }) => cells.filter((c) => c.x0 < x1 && c.x1 > x0).map((c) => c.text).join(' ') || '?').join(' | ');
    })
    .join('\n');
}

const widen = ({ x0, y0, x1, y1 }: Box, page: { width: number; height: number }, by: number): Box => ({
  x0: Math.max(0, Math.round(x0 - by)),
  y0: Math.max(0, Math.round(y0 - by)),
  x1: Math.min(page.width, Math.round(x1 + by)),
  y1: Math.min(page.height, Math.round(y1 + by)),
});

async function cut(source: Blob, boxes: Box[], pageWidth: number): Promise<Picture[]> {
  const bitmap = await createImageBitmap(source);
  try {
    const pictures: Picture[] = [];
    for (const { x0, y0, x1, y1 } of boxes) {
      const width = x1 - x0;
      const height = y1 - y0;
      const image = await draw(width, height, (ctx) => ctx.drawImage(bitmap, -x0, -y0));
      pictures.push({ image, width, height, share: width / pageWidth });
    }
    return pictures;
  } finally {
    bitmap.close();
  }
}

async function draw(width: number, height: number, paint: (ctx: CanvasRenderingContext2D) => void): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  paint(canvas.getContext('2d')!);
  const image = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Za mało pamięci na wycięcie ryciny.'))), 'image/jpeg', 0.85),
  );
  canvas.width = canvas.height = 0;
  return image;
}
