import { blur, type Gray } from '../vision/gray';
import { components, letterHeight } from './figures';

/** Przesunięcie treści w pionie (ułamek wysokości strony) na rzadkiej siatce; między punktami liczone liniowo. */
export interface CurlField {
  columns: number;
  bands: number;
  shift: Float32Array;
}

export function shiftAt({ columns, bands, shift }: CurlField, u: number, v: number): number {
  const fx = Math.min(columns - 1, Math.max(0, u * columns - 0.5));
  const fy = Math.min(bands - 1, Math.max(0, v * bands - 0.5));
  const x0 = fx | 0;
  const y0 = fy | 0;
  const x1 = Math.min(columns - 1, x0 + 1);
  const y1 = Math.min(bands - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const top = shift[y0 * columns + x0]! * (1 - tx) + shift[y0 * columns + x1]! * tx;
  const bottom = shift[y1 * columns + x0]! * (1 - tx) + shift[y1 * columns + x1]! * tx;
  return top * (1 - ty) + bottom * ty;
}

const BANDS = 7;

/**
 * Śledzi wiersze tekstu od środka strony ku brzegom: w wąskich sąsiednich pasach te same wiersze leżą
 * prawie na tej samej wysokości, a mała różnica to nachylenie kartki w tym miejscu. Łuk może być inny
 * u góry i u dołu. Ryciny są pomijane. null = strona już jest prosta albo nie ma na niej tekstu.
 */
export function estimateCurl(page: Gray): CurlField | null {
  const { width, height } = page;
  const text = textInk(page);
  if (!text) return null;
  const { ink, letter } = text;
  const columns = Math.max(8, Math.round(width / (letter * 2.4)));
  const field: CurlField = { columns, bands: BANDS, shift: new Float32Array(columns * BANDS) };
  const before = rowContrast(ink, width, height, null);
  // Drugie przejście poprawia resztę, którą rozmyło nachylenie wewnątrz pasa.
  for (let pass = 0; pass < 2; pass++) {
    const step = trackRows(ink, width, height, field, letter);
    for (let i = 0; i < step.length; i++) field.shift[i]! += step[i]!;
  }
  let most = 0;
  for (const value of field.shift) most = Math.max(most, Math.abs(value));
  if (most * height < 0.8 || most > 0.09) return null;
  return rowContrast(ink, width, height, field) > before * 1.04 ? field : null;
}

/** Tusz samych liter: bez rycin, linii, cienia i brzegu strony. */
function textInk(page: Gray): { ink: Uint8Array; letter: number } | null {
  const { data, width, height } = page;
  const background = blur(page, Math.max(6, Math.round(width / 28)));
  const mask = new Uint8Array(data.length);
  for (let i = 0; i < mask.length; i++) mask[i] = data[i]! < background.data[i]! * 0.8 - 4 ? 1 : 0;
  const parts = components(mask, width, height);
  const letter = letterHeight(parts);
  if (letter === 0) return null;
  const ink = new Uint8Array(mask.length);
  let count = 0;
  for (const { x0, y0, x1, y1 } of parts) {
    if (y1 - y0 < letter * 0.4 || y1 - y0 > letter * 2.4 || x1 - x0 > letter * 9) continue;
    if (x0 < 2 || y0 < 2 || x1 > width - 2 || y1 > height - 2) continue;
    count++;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) ink[y * width + x] = mask[y * width + x]!;
  }
  return count > 60 ? { ink, letter } : null;
}

function trackRows(ink: Uint8Array, width: number, height: number, field: CurlField, letter: number): Float32Array {
  const { columns } = field;
  const pad = Math.ceil(letter);
  // Profil: ile tuszu leży na każdej wysokości pasa, już po dotychczasowym wyprostowaniu.
  const profiles = Array.from({ length: columns }, () => new Float32Array(height));
  for (let x = 0; x < width; x++) {
    const profile = profiles[Math.min(columns - 1, Math.floor((x * columns) / width))]!;
    for (let y = 0; y < height; y++) {
      if (!ink[y * width + x]) continue;
      const to = Math.round(y - shiftAt(field, (x + 0.5) / width, y / height) * height);
      if (to >= 0 && to < height) profile[to]!++;
    }
  }
  for (const profile of profiles) smooth(profile);

  const reach = Math.max(3, Math.round(letter * 0.75));
  const slope = new Float32Array(columns * BANDS);
  const weight = new Float32Array(columns * BANDS);
  const scores = new Float32Array(2 * reach + 1);
  for (let c = 1; c < columns; c++) {
    const a = profiles[c - 1]!;
    const b = profiles[c]!;
    for (let band = 0; band < BANDS; band++) {
      // Pasy zachodzą na siebie, żeby łuk zmieniał się płynnie.
      const from = Math.max(pad, Math.floor(((band - 0.5) * height) / BANDS));
      const to = Math.min(height - pad, Math.ceil(((band + 1.5) * height) / BANDS));
      let meanA = 0;
      let meanB = 0;
      for (let y = from; y < to; y++) (meanA += a[y]!), (meanB += b[y]!);
      meanA /= to - from;
      meanB /= to - from;
      if (meanA < 0.15 || meanB < 0.15) continue;
      let best = 0;
      for (let d = -reach; d <= reach; d++) {
        let sum = 0;
        let powerA = 0;
        let powerB = 0;
        for (let y = from; y < to; y++) {
          const p = a[y]! - meanA;
          const q = (b[y + d] ?? 0) - meanB;
          sum += p * q;
          powerA += p * p;
          powerB += q * q;
        }
        scores[d + reach] = sum / Math.sqrt(powerA * powerB || 1);
        if (scores[d + reach]! > scores[best + reach]!) best = d;
      }
      const peak = scores[best + reach]!;
      if (peak < 0.35 || Math.abs(best) === reach) continue;
      const left = scores[best + reach - 1]!;
      const right = scores[best + reach + 1]!;
      const bend = left - 2 * peak + right;
      slope[band * columns + c] = best + (bend < 0 ? (0.5 * (left - right)) / bend : 0);
      weight[band * columns + c] = peak * peak * Math.min(meanA, meanB);
    }
  }

  // Wygładzanie z wagami: pas bez tekstu przejmuje nachylenie od sąsiadów, a pojedyncza pomyłka znika.
  const out = new Float32Array(columns * BANDS);
  for (let band = 0; band < BANDS; band++) {
    const level = new Float32Array(columns);
    for (let c = 1; c < columns; c++) {
      let sum = 0;
      let total = 1e-3;
      for (let j = -1; j <= 1; j++) {
        for (let k = -1; k <= 1; k++) {
          const n = (band + j) * columns + c + k;
          if (band + j < 0 || band + j >= BANDS || c + k < 1 || c + k >= columns) continue;
          const w = weight[n]! * (j === 0 ? 1 : 0.4) * (k === 0 ? 1 : 0.5);
          sum += slope[n]! * w;
          total += w;
        }
      }
      level[c] = level[c - 1]! + sum / total;
    }
    // Środek strony zostaje na miejscu.
    const middle = level[columns >> 1]!;
    for (let c = 0; c < columns; c++) out[band * columns + c] = (level[c]! - middle) / height;
  }
  return out;
}

function smooth(profile: Float32Array): void {
  let before = 0;
  for (let y = 0; y < profile.length; y++) {
    const own = profile[y]!;
    profile[y] = (before + 2 * own + (profile[y + 1] ?? 0)) / 4;
    before = own;
  }
}

/** Jak ostro wiersze odcinają się od odstępów między nimi. */
function rowContrast(ink: Uint8Array, width: number, height: number, field: CurlField | null): number {
  const rows = new Float32Array(height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!ink[y * width + x]) continue;
      const to = field ? Math.round(y - shiftAt(field, (x + 0.5) / width, y / height) * height) : y;
      if (to >= 0 && to < height) rows[to]!++;
    }
  }
  let energy = 0;
  for (let y = 1; y < height; y++) energy += (rows[y]! - rows[y - 1]!) ** 2;
  return energy;
}
