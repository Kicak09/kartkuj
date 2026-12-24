import { pageQuads, warpPage, type Outline, type Quad } from '../imaging/geometry';
import { detectPage } from './detect';
import { closeText, histogramOf, percentile, shrink, splitChannels, type Gray, type Pixels } from './gray';
import { estimateBend } from './lines';

/** Pomiary jednej klatki podglądu. Wszystkie bramki automatu opierają się wyłącznie na nich. */
export interface Metrics {
  outline: Outline;
  found: boolean;
  cornersVisible: boolean;
  /** Udział strony w kadrze, 0-1. */
  area: number;
  /** Odchylenie rogów od kąta prostego, stopnie. */
  angle: number;
  /** Jasność papieru, 0-255. */
  brightness: number;
  /** Przepalona część strony, %. */
  glare: number;
  /** Ostrość liter w skali ok. 0-100, niezależna od jasności. */
  sharpness: number;
  /** Różnica jasności papieru i druku, 0-255. */
  contrast: number;
  /** Zmiana na samych stronach od poprzedniej klatki (dłoń, przewracana kartka), 0-100. Drżenie telefonu się nie liczy. */
  motion: number;
  /** Część strony zasłonięta dłonią wchodzącą od brzegu, %. */
  hand: number;
  /** Wygięcie wierszy, % wysokości strony. */
  curvature: number;
  /** Podobieństwo do ostatnio zapisanej strony: 1 = ta sama, 0 = zupełnie inna; null = nic nie zapisano. */
  similarity: number | null;
}

const PRINT_WIDTH = 72;
const PRINT_HEIGHT = 54;

/** Odcisk stron wyprostowanych do obrysu i sam kadr, na wypadek gdyby obrys się zmienił. */
interface Prints {
  page: Float32Array;
  luma: Gray;
  /** Obrys jest pewny, więc wystarczy porównać same strony. */
  sure: boolean;
}

/** Pamięta poprzednią klatkę i odcisk ostatnio zapisanej strony. */
export class FrameAnalyser {
  private previous: { pages: Gray[]; frame: Gray } | null = null;
  private latest: Prints | null = null;
  private saved: (Prints & { frame: Float32Array }) | null = null;
  private curvature = 0;

  /**
   * @param small zmniejszony kadr (ok. 640 px)
   * @param crops wycinki w pełnej rozdzielczości, bo rozmycia liter nie widać na zmniejszeniu
   */
  analyse(small: Pixels, crops: Pixels[], spread: boolean): Metrics {
    const { luma } = splitChannels(small);
    const detection = detectPage(small, spread);
    const quads = pageQuads(detection.outline, luma.width, luma.height);
    const pages = quads.map((quad) => flatten(luma, quad));

    let bright = 0;
    let burnt = 0;
    let size = 0;
    for (const page of pages) {
      const histogram = histogramOf(page);
      bright += percentile(histogram, page.data.length, 0.75) / pages.length;
      for (let v = 251; v < 256; v++) burnt += histogram[v]!;
      size += page.data.length;
    }

    const motion = this.motion(pages, luma);
    // Pomiar zgięcia jest najdroższy, a w ruchu i tak nic nie znaczy.
    if (motion < 6) {
      this.curvature = 100 * Math.max(...pages.map((page, i) => bendOf(page, spread ? (i === 0 ? 'right' : 'left') : null)));
    }
    const focus = crops.map(measureFocus).sort((a, b) => b.contrast - a.contrast);
    const text = focus.filter((f) => f.contrast > focus[0]!.contrast * 0.6);
    this.latest = { page: fingerprint(luma, spread ? [quads[0]!, quads[1]!] : quads), luma, sure: detection.found && detection.cornersVisible };
    return {
      outline: detection.outline,
      found: detection.found,
      cornersVisible: detection.cornersVisible,
      area: detection.area,
      angle: detection.angleError,
      brightness: bright,
      glare: (100 * burnt) / size,
      sharpness: Math.max(...text.map((f) => f.sharpness)),
      contrast: focus[0]!.contrast,
      motion,
      hand: Math.max(...quads.map((quad) => handOn(small, quad))),
      curvature: this.curvature,
      similarity: this.saved && this.likeSaved(this.latest),
    };
  }

  /** Zapamiętuje bieżącą stronę jako zapisaną, żeby nie zrobić jej drugi raz. */
  remember(): void {
    this.saved = this.latest && { ...this.latest, frame: frameprint(this.latest.luma) };
  }

  private likeSaved({ page, luma, sure }: Prints): number {
    const saved = this.saved!;
    const pages = similarity(page, saved.page);
    // Bez pewnego obrysu strona mogła zostać wycięta inaczej niż poprzednio: porównujemy jeszcze środki kadrów.
    return (sure && saved.sure) || pages > SURELY_SAME ? pages : Math.max(pages, similarity(frameprint(luma), saved.frame));
  }

  forget(): void {
    this.saved = null;
  }

  /**
   * Telefon w ręku zawsze trochę pływa, więc porównujemy strony wyprostowane do wykrytego obrysu, a nie całe kadry:
   * przesunięcie, obrót i zbliżenie telefonu wtedy znikają, a dłoń i przewracana kartka zostają.
   * Gdy brzegi kartki ledwo widać, obrys skacze z klatki na klatkę; wtedy prawdę mówi porównanie całych kadrów.
   */
  private motion(pages: Gray[], luma: Gray): number {
    const now = { pages: pages.map((page) => shrink(page, MOTION_WIDTH, MOTION_HEIGHT)), frame: shrink(luma, FRAME_WIDTH, Math.round((FRAME_WIDTH * luma.height) / luma.width)) };
    const before = this.previous;
    this.previous = now;
    if (before?.pages.length !== now.pages.length || before.frame.height !== now.frame.height) return 100;
    const pagesMoved = Math.max(...now.pages.map((page, i) => difference(page, before.pages[i]!)));
    return Math.min(100, pagesMoved < SURELY_STILL ? pagesMoved : Math.min(pagesMoved, difference(now.frame, before.frame)));
  }
}

const MOTION_WIDTH = 50;
const MOTION_HEIGHT = 70;
const FRAME_WIDTH = 60;
const SURELY_STILL = 2.5;
const SURELY_SAME = 0.8;

/** Średnia różnica przy najlepszym przesunięciu o najwyżej 2 pola, bo obrys bywa wykryty z małym błędem. */
function difference(now: Gray, before: Gray): number {
  const { width, height } = now;
  let least = Infinity;
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      let shift = 0;
      let sum = 0;
      const count = (width - 4) * (height - 4);
      for (const measure of [false, true]) {
        for (let y = 2; y < height - 2; y++) {
          for (let x = 2; x < width - 2; x++) {
            const change = now.data[y * width + x]! - before.data[(y + dy) * width + x + dx]!;
            if (measure) sum += Math.abs(change - shift);
            else shift += change;
          }
        }
        // Automatyczna ekspozycja zmienia jasność całej strony: to nie jest ruch.
        if (!measure) shift /= count;
      }
      least = Math.min(least, sum / count);
    }
  }
  return least;
}

function flatten(luma: Gray, quad: Quad): Gray {
  const { data, width, height } = warpPage(
    { ...luma, channels: 1 },
    { quad, width: 250, height: 350, skew: 0, insetLeft: 0.01, insetRight: 0.01, insetY: 0.01 },
  );
  return { data, width, height };
}

/** Obszar w kolorze skóry (względem koloru papieru), który wchodzi na stronę od brzegu. */
function handOn({ data, width, height }: Pixels, [tl, tr, br, bl]: Quad): number {
  const w = 60;
  const h = 84;
  const colors = new Float32Array(w * h * 3);
  const paper = [0, 1, 2].map(() => new Uint32Array(256));
  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) / h;
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w;
      const px = (tl.x * (1 - u) + tr.x * u) * (1 - v) + (bl.x * (1 - u) + br.x * u) * v;
      const py = (tl.y * (1 - u) + tr.y * u) * (1 - v) + (bl.y * (1 - u) + br.y * u) * v;
      const p = (Math.min(height - 1, Math.max(0, Math.round(py))) * width + Math.min(width - 1, Math.max(0, Math.round(px)))) * 4;
      for (let c = 0; c < 3; c++) {
        colors[(y * w + x) * 3 + c] = data[p + c]!;
        paper[c]![data[p + c]!]!++;
      }
    }
  }
  const [r0, g0, b0] = paper.map((histogram) => Math.max(1, percentile(histogram, w * h, 0.7))) as [number, number, number];
  const skin = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const r = colors[i * 3]! / r0;
    const g = colors[i * 3 + 1]! / g0;
    const b = colors[i * 3 + 2]! / b0;
    if (r > g * 1.08 && g > b * 1.02 && r - b > 0.12 && r - b < 0.6 && r > 0.3) skin[i] = 1;
  }
  let largest = 0;
  for (let start = 0; start < skin.length; start++) {
    const sx = start % w;
    const onBorder = sx === 0 || sx === w - 1 || start < w || start >= skin.length - w;
    if (!onBorder || skin[start] !== 1) continue;
    const stack = [start];
    skin[start] = 2;
    let size = 0;
    while (stack.length > 0) {
      const i = stack.pop()!;
      const x = i % w;
      size++;
      for (const [j, ok] of [[i - 1, x > 0], [i + 1, x < w - 1], [i - w, i >= w], [i + w, i < skin.length - w]] as const) {
        if (ok && skin[j] === 1) {
          skin[j] = 2;
          stack.push(j);
        }
      }
    }
    largest = Math.max(largest, size);
  }
  return (100 * largest) / skin.length;
}

function bendOf(page: Gray, spineSide: 'left' | 'right' | null): number {
  const bend = estimateBend(page, spineSide ? [spineSide] : ['left', 'right']);
  return bend ? Math.abs(bend.amount) : 0;
}

/** Energia krawędzi względem kontrastu: ostre litery mają strome zbocza, nieostre - łagodne. */
function measureFocus({ data, width, height }: Pixels): { sharpness: number; contrast: number } {
  const gray = new Uint8ClampedArray(width * height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) gray[i] = (data[p]! * 77 + data[p + 1]! * 150 + data[p + 2]! * 29) >> 8;
  const histogram = histogramOf({ data: gray, width, height });
  const contrast = percentile(histogram, gray.length, 0.9) - percentile(histogram, gray.length, 0.02);
  let sum = 0;
  let square = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const v = 4 * gray[i]! - gray[i - 1]! - gray[i + 1]! - gray[i - width]! - gray[i + width]!;
      sum += v;
      square += v * v;
    }
  }
  const n = (width - 2) * (height - 2);
  const variance = square / n - (sum / n) ** 2;
  return { contrast, sharpness: Math.min(100, (100 * Math.sqrt(Math.max(0, variance))) / Math.max(20, contrast)) };
}

/**
 * Odcisk strony, rozszerzony dHash: układ jaśniejszych i ciemniejszych miejsc po wyprostowaniu do obrysu.
 * Nie zależy od ekspozycji ani od niewielkiego przesunięcia telefonu.
 */
function fingerprint(luma: Gray, quads: Quad[]): Float32Array {
  const width = PRINT_WIDTH / quads.length;
  const out = new Float32Array(PRINT_WIDTH * PRINT_HEIGHT);
  quads.forEach((quad, q) => {
    const page = warpPage(
      { ...luma, channels: 1 },
      { quad, width: width * 3, height: PRINT_HEIGHT * 3, skew: 0, insetLeft: 0.06, insetRight: 0.06, insetY: 0.04 },
    );
    // Samo pismo: plamy, cień grzbietu i pożółkły papier są takie same na każdej stronie zeszytu.
    const flat: Gray = { data: page.data, width: page.width, height: page.height };
    const paper = closeText(flat, 4);
    const ink: Gray = { ...flat, data: flat.data.map((v, i) => paper.data[i]! - v) };
    const cells = shrink(ink, width, PRINT_HEIGHT);
    for (let y = 0; y < PRINT_HEIGHT; y++) {
      for (let x = 0; x < width; x++) {
        // Odejmujemy średnią okolicy: zostaje układ druku, znikają cienie.
        let sum = 0;
        let count = 0;
        for (let j = Math.max(0, y - 4); j <= Math.min(PRINT_HEIGHT - 1, y + 4); j++) {
          for (let i = Math.max(0, x - 4); i <= Math.min(width - 1, x + 4); i++) {
            sum += cells.data[j * width + i]!;
            count++;
          }
        }
        out[y * PRINT_WIDTH + q * width + x] = cells.data[y * width + x]! - sum / count;
      }
    }
  });
  return out;
}

/** Odcisk środka kadru. Bez brzegów, bo blat i krawędzie książki są na każdym zdjęciu takie same. */
const frameprint = (luma: Gray): Float32Array => {
  const [left, right] = [luma.width * 0.18, luma.width * 0.82];
  const [top, bottom] = [luma.height * 0.18, luma.height * 0.82];
  return fingerprint(luma, [[{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }]]);
};

/** Korelacja odcisków przy najlepszym przesunięciu o najwyżej 2 pola. */
function similarity(a: Float32Array, b: Float32Array): number {
  let best = 0;
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      let ab = 0;
      let aa = 0;
      let bb = 0;
      for (let y = 2; y < PRINT_HEIGHT - 2; y++) {
        for (let x = 2; x < PRINT_WIDTH - 2; x++) {
          const u = a[y * PRINT_WIDTH + x]!;
          const v = b[(y + dy) * PRINT_WIDTH + x + dx]!;
          ab += u * v;
          aa += u * u;
          bb += v * v;
        }
      }
      best = Math.max(best, ab / (Math.sqrt(aa * bb) || 1));
    }
  }
  return best;
}
