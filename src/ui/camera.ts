import { Camera } from '../camera';
import { addPage, getBook, getThumbs, listPages, listTexts, restorePages, trashPages, updateBook } from '../db';
import { keepAwake, requestPersistence } from '../device';
import { signalCaptured, signalFailed, unlockSound } from '../feedback';
import { processImage } from '../imaging/client';
import type { Point } from '../imaging/geometry';
import { QUALITY } from '../quality';
import { readCalibration, readFlag, readTurn, writeCalibration, writeCapture, writeFlag, writePlace, writeTurn } from '../resume';
import { allSaved, enqueueSave } from '../saving';
import { countPages, numberPages, spreadProfile } from '../spread';
import type { Book, PageMeta, Rotation } from '../types';
import { errorText, pagesText, photosText } from '../util';
import { AutoCapture, DEFAULT_CALIBRATION, type Calibration, type Decision } from '../vision/autocapture';
import { Analysis } from '../vision/client';
import type { Metrics } from '../vision/frame';
import type { Pixels } from '../vision/gray';
import { calibrationPanel } from './calibration';
import { layer } from '../nav';
import { ask } from './dialogs';
import { h, iconButton, tool } from './dom';
import { clearNotes, noticeSlot, toast } from './toast';
import type { View } from './view';

/** Wysokość strony w pikselach, od której drobny druk dobrze się odczytuje. */
const MIN_PAGE_EDGE = 1600;
const ANALYSIS_EDGE = 640;
const CROP = 256;
const FRAME_GAP_MS = 110;
/** Więcej zdjęć w kolejce do zapisu oznacza, że telefon nie nadąża: automat chwilę czeka. */
const MAX_BACKLOG = 3;
const MANUAL_HINT_MS = 6000;

/** Punkt z obróconego kadru w układzie surowego obrazu z aparatu (ułamki 0-1). */
function unrotate({ x, y }: Point, turn: Rotation): Point {
  switch (turn) {
    case 0: return { x, y };
    case 90: return { x: y, y: 1 - x };
    case 180: return { x: 1 - x, y: 1 - y };
    case 270: return { x: 1 - y, y: x };
  }
}

/** `retake`: ponowne zdjęcia stron, które już są w książce. Miejsce znajdzie im ekran eksportu. */
export function cameraView(bookId: string, exit: (parent: string) => void, retake = false): View {
  const base = `#/ksiazka/${bookId}${retake ? '/pdf' : ''}`;
  const camera = new Camera();
  const analysis = new Analysis();
  const calibration: Calibration = { ...DEFAULT_CALIBRATION, ...readCalibration() };
  const auto = new AutoCapture(calibration);
  const releaseScreen = keepAwake();

  let book: Book | null = null;
  let saved: PageMeta[] = [];
  let turn: Rotation = readTurn();
  let automatic = true;
  let torch = false;
  let alive = true;
  let shooting = false;
  let taken = 0;
  let backlog = 0;
  let metrics: Metrics | null = null;
  let decision: Decision | null = null;
  let timer = 0;
  let thumbUrl: string | null = null;

  /* ---------- Elementy ---------- */

  const overlay = h('canvas', { class: 'finder-overlay' });
  const flash = h('div', { class: 'finder-flash' });
  const hint = h('p', { class: 'finder-hint', role: 'status' }, 'Włączam aparat');
  const wanted = h('p', { class: 'finder-wanted' });
  /** Gdy automat długo się waha: zdjęcie zawsze można zrobić samemu. */
  const manualHint = h('p', { class: 'finder-wanted', hidden: true }, 'Możesz też nacisnąć biały przycisk.');
  let searchingSince = performance.now();
  /** Jedna krótka linijka zamiast okienka; szczegóły dopiero po dotknięciu. */
  const lowResolution = h('button', { type: 'button', class: 'finder-note', hidden: true, onclick: () => void explainResolution() }, 'Niska rozdzielczość. Co zrobić?');
  const finder = h('div', { class: 'finder' }, camera.video, overlay, flash, hint, h('div', { class: 'finder-foot' }, noticeSlot(), wanted, manualHint, lowResolution));
  const count = h('span', {});
  const lastImage = h('img', { alt: 'Ostatnie zdjęcie' });
  const last = h('button', { type: 'button', class: 'last-shot', onclick: () => leave() }, lastImage, count);
  const shutter = h('button', { type: 'button', class: 'shutter', 'aria-label': 'Zrób zdjęcie', onclick: () => void shoot() });
  const repeat = tool('trash', 'Usuń ostatnie', () => repeatLast());
  const autoButton = h('button', { type: 'button', class: 'switch', onclick: () => setAutomatic(!automatic) });
  const spreadButton = h('button', { type: 'button', class: 'switch', onclick: () => void toggleSpread() });
  const turnButton = iconButton('rotate', 'Obróć zdjęcia o 90°', () => {
    turn = ((turn + 90) % 360) as Rotation;
    writeTurn(turn);
    restart();
    toast(turn === 0 ? 'Zdjęcia bez obrotu.' : `Zdjęcia będą obracane o ${turn}°.`);
  });
  const torchButton = iconButton('torch', 'Latarka', () => {
    torch = !torch;
    torchButton.setAttribute('aria-pressed', String(torch));
    void camera.setTorch(torch).catch(() => toast('Latarka nie działa w tej przeglądarce.'));
  });
  torchButton.hidden = true;
  const panel = calibrationPanel(calibration, {
    changed: () => writeCalibration(calibration),
    reset: () => {
      Object.assign(calibration, DEFAULT_CALIBRATION);
      writeCalibration(null);
    },
    close: () => closePanel(),
    restartCamera: () => void startCamera(),
  });
  const failure = h('div', { class: 'camera-failure' });
  const element = h(
    'main',
    { class: 'camera', onpointerdown: unlockSound },
    finder,
    failure,
    h(
      'div',
      { class: 'camera-top' },
      iconButton('close', 'Zakończ fotografowanie', () => leave()),
      autoButton,
      spreadButton,
      turnButton,
      torchButton,
      iconButton('settings', 'Ustawienia aparatu', () => togglePanel()),
    ),
    h('div', { class: 'camera-bottom', 'data-dock': '' }, last, shutter, repeat),
    panel.element,
  );
  unlockSound();

  let releasePanel = (): void => undefined;
  function closePanel(): void {
    element.classList.remove('calibrating');
    releasePanel();
  }
  function togglePanel(): void {
    if (element.classList.contains('calibrating')) return closePanel();
    clearNotes();
    element.classList.add('calibrating');
    releasePanel = layer(closePanel);
  }

  function renderControls(): void {
    if (!book) return;
    autoButton.textContent = automatic ? 'Automat' : 'Ręcznie';
    autoButton.setAttribute('aria-pressed', String(automatic));
    spreadButton.textContent = book.capture === 'spread' ? '2 strony' : '1 strona';
    spreadButton.setAttribute('aria-pressed', String(book.capture === 'spread'));
    count.textContent = retake ? photosText(saved.length + backlog) : pagesText(countPages(saved) + backlog * (book.capture === 'spread' ? 2 : 1));
    repeat.disabled = saved.length === 0 && backlog === 0;
  }

  /** Zapis trwa dalej w tle: galeria i eksport same na niego czekają. */
  function leave(): void {
    // Galeria otworzy się na nowych zdjęciach, a nie na początku książki.
    if (!retake && taken > 0) writePlace({ bookId, index: saved.length + backlog - 1 });
    if (alive) exit(base);
  }

  async function showWanted(pages: PageMeta[]): Promise<void> {
    const weak = new Set((await listTexts(bookId)).filter((record) => record.doubtful).map(({ id }) => id));
    const kept = pages.filter((page) => !page.retake);
    const numbers = numberPages(kept).flatMap(({ from, to }, i) => (from === to ? [0] : [0, 1]).filter((side) => weak.has(`${kept[i]!.id}:${side}`)).map((side) => from + side));
    const shown = numbers.slice(0, 12).join(', ') + (numbers.length > 12 ? ` i ${numbers.length - 12} innych` : '');
    wanted.textContent = `${numbers.length > 0 ? `Do powtórki: ${shown}. ` : ''}Kolejność dowolna, strony trafią na swoje miejsca same.`;
  }

  let reading = 0;
  /** Lista zdjęć zawsze pochodzi z bazy; gdy odczyty się miną, liczy się najnowszy. */
  async function readSaved(): Promise<PageMeta[]> {
    const mine = ++reading;
    const pages = await listPages(bookId);
    if (mine === reading) saved = retake ? pages.filter((page) => page.retake) : pages;
    return pages;
  }

  async function showLast(): Promise<void> {
    const page = saved.at(-1);
    const blob = page && (await getThumbs([page.id])).get(page.id);
    if (thumbUrl) URL.revokeObjectURL(thumbUrl);
    thumbUrl = blob ? URL.createObjectURL(blob) : null;
    if (thumbUrl) lastImage.src = thumbUrl;
    else lastImage.removeAttribute('src');
    lastImage.style.transform = page ? `rotate(${page.rotation}deg)` : '';
  }

  /* ---------- Aparat i analiza ---------- */

  async function startCamera(): Promise<void> {
    clearTimeout(timer);
    failure.replaceChildren();
    try {
      await camera.start(calibration.fullPhoto);
      if (!alive) return camera.stop();
      torchButton.hidden = !camera.hasTorch;
      hintResolution();
      restart();
      void loop();
    } catch (error) {
      hint.textContent = '';
      failure.replaceChildren(
        h('p', {}, errorText(error)),
        h('button', { type: 'button', class: 'button primary', onclick: () => void startCamera() }, 'Spróbuj ponownie'),
        h('button', { type: 'button', class: 'button quiet', onclick: () => leave() }, 'Wróć do książki'),
      );
    }
  }

  /** Wysokość strony na zdjęciu w pikselach, gdy jest za mała na drobny druk; inaczej null. */
  function smallPage(): number | null {
    const { width, height } = camera.shotSize;
    if (!book || !width || !height) return null;
    // Kartka zajmuje zwykle ok. 85% kadru; na rozkładówce strona ma wysokość krótszego boku.
    const page = Math.round((book.capture === 'spread' ? Math.min(width, height) : Math.max(width, height)) * 0.85);
    return page < MIN_PAGE_EDGE ? page : null;
  }

  const resolutionFlag = (): string => `lowResolution.${book!.capture}`;
  /** Podpowiedź pojawia się raz dla każdego trybu i znika po pierwszym zdjęciu. */
  function hintResolution(): void {
    lowResolution.hidden = smallPage() === null || readFlag(resolutionFlag());
  }

  function dropResolutionHint(): void {
    if (lowResolution.hidden) return;
    lowResolution.hidden = true;
    writeFlag(resolutionFlag());
  }

  async function explainResolution(): Promise<void> {
    if (!book) return;
    const { width, height } = camera.shotSize;
    const advice =
      book.capture === 'spread'
        ? 'Fotografuj po jednej stronie albo zrób zdjęcia zwykłym aparatem telefonu i dodaj je przyciskiem „Z galerii”.'
        : 'Zdjęcia ze zwykłego aparatu telefonu mają kilka razy więcej pikseli. Dodasz je przyciskiem „Z galerii”.';
    await ask({
      title: 'Niska rozdzielczość',
      body: [
        h('p', {}, `Aparat w przeglądarce daje tu ${width} × ${height} px, czyli około ${smallPage()} px na wysokość strony. Zwykły tekst będzie czytelny, ale drobne przypisy mogą się źle odczytać.`),
        h('p', {}, advice),
      ],
      confirm: 'Rozumiem',
      info: true,
      read: () => true,
    });
    dropResolutionHint();
  }

  /** Po zmianie trybu, obrotu lub po powtórzeniu zaczynamy szukać strony od nowa. */
  function restart(): void {
    analysis.forget();
    auto.reset(performance.now());
    metrics = null;
  }

  const smallCanvas = document.createElement('canvas');
  const cropCanvas = document.createElement('canvas');
  const smallContext = smallCanvas.getContext('2d', { willReadFrequently: true, alpha: false })!;
  const cropContext = cropCanvas.getContext('2d', { willReadFrequently: true, alpha: false })!;
  cropContext.imageSmoothingEnabled = false;

  function readSmall(): Pixels {
    const { video } = camera;
    const scale = Math.min(1, ANALYSIS_EDGE / Math.max(video.videoWidth, video.videoHeight));
    const w = Math.round(video.videoWidth * scale);
    const height = Math.round(video.videoHeight * scale);
    const sideways = turn % 180 !== 0;
    const width = sideways ? height : w;
    const tall = sideways ? w : height;
    if (smallCanvas.width !== width || smallCanvas.height !== tall) {
      smallCanvas.width = width;
      smallCanvas.height = tall;
    }
    smallContext.setTransform(1, 0, 0, 1, width / 2, tall / 2);
    smallContext.rotate((turn * Math.PI) / 180);
    smallContext.drawImage(video, -w / 2, -height / 2, w, height);
    return smallContext.getImageData(0, 0, width, tall);
  }

  /** Wycinki ze środka każdej strony, piksel w piksel. */
  function readCrops(spread: boolean): Pixels[] {
    const { video } = camera;
    const size = Math.min(CROP, video.videoWidth, video.videoHeight);
    const o = metrics?.outline;
    const middle = (...points: Point[]): Point => ({
      x: points.reduce((s, p) => s + p.x, 0) / points.length,
      y: points.reduce((s, p) => s + p.y, 0) / points.length,
    });
    const centres = spread
      ? o?.length === 6
        ? [middle(o[0]!, o[1]!, o[4]!, o[5]!), middle(o[1]!, o[2]!, o[3]!, o[4]!)]
        : [{ x: 0.3, y: 0.5 }, { x: 0.7, y: 0.5 }]
      : [middle(...(o ?? [{ x: 0.5, y: 0.5 }]))];
    if (cropCanvas.width !== size * centres.length || cropCanvas.height !== size) {
      cropCanvas.width = size * centres.length;
      cropCanvas.height = size;
    }
    return centres.map((centre, i) => {
      const p = unrotate(centre, turn);
      const x = Math.min(video.videoWidth - size, Math.max(0, Math.round(p.x * video.videoWidth - size / 2)));
      const y = Math.min(video.videoHeight - size, Math.max(0, Math.round(p.y * video.videoHeight - size / 2)));
      cropContext.drawImage(video, x, y, size, size, i * size, 0, size, size);
      return cropContext.getImageData(i * size, 0, size, size);
    });
  }

  async function loop(): Promise<void> {
    if (!alive) return;
    const started = performance.now();
    if (camera.running && document.visibilityState === 'visible' && book && !shooting) {
      try {
        const spread = book.capture === 'spread';
        metrics = await analysis.analyse(readSmall(), readCrops(spread), spread);
        if (!alive) return;
        // W trakcie analizy mogło się zacząć zdjęcie robione przyciskiem.
        if (!shooting) {
          decision = automatic ? auto.update(metrics, performance.now(), backlog >= MAX_BACKLOG) : null;
          draw();
          if (!decision || ['WAITING_FOR_TURN', 'COOLDOWN', 'CAPTURING'].includes(decision.state)) searchingSince = performance.now();
          manualHint.hidden = performance.now() - searchingSince < MANUAL_HINT_MS;
          panel.show(metrics);
          if (decision?.fire) void shoot();
        }
      } catch (error) {
        console.warn('Analiza klatki:', error);
      }
    }
    const spent = performance.now() - started;
    // Co najmniej tyle samo przerwy co pracy: telefon się nie grzeje i zostaje moc na zapis.
    timer = window.setTimeout(() => void loop(), Math.max(FRAME_GAP_MS - spent, spent * 0.5, 16));
  }

  function draw(): void {
    const box = finder.getBoundingClientRect();
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.round(box.width * ratio);
    const height = Math.round(box.height * ratio);
    if (overlay.width !== width || overlay.height !== height) {
      overlay.width = width;
      overlay.height = height;
    }
    const ctx = overlay.getContext('2d')!;
    ctx.clearRect(0, 0, width, height);
    const state = decision?.state ?? 'SEARCHING';
    element.dataset.state = automatic ? state : 'MANUAL';
    shutter.style.setProperty('--progress', String(decision?.progress ?? 0));
    hint.textContent = decision?.hint ?? 'Tryb ręczny: naciśnij przycisk';
    if (!metrics?.found) return;

    const { videoWidth, videoHeight } = camera.video;
    const scale = Math.min(width / videoWidth, height / videoHeight);
    const left = (width - videoWidth * scale) / 2;
    const top = (height - videoHeight * scale) / 2;
    const points = metrics.outline.map((p) => {
      const raw = unrotate(p, turn);
      return { x: left + raw.x * videoWidth * scale, y: top + raw.y * videoHeight * scale };
    });
    ctx.lineWidth = 3 * ratio;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = state === 'STABILIZING' || state === 'CAPTURING' ? '#ff5c74' : state === 'WAITING_FOR_TURN' ? '#7fd0e8' : '#ffffff';
    ctx.beginPath();
    points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.closePath();
    ctx.stroke();
    if (points.length === 6) {
      ctx.setLineDash([10 * ratio, 8 * ratio]);
      ctx.beginPath();
      ctx.moveTo(points[1]!.x, points[1]!.y);
      ctx.lineTo(points[4]!.x, points[4]!.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  /* ---------- Zdjęcia ---------- */

  async function shoot(): Promise<void> {
    if (!book || shooting || !camera.running) return;
    shooting = true;
    const { capture, quality, id } = book;
    const rotation = turn;
    try {
      const source = await camera.shoot();
      analysis.remember();
      auto.captured(performance.now());
      signalCaptured(calibration.sound);
      dropResolutionHint();
      flash.getAnimations().forEach((animation) => animation.cancel());
      flash.animate([{ opacity: 0.85 }, { opacity: 0 }], { duration: 220 });
      backlog++;
      taken++;
      const single = QUALITY[quality].profile;
      const profile = capture === 'spread' ? spreadProfile(single) : single;
      const name = `Aparat ${new Date().toLocaleString('pl-PL')}`;
      // Zapis idzie w tle, podgląd i automat pracują dalej.
      enqueueSave(id, async () => {
        try {
          await addPage(id, await processImage(source, profile), name, null, { rotation, layout: capture }, retake);
          await readSaved();
        } catch (error) {
          signalFailed(calibration.sound);
          toast(`Zdjęcie nie zostało zapisane. ${errorText(error)}`, { sticky: true });
          restart();
        } finally {
          backlog--;
          if (alive) {
            renderControls();
            void showLast();
          }
        }
      });
      renderControls();
    } catch (error) {
      auto.reset(performance.now());
      signalFailed(calibration.sound);
      toast(errorText(error));
    } finally {
      shooting = false;
    }
  }

  /**
   * Jedno dotknięcie: ostatnie zdjęcie do kosza i ta sama strona jeszcze raz.
   * Idzie tą samą kolejką co zapis, więc działa także po szybkim wyjściu z aparatu.
   */
  function repeatLast(): void {
    repeat.disabled = true;
    inQueue(async () => {
      await readSaved();
      const page = saved.at(-1);
      if (!page) return;
      await trashPages(bookId, [page.id]);
      if (alive) restart();
      toast(automatic && alive ? 'Zdjęcie usunięte. Automat zrobi je jeszcze raz.' : 'Ostatnie zdjęcie usunięte.', {
        action: { label: 'Przywróć', run: () => inQueue(() => restorePages(bookId, [page.id])) },
      });
    });
  }

  /** Zmiana w książce po wszystkich trwających zapisach, a potem świeży licznik i miniatura. */
  function inQueue(change: () => Promise<void>): void {
    enqueueSave(bookId, async () => {
      try {
        await change();
        await readSaved();
      } catch (error) {
        toast(errorText(error));
      }
      if (!alive) return;
      renderControls();
      void showLast();
    });
  }

  function setAutomatic(on: boolean): void {
    automatic = on;
    decision = null;
    auto.reset(performance.now());
    renderControls();
    draw();
  }

  async function toggleSpread(): Promise<void> {
    if (!book) return;
    book.capture = book.capture === 'spread' ? 'single' : 'spread';
    writeCapture(book.capture);
    hintResolution();
    restart();
    renderControls();
    await updateBook(bookId, { capture: book.capture });
  }

  /* ---------- Życie widoku ---------- */

  async function refresh(): Promise<void> {
    // Po szybkim powrocie do aparatu zapisują się jeszcze zdjęcia z poprzedniego razu.
    if (!book) await allSaved(bookId);
    const [nextBook, pages] = await Promise.all([getBook(bookId), readSaved()]);
    if (!alive) return;
    if (!nextBook) return exit('#/');
    const first = book === null;
    book = nextBook;
    if (first && retake) void showWanted(pages);
    document.title = `Aparat – ${book.title}`;
    renderControls();
    void showLast();
    if (first) {
      void requestPersistence();
      await startCamera();
    } else if (!camera.running) await startCamera(); // iOS zatrzymuje aparat, gdy aplikacja jest w tle
  }

  const onKey = (event: KeyboardEvent): void => {
    if (document.querySelector('dialog[open]')) return;
    if (event.key === ' ' && !(event.target as HTMLElement).closest('button, input')) {
      event.preventDefault();
      void shoot();
    } else if (event.key === 'Escape') leave();
  };
  document.addEventListener('keydown', onKey);

  return {
    element,
    refresh,
    destroy() {
      alive = false;
      clearTimeout(timer);
      camera.stop();
      analysis.destroy();
      releaseScreen();
      document.removeEventListener('keydown', onKey);
      if (thumbUrl) URL.revokeObjectURL(thumbUrl);
    },
  };
}

