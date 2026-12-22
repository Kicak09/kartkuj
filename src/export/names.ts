export type NameFormat = 'paren' | 'dash';

export interface Naming {
  format: NameFormat;
  /** Dopisz zakres stron, np. _s001-080. */
  pageRange: boolean;
  /** Bez polskich znaków i spacji. */
  ascii: boolean;
}

export interface PartRange {
  /** Pierwsza i ostatnia strona w pliku, licząc od 1. */
  from: number;
  to: number;
}

export const DEFAULT_NAMING: Naming = { format: 'paren', pageRange: false, ascii: false };

/** Usuwa znaki zabronione w iOS, Androidzie i Windowsie oraz kropki i spacje na końcu. */
export function safeTitle(title: string): string {
  const clean = title
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
    .replace(/[. ]+$/, '');
  if (!clean) return 'Książka';
  // Windows nie pozwala nazwać pliku jak urządzenia.
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(clean) ? `${clean}_` : clean;
}

export function asciiSlug(text: string): string {
  return (
    text
      .replace(/ł/g, 'l')
      .replace(/Ł/g, 'L')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Za-z0-9-]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'Ksiazka'
  );
}

/** Nazwa pliku części. Przy 10 i więcej częściach numery mają zera wiodące, żeby sortowały się po kolei. */
export function partFileName(title: string, index: number, count: number, range: PartRange, lastPage: number, naming: Naming): string {
  const base = naming.ascii ? asciiSlug(safeTitle(title)) : safeTitle(title);
  const digits = String(count).length;
  const i = String(index + 1).padStart(digits, '0');
  const n = String(count);
  let name = base;
  if (count > 1) name += naming.format === 'dash' || naming.ascii ? `_${i}-${n}` : ` (${i} z ${n})`;
  if (naming.pageRange) {
    const width = Math.max(3, String(lastPage).length);
    name += `_s${String(range.from).padStart(width, '0')}-${String(range.to).padStart(width, '0')}`;
  }
  return `${name}.pdf`;
}

/** Podpis w aplikacji: tu ukośnik jest bezpieczny. */
export const partLabel = (title: string, index: number, count: number): string =>
  count > 1 ? `${title} — część ${index + 1}/${count}` : title;
