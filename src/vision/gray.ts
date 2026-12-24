/** Mały obraz jednokanałowy do analizy (kilkaset pikseli). */
export interface Gray {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface Pixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** Jasność (luma) i "papierowość": najciemniejszy kanał, w którym papier odcina się od drewna i kolorowego blatu. */
export function splitChannels({ data, width, height }: Pixels): { luma: Gray; paper: Gray } {
  const n = width * height;
  const luma = new Uint8ClampedArray(n);
  const paper = new Uint8ClampedArray(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = data[p]!;
    const g = data[p + 1]!;
    const b = data[p + 2]!;
    luma[i] = (r * 77 + g * 150 + b * 29) >> 8;
    paper[i] = r < g ? (r < b ? r : b) : g < b ? g : b;
  }
  return { luma: { data: luma, width, height }, paper: { data: paper, width, height } };
}

/**
 * Podobieństwo koloru do papieru ze środka kadru: 255 = taki sam. Odcina stare, pożółkłe kartki od drewna, koca
 * i jasnego blatu, których jasność jest podobna. Odcień liczy się mocniej niż jasność, bo światło pada nierówno.
 */
export function likeCentre({ data, width, height }: Pixels, edge = 320): Gray {
  const planes = [0, 1, 2].map((c) => {
    const plane = new Uint8ClampedArray(width * height);
    for (let i = 0; i < plane.length; i++) plane[i] = data[i * 4 + c]!;
    // Najpierw znika pismo i kratka, potem słoje drewna i splot materiału.
    return blur(closeText(shrinkTo({ data: plane, width, height }, edge), 3), 2);
  }) as [Gray, Gray, Gray];
  const { width: w, height: h } = planes[0];
  const n = w * h;
  const features = [new Float32Array(n), new Float32Array(n), new Float32Array(n)] as const;
  for (let i = 0; i < n; i++) {
    const [r, g, b] = planes.map((plane) => Math.log(plane.data[i]! + 12)) as [number, number, number];
    features[0][i] = r - g;
    features[1][i] = g - b;
    features[2][i] = (r + g + b) / 3;
  }
  const centre = features.map((feature) => {
    const values: number[] = [];
    for (let y = Math.round(h * 0.25); y < h * 0.75; y += 2) {
      for (let x = Math.round(w * 0.25); x < w * 0.75; x += 2) if (Math.abs(x / w - 0.5) > 0.08) values.push(feature[y * w + x]!);
    }
    return values.sort((a, b) => a - b)[values.length >> 1]!;
  });
  const out = new Uint8ClampedArray(n);
  for (let i = 0; i < n; i++) {
    const hue = Math.hypot(features[0][i]! - centre[0]!, features[1][i]! - centre[1]!);
    out[i] = 255 - 255 * Math.min(1, Math.hypot(hue * 3, (features[2][i]! - centre[2]!) * 0.8));
  }
  return { data: out, width: w, height: h };
}

/** Zmniejsza do podanych wymiarów przez uśrednianie pól. */
export function shrink(source: Gray, width: number, height: number): Gray {
  const { data, width: sw, height: sh } = source;
  const out = new Uint8ClampedArray(width * height);
  const columns = Array.from({ length: width + 1 }, (_, x) => Math.floor((x * sw) / width));
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor((y * sh) / height);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * sh) / height));
    for (let x = 0; x < width; x++) {
      const x0 = columns[x]!;
      const x1 = Math.max(x0 + 1, columns[x + 1]!);
      let sum = 0;
      for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) sum += data[j * sw + i]!;
      out[y * width + x] = sum / ((y1 - y0) * (x1 - x0));
    }
  }
  return { data: out, width, height };
}

export function shrinkTo(source: Gray, longEdge: number): Gray {
  const scale = longEdge / Math.max(source.width, source.height);
  if (scale >= 1) return source;
  return shrink(source, Math.max(1, Math.round(source.width * scale)), Math.max(1, Math.round(source.height * scale)));
}

/** Maksimum (sign = 1) lub minimum (sign = -1) w kwadratowym oknie. */
function extreme(source: Gray, radius: number, sign: 1 | -1, verticalOnly = false): Gray {
  const { width, height } = source;
  let input = source.data;
  for (const [step, length, lines, lineStep] of [
    [1, width, height, width],
    [width, height, width, 1],
  ] as const) {
    if (verticalOnly && step === 1) continue;
    const out = new Uint8ClampedArray(input.length);
    for (let l = 0; l < lines; l++) {
      const start = l * lineStep;
      for (let i = 0; i < length; i++) {
        const from = Math.max(0, i - radius);
        const to = Math.min(length - 1, i + radius);
        let best = input[start + from * step]!;
        for (let k = from + 1; k <= to; k++) {
          const v = input[start + k * step]!;
          if (sign > 0 ? v > best : v < best) best = v;
        }
        out[start + i * step] = best;
      }
    }
    input = out;
  }
  return { data: input, width, height };
}

/** Domknięcie: zamalowuje ciemny druk kolorem papieru, zostawia krawędzie kartki. */
export const closeText = (source: Gray, radius: number): Gray => extreme(extreme(source, radius, 1), radius, -1);

/** Domknięcie tylko w pionie: znikają poziome wiersze druku, a pionowy cień grzbietu zostaje nietknięty. */
export const closeRows = (source: Gray, radius: number): Gray =>
  extreme(extreme(source, radius, 1, true), radius, -1, true);

/** Rozmycie pudełkowe w czasie niezależnym od promienia. */
export function blur(source: Gray, radius: number): Gray {
  const { width, height } = source;
  let input = source.data;
  for (const [step, length, lines, lineStep] of [
    [1, width, height, width],
    [width, height, width, 1],
  ] as const) {
    const out = new Uint8ClampedArray(input.length);
    for (let l = 0; l < lines; l++) {
      const start = l * lineStep;
      let sum = 0;
      let count = 0;
      for (let k = 0; k <= Math.min(radius, length - 1); k++) {
        sum += input[start + k * step]!;
        count++;
      }
      for (let i = 0; i < length; i++) {
        out[start + i * step] = sum / count;
        const add = i + radius + 1;
        const drop = i - radius;
        if (add < length) {
          sum += input[start + add * step]!;
          count++;
        }
        if (drop >= 0) {
          sum -= input[start + drop * step]!;
          count--;
        }
      }
    }
    input = out;
  }
  return { data: input, width, height };
}

export function percentile(histogram: ArrayLike<number>, total: number, fraction: number): number {
  let left = total * fraction;
  for (let v = 0; v < histogram.length; v++) {
    left -= histogram[v]!;
    if (left <= 0) return v;
  }
  return histogram.length - 1;
}

export function histogramOf({ data }: Gray): Uint32Array {
  const histogram = new Uint32Array(256);
  for (let i = 0; i < data.length; i++) histogram[data[i]!]!++;
  return histogram;
}

/** Próg Otsu: najlepszy podział na jasne i ciemne. */
export function otsu(histogram: Uint32Array, total: number): number {
  let sum = 0;
  for (let v = 0; v < 256; v++) sum += v * histogram[v]!;
  let below = 0;
  let sumBelow = 0;
  let best = 0;
  let threshold = 127;
  for (let v = 0; v < 255; v++) {
    below += histogram[v]!;
    sumBelow += v * histogram[v]!;
    if (below === 0 || below === total) continue;
    const gap = sumBelow / below - (sum - sumBelow) / (total - below);
    const score = below * (total - below) * gap * gap;
    if (score > best) {
      best = score;
      threshold = v;
    }
  }
  return threshold;
}
