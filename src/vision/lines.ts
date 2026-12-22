import { blur, type Gray } from './gray';

/** Tusz: o ile piksel jest ciemniejszy od otoczenia. Usuwa cienie i kolor papieru. */
function inkMap(page: Gray): Float32Array {
  const background = blur(page, Math.max(3, Math.round(page.width / 30)));
  const ink = new Float32Array(page.data.length);
  // Margines pomijamy: krawędź kartki i grzbiet udawałyby linie tekstu.
  const mx = Math.round(page.width * 0.05);
  const my = Math.round(page.height * 0.04);
  for (let y = my; y < page.height - my; y++) {
    for (let x = mx; x < page.width - mx; x++) {
      const i = y * page.width + x;
      const d = background.data[i]! - page.data[i]!;
      ink[i] = d > 6 ? Math.min(d, 80) : 0;
    }
  }
  return ink;
}

/**
 * Jak bardzo suma w wierszach "schodkuje" po przesunięciu kolumn: najbardziej wtedy, gdy wiersze leżą równo.
 * shift[x] = o ile pikseli niżej leży wiersz w kolumnie x.
 */
function rowEnergy(ink: Float32Array, width: number, height: number, shift: Float32Array): number {
  let reach = 0;
  for (let x = 0; x < width; x++) reach = Math.max(reach, Math.abs(shift[x]!));
  reach = Math.ceil(reach) + 1;
  const rows = new Float32Array(height + 2 * reach + 2);
  for (let x = 0; x < width; x++) {
    const offset = reach - shift[x]!;
    const whole = Math.floor(offset);
    const part = offset - whole;
    for (let y = 0, i = x; y < height; y++, i += width) {
      const v = ink[i]!;
      if (v === 0) continue;
      rows[y + whole]! += v * (1 - part);
      rows[y + whole + 1]! += v * part;
    }
  }
  let energy = 0;
  for (let y = 1; y < rows.length; y++) energy += (rows[y]! - rows[y - 1]!) ** 2;
  return energy;
}

/** Nachylenie wierszy tekstu w radianach (do ±5°). 0, gdy strona nie ma wyraźnych wierszy. */
export function estimateSkew(page: Gray): number {
  const { width, height } = page;
  const ink = inkMap(page);
  const shift = new Float32Array(width);
  const energy = (degrees: number): number => {
    const slope = Math.tan((degrees * Math.PI) / 180);
    for (let x = 0; x < width; x++) shift[x] = slope * (x - width / 2);
    return rowEnergy(ink, width, height, shift);
  };
  const flat = energy(0);
  let best = 0;
  let bestEnergy = flat;
  let sum = 0;
  let count = 0;
  for (let a = -5; a <= 5.001; a += 0.5) {
    const e = energy(a);
    sum += e;
    count++;
    if (e > bestEnergy) {
      best = a;
      bestEnergy = e;
    }
  }
  if (bestEnergy < (sum / count) * 1.25) return 0;
  const centre = best;
  for (let a = centre - 0.4; a <= centre + 0.401; a += 0.1) {
    const e = energy(a);
    if (e > bestEnergy) {
      best = a;
      bestEnergy = e;
    }
  }
  if (Math.abs(best) < 0.15 || bestEnergy < flat * 1.03) return 0;
  return (best * Math.PI) / 180;
}

/** Wygięcie wierszy przy jednym z boków strony. */
export interface Bend {
  side: 'left' | 'right';
  /** O ile, w ułamku wysokości strony, wiersz opada (+) lub wznosi się (-) przy samym brzegu. */
  amount: number;
  /** Od jakiej odległości od brzegu (ułamek szerokości) zaczyna się wygięcie. */
  reach: number;
}

/** Przesunięcie wiersza w miejscu u (0-1 szerokości strony), w ułamku wysokości. */
export function bendAt(bend: Bend, u: number): number {
  const inward = bend.side === 'left' ? u : 1 - u;
  return inward >= bend.reach ? 0 : bend.amount * (1 - inward / bend.reach) ** 2;
}

/**
 * Szuka łuku, po którego wyprostowaniu wiersze układają się najrówniej.
 * Zwraca null, gdy strona jest płaska albo nie ma na niej tekstu.
 */
export function estimateBend(page: Gray, sides: Array<Bend['side']>): Bend | null {
  const { width, height } = page;
  const ink = inkMap(page);
  const shift = new Float32Array(width);
  const energy = (bend: Bend): number => {
    for (let x = 0; x < width; x++) shift[x] = bendAt(bend, (x + 0.5) / width) * height;
    return rowEnergy(ink, width, height, shift);
  };
  const flat = energy({ side: 'left', amount: 0, reach: 0.4 });
  if (flat === 0) return null;
  let best: Bend | null = null;
  let bestEnergy = flat * 1.06;
  const attempt = (bend: Bend): void => {
    const e = energy(bend);
    if (e > bestEnergy) {
      bestEnergy = e;
      best = bend;
    }
  };
  for (const side of sides) {
    for (const reach of [0.3, 0.45, 0.65]) {
      for (let amount = -0.08; amount <= 0.0801; amount += 0.005) attempt({ side, amount, reach });
    }
  }
  const coarse = best as Bend | null;
  if (!coarse) return null;
  for (const reach of [coarse.reach - 0.07, coarse.reach, coarse.reach + 0.07]) {
    for (let d = -0.004; d <= 0.00401; d += 0.001) attempt({ side: coarse.side, amount: coarse.amount + d, reach });
  }
  const found = best as Bend | null;
  return found && Math.abs(found.amount) >= 0.002 ? found : null;
}
