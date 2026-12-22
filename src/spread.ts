import type { MasterProfile, PageMeta } from './types';

/** Czy zdjęcie pokazuje dwie strony. Tryb 'auto' patrzy na kształt po obrocie: poziome = rozkładówka. */
export function isSpread(page: Pick<PageMeta, 'layout' | 'width' | 'height' | 'rotation'>): boolean {
  if (page.layout !== 'auto') return page.layout === 'spread';
  return page.rotation % 180 === 0 ? page.width > page.height : page.height > page.width;
}

/** Liczba stron książki na zdjęciu. */
export const pagesOn = (page: PageMeta): 1 | 2 => (isSpread(page) ? 2 : 1);

export const countPages = (pages: PageMeta[]): number => pages.reduce((sum, page) => sum + pagesOn(page), 0);

export interface PageNumbers {
  from: number;
  to: number;
}

/** Numery stron dla kolejnych zdjęć: 1–2, 3–4, 5, 6–7… */
export function numberPages(pages: PageMeta[]): PageNumbers[] {
  let next = 1;
  return pages.map((page) => {
    const from = next;
    next += pagesOn(page);
    return { from, to: next - 1 };
  });
}

export const numbersText = ({ from, to }: PageNumbers): string => (from === to ? String(from) : `${from}–${to}`);

/** Dwie strony na zdjęciu dostają tyle pikseli i bajtów na stronę, ile dostałaby strona sfotografowana osobno. */
export const spreadProfile = (profile: MasterProfile): MasterProfile => ({
  ...profile,
  longEdge: Math.round(profile.longEdge * 1.4),
  targetBytes: profile.targetBytes * 2,
});
