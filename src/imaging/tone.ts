import type { Filters } from './filters';
import { percentile } from '../vision/gray';
import type { Raster } from './geometry';

/** Kolejność: tło -> odszumianie -> biel, czerń i kontrast -> wyostrzenie -> (opcjonalnie) czerń/biel. */
export function applyTone(image: Raster, filters: Filters): Raster {
  let out = image;
  if (filters.flatten > 0) out = flattenBackground(out, filters.flatten / 100);
  cleanBorder(out);
  if (filters.denoise > 0) out = smoothGrain(out, 4 + filters.denoise * 0.22);
  applyCurve(out, toneCurve(filters, inkLevel(out)));
  if (filters.sharpen > 0) out = unsharp(out, filters.sharpen / 60);
  if (filters.mode === 'binary') out = sauvola(out);
  return out;
}

/** Dzieli obraz przez rozmyte tło: papier staje się równo biały, niezależnie od cieni i zażółcenia. */
function flattenBackground({ data, width, height, channels }: Raster, strength: number): Raster {
  const size = Math.max(8, Math.round(Math.max(width, height) / 110));
  const columns = Math.ceil(width / size);
  const rows = Math.ceil(height / size);
  const out = new Uint8ClampedArray(data.length);
  const histogram = new Uint16Array(64);
  for (let c = 0; c < channels; c++) {
    let grid: Float32Array = new Float32Array(columns * rows);
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < columns; gx++) {
        histogram.fill(0);
        let count = 0;
        const y1 = Math.min(height, (gy + 1) * size);
        const x1 = Math.min(width, (gx + 1) * size);
        for (let y = gy * size; y < y1; y += 2) {
          for (let x = gx * size; x < x1; x += 2) {
            histogram[data[(y * width + x) * channels + c]! >> 2]!++;
            count++;
          }
        }
        // Papier między literami: wysoki percentyl, ale nie maksimum, żeby nie łapać szumu.
        let left = count * 0.15;
        let v = 63;
        while (v > 0 && (left -= histogram[v]!) > 0) v--;
        grid[gy * columns + gx] = v * 4 + 2;
      }
    }
    const white = [...grid].sort((a, b) => a - b)[Math.floor(grid.length * 0.85)]!;
    // W kolorze słupki wykresów i małe zdjęcia nie mogą udawać papieru, więc zapełniamy je papierem z okolicy.
    for (let pass = 0; pass < (channels === 3 ? 8 : 1); pass++) grid = spread(grid, columns, rows, pass === 0 ? 0 : 0.09);
    grid = soften(soften(grid, columns, rows), columns, rows);
    // Dolna granica: duże ciemne zdjęcie nie może zostać uznane za papier w cieniu i wybielone.
    // Przy bokach granica jest niższa, bo tam leży głęboki cień grzbietu.
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < columns; x++) {
        const fromSide = Math.min(1, Math.min(x, columns - 1 - x) / (columns * 0.09));
        const i = y * columns + x;
        grid[i] = Math.max(grid[i]!, white * (0.16 + 0.26 * fromSide));
      }
    }

    for (let y = 0; y < height; y++) {
      const fy = Math.min(rows - 1, Math.max(0, (y + 0.5) / size - 0.5));
      const y0 = Math.min(rows - 1, Math.floor(fy));
      const y1 = Math.min(rows - 1, y0 + 1);
      const ty = fy - y0;
      for (let x = 0, i = y * width * channels + c; x < width; x++, i += channels) {
        const fx = Math.min(columns - 1, Math.max(0, (x + 0.5) / size - 0.5));
        const x0 = fx | 0;
        const x1 = x0 + 1 < columns ? x0 + 1 : x0;
        const tx = fx - x0;
        const a = grid[y0 * columns + x0]! * (1 - tx) + grid[y0 * columns + x1]! * tx;
        const b = grid[y1 * columns + x0]! * (1 - tx) + grid[y1 * columns + x1]! * tx;
        const background = a * (1 - ty) + b * ty;
        out[i] = data[i]! * (1 + strength * (250 / background - 1));
      }
    }
  }
  return { data: out, width, height, channels };
}

/**
 * Rozszerza jasne pola na sąsiednie: zapełnia pola zajęte w całości przez gruby druk.
 * `skipSide`: pas przy bokach (ułamek szerokości), w którym ciemność to cień grzbietu, a nie druk.
 */
function spread(grid: Float32Array, columns: number, rows: number, skipSide: number): Float32Array {
  const out = new Float32Array(grid.length);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const around: number[] = [];
      for (let j = Math.max(0, y - 1); j <= Math.min(rows - 1, y + 1); j++) {
        for (let i = Math.max(0, x - 1); i <= Math.min(columns - 1, x + 1); i++) around.push(grid[j * columns + i]!);
      }
      around.sort((a, b) => b - a);
      const own = grid[y * columns + x]!;
      if (Math.min(x, columns - 1 - x) < columns * skipSide) {
        out[y * columns + x] = own;
        continue;
      }
      const near = around[Math.floor(around.length / 3)]!;
      out[y * columns + x] = own < near * 0.8 ? near : own;
    }
  }
  return out;
}

function soften(grid: Float32Array, columns: number, rows: number): Float32Array {
  const out = new Float32Array(grid.length);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      let sum = 0;
      let count = 0;
      for (let j = Math.max(0, y - 1); j <= Math.min(rows - 1, y + 1); j++) {
        for (let i = Math.max(0, x - 1); i <= Math.min(columns - 1, x + 1); i++) {
          sum += grid[j * columns + i]!;
          count++;
        }
      }
      out[y * columns + x] = sum / count;
    }
  }
  return out;
}

/**
 * Wybiela ciemne resztki blatu i cienia, które stykają się z brzegiem strony.
 * Druk nie dotyka brzegu, więc zostaje; duża ciemna plama to ilustracja na spad i też zostaje.
 *
 * Wypełnianie idzie tylko po szerokich ciemnych plamach: maska ciemnych pikseli jest najpierw
 * „otwierana” (erozja, potem dylatacja) oknem szerszym niż kreska litery. Dzięki temu litery leżące
 * w cieniu grzbietu albo stykające się z nim nie są wybielane razem z cieniem.
 */
function cleanBorder({ data, width, height, channels }: Raster): void {
  const deepX = Math.round(width * 0.08);
  const deepY = Math.round(height * 0.08);
  const g = channels === 3 ? 1 : 0;
  const inBand = (x: number, y: number): boolean => Math.min(x, width - 1 - x) <= deepX || Math.min(y, height - 1 - y) <= deepY;
  // Maska ciemnych pikseli w pasie przy brzegu.
  const dark = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (inBand(x, y) && data[(y * width + x) * channels + g]! < 226) dark[y * width + x] = 1;
    }
  }
  // Promień większy niż połowa grubości kreski druku.
  const radius = Math.max(2, Math.round(Math.max(width, height) / 450));
  const wide = dilate(erode(dark, width, height, radius), width, height, radius);
  const reached = new Uint8Array(width * height);
  const queue: number[] = [];
  const visit = (x: number, y: number): void => {
    const i = y * width + x;
    if (reached[i] || !wide[i]) return;
    reached[i] = 1;
    queue.push(i);
  };
  for (let x = 0; x < width; x++) visit(x, 0), visit(x, height - 1);
  for (let y = 0; y < height; y++) visit(0, y), visit(width - 1, y);
  const limit = width * height * 0.07;
  for (let q = 0; q < queue.length; q++) {
    if (queue.length > limit) return;
    const i = queue[q]!;
    const x = i % width;
    const y = (i - x) / width;
    if (x > 0) visit(x - 1, y);
    if (x < width - 1) visit(x + 1, y);
    if (y > 0) visit(x, y - 1);
    if (y < height - 1) visit(x, y + 1);
  }
  // Druk w cieniu jest wyraźnie ciemniejszy od papieru wokół siebie: taki piksel zostaje.
  if (queue.length === 0) return;
  const paper = paperAround({ data, width, height, channels }, g, radius * 2);
  const inky = new Uint8Array(width * height);
  for (let y = 0, j = 0; y < height; y++) {
    for (let x = 0; x < width; x++, j++) if (dark[j] && data[j * channels + g]! < paper(x, y) * 0.62) inky[j] = 1;
  }
  // Czarny pas szerszy niż kreska litery to blat obok kartki, a nie druk.
  const slab = dilate(erode(inky, width, height, radius), width, height, radius);
  const isInk = (j: number): boolean => inky[j] === 1 && slab[j] === 0;
  for (const i of queue) {
    // Piksel zapasu w bok zbiera rozmytą obwódkę cienia.
    for (const j of [i - 1, i, i + 1]) {
      if (j >= 0 && j < reached.length && (j === i || wide[j]) && !isInk(j)) data.fill(255, j * channels, (j + 1) * channels);
    }
  }
}

/** Najjaśniejsza wartość w okolicy, liczona na siatce pól: przybliżenie jasności papieru wokół piksela. */
function paperAround({ data, width, height, channels }: Raster, g: number, size: number): (x: number, y: number) => number {
  const columns = Math.ceil(width / size);
  const rows = Math.ceil(height / size);
  const peak = new Uint8Array(columns * rows);
  for (let y = 0; y < height; y++) {
    const row = Math.floor(y / size) * columns;
    for (let x = 0, i = y * width * channels + g; x < width; x++, i += channels) {
      const cell = row + Math.floor(x / size);
      if (data[i]! > peak[cell]!) peak[cell] = data[i]!;
    }
  }
  const around = new Uint8Array(peak.length);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      let best = 0;
      for (let j = Math.max(0, y - 1); j <= Math.min(rows - 1, y + 1); j++) {
        for (let i = Math.max(0, x - 1); i <= Math.min(columns - 1, x + 1); i++) best = Math.max(best, peak[j * columns + i]!);
      }
      around[y * columns + x] = best;
    }
  }
  return (x, y) => around[Math.floor(y / size) * columns + Math.floor(x / size)]!;
}

/** Minimum w kwadratowym oknie (osobno w poziomie i w pionie). */
function erode(mask: Uint8Array, width: number, height: number, r: number): Uint8Array {
  return morph(mask, width, height, r, 1);
}

/** Maksimum w kwadratowym oknie. */
function dilate(mask: Uint8Array, width: number, height: number, r: number): Uint8Array {
  return morph(mask, width, height, r, 0);
}

/** `keepAll` = 1: erozja (piksel zostaje, gdy całe okno jest ustawione), 0: dylatacja. */
function morph(mask: Uint8Array, width: number, height: number, r: number, keepAll: 0 | 1): Uint8Array {
  const pass = (src: Uint8Array, horizontal: boolean): Uint8Array => {
    const out = new Uint8Array(src.length);
    const lines = horizontal ? height : width;
    const length = horizontal ? width : height;
    const at = (line: number, k: number): number => (horizontal ? line * width + k : k * width + line);
    for (let line = 0; line < lines; line++) {
      // Liczba ustawionych pikseli w oknie [k-r, k+r], liczona przesuwnie.
      let sum = 0;
      for (let k = 0; k <= Math.min(r, length - 1); k++) sum += src[at(line, k)]!;
      for (let k = 0; k < length; k++) {
        const lo = Math.max(0, k - r);
        const hi = Math.min(length - 1, k + r);
        const size = hi - lo + 1;
        out[at(line, k)] = keepAll ? (sum === size ? 1 : 0) : sum > 0 ? 1 : 0;
        if (k + r + 1 < length) sum += src[at(line, k + r + 1)]!;
        if (k - r >= 0) sum -= src[at(line, k - r)]!;
      }
    }
    return out;
  };
  return pass(pass(mask, true), false);
}

/** Uśrednia tylko z podobnymi sąsiadami: ziarno znika, krawędzie liter zostają. */
function smoothGrain({ data, width, height, channels }: Raster, threshold: number): Raster {
  const out = new Uint8ClampedArray(data);
  const stride = width * channels;
  const around = [-stride - channels, -stride, -stride + channels, -channels, channels, stride - channels, stride, stride + channels];
  const [n0, n1, n2, n3, n4, n5, n6, n7] = around as [number, number, number, number, number, number, number, number];
  for (let y = 1; y < height - 1; y++) {
    for (let i = y * stride + channels, end = (y + 1) * stride - channels; i < end; i++) {
      const v = data[i]!;
      const low = v - threshold;
      const high = v + threshold;
      let sum = v * 2;
      let count = 2;
      let n = data[i + n0]!;
      if (n > low && n < high) (sum += n), count++;
      n = data[i + n1]!;
      if (n > low && n < high) (sum += n), count++;
      n = data[i + n2]!;
      if (n > low && n < high) (sum += n), count++;
      n = data[i + n3]!;
      if (n > low && n < high) (sum += n), count++;
      n = data[i + n4]!;
      if (n > low && n < high) (sum += n), count++;
      n = data[i + n5]!;
      if (n > low && n < high) (sum += n), count++;
      n = data[i + n6]!;
      if (n > low && n < high) (sum += n), count++;
      n = data[i + n7]!;
      if (n > low && n < high) (sum += n), count++;
      out[i] = sum / count;
    }
  }
  return { data: out, width, height, channels };
}

/** Najmniejszy odstęp między jasnością druku a punktem bieli, przy którym cienkie kreski zostają. */
const FAINT_RANGE = 115;

/** Jak ciemny jest druk na tej stronie (najciemniejsze 2% bez marginesów). */
function inkLevel({ data, width, height, channels }: Raster): number {
  const histogram = new Uint32Array(256);
  let count = 0;
  for (let y = Math.round(height * 0.08); y < height * 0.92; y += 2) {
    for (let x = Math.round(width * 0.08); x < width * 0.92; x += 2) {
      histogram[data[(y * width + x) * channels + (channels === 3 ? 1 : 0)]!]!++;
      count++;
    }
  }
  return percentile(histogram, count, 0.02);
}

function toneCurve({ whitePoint: chosen, blackPoint, gamma, contrast }: Filters, ink: number): Uint8ClampedArray {
  const curve = new Uint8ClampedArray(256);
  // Przy bladym lub nieostrym druku niski punkt bieli wybieliłby cienkie kreski razem z przebitkami.
  const whitePoint = Math.max(chosen, Math.min(228, ink + FAINT_RANGE));
  // Wyblakły druk (jasny nawet w środku kreski) dociągamy do czerni, zamiast wybielać go razem z tłem.
  const black = Math.min(whitePoint - 50, blackPoint + Math.min(85, Math.max(0, ink - 45)));
  const range = Math.max(10, whitePoint - black);
  const mixing = contrast / 100;
  for (let v = 0; v < 256; v++) {
    const t = Math.min(1, Math.max(0, (v - black) / range)) ** (gamma / 100);
    curve[v] = 255 * (t + mixing * (t * t * (3 - 2 * t) - t));
  }
  return curve;
}

function applyCurve({ data }: Raster, curve: Uint8ClampedArray): void {
  for (let i = 0; i < data.length; i++) data[i] = curve[data[i]!]!;
}

function unsharp({ data, width, height, channels }: Raster, amount: number): Raster {
  const out = new Uint8ClampedArray(data);
  const stride = width * channels;
  for (let y = 1; y < height - 1; y++) {
    for (let i = y * stride + channels, end = (y + 1) * stride - channels; i < end; i++) {
      const v = data[i]!;
      const blurred =
        (v * 4 +
          (data[i - channels]! + data[i + channels]! + data[i - stride]! + data[i + stride]!) * 2 +
          data[i - stride - channels]! +
          data[i - stride + channels]! +
          data[i + stride - channels]! +
          data[i + stride + channels]!) /
        16;
      const detail = v - blurred;
      if (detail > 2 || detail < -2) out[i] = v + detail * amount;
    }
  }
  return { data: out, width, height, channels };
}

/** Próg liczony osobno dla każdego piksela z jego otoczenia (Sauvola). Sumy przesuwane, bez obrazu całkowego w RAM. */
function sauvola({ data, width, height, channels }: Raster): Raster {
  const radius = Math.max(7, Math.round(Math.max(width, height) / 130));
  const k = 0.18;
  const out = new Uint8ClampedArray(data.length);
  const sums = new Float64Array(width);
  const squares = new Float64Array(width);
  let rows = 0;
  const change = (y: number, sign: 1 | -1): void => {
    for (let x = 0, i = y * width * channels; x < width; x++, i += channels) {
      const v = data[i]!;
      sums[x]! += sign * v;
      squares[x]! += sign * v * v;
    }
    rows += sign;
  };
  for (let y = 0; y < Math.min(radius, height); y++) change(y, 1);
  for (let y = 0; y < height; y++) {
    if (y + radius < height) change(y + radius, 1);
    if (y - radius - 1 >= 0) change(y - radius - 1, -1);
    let sum = 0;
    let square = 0;
    let columns = 0;
    for (let x = 0; x < Math.min(radius, width); x++) {
      sum += sums[x]!;
      square += squares[x]!;
      columns++;
    }
    for (let x = 0; x < width; x++) {
      if (x + radius < width) {
        sum += sums[x + radius]!;
        square += squares[x + radius]!;
        columns++;
      }
      if (x - radius - 1 >= 0) {
        sum -= sums[x - radius - 1]!;
        square -= squares[x - radius - 1]!;
        columns--;
      }
      const n = rows * columns;
      const mean = sum / n;
      const deviation = Math.sqrt(Math.max(0, square / n - mean * mean));
      const i = (y * width + x) * channels;
      const value = data[i]! > mean * (1 + k * (deviation / 128 - 1)) ? 255 : 0;
      for (let c = 0; c < channels; c++) out[i + c] = value;
    }
  }
  return { data: out, width, height, channels };
}
