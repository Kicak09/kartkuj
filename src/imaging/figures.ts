import { shrinkTo, type Gray } from '../vision/gray';

/** Prostokąt w pikselach; prawa i dolna krawędź nie należą do niego. */
export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Rozmiar kopii, na której szukamy rycin. */
export const FIGURE_EDGE = 1100;

/**
 * Szuka rycin, wykresów, zdjęć i tabel, czyli wszystkiego, czego nie da się zapisać samymi znakami.
 * `rules` to pojedyncze linie, np. nad przypisami: OCR czyta je jako przypadkowe znaki.
 * @param clean strona po filtrach (czyste tło): kreski, ramki, litery
 * @param soft ta sama strona zmniejszona do FIGURE_EDGE, z łagodną obróbką: zdjęcia zachowują w niej półtony
 * @param raw jak `soft`, ale bez żadnych filtrów
 */
export function findFigures(clean: Gray, soft: Gray, raw: Gray): { figures: Box[]; rules: Box[] } {
  const small = shrinkTo(clean, FIGURE_EDGE);
  const { width, height } = small;
  const ink = new Uint8Array(width * height);
  for (let i = 0; i < ink.length; i++) ink[i] = small.data[i]! < 185 ? 1 : 0;
  // Resztki cienia i blatu przy krawędzi nie są treścią strony.
  const sideX = width * 0.035;
  const sideY = height * 0.03;
  const parts = components(ink, width, height).filter(
    ({ x0, y0, x1, y1 }) => x1 > sideX && x0 < width - sideX && y1 > sideY && y0 < height - sideY,
  );
  const letter = letterHeight(parts);
  if (letter === 0) return { figures: [], rules: [] };

  const boxes: Box[] = [];
  const rules: Box[] = [];
  const letters: Box[] = [];
  for (const part of parts) {
    const w = part.x1 - part.x0;
    const h = part.y1 - part.y0;
    if (w > letter * 7 && h < Math.max(letter, w * 0.05)) rules.push(part);
    else if (h > letter * 3.6 && w > letter * 3) boxes.push(part);
    else if (h < letter * 3.6) letters.push(part);
  }
  boxes.push(...solidAreas(soft, raw, letter), ...ruledTables(joinRules(rules, letter), letters, letter), ...columnTables(letters, letter));

  let merged = mergeNear(boxes, letter);
  // Podpisy osi i etykiety leżą tuż przy rysunku; podpis ryciny jest wyraźnie dalej i zostaje tekstem.
  const rows = textRows(letters, letter);
  merged = merged.map((box) => absorb(absorbLabelRows(absorb(box, letters, letter), rows, letter), letters, letter));
  merged = mergeNear(merged, letter * 0.5).filter(
    ({ x0, y0, x1, y1 }) => x1 - x0 > letter * 4 && y1 - y0 > letter * 2.5,
  );
  const scaleX = clean.width / width;
  const scaleY = clean.height / height;
  const enlarge = ({ x0, y0, x1, y1 }: Box, pad: number): Box => ({
    x0: Math.max(0, Math.floor((x0 - pad) * scaleX)),
    y0: Math.max(0, Math.floor((y0 - pad) * scaleY)),
    x1: Math.min(clean.width, Math.ceil((x1 + pad) * scaleX)),
    y1: Math.min(clean.height, Math.ceil((y1 + pad) * scaleY)),
  });
  return {
    figures: merged.map((box) => enlarge(box, letter * 0.35)).sort((a, b) => a.y0 - b.y0),
    rules: rules.map((box) => enlarge(box, 1)),
  };
}

/** Prostokąty spójnych plam (sąsiedztwo także po skosie). */
export function components(mask: Uint8Array, width: number, height: number): Box[] {
  const seen = new Uint8Array(mask.length);
  const found: Box[] = [];
  const stack: number[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    const box = { x0: width, y0: height, x1: 0, y1: 0 };
    let size = 0;
    seen[start] = 1;
    stack.push(start);
    while (stack.length > 0) {
      const i = stack.pop()!;
      const x = i % width;
      const y = (i - x) / width;
      size++;
      if (x < box.x0) box.x0 = x;
      if (x >= box.x1) box.x1 = x + 1;
      if (y < box.y0) box.y0 = y;
      if (y >= box.y1) box.y1 = y + 1;
      for (let j = Math.max(0, y - 1); j <= Math.min(height - 1, y + 1); j++) {
        for (let k = Math.max(0, x - 1); k <= Math.min(width - 1, x + 1); k++) {
          const n = j * width + k;
          if (mask[n] && !seen[n]) {
            seen[n] = 1;
            stack.push(n);
          }
        }
      }
    }
    if (size > 3) found.push(box);
  }
  return found;
}

/** Typowa wysokość litery na stronie. */
export function letterHeight(parts: Box[]): number {
  const heights = parts
    .filter(({ x0, y0, x1, y1 }) => y1 - y0 >= 5 && y1 - y0 <= 48 && x1 - x0 < (y1 - y0) * 8)
    .map(({ y0, y1 }) => y1 - y0)
    .sort((a, b) => a - b);
  return heights.length < 12 ? (heights.length > 0 ? 12 : 0) : Math.max(8, heights[Math.floor(heights.length * 0.6)]!);
}

/** Jednolicie zaciemnione pola: zdjęcia, mapy i słupki. Tekst zawsze przepuszcza papier między literami. */
function solidAreas(soft: Gray, raw: Gray, letter: number): Box[] {
  const { data, width, height } = soft;
  const tile = Math.max(6, Math.round(letter * 0.75));
  const columns = Math.floor(width / tile);
  const rows = Math.floor(height / tile);
  const solid = new Uint8Array(columns * rows);
  for (let r = 1; r < rows - 1; r++) {
    for (let c = 1; c < columns - 1; c++) {
      let dark = 0;
      for (let y = r * tile; y < (r + 1) * tile; y++) {
        for (let x = c * tile; x < (c + 1) * tile; x++) if (data[y * width + x]! < 222) dark++;
      }
      solid[r * columns + c] = dark > tile * tile * 0.92 ? 1 : 0;
    }
  }
  /** Najjaśniejszy punkt pola przed filtrami: papier, także między literami. */
  const paper = (c: number, r: number): number => {
    let best = 0;
    for (let y = r * tile; y < (r + 1) * tile; y += 2) {
      for (let x = c * tile + 1; x < (c + 1) * tile - 1; x += 2) {
        const v = (raw.data[y * width + x]! + raw.data[y * width + x + 1]! + raw.data[(y + 1) * width + x]! + raw.data[(y + 1) * width + x + 1]!) / 4;
        if (v > best) best = v;
      }
    }
    return best;
  };
  const middle = (values: number[]): number => values.sort((a, b) => a - b)[values.length >> 1] ?? 0;
  // Jasne niebo nad ciemnym krajobrazem to nadal to samo zdjęcie: jest ciemniejsze niż papier po obu jego stronach.
  const belongs = (r: number, x0: number, x1: number): boolean => {
    const inside: number[] = [];
    const outside: number[] = [];
    for (let c = x0; c < x1; c++) inside.push(paper(c, r));
    for (const c of [x0 - 3, x0 - 2, x1 + 1, x1 + 2]) if (c > 0 && c < columns - 1) outside.push(paper(c, r));
    return outside.length > 1 && middle(inside) < middle(outside) * 0.95;
  };
  return components(solid, columns, rows)
    .filter(({ x0, y0, x1, y1 }) => {
      const atSide = x0 * tile < width * 0.05 || x1 * tile > width * 0.95;
      return (x1 - x0) * tile >= letter * (atSide ? 14 : 2) && (y1 - y0) * tile >= letter * 2.5;
    })
    .map((box) => {
      let { y0, y1 } = box;
      if ((box.x1 - box.x0) * tile > letter * 6) {
        while (y0 > 1 && belongs(y0 - 1, box.x0, box.x1)) y0--;
        while (y1 < rows - 1 && belongs(y1, box.x0, box.x1)) y1++;
      }
      // Pole siatki, które zdjęcie zajmuje tylko częściowo, nie jest zaliczone jako ciemne.
      const edge = tile * 0.8;
      return { x0: box.x0 * tile - edge, y0: y0 * tile - edge, x1: box.x1 * tile + edge, y1: y1 * tile + edge };
    });
}

/** Linia pozioma przerwana na zgięciu kartki to nadal jedna linia. */
function joinRules(rules: Box[], letter: number): Box[] {
  const lines: Box[] = [];
  for (const rule of [...rules].sort((a, b) => a.x0 - b.x0)) {
    const before = lines.find((line) => rule.x0 - line.x1 < letter * 2 && rule.x0 >= line.x1 - 2 && Math.abs((rule.y0 + rule.y1 - line.y0 - line.y1) / 2) < letter * 0.6);
    if (before) Object.assign(before, union(before, rule));
    else lines.push({ ...rule });
  }
  return lines.sort((a, b) => a.y0 - b.y0);
}

/** Tabele z samymi liniami poziomymi: co najmniej dwie równe linie, a między nimi kolumny. */
function ruledTables(rules: Box[], letters: Box[], letter: number): Box[] {
  const tables: Box[] = [];
  let i = 0;
  while (i < rules.length) {
    const first = rules[i]!;
    let last = i;
    for (let j = i + 1; j < rules.length; j++) {
      const next = rules[j]!;
      const shared = Math.min(first.x1, next.x1) - Math.max(first.x0, next.x0);
      if (shared < Math.max(first.x1 - first.x0, next.x1 - next.x0) * 0.85) continue;
      const inside = letters.filter((l) => l.y0 >= rules[last]!.y0 && l.y1 <= next.y1 && l.x0 >= first.x0 - letter && l.x1 <= first.x1 + letter);
      if (commonGaps(textRows(inside, letter), letter).length >= 1) last = j;
      else break;
    }
    if (last > i) tables.push(rules.slice(i, last + 1).reduce(union));
    i = last + 1;
  }
  return tables;
}

interface Row extends Box {
  /** Szerokie przerwy między słowami w wierszu. */
  gaps: Array<[from: number, to: number]>;
}

function textRows(letters: Box[], letter: number): Row[] {
  const rows: Array<Box & { items: Box[] }> = [];
  for (const part of [...letters].sort((a, b) => a.y0 + a.y1 - b.y0 - b.y1)) {
    if (part.y1 - part.y0 < letter * 0.45) continue; // kropki i ogonki
    const middle = (part.y0 + part.y1) / 2;
    const row = rows.at(-1);
    const centre = row && row.items.reduce((sum, item) => sum + item.y0 + item.y1, 0) / row.items.length / 2;
    if (row && Math.abs(middle - centre!) < letter * 0.62) {
      Object.assign(row, union(row, part));
      row.items.push(part);
    } else rows.push({ ...part, items: [part] });
  }
  return rows.map(({ items, ...box }) => {
    const gaps: Row['gaps'] = [];
    let reach = box.x0;
    for (const { x0, x1 } of items.sort((a, b) => a.x0 - b.x0)) {
      if (x0 - reach > letter * 1.3) gaps.push([reach, x0]);
      reach = Math.max(reach, x1);
    }
    return { ...box, gaps };
  });
}

/** Przerwy wspólne dla wszystkich wierszy: granice kolumn. */
function commonGaps(rows: Row[], letter: number): Row['gaps'] {
  if (rows.length === 0) return [];
  return rows.map((row) => row.gaps).reduce((shared, gaps) => intersect(shared, gaps, letter));
}

const intersect = (a: Row['gaps'], b: Row['gaps'], letter: number): Row['gaps'] =>
  a.flatMap(([a0, a1]) =>
    b.map(([b0, b1]): [number, number] => [Math.max(a0, b0), Math.min(a1, b1)]).filter(([from, to]) => to - from > letter * 1.1),
  );

/** Tabele bez linii: co najmniej trzy kolejne wiersze z tymi samymi trzema kolumnami. */
function columnTables(letters: Box[], letter: number): Box[] {
  const rows = textRows(letters, letter);
  const tables: Box[] = [];
  for (let i = 0; i < rows.length; i++) {
    let shared = rows[i]!.gaps;
    let end = i;
    while (end + 1 < rows.length && rows[end + 1]!.y0 - rows[end]!.y1 < letter * 3) {
      const next = intersect(shared, rows[end + 1]!.gaps, letter);
      if (next.length < 2) break;
      shared = next;
      end++;
    }
    if (shared.length >= 2 && end - i >= 2) {
      tables.push(rows.slice(i, end + 1).map(({ gaps: _, ...box }): Box => box).reduce(union));
      i = end;
    }
  }
  return tables;
}

const union = (a: Box, b: Box): Box => ({
  x0: Math.min(a.x0, b.x0),
  y0: Math.min(a.y0, b.y0),
  x1: Math.max(a.x1, b.x1),
  y1: Math.max(a.y1, b.y1),
});

function mergeNear(boxes: Box[], gap: number): Box[] {
  const list = boxes.map((box) => ({ ...box }));
  for (let changed = true; changed; ) {
    changed = false;
    outer: for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i]!;
        const b = list[j]!;
        if (a.x0 - gap < b.x1 && b.x0 - gap < a.x1 && a.y0 - gap < b.y1 && b.y0 - gap < a.y1) {
          list[i] = union(a, b);
          list.splice(j, 1);
          changed = true;
          break outer;
        }
      }
    }
  }
  return list;
}

/** Rząd rozstrzelonych napisów tuż pod lub nad rysunkiem to opisy osi albo słupków, a nie zdanie. */
function absorbLabelRows(box: Box, rows: Row[], letter: number): Box {
  let grown = box;
  for (const { gaps, ...row } of rows) {
    const away = Math.max(box.y0 - row.y1, row.y0 - box.y1);
    if (gaps.length >= 2 && away > -letter && away < letter * 2 && row.x0 > box.x0 - letter * 3 && row.x1 < box.x1 + letter * 3) grown = union(grown, row);
  }
  return grown;
}

function absorb(box: Box, letters: Box[], letter: number): Box {
  const limit = letter * 2.4;
  let grown = { ...box };
  for (let changed = true; changed; ) {
    changed = false;
    for (const part of letters) {
      if (part.x0 >= grown.x0 && part.x1 <= grown.x1 && part.y0 >= grown.y0 && part.y1 <= grown.y1) continue;
      const dx = Math.max(grown.x0 - part.x1, part.x0 - grown.x1, 0);
      const dy = Math.max(grown.y0 - part.y1, part.y0 - grown.y1, 0);
      if (dx > letter * 0.8 || dy > letter * 0.6) continue;
      const next = union(grown, part);
      if (box.y0 - next.y0 > limit || next.y1 - box.y1 > limit || box.x0 - next.x0 > limit * 2 || next.x1 - box.x1 > limit * 2) continue;
      grown = next;
      changed = true;
    }
  }
  return grown;
}
