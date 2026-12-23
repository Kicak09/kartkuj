import type { Naming } from './export/names';
import type { Split } from './export/plan';
import type { TextSettings } from './export/text-settings';
import type { TextItem } from './ocr/page';
import type { Filters, Output } from './imaging/filters';
import type { Outline } from './imaging/geometry';

export type QualityId = 'light' | 'standard' | 'high' | 'max';
export type Rotation = 0 | 90 | 180 | 270;
/** Co fotografujemy: jedną stronę czy całą rozkładówkę. */
export type CaptureMode = 'spread' | 'single';
export type PageLayout = 'auto' | CaptureMode;

/** Ustawienia zapisu mastera: neutralnego obrazu, z którego później powstają wszystkie warianty filtrów. */
export interface MasterProfile {
  longEdge: number;
  /** Docelowa waga pliku; jakość JPEG jest dobierana tak, żeby się w niej zmieścić. */
  targetBytes: number;
  startQuality: number;
  minQuality: number;
}

/** Stan trwającego dodawania. Zostaje w bazie tylko wtedy, gdy coś je przerwało. */
export interface ImportMark {
  done: number;
  total: number;
  lastName: string;
}

export interface Book {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  quality: QualityId;
  capture: CaptureMode;
  /** Strony książki, nie zdjęcia: rozkładówka liczy się za dwie. */
  pageCount: number;
  bytes: number;
  trashCount: number;
  trashBytes: number;
  importing: ImportMark | null;
  filters: Filters;
  output: Output;
  split: Split;
  naming: Naming;
  /** Części oznaczone jako wysłane do modelu, zapisane jako zakresy stron "1-30". */
  sent: string[];
  /** Co eksportujemy: zdjęcia stron czy rozpoznany tekst. */
  content: 'photos' | 'text';
  text: TextSettings;
}

export type Shelf = 'live' | 'trash';

/** Metadane jednego zdjęcia (strony lub rozkładówki). Obrazy leżą w osobnych magazynach, więc lista 600 stron waży tylko kilkadziesiąt KB. */
export interface PageMeta {
  id: string;
  bookId: string;
  shelf: Shelf;
  /** Liczba zmiennoprzecinkowa: przeniesienie strony zmienia jeden rekord, a nie całą książkę. */
  order: number;
  createdAt: number;
  width: number;
  height: number;
  /** Master + miniatura. */
  bytes: number;
  rotation: Rotation;
  layout: PageLayout;
  sourceName: string;
  /** Ręcznie poprawione rogi i grzbiet; null = wykrywaj automatycznie. */
  outline: Outline | null;
  /** Ustawienia filtrów tylko dla tego zdjęcia; null = jak cała książka. */
  filters: Filters | null;
  /** Nowa część PDF-a: 1 = od pierwszej strony zdjęcia, 2 = od prawej strony rozkładówki, 3 = obie. */
  cuts: number;
  /** Ponowne zdjęcie strony, która już jest w książce: czeka na dopasowanie. */
  retake: boolean;
}

/** Gotowa, przefiltrowana strona zapisana na czas eksportu. */
export interface RenderInfo {
  /** `${pageId}:${side}` */
  id: string;
  bookId: string;
  pageId: string;
  side: 0 | 1;
  /** Skrót ustawień, z którymi powstała. */
  key: string;
  bytes: number;
  width: number;
  height: number;
}

/** Rozpoznana treść jednej strony, razem z wyciętymi rycinami. */
export interface TextRecord {
  /** `${pageId}:${side}` */
  id: string;
  bookId: string;
  pageId: string;
  side: 0 | 1;
  key: string;
  items: TextItem[];
  /** Odczyt jest niepewny albo coś zasłania stronę: warto zrobić zdjęcie jeszcze raz. */
  doubtful: boolean;
}

export interface ProcessedImage {
  master: Blob;
  thumb: Blob;
  width: number;
  height: number;
}
