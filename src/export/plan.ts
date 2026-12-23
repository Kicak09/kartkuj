import type { PartRange } from './names';

export type SplitMode = 'whole' | 'pages' | 'size' | 'equal' | 'manual';

export interface Split {
  mode: SplitMode;
  pages: number;
  megabytes: number;
  parts: number;
  /** Powtórz ostatnią stronę na początku następnej części. */
  overlap: boolean;
}

export const DEFAULT_SPLIT: Split = { mode: 'pages', pages: 30, megabytes: 10, parts: 3, overlap: false };

/** Narzut struktury PDF na stronę i na plik. */
const PAGE_OVERHEAD = 600;
const FILE_OVERHEAD = 1500;

/**
 * Dzieli strony na części. Limity są twarde: powtórzona strona też się do nich liczy.
 * @param sizes waga kolejnych stron w bajtach
 * @param overhead stała waga każdego pliku, niezależna od liczby stron
 * @param starts numery stron, od których użytkownik zaczyna nowe części (tryb ręczny)
 */
export function planParts(sizes: number[], split: Split, starts: number[] = [], overhead = FILE_OVERHEAD): PartRange[] {
  const total = sizes.length;
  if (total === 0) return [];
  const firsts: number[] = [1];
  const lead = split.overlap ? 1 : 0;

  switch (split.mode) {
    case 'whole':
      break;
    case 'pages': {
      const limit = Math.max(1, Math.floor(split.pages));
      for (let next = 1 + limit; next <= total; next += Math.max(1, limit - lead)) firsts.push(next);
      break;
    }
    case 'size': {
      const limit = Math.max(0.1, split.megabytes) * 1e6 - overhead;
      let used = 0;
      let own = 0;
      for (let page = 1; page <= total; page++) {
        const size = sizes[page - 1]! + PAGE_OVERHEAD;
        if (own > 0 && used + size > limit) {
          firsts.push(page);
          used = lead ? sizes[page - 2]! + PAGE_OVERHEAD : 0;
          own = 0;
        }
        used += size;
        own++;
      }
      break;
    }
    case 'equal': {
      const count = Math.min(total, Math.max(1, Math.floor(split.parts)));
      for (let i = 1; i < count; i++) firsts.push(1 + Math.round((i * total) / count));
      break;
    }
    case 'manual':
      firsts.push(...[...new Set(starts)].filter((page) => page > 1 && page <= total).sort((a, b) => a - b));
      break;
  }

  return firsts.map((first, i) => ({
    from: i > 0 && split.overlap ? first - 1 : first,
    to: (firsts[i + 1] ?? total + 1) - 1,
  }));
}

export const partBytes = (sizes: number[], { from, to }: PartRange, overhead = FILE_OVERHEAD): number =>
  sizes.slice(from - 1, to).reduce((sum, size) => sum + size + PAGE_OVERHEAD, overhead);
