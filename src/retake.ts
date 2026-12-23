import type { TextItem } from './ocr/page';
import { isSpread, numberPages } from './spread';
import type { PageMeta, TextRecord } from './types';

export interface Placement {
  /** Zdjęcie, które nowe zdjęcie ma zastąpić; null = nie ma pewności. */
  target: PageMeta | null;
  /** Najbardziej prawdopodobne miejsca, gdy trzeba zapytać. */
  guesses: PageMeta[];
}

/** Ile numeracji sprawdzamy po obu stronach: strony bez numerów i wkładki przesuwają ją w różnych miejscach książki. */
const NEAR = 12;

const textsOf = (items: TextItem[]): string[] => items.flatMap((item) => (item.kind === 'text' ? [item.text] : item.kind === 'figure' ? [item.labels] : []));

/** Słowa i pary sąsiednich słów z całego zdjęcia. */
function tokensOf(records: TextRecord[]): Set<string> {
  const tokens = new Set<string>();
  for (const text of records.flatMap(({ items }) => textsOf(items))) {
    const words = text.toLowerCase().match(/\p{L}{3,}/gu) ?? [];
    words.forEach((word, i) => {
      tokens.add(word);
      if (i > 0) tokens.add(`${words[i - 1]} ${word}`);
    });
  }
  return tokens;
}

/** Liczby, które mogą być numerem strony: na początku lub końcu pierwszego i ostatniego wiersza. */
function printedNumbers({ items }: TextRecord): number[] {
  const texts = textsOf(items).filter(Boolean);
  const edges = [...new Set([texts[0], texts.at(-1)])].filter((text): text is string => text !== undefined);
  return edges.flatMap((text) => {
    const found = [/^\W{0,3}(\d{1,4})(?=\W*$|\s+\p{L})/u.exec(text), /(?:^|\p{L}\s+)(\d{1,4})\W{0,3}$/u.exec(text)];
    return [...new Set(found.flatMap((match) => (match ? [Number(match[1])] : [])))];
  });
}

/**
 * Szuka strony, którą pokazuje ponowne zdjęcie: najpierw po treści, a gdy stary odczyt był za słaby, po wydrukowanym numerze.
 * `texts`: odczytane strony według identyfikatora zdjęcia.
 */
export function placeRetake(retake: PageMeta, pages: PageMeta[], texts: Map<string, TextRecord[]>): Placement {
  const mine = texts.get(retake.id) ?? [];
  const wanted = tokensOf(mine);
  const read = pages.map((page) => tokensOf(texts.get(page.id) ?? []));
  const counts = new Map<string, number>();
  for (const tokens of read) for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
  // Słowo z jednej strony mówi dużo, słowo z każdej strony (żywa pagina, spójniki) prawie nic.
  const weigh = (token: string): number => Math.log((pages.length + 1) / (counts.get(token) ?? 1));
  const sum = (tokens: Iterable<string>): number => [...tokens].reduce((total, token) => total + weigh(token), 0);
  const own = sum([...wanted].filter((token) => counts.has(token)));

  const byNumber = numberedPage(retake, mine, pages, texts);
  const ranked = pages
    .map((page, i) => {
      const common = [...read[i]!].filter((token) => wanted.has(token));
      const smaller = Math.min(own, sum(read[i]!));
      return { page, common: common.length, score: smaller > 0 ? sum(common) / smaller : 0 };
    })
    .sort((a, b) => b.score - a.score);
  const [best, second] = ranked;
  const lead = best ? best.score / Math.max(second?.score ?? 0, 0.01) : 0;
  const byContent = best && best.common >= 12 && best.score >= 0.35 && lead >= 1.5 ? best.page : null;

  let target = byContent;
  if (!target && byNumber) {
    // Sam numer wystarcza, gdy treść mu nie przeczy: wskazuje tę samą stronę albo stary odczyt był bezużyteczny.
    const weak = (texts.get(byNumber.page.id) ?? []).some((record) => record.doubtful);
    const contradicted = best !== undefined && best.page !== byNumber.page && best.common >= 12 && best.score >= 0.35;
    if (best?.page === byNumber.page && best.common >= 6) target = byNumber.page;
    else if (!contradicted && (byNumber.votes === 2 || weak)) target = byNumber.page;
  }
  // Zdjęcie jednej strony nie może zastąpić rozkładówki, bo druga strona by zniknęła.
  const fits = (page: PageMeta): boolean => isSpread(page) === isSpread(retake);
  if (target && fits(target)) return { target, guesses: [] };
  const likely = [target, byNumber?.page, ...ranked.filter(({ score, common }) => score > 0.1 && common >= 6).slice(0, 2).map(({ page }) => page)];
  const doubtful = pages.filter((page) => texts.get(page.id)?.some((record) => record.doubtful));
  const guesses = [...new Set([...likely, ...doubtful])].filter((page): page is PageMeta => !!page && fits(page));
  return { target: null, guesses: guesses.slice(0, 8) };
}

/** Zdjęcie o wydrukowanym numerze z nowego zdjęcia, według numeracji odczytanej na sąsiednich stronach. */
function numberedPage(
  retake: PageMeta,
  mine: TextRecord[],
  pages: PageMeta[],
  texts: Map<string, TextRecord[]>,
): { page: PageMeta; votes: number } | null {
  const places = numberPages(pages);
  const known = pages.flatMap((page, i) =>
    (texts.get(page.id) ?? []).flatMap((record) => printedNumbers(record).map((printed) => ({ printed, shift: printed - places[i]!.from - record.side }))),
  );
  const votes = new Map<PageMeta, number>();
  for (const record of mine) {
    const found = new Set<PageMeta>();
    for (const printed of printedNumbers(record)) {
      const shifts = new Map<number, number>();
      for (const near of known) if (Math.abs(near.printed - printed) <= NEAR) shifts.set(near.shift, (shifts.get(near.shift) ?? 0) + 1);
      const [first, next] = [...shifts].sort((a, b) => b[1] - a[1]);
      if (!first || first[1] < 2 || first[1] === next?.[1]) continue;
      const number = printed - first[0];
      const at = places.findIndex(({ from, to }) => number >= from && number <= to);
      const page = pages[at];
      if (page && (!isSpread(page) || !isSpread(retake) || number - places[at]!.from === record.side)) found.add(page);
    }
    for (const page of found) votes.set(page, (votes.get(page) ?? 0) + 1);
  }
  const [first, next] = [...votes].sort((a, b) => b[1] - a[1]);
  return first && first[1] !== next?.[1] ? { page: first[0], votes: first[1] } : null;
}
