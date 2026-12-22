export type QualityId = 'light' | 'standard' | 'high';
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
}

export interface ProcessedImage {
  master: Blob;
  thumb: Blob;
  width: number;
  height: number;
}
