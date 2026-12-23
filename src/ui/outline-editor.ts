import { getMaster } from '../db';
import { detectOutline } from '../imaging/client';
import { fullFrame, type Outline, type Point } from '../imaging/geometry';
import { isSpread } from '../spread';
import type { PageMeta } from '../types';
import { errorText } from '../util';
import { layer } from '../nav';
import { h } from './dom';
import { toast } from './toast';

const NAMES_SINGLE = ['Lewy górny róg', 'Prawy górny róg', 'Prawy dolny róg', 'Lewy dolny róg'];
const NAMES_SPREAD = ['Lewy górny róg', 'Grzbiet u góry', 'Prawy górny róg', 'Prawy dolny róg', 'Grzbiet u dołu', 'Lewy dolny róg'];
const LOUPE = 120;
const LOUPE_ZOOM = 2;

/**
 * Ręczne poprawianie rogów i linii grzbietu.
 * Zwraca nowy obrys, null = wróć do wykrywania automatycznego, undefined = anulowano.
 */
export async function editOutline(page: PageMeta): Promise<Outline | null | undefined> {
  const source = await getMaster(page.id);
  if (!source) {
    toast('Nie udało się wczytać zdjęcia.');
    return undefined;
  }
  const spread = isSpread(page);
  const url = URL.createObjectURL(source);
  const image = new Image();
  image.src = url;
  await image.decode();

  const sideways = page.rotation % 180 !== 0;
  const width = sideways ? image.naturalHeight : image.naturalWidth;
  const height = sideways ? image.naturalWidth : image.naturalHeight;
  const canvas = h('canvas', { class: 'outline-image' });
  const loupe = h('canvas', { class: 'outline-loupe', width: LOUPE * 2, height: LOUPE * 2 });
  const lines = h('canvas', { class: 'outline-lines' });
  const stage = h('div', { class: 'outline-stage' }, canvas, lines);
  const area = h('div', { class: 'outline-area' }, stage, loupe);
  let points: Outline = page.outline ?? fullFrame(spread);
  let automatic = page.outline === null;

  /** Okno zajmuje cały ekran i zasłania zwykłe komunikaty, więc mówi samo. */
  const hint = spread ? 'Przeciągnij rogi książki i oba końce linii grzbietu.' : 'Przeciągnij rogi strony.';
  const guide = h('p', { role: 'status' }, hint);
  const say = (message: string): void => void (guide.textContent = message);

  const detect = async (): Promise<void> => {
    try {
      const { outline, found } = await detectOutline({ source, rotation: page.rotation, spread });
      points = outline;
      automatic = true;
      place();
      say(found ? 'Rogi wykryte. Możesz je jeszcze poprawić.' : 'Nie widać brzegów kartki. Przeciągnij rogi ręcznie.');
    } catch (error) {
      say(errorText(error));
    }
  };

  const handles = (spread ? NAMES_SPREAD : NAMES_SINGLE).map((name, i) => {
    const handle = h('button', { type: 'button', class: 'outline-handle', 'aria-label': name });
    const move = (x: number, y: number): void => {
      points = points.map((p, k) => (k === i ? { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) } : p));
      automatic = false;
      place();
    };
    let offset: Point | null = null;
    handle.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      const box = stage.getBoundingClientRect();
      const p = points[i]!;
      offset = { x: p.x * box.width + box.left - event.clientX, y: p.y * box.height + box.top - event.clientY };
      showLoupe(points[i]!);
    });
    handle.addEventListener('pointermove', (event) => {
      if (!offset) return;
      const box = stage.getBoundingClientRect();
      move((event.clientX + offset.x - box.left) / box.width, (event.clientY + offset.y - box.top) / box.height);
      showLoupe(points[i]!);
    });
    for (const type of ['pointerup', 'pointercancel'] as const) {
      handle.addEventListener(type, () => {
        offset = null;
        loupe.classList.remove('visible');
      });
    }
    handle.addEventListener('keydown', (event) => {
      const steps: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      const step = steps[event.key];
      if (!step) return;
      event.preventDefault();
      move(points[i]!.x + step[0] * 0.002, points[i]!.y + step[1] * 0.002);
    });
    return handle;
  });
  stage.append(...handles);

  function drawImage(ctx: CanvasRenderingContext2D, scale: number): void {
    ctx.scale(scale, scale);
    ctx.translate(width / 2, height / 2);
    ctx.rotate((page.rotation * Math.PI) / 180);
    ctx.drawImage(image, -image.naturalWidth / 2, -image.naturalHeight / 2);
  }

  /** Lupa pokazuje miejsce zasłonięte palcem. */
  function showLoupe(p: Point): void {
    const ctx = loupe.getContext('2d')!;
    ctx.resetTransform();
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, loupe.width, loupe.height);
    ctx.translate(LOUPE - p.x * width * LOUPE_ZOOM * 0.5, LOUPE - p.y * height * LOUPE_ZOOM * 0.5);
    drawImage(ctx, LOUPE_ZOOM * 0.5);
    ctx.resetTransform();
    ctx.strokeStyle = '#ff5c74';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(LOUPE, LOUPE - 24);
    ctx.lineTo(LOUPE, LOUPE + 24);
    ctx.moveTo(LOUPE - 24, LOUPE);
    ctx.lineTo(LOUPE + 24, LOUPE);
    ctx.stroke();
    loupe.classList.add('visible');
    loupe.classList.toggle('right', p.x < 0.5);
  }

  function place(): void {
    const w = stage.clientWidth;
    const t = stage.clientHeight;
    handles.forEach((handle, i) => {
      handle.style.left = `${points[i]!.x * 100}%`;
      handle.style.top = `${points[i]!.y * 100}%`;
    });
    const ratio = Math.min(2, devicePixelRatio || 1);
    lines.width = w * ratio;
    lines.height = t * ratio;
    const ctx = lines.getContext('2d')!;
    ctx.scale(ratio, ratio);
    ctx.strokeStyle = '#ff5c74';
    ctx.lineWidth = 2;
    ctx.beginPath();
    points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x * w, p.y * t) : ctx.lineTo(p.x * w, p.y * t)));
    ctx.closePath();
    if (points.length === 6) {
      ctx.moveTo(points[1]!.x * w, points[1]!.y * t);
      ctx.lineTo(points[4]!.x * w, points[4]!.y * t);
    }
    ctx.stroke();
  }

  function layout(): void {
    const scale = Math.min((area.clientWidth - 48) / width, (area.clientHeight - 48) / height);
    if (scale <= 0) return;
    stage.style.width = `${width * scale}px`;
    stage.style.height = `${height * scale}px`;
    const ratio = Math.min(2, devicePixelRatio || 1);
    canvas.width = width * scale * ratio;
    canvas.height = height * scale * ratio;
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    drawImage(ctx, scale * ratio);
    place();
  }

  return new Promise((resolve) => {
    let result: Outline | null | undefined;
    const dialog = h(
      'dialog',
      { class: 'outline-dialog', 'aria-label': 'Rogi strony' },
      guide,
      area,
      h(
        'div',
        { class: 'dialog-actions' },
        h('button', { type: 'button', class: 'button quiet', onclick: () => void detect() }, 'Wykryj'),
        h(
          'button',
          {
            type: 'button',
            class: 'button quiet',
            onclick: () => {
              points = fullFrame(spread);
              automatic = false;
              place();
            },
          },
          'Cały kadr',
        ),
        h('button', { type: 'button', class: 'button quiet', onclick: () => dialog.close() }, 'Anuluj'),
        h(
          'button',
          {
            type: 'button',
            class: 'button primary',
            onclick: () => {
              result = automatic ? null : points;
              dialog.close();
            },
          },
          'Gotowe',
        ),
      ),
    );
    const observer = new ResizeObserver(layout);
    const release = layer(() => dialog.close());
    dialog.addEventListener('close', () => {
      release();
      observer.disconnect();
      URL.revokeObjectURL(url);
      dialog.remove();
      resolve(result);
    });
    document.body.append(dialog);
    dialog.showModal();
    observer.observe(area);
    if (automatic) void detect().then(() => automatic && guide.textContent?.startsWith('Rogi wykryte') && say(hint));
  });
}
