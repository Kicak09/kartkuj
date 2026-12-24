import { fullFrame, type Outline, type Point, type Quad } from '../imaging/geometry';
import { blur, closeRows, closeText, histogramOf, likeCentre, otsu, percentile, shrinkTo, splitChannels, type Gray, type Pixels } from './gray';

const WORK_EDGE = 320;

export interface Detection {
  /** Obrys strony lub rozkładówki w ułamkach kadru. */
  outline: Outline;
  /** false: nie widać brzegów kartki, obrys to cały kadr. */
  found: boolean;
  /** Wszystkie cztery rogi mieszczą się w kadrze. */
  cornersVisible: boolean;
  /** Udział strony w kadrze. */
  area: number;
  /** Największe odchylenie kąta w rogu od 90°. */
  angleError: number;
}

interface Candidate {
  quad: Quad;
  mask: Uint8Array;
  score: number;
}

/** Tak pewny obrys nie potrzebuje już drugiego zdania. */
const CLEAR = 0.85;
/** Kanał koloru papieru wygrywa dopiero wtedy, gdy zwykłe kanały dają słabszy obrys: ma mniej dokładne brzegi. */
const COLOUR_TRUST = 0.88;

export function detectPage(pixels: Pixels, spread: boolean): Detection {
  const { paper, luma } = splitChannels(pixels);
  return detectOutline([paper, luma], () => likeCentre(pixels, WORK_EDGE), spread);
}

/**
 * Szuka jasnej kartki na ciemniejszym tle, osobno w każdym z podanych kanałów, i wybiera najpewniejszy wynik.
 * `colour`: podobieństwo do papieru ze środka kadru, dla starych kartek na blacie o podobnej jasności.
 * Kanał "papierowości" odcina biały papier od kolorowego blatu, jasność - pożółkły papier od ciemnego.
 */
function detectOutline(channels: Gray[], colour: () => Gray, spread: boolean): Detection {
  const views = channels.map((channel) => shrinkTo(channel, WORK_EDGE));
  const small = views[0]!;
  const { width, height } = small;
  const total = width * height;

  let best: Candidate | null = null;
  for (const pass of [...views, colour]) {
    const extra = typeof pass === 'function';
    // Kosztowny kanał koloru tylko wtedy, gdy zwykłe zawodzą.
    if (extra && best && best.score >= CLEAR) break;
    const view = extra ? pass() : pass;
    const trust = extra ? COLOUR_TRUST : 1;
    const clean = blur(closeText(view, 4), 1);
    const edges = gradient(clean);
    const histogram = histogramOf(clean);
    const base = otsu(histogram, total);
    const bright = percentile(histogram, total, 0.9);
    const masks = [base, (base + bright) / 2, base * 0.8, bright * 0.86].map((level) => paperMask(clean, level, spread));
    // Jasny blat albo światło mocno z boku: zamiast jasności decyduje zamknięta linia krawędzi dookoła kartki.
    for (const step of [7, 12, 18, 26]) masks.push(enclosedMask(edges, width, height, step));
    for (const mask of masks) {
      if (!mask) continue;
      const quad = fitQuad(mask, width, height);
      if (!quad) continue;
      const score = trust * rate(quad, mask, edges, width, height);
      if (score > 0 && (!best || score > best.score)) best = { quad, mask, score };
    }
  }

  if (!best) {
    const x = spread ? spineIn(small, fullQuad(width, height)) : [0.5, 0.5];
    const outline = fullFrame(spread);
    if (spread) {
      outline[1]!.x = x[0]!;
      outline[4]!.x = x[1]!;
    }
    return { outline, found: false, cornersVisible: false, area: 1, angleError: 0 };
  }

  const { quad, mask } = best;
  const inside = (p: Point): boolean =>
    p.x > width * 0.008 && p.y > height * 0.008 && p.x < width * 0.992 && p.y < height * 0.992;
  const normal = (p: Point): Point => ({ x: clamp01(p.x / width), y: clamp01(p.y / height) });
  let points: Point[] = quad;
  if (spread) {
    const [top, bottom] = spineIn(small, quad);
    const [tl, tr, br, bl] = quad;
    points = [
      tl,
      edgeAt(mask, width, height, mix(tl, tr, top!), quad, 1),
      tr,
      br,
      edgeAt(mask, width, height, mix(bl, br, bottom!), quad, -1),
      bl,
    ];
  }
  return {
    outline: points.map(normal),
    found: true,
    cornersVisible: quad.every(inside),
    area: polygonArea(quad) / total,
    angleError: Math.max(...quad.map((_, i) => Math.abs(cornerAngle(quad, i) - 90))),
  };
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const mix = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const fullQuad = (w: number, h: number): Quad => [{ x: 0, y: 0 }, { x: w - 1, y: 0 }, { x: w - 1, y: h - 1 }, { x: 0, y: h - 1 }];

function gradient({ data, width, height }: Gray): Float32Array {
  const out = new Float32Array(data.length);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      out[i] = Math.hypot(data[i + 1]! - data[i - 1]!, data[i + width]! - data[i - width]!);
    }
  }
  return out;
}

/** Największy jasny obszar; w rozkładówce łączy dwie strony rozdzielone ciemnym grzbietem. */
function paperMask({ data, width }: Gray, threshold: number, spread: boolean): Uint8Array | null {
  const labels = new Int32Array(data.length);
  const sizes: number[] = [0];
  const stack: number[] = [];
  for (let start = 0; start < data.length; start++) {
    if (labels[start] !== 0 || data[start]! <= threshold) continue;
    const label = sizes.length;
    let size = 0;
    labels[start] = label;
    stack.push(start);
    while (stack.length > 0) {
      const i = stack.pop()!;
      size++;
      const x = i % width;
      if (x > 0) visit(i - 1);
      if (x < width - 1) visit(i + 1);
      if (i >= width) visit(i - width);
      if (i < data.length - width) visit(i + width);
    }
    sizes.push(size);
    function visit(i: number): void {
      if (labels[i] === 0 && data[i]! > threshold) {
        labels[i] = label;
        stack.push(i);
      }
    }
  }
  const largest = Math.max(...sizes);
  if (largest < data.length * 0.1) return null;
  const keep = new Set<number>();
  sizes.forEach((size, label) => {
    if (label > 0 && (size === largest || (spread && size > largest * 0.35))) keep.add(label);
  });
  const mask = new Uint8Array(data.length);
  for (let i = 0; i < mask.length; i++) if (keep.has(labels[i]!)) mask[i] = 1;
  return mask;
}

/** Wszystko, do czego nie da się dojść od brzegu kadru bez przekroczenia krawędzi. */
function enclosedMask(edges: Float32Array, width: number, height: number, step: number): Uint8Array | null {
  const mask = new Uint8Array(edges.length).fill(1);
  const stack: number[] = [];
  const visit = (i: number): void => {
    if (mask[i] && edges[i]! < step) {
      mask[i] = 0;
      stack.push(i);
    }
  };
  for (let x = 0; x < width; x++) visit(x), visit((height - 1) * width + x);
  for (let y = 0; y < height; y++) visit(y * width), visit(y * width + width - 1);
  while (stack.length > 0) {
    const i = stack.pop()!;
    const x = i % width;
    if (x > 0) visit(i - 1);
    if (x < width - 1) visit(i + 1);
    if (i >= width) visit(i - width);
    if (i < edges.length - width) visit(i + width);
  }
  const share = mask.reduce((sum, v) => sum + v, 0) / mask.length;
  return share < 0.12 || share > 0.97 ? null : mask;
}

/** Cztery proste dopasowane do brzegów obszaru; rogi to ich przecięcia. */
function fitQuad(mask: Uint8Array, width: number, height: number): Quad | null {
  const corners: Quad = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }];
  const extremes = [Infinity, -Infinity, -Infinity, Infinity];
  const left = new Int32Array(height).fill(-1);
  const right = new Int32Array(height).fill(-1);
  const top = new Int32Array(width).fill(-1);
  const bottom = new Int32Array(width).fill(-1);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!mask[y * width + x]) continue;
      if (left[y]! < 0) left[y] = x;
      right[y] = x;
      if (top[x]! < 0) top[x] = y;
      bottom[x] = y;
      const sum = x + y;
      const diff = x - y;
      if (sum < extremes[0]!) (extremes[0] = sum), (corners[0] = { x, y });
      if (diff > extremes[1]!) (extremes[1] = diff), (corners[1] = { x, y });
      if (sum > extremes[2]!) (extremes[2] = sum), (corners[2] = { x, y });
      if (diff < extremes[3]!) (extremes[3] = diff), (corners[3] = { x, y });
    }
  }
  const [tl, tr, br, bl] = corners;
  if (tr.x - tl.x < width * 0.2 || br.x - bl.x < width * 0.2 || bl.y - tl.y < height * 0.2 || br.y - tr.y < height * 0.2) {
    return null;
  }
  // Linie w postaci u = k * t + m, gdzie t biegnie wzdłuż boku.
  const l = fitLine(left, tl.y, bl.y);
  const r = fitLine(right, tr.y, br.y);
  const t = fitLine(top, tl.x, tr.x);
  const b = fitLine(bottom, bl.x, br.x);
  if (!l || !r || !t || !b) return null;
  const cross = (side: Line, flat: Line): Point => {
    const y = (flat.k * side.m + flat.m) / (1 - flat.k * side.k);
    return { x: side.k * y + side.m, y };
  };
  const quad: Quad = [cross(l, t), cross(r, t), cross(r, b), cross(l, b)];
  const limit = 0.12 * Math.max(width, height);
  return quad.map((p, i) => (Math.hypot(p.x - corners[i]!.x, p.y - corners[i]!.y) > limit ? corners[i]! : p)) as Quad;
}

interface Line {
  k: number;
  m: number;
}

/** Prosta przez brzeg, odporna na palce, zakładki i zaokrąglone rogi: trzykrotnie odrzuca punkty odstające. */
function fitLine(values: Int32Array, from: number, to: number): Line | null {
  const pad = (to - from) * 0.08;
  let points: Array<[t: number, u: number]> = [];
  for (let t = Math.ceil(from + pad); t <= to - pad; t++) if (values[t]! >= 0) points.push([t, values[t]!]);
  let line: Line | null = null;
  for (let pass = 0; pass < 4; pass++) {
    const n = points.length;
    if (n < 8) return line;
    const mt = points.reduce((s, p) => s + p[0], 0) / n;
    const mu = points.reduce((s, p) => s + p[1], 0) / n;
    const spread = points.reduce((s, p) => s + (p[0] - mt) ** 2, 0) || 1;
    const k = points.reduce((s, p) => s + (p[0] - mt) * (p[1] - mu), 0) / spread;
    line = { k, m: mu - k * mt };
    const { m } = line;
    const errors = points.map((p) => Math.abs(p[1] - k * p[0] - m));
    const cut = Math.max(1.5, [...errors].sort((a, b) => a - b)[Math.floor(n * 0.75)]! * 1.5);
    const kept = points.filter((_, i) => errors[i]! <= cut);
    if (kept.length === n) break;
    points = kept;
  }
  return line;
}

export function polygonArea(points: Point[]): number {
  let sum = 0;
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length]!;
    sum += p.x * q.y - q.x * p.y;
  });
  return Math.abs(sum) / 2;
}

function cornerAngle(quad: Quad, i: number): number {
  const p = quad[i]!;
  const a = quad[(i + 3) % 4]!;
  const b = quad[(i + 1) % 4]!;
  const dot = (a.x - p.x) * (b.x - p.x) + (a.y - p.y) * (b.y - p.y);
  return (Math.acos(dot / (Math.hypot(a.x - p.x, a.y - p.y) * Math.hypot(b.x - p.x, b.y - p.y) || 1)) * 180) / Math.PI;
}

/** Ocena obrysu: wypełnienie papierem, wyraźna krawędź pod bokami, rozsądne kąty. 0 = odrzuć. */
function rate(quad: Quad, mask: Uint8Array, edges: Float32Array, width: number, height: number): number {
  const area = polygonArea(quad);
  if (area < width * height * 0.12) return 0;
  for (let i = 0; i < 4; i++) if (Math.abs(cornerAngle(quad, i) - 90) > 35) return 0;
  let covered = 0;
  for (let i = 0; i < mask.length; i++) covered += mask[i]!;
  const fill = Math.min(1, covered / area);
  if (fill < 0.75) return 0;

  let supported = 0;
  let samples = 0;
  for (let side = 0; side < 4; side++) {
    const a = quad[side]!;
    const b = quad[(side + 1) % 4]!;
    const nx = b.y - a.y;
    const ny = a.x - b.x;
    const norm = Math.hypot(nx, ny) || 1;
    for (let s = 1; s < 24; s++) {
      const p = mix(a, b, s / 24);
      let strongest = 0;
      for (let d = -3; d <= 3; d++) {
        const x = Math.round(p.x + (nx / norm) * d);
        const y = Math.round(p.y + (ny / norm) * d);
        // Brzeg samego kadru to nie brzeg kartki.
        if (x >= 3 && y >= 3 && x < width - 3 && y < height - 3) strongest = Math.max(strongest, edges[y * width + x]!);
      }
      samples++;
      if (strongest > 14) supported++;
    }
  }
  const support = supported / samples;
  return support < 0.45 ? 0 : fill * support;
}

/** Rzeczywisty brzeg kartki przy grzbiecie: gruba książka bywa tam wklęsła względem prostej między rogami. */
function edgeAt(mask: Uint8Array, width: number, height: number, p: Point, quad: Quad, direction: 1 | -1): Point {
  const x = Math.min(width - 1, Math.max(0, Math.round(p.x)));
  const reach = Math.round(Math.abs(quad[3].y - quad[0].y) * 0.07);
  for (let d = -reach; d <= reach; d++) {
    const y = Math.round(p.y) + d * direction;
    if (y >= 0 && y < height && mask[y * width + x]) return { x: p.x, y };
  }
  return p;
}

/**
 * Grzbiet: linia od góry do dołu w środkowej części, która omija druk i biegnie cieniem.
 * Zwraca położenie na górnym i dolnym brzegu (0-1).
 */
function spineIn(raw: Gray, quad: Quad): [top: number, bottom: number] {
  const clean = closeRows(raw, 6);
  const columns = 200;
  const rows = 48;
  const shade = new Float32Array(columns * rows);
  const print = new Float32Array(columns * rows);
  const [tl, tr, br, bl] = quad;
  const at = (image: Gray, p: Point): number =>
    image.data[
      Math.min(image.height - 1, Math.max(0, Math.round(p.y))) * image.width +
        Math.min(image.width - 1, Math.max(0, Math.round(p.x)))
    ]!;
  for (let r = 0; r < rows; r++) {
    const v = 0.06 + (0.88 * r) / (rows - 1);
    for (let c = 0; c < columns; c++) {
      const p = mix(mix(tl, tr, c / (columns - 1)), mix(bl, br, c / (columns - 1)), v);
      shade[r * columns + c] = at(clean, p);
      print[r * columns + c] = Math.max(0, at(clean, p) - at(raw, p));
    }
  }
  let best = -Infinity;
  let result: [number, number] = [0.5, 0.5];
  const side = 9;
  for (let top = 70; top <= 130; top++) {
    for (let bottom = Math.max(70, top - 10); bottom <= Math.min(130, top + 10); bottom++) {
      let dark = 0;
      let ink = 0;
      for (let r = 0; r < rows; r++) {
        const c = Math.round(top + ((bottom - top) * r) / (rows - 1));
        const i = r * columns + c;
        dark += Math.min(130, (shade[i - side]! + shade[i + side]!) / 2 - shade[i]!);
        ink += print[i - 1]! + print[i]! + print[i + 1]!;
      }
      const offCentre = Math.abs((top + bottom) / 2 - 100) / 30;
      const score = dark / rows - (ink / rows) * 0.8 - offCentre * offCentre * 5 - Math.abs(top - bottom) * 0.12;
      if (score > best) {
        best = score;
        result = [top / (columns - 1), bottom / (columns - 1)];
      }
    }
  }
  return result;
}
