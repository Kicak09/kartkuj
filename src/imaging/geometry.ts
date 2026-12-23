export interface Point {
  x: number;
  y: number;
}
/** Lewy górny, prawy górny, prawy dolny, lewy dolny. */
export type Quad = [Point, Point, Point, Point];

/**
 * Obrys w ułamkach szerokości i wysokości zdjęcia (po obrocie).
 * 4 punkty: jedna strona. 6 punktów: rozkładówka, zgodnie z ruchem wskazówek zegara:
 * lewy górny, grzbiet góra, prawy górny, prawy dolny, grzbiet dół, lewy dolny.
 */
export type Outline = Point[];

export type Matrix = [number, number, number, number, number, number, number, number, number];

/** Przekształcenie perspektywiczne kwadratu jednostkowego na czworokąt. */
export function unitToQuad([p0, p1, p2, p3]: Quad): Matrix {
  const dx1 = p1.x - p2.x;
  const dx2 = p3.x - p2.x;
  const dy1 = p1.y - p2.y;
  const dy2 = p3.y - p2.y;
  const sx = p0.x - p1.x + p2.x - p3.x;
  const sy = p0.y - p1.y + p2.y - p3.y;
  const det = dx1 * dy2 - dx2 * dy1 || 1e-9;
  const g = (sx * dy2 - dx2 * sy) / det;
  const h = (dx1 * sy - sx * dy1) / det;
  return [
    p1.x - p0.x + g * p1.x, p3.x - p0.x + h * p3.x, p0.x,
    p1.y - p0.y + g * p1.y, p3.y - p0.y + h * p3.y, p0.y,
    g, h, 1,
  ];
}

export const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

/** Czworokąty kolejnych stron w pikselach zdjęcia. */
export function pageQuads(outline: Outline, width: number, height: number): Quad[] {
  const p = outline.map(({ x, y }) => ({ x: x * width, y: y * height }));
  return p.length === 6
    ? [[p[0]!, p[1]!, p[4]!, p[5]!], [p[1]!, p[2]!, p[3]!, p[4]!]]
    : [[p[0]!, p[1]!, p[2]!, p[3]!]];
}

export const fullFrame = (spread: boolean, spineX = 0.5): Outline =>
  spread
    ? [{ x: 0, y: 0 }, { x: spineX, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: spineX, y: 1 }, { x: 0, y: 1 }]
    : [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];

/** Obraz w pamięci: 1 kanał (szarość) albo 3 (RGB), bajty przeplatane. */
export interface Raster {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  channels: 1 | 3;
}

/** Zmniejsza dwukrotnie przez uśrednianie. */
export function halve({ data, width, height, channels }: Raster): Raster {
  const w = width >> 1;
  const h = height >> 1;
  const out = new Uint8ClampedArray(w * h * channels);
  const stride = width * channels;
  let o = 0;
  for (let y = 0; y < h; y++) {
    let i = y * 2 * stride;
    for (let x = 0; x < w; x++, i += channels) {
      for (let c = 0; c < channels; c++, i++) {
        out[o++] = (data[i]! + data[i + channels]! + data[i + stride]! + data[i + stride + channels]! + 2) >> 2;
      }
    }
  }
  return { data: out, width: w, height: h, channels };
}

export interface WarpOptions {
  quad: Quad;
  width: number;
  height: number;
  /** Nachylenie wierszy tekstu w radianach, do wyrównania. */
  skew: number;
  /** Ile obciąć z lewej i prawej oraz z góry i dołu, w ułamkach strony. */
  insetLeft: number;
  insetRight: number;
  insetY: number;
  /** Wygięcie wierszy do wyprostowania: przesunięcie w pionie (ułamek wysokości) dla położenia u. */
  bend?: (u: number) => number;
  /** Dodatkowe przesunięcie w pionie zależne od miejsca na gotowej stronie (ułamek jej wysokości). */
  curl?: (u: number, v: number) => number;
}

/** Prostuje stronę jednym próbkowaniem: perspektywa, przechył i przycięcie naraz, bez zbędnego rozmywania. */
export function warpPage(source: Raster, options: WarpOptions): Raster {
  const { width, height, skew, insetLeft, insetRight, insetY } = options;
  let src = source;
  let [p0, p1, p2, p3] = options.quad;
  // Przy mocnym zmniejszaniu najpierw uśredniamy, żeby cienkie kreski nie znikały między próbkami.
  const density = Math.max(distance(p0, p1), distance(p3, p2)) / width;
  for (let d = density; d > 1.7; d /= 2) {
    src = halve(src);
    [p0, p1, p2, p3] = [p0, p1, p2, p3].map(({ x, y }) => ({ x: x / 2, y: y / 2 })) as Quad;
  }
  const [a, b, c, d, e, f, g, h] = unitToQuad([p0, p1, p2, p3]);
  const { data, width: sw, height: sh, channels } = src;
  const out = new Uint8ClampedArray(width * height * channels).fill(255);
  const cos = Math.cos(skew);
  const sin = Math.sin(skew);
  const spanU = (1 - insetLeft - insetRight) / width;
  const spanV = (1 - 2 * insetY) / height;
  const centreU = insetLeft + (1 - insetLeft - insetRight) / 2;
  const stride = sw * channels;
  // Oś łuku jest prostopadła do wierszy, więc wystarczy jedna wartość na kolumnę wyniku.
  const lift = new Float32Array(width);
  if (options.bend) for (let x = 0; x < width; x++) lift[x] = options.bend((x + 0.5) / width) * (1 - 2 * insetY);
  // Reszta łuku zmienia się powoli, więc wystarczy ją policzyć co kilka pikseli.
  const { curl } = options;
  const STEP = 8;
  const extra = new Float32Array(width + STEP + 1);
  for (let y = 0; y < height; y++) {
    if (curl && y % 4 === 0) {
      for (let x = 0; x < width + STEP; x += STEP) extra[x] = curl((x + 0.5) / width, (y + 0.5) / height) * (1 - 2 * insetY);
      for (let x = 0; x < width; x++) {
        const from = x - (x % STEP);
        extra[x] = extra[from]! + ((extra[from + STEP]! - extra[from]!) * (x - from)) / STEP;
      }
    }
    const dy = y + 0.5 - height / 2;
    let u = centreU + ((0.5 - width / 2) * cos - dy * sin) * spanU;
    let v = 0.5 + ((0.5 - width / 2) * sin + dy * cos) * spanV;
    const du = cos * spanU;
    const dv = sin * spanV;
    let o = y * width * channels;
    for (let x = 0; x < width; x++, u += du, v += dv, o += channels) {
      // Poza stroną zostaje biel: ani blat, ani sąsiednia strona nie trafiają do wyniku.
      const t = v + lift[x]! + extra[x]!;
      if (u < 0 || u > 1 || t < 0 || t > 1) continue;
      const w = 1 / (g * u + h * t + 1);
      const sx = (a * u + b * t + c) * w - 0.5;
      const sy = (d * u + e * t + f) * w - 0.5;
      if (sx < -0.5 || sy < -0.5 || sx > sw - 0.5 || sy > sh - 0.5) continue;
      const ix = sx <= 0 ? 0 : sx >= sw - 1 ? sw - 2 : sx | 0;
      const iy = sy <= 0 ? 0 : sy >= sh - 1 ? sh - 2 : sy | 0;
      const fx = Math.min(1, Math.max(0, sx - ix));
      const fy = Math.min(1, Math.max(0, sy - iy));
      const i = iy * stride + ix * channels;
      for (let k = 0; k < channels; k++) {
        const top = data[i + k]! + (data[i + channels + k]! - data[i + k]!) * fx;
        const bottom = data[i + stride + k]! + (data[i + stride + channels + k]! - data[i + stride + k]!) * fx;
        out[o + k] = top + (bottom - top) * fy;
      }
    }
  }
  return { data: out, width, height, channels };
}
