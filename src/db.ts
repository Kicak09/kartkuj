import { pagesOn } from './spread';
import type {
  Book,
  CaptureMode,
  ImportMark,
  PageMeta,
  ProcessedImage,
  QualityId,
  Rotation,
  Shelf,
} from './types';
import { newId } from './util';

const DB_NAME = 'kartkuj';
const DB_VERSION = 1;
const ORDER_STEP = 1024;

type StoreName = 'books' | 'pages' | 'masters' | 'thumbs';
/** Blob w normalnych warunkach; ArrayBuffer tam, gdzie WebKit nie potrafi zapisać Bloba (np. tryb prywatny). */
type StoredImage = Blob | { buffer: ArrayBuffer; type: string };

let connection: Promise<IDBDatabase> | null = null;
let storeAsBuffers = false;

function open(): Promise<IDBDatabase> {
  connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('books', { keyPath: 'id' });
      const pages = db.createObjectStore('pages', { keyPath: 'id' });
      pages.createIndex('byPosition', ['bookId', 'shelf', 'order']);
      db.createObjectStore('masters');
      db.createObjectStore('thumbs');
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      db.onclose = () => (connection = null);
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch((error: unknown) => {
    connection = null;
    throw error;
  });
  return connection;
}

const wrap = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

/** iOS potrafi zerwać połączenie z bazą po dłuższym pobycie aplikacji w tle. */
function isLostConnection(error: unknown): boolean {
  if (!(error instanceof DOMException)) return false;
  return error.name === 'InvalidStateError' || (error.name === 'UnknownError' && /connection|lost/i.test(error.message));
}

async function runOnce<T>(
  stores: StoreName[],
  mode: IDBTransactionMode,
  body: (tx: IDBTransaction) => Promise<T>,
): Promise<T> {
  const db = await open();
  // 'strict': transakcja jest potwierdzona dopiero po zrzuceniu danych na dysk.
  const tx = db.transaction(stores, mode, mode === 'readwrite' ? { durability: 'strict' } : undefined);
  const finished = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new DOMException('Zapis w bazie został przerwany.', 'AbortError'));
  });
  finished.catch(() => undefined);
  let result: T;
  try {
    result = await body(tx);
  } catch (error) {
    try {
      tx.abort();
    } catch {
      /* transakcja już zakończona */
    }
    throw tx.error ?? error;
  }
  await finished;
  return result;
}

async function run<T>(
  stores: StoreName[],
  mode: IDBTransactionMode,
  body: (tx: IDBTransaction) => Promise<T>,
): Promise<T> {
  try {
    return await runOnce(stores, mode, body);
  } catch (error) {
    if (!isLostConnection(error)) throw error;
    connection = null;
    return runOnce(stores, mode, body);
  }
}

const shelfRange = (bookId: string, shelf: Shelf): IDBKeyRange =>
  IDBKeyRange.bound([bookId, shelf, -Infinity], [bookId, shelf, Infinity]);

const readShelf = (tx: IDBTransaction, bookId: string, shelf: Shelf): Promise<PageMeta[]> =>
  wrap(tx.objectStore('pages').index('byPosition').getAll(shelfRange(bookId, shelf)) as IDBRequest<PageMeta[]>);

async function requireBook(tx: IDBTransaction, id: string): Promise<Book> {
  const book = (await wrap(tx.objectStore('books').get(id))) as Book | undefined;
  if (!book) throw new Error('Ta książka została usunięta.');
  return book;
}

async function lastOrder(tx: IDBTransaction, bookId: string): Promise<number> {
  const index = tx.objectStore('pages').index('byPosition');
  let max = 0;
  for (const shelf of ['live', 'trash'] as const) {
    const cursor = await wrap(index.openCursor(shelfRange(bookId, shelf), 'prev'));
    if (cursor) max = Math.max(max, (cursor.value as PageMeta).order);
  }
  return max;
}

/* ---------- Książki ---------- */

export async function createBook(title: string, quality: QualityId, capture: CaptureMode): Promise<Book> {
  const now = Date.now();
  const book: Book = {
    id: newId(),
    title,
    quality,
    capture,
    createdAt: now,
    updatedAt: now,
    pageCount: 0,
    bytes: 0,
    trashCount: 0,
    trashBytes: 0,
    importing: null,
  };
  await run(['books'], 'readwrite', async (tx) => void tx.objectStore('books').add(book));
  return book;
}

export async function listBooks(): Promise<Book[]> {
  const books = await run(['books'], 'readonly', (tx) => wrap(tx.objectStore('books').getAll() as IDBRequest<Book[]>));
  return books.sort((a, b) => b.updatedAt - a.updatedAt);
}

export const getBook = (id: string): Promise<Book | undefined> =>
  run(['books'], 'readonly', (tx) => wrap(tx.objectStore('books').get(id) as IDBRequest<Book | undefined>));

export const updateBook = (id: string, change: Partial<Pick<Book, 'title' | 'quality' | 'capture'>>): Promise<void> =>
  run(['books'], 'readwrite', async (tx) => {
    const book = await requireBook(tx, id);
    tx.objectStore('books').put({ ...book, ...change, updatedAt: Date.now() });
  });

export const clearImportMark = (id: string): Promise<void> =>
  run(['books'], 'readwrite', async (tx) => {
    const book = await requireBook(tx, id);
    tx.objectStore('books').put({ ...book, importing: null });
  });

export const deleteBook = (id: string): Promise<void> =>
  run(['books', 'pages', 'masters', 'thumbs'], 'readwrite', async (tx) => {
    for (const shelf of ['live', 'trash'] as const) {
      const keys = await wrap(tx.objectStore('pages').index('byPosition').getAllKeys(shelfRange(id, shelf)));
      eraseImages(tx, keys);
    }
    tx.objectStore('books').delete(id);
  });

/* ---------- Strony ---------- */

export const listPages = (bookId: string): Promise<PageMeta[]> =>
  run(['pages'], 'readonly', (tx) => readShelf(tx, bookId, 'live'));

const isBlobStorageError = (error: unknown): boolean =>
  error instanceof DOMException && (error.name === 'DataCloneError' || /blob/i.test(error.message));

async function toStored(blob: Blob): Promise<StoredImage> {
  return storeAsBuffers ? { buffer: await blob.arrayBuffer(), type: blob.type } : blob;
}

function fromStored(value: StoredImage | undefined): Blob | undefined {
  if (!value || value instanceof Blob) return value;
  return new Blob([value.buffer], { type: value.type });
}

/**
 * Zapisuje obraz, miniaturę, metadane, liczniki i postęp dodawania w jednej transakcji: albo wszystko, albo nic.
 * Dzięki temu po nagłym zamknięciu aplikacji wiadomo dokładnie, które zdjęcie zapisało się jako ostatnie.
 */
export async function addPage(
  bookId: string,
  image: ProcessedImage,
  sourceName: string,
  importing: ImportMark | null = null,
): Promise<PageMeta> {
  const page: PageMeta = {
    id: newId(),
    bookId,
    shelf: 'live',
    order: 0,
    createdAt: Date.now(),
    width: image.width,
    height: image.height,
    bytes: image.master.size + image.thumb.size,
    rotation: 0,
    layout: 'single',
    sourceName,
  };
  const save = async (): Promise<PageMeta> => {
    const master = await toStored(image.master);
    const thumb = await toStored(image.thumb);
    return run(['books', 'pages', 'masters', 'thumbs'], 'readwrite', async (tx) => {
      const book = await requireBook(tx, bookId);
      const existing = (await wrap(tx.objectStore('pages').get(page.id))) as PageMeta | undefined;
      if (existing) return existing; // ponowienie po zerwanym połączeniu
      // Rozstrzyga kształt zdjęcia, więc pionowe zdjęcie okładki w książce z rozkładówkami liczy się za jedną stronę.
      page.layout = book.capture === 'spread' ? 'auto' : 'single';
      page.order = (await lastOrder(tx, bookId)) + ORDER_STEP;
      tx.objectStore('masters').put(master, page.id);
      tx.objectStore('thumbs').put(thumb, page.id);
      tx.objectStore('pages').put(page);
      book.pageCount += pagesOn(page);
      book.bytes += page.bytes;
      book.updatedAt = Date.now();
      book.importing = importing;
      tx.objectStore('books').put(book);
      return page;
    });
  };
  try {
    return await save();
  } catch (error) {
    if (storeAsBuffers || !isBlobStorageError(error)) throw error;
    storeAsBuffers = true;
    return save();
  }
}

export const getMaster = async (pageId: string): Promise<Blob | undefined> =>
  fromStored(
    await run(['masters'], 'readonly', (tx) =>
      wrap(tx.objectStore('masters').get(pageId) as IDBRequest<StoredImage | undefined>),
    ),
  );

export async function getThumbs(pageIds: string[]): Promise<Map<string, Blob>> {
  const values = await run(['thumbs'], 'readonly', (tx) =>
    Promise.all(pageIds.map((id) => wrap(tx.objectStore('thumbs').get(id) as IDBRequest<StoredImage | undefined>))),
  );
  const result = new Map<string, Blob>();
  values.forEach((value, i) => {
    const blob = fromStored(value);
    if (blob) result.set(pageIds[i]!, blob);
  });
  return result;
}

/** Zmienia opis zdjęć (nigdy same obrazy) i poprawia liczbę stron książki. */
const editPages = (bookId: string, pageIds: string[], edit: (page: PageMeta) => PageMeta): Promise<void> =>
  run(['books', 'pages'], 'readwrite', async (tx) => {
    const store = tx.objectStore('pages');
    const book = await requireBook(tx, bookId);
    for (const id of pageIds) {
      const page = (await wrap(store.get(id))) as PageMeta | undefined;
      if (!page || page.shelf !== 'live') continue;
      const next = edit(page);
      book.pageCount += pagesOn(next) - pagesOn(page);
      store.put(next);
    }
    tx.objectStore('books').put({ ...book, updatedAt: Date.now() });
  });

export const rotatePages = (bookId: string, pageIds: string[], by: 90 | 180 | 270): Promise<void> =>
  editPages(bookId, pageIds, (page) => ({ ...page, rotation: ((page.rotation + by) % 360) as Rotation }));

export const setLayout = (bookId: string, pageIds: string[], layout: CaptureMode): Promise<void> =>
  editPages(bookId, pageIds, (page) => ({ ...page, layout }));

/* ---------- Kolejność ---------- */

export type OrderSnapshot = Array<[id: string, order: number]>;

/**
 * Przenosi strony (z zachowaniem ich wzajemnej kolejności) przed stronę `beforeId`; null = na koniec.
 * Zwraca poprzednie pozycje zmienionych stron, potrzebne do cofnięcia.
 */
export const movePages = (bookId: string, pageIds: string[], beforeId: string | null): Promise<OrderSnapshot> =>
  run(['books', 'pages'], 'readwrite', async (tx) => {
    const store = tx.objectStore('pages');
    const live = await readShelf(tx, bookId, 'live');
    const moving = new Set(pageIds);
    // Cel należy do zaznaczenia: kotwiczymy na pierwszej niezaznaczonej stronie za nim.
    let anchor = beforeId === null ? -1 : live.findIndex((p) => p.id === beforeId);
    while (anchor >= 0 && anchor < live.length && moving.has(live[anchor]!.id)) anchor++;
    const anchorId = anchor >= 0 ? live[anchor]?.id : undefined;

    const block = live.filter((p) => moving.has(p.id));
    const rest = live.filter((p) => !moving.has(p.id));
    if (block.length === 0) return [];
    const at = anchorId === undefined ? rest.length : rest.findIndex((p) => p.id === anchorId);
    const low = rest[at - 1]?.order;
    const high = rest[at]?.order;
    const from = low ?? (high ?? 0) - ORDER_STEP * (block.length + 1);
    const to = high ?? (low ?? 0) + ORDER_STEP * (block.length + 1);
    const step = (to - from) / (block.length + 1);

    let snapshot: OrderSnapshot;
    if (step > 1e-6) {
      snapshot = block.map((p) => [p.id, p.order]);
      block.forEach((page, i) => store.put({ ...page, order: from + step * (i + 1) }));
    } else {
      // Skończyło się miejsce między sąsiadami: numerujemy od nowa, razem z koszem,
      // żeby przywrócone strony wróciły na swoje miejsce.
      const everything = [...live, ...(await readShelf(tx, bookId, 'trash'))].sort((a, b) => a.order - b.order);
      snapshot = everything.map((p) => [p.id, p.order]);
      const others = everything.filter((p) => !moving.has(p.id));
      const slot = anchorId === undefined ? others.length : others.findIndex((p) => p.id === anchorId);
      others.splice(slot, 0, ...block);
      others.forEach((page, i) => store.put({ ...page, order: (i + 1) * ORDER_STEP }));
    }
    const book = await requireBook(tx, bookId);
    tx.objectStore('books').put({ ...book, updatedAt: Date.now() });
    return snapshot;
  });

export const restoreOrder = (snapshot: OrderSnapshot): Promise<void> =>
  run(['pages'], 'readwrite', async (tx) => {
    const store = tx.objectStore('pages');
    for (const [id, order] of snapshot) {
      const page = (await wrap(store.get(id))) as PageMeta | undefined;
      if (page) store.put({ ...page, order });
    }
  });

/* ---------- Kosz ---------- */

/** Przenosi strony między książką a jej koszem i pilnuje liczników. Bez `pageIds`: cała półka. */
const shift = (bookId: string, to: Shelf, pageIds?: string[]): Promise<void> =>
  run(['books', 'pages'], 'readwrite', async (tx) => {
    const store = tx.objectStore('pages');
    const book = await requireBook(tx, bookId);
    const wanted = pageIds && new Set(pageIds);
    const source = await readShelf(tx, bookId, to === 'trash' ? 'live' : 'trash');
    const sign = to === 'trash' ? 1 : -1;
    for (const page of source) {
      if (wanted && !wanted.has(page.id)) continue;
      store.put({ ...page, shelf: to });
      book.pageCount -= sign * pagesOn(page);
      book.bytes -= sign * page.bytes;
      book.trashCount += sign * pagesOn(page);
      book.trashBytes += sign * page.bytes;
    }
    tx.objectStore('books').put({ ...book, updatedAt: Date.now() });
  });

export const trashPages = (bookId: string, pageIds: string[]): Promise<void> => shift(bookId, 'trash', pageIds);
export const restorePages = (bookId: string, pageIds?: string[]): Promise<void> => shift(bookId, 'live', pageIds);

function eraseImages(tx: IDBTransaction, keys: IDBValidKey[]): void {
  for (const key of keys) {
    tx.objectStore('pages').delete(key);
    tx.objectStore('masters').delete(key);
    tx.objectStore('thumbs').delete(key);
  }
}

export const emptyTrash = (bookId: string): Promise<void> =>
  run(['books', 'pages', 'masters', 'thumbs'], 'readwrite', async (tx) => {
    const book = await requireBook(tx, bookId);
    eraseImages(tx, await wrap(tx.objectStore('pages').index('byPosition').getAllKeys(shelfRange(bookId, 'trash'))));
    tx.objectStore('books').put({ ...book, trashCount: 0, trashBytes: 0 });
  });
