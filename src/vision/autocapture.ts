import type { Metrics } from './frame';

export type CaptureState = 'SEARCHING' | 'STABILIZING' | 'CAPTURING' | 'WAITING_FOR_TURN' | 'COOLDOWN';

export interface Calibration {
  /** Jak długo wszystko musi być w porządku przed strzałem, ms. */
  stableMs: number;
  cooldownMs: number;
  needCorners: boolean;
  maxAngle: number;
  minArea: number;
  minBrightness: number;
  maxGlare: number;
  minSharpness: number;
  minContrast: number;
  maxMotion: number;
  maxCurvature: number;
  /** Największa część strony zasłonięta dłonią, %. Kciuk przytrzymujący brzeg się mieści. */
  maxHand: number;
  /** Powyżej tego podobieństwa kadr pokazuje wciąż tę samą stronę. */
  sameAbove: number;
  /** Ruch, który świadczy o przewracaniu kartki. */
  turnMotion: number;
  sound: boolean;
  fullPhoto: boolean;
}

export const DEFAULT_CALIBRATION: Calibration = {
  stableMs: 300,
  cooldownMs: 300,
  needCorners: true,
  maxAngle: 12,
  minArea: 0.25,
  minBrightness: 80,
  maxGlare: 4,
  minSharpness: 16,
  minContrast: 45,
  maxMotion: 3.2,
  maxCurvature: 5,
  maxHand: 4,
  sameAbove: 0.72,
  turnMotion: 5,
  sound: true,
  fullPhoto: true,
};

export interface Decision {
  state: CaptureState;
  hint: string;
  /** Postęp odliczania do strzału, 0-1. */
  progress: number;
  /** true dokładnie raz: teraz zrób zdjęcie. */
  fire: boolean;
}

/** Drżąca ręka psuje pojedyncze klatki. Tak krótka przerwa nie zeruje odliczania, a zdjęcie i tak powstaje z dobrej klatki. */
const GRACE_MS = 350;
/** Po takim czasie czekania na ostrość wystarcza najlepsza, jaką w tych warunkach daje aparat. */
const BLUR_PATIENCE_MS = 1500;
/** Tak długo widoczna inna strona oznacza przewróconą kartkę, nawet gdy samego ruchu nie było widać. */
const OTHER_PAGE_MS = 700;

const BLURRED = 'Nieostro, chwila na ustawienie ostrości';

/** Pierwszy niespełniony warunek jako konkretna wskazówka; null = można fotografować. */
export function firstProblem(m: Metrics, c: Calibration): string | null {
  if (m.motion > c.maxMotion) return 'Czekam, aż kartka się ułoży';
  if (m.brightness < c.minBrightness) return 'Za ciemno';
  if (c.needCorners) {
    if (!m.found) return 'Nie widać rogów. Oddal telefon albo połóż książkę na ciemniejszym tle';
    if (!m.cornersVisible) return 'Wyrównaj rogi: cała książka ma się zmieścić';
    if (m.area < c.minArea) return 'Zbliż telefon do książki';
    if (m.angle > c.maxAngle) return 'Trzymaj telefon równolegle do książki';
  }
  if (m.hand > c.maxHand) return 'Ręka zasłania stronę';
  if (m.glare > c.maxGlare) return 'Odblask: zmień kąt lub światło';
  // Mały kontrast to pusta strona albo sam obrazek: ostrości liter nie da się tam ocenić.
  if (m.contrast >= c.minContrast && m.sharpness < c.minSharpness) return BLURRED;
  if (m.curvature > c.maxCurvature) return 'Dociśnij kartkę: duże zgięcie';
  return null;
}

/** Pięciostanowy automat. Nie zna aparatu ani ekranu, dostaje tylko pomiary i czas. */
export class AutoCapture {
  state: CaptureState = 'SEARCHING';
  private since = 0;
  private turned = false;
  private lastGood = 0;
  private blur: { since: number; best: number } | null = null;
  private otherSince: number | null = null;

  constructor(public calibration: Calibration) {}

  update(m: Metrics, now: number, savingBacklog: boolean): Decision {
    const c = this.calibration;
    const problem = this.problem(m, now);
    const same = m.similarity !== null && m.similarity > c.sameAbove;
    const say = (hint: string, progress = 0, fire = false): Decision => ({ state: this.state, hint, progress, fire });

    switch (this.state) {
      case 'CAPTURING':
        return say('Robię zdjęcie', 1);

      case 'WAITING_FOR_TURN':
        if (m.motion > c.turnMotion) this.turned = true;
        if (problem || m.similarity === null || m.similarity > c.sameAbove - 0.25) this.otherSince = null;
        else if (now - (this.otherSince ??= now) >= OTHER_PAGE_MS) this.turned = true;
        // Pusta strona nie ma czego porównać, więc tam rozstrzyga samo przewrócenie kartki.
        if (this.turned && (!same || m.contrast < c.minContrast)) {
          this.enter('COOLDOWN', now);
          return say('Nowa strona');
        }
        return say('Zapisane. Przewróć kartkę');

      case 'COOLDOWN':
        if (now - this.since < c.cooldownMs) return say('Nowa strona');
        this.enter('SEARCHING', now);
        return this.update(m, now, savingBacklog);

      case 'SEARCHING':
      case 'STABILIZING': {
        // Pusta strona czeka dłużej: może to być kartka w trakcie przewracania.
        const needed = m.contrast < c.minContrast ? c.stableMs * 2.5 : c.stableMs;
        const progress = Math.min(1, (now - this.since) / needed);
        if (problem && this.state === 'STABILIZING' && m.motion <= c.turnMotion && now - this.lastGood <= GRACE_MS) {
          return say('Trzymaj tak', progress);
        }
        if (problem || savingBacklog) {
          this.enter('SEARCHING', now);
          return say(problem ?? 'Zapisuję poprzednie zdjęcia');
        }
        if (same && !(this.turned && m.contrast < c.minContrast)) {
          // Ręka przemknęła nad kadrem, ale kartka jest ta sama: bez tego powstałby duplikat.
          this.enter('WAITING_FOR_TURN', now);
          return say('Ta strona jest już zapisana. Przewróć kartkę');
        }
        this.lastGood = now;
        if (this.state === 'SEARCHING') {
          this.enter('STABILIZING', now);
          return say('Trzymaj tak');
        }
        if (progress < 1) return say('Trzymaj tak', progress);
        this.enter('CAPTURING', now);
        return say('Robię zdjęcie', 1, true);
      }
    }
  }

  /** Jak `firstProblem`, ale w słabym świetle po chwili godzi się na ostrość, na jaką stać aparat. */
  private problem(m: Metrics, now: number): string | null {
    const problem = firstProblem(m, this.calibration);
    if (m.motion > this.calibration.turnMotion || problem === null) this.blur = null;
    if (problem !== BLURRED) return problem;
    this.blur ??= { since: now, best: 0 };
    this.blur.best = Math.max(this.blur.best, m.sharpness);
    const enough = m.sharpness >= this.blur.best * 0.85 && m.sharpness >= this.calibration.minSharpness / 2;
    if (now - this.blur.since < BLUR_PATIENCE_MS || !enough) return problem;
    return firstProblem(m, { ...this.calibration, minSharpness: 0 });
  }

  /** Zdjęcie jest w pamięci aparatu: czekaj na następną kartkę. */
  captured(now: number): void {
    this.turned = false;
    this.enter('WAITING_FOR_TURN', now);
  }

  /** Zdjęcie się nie udało albo ma zostać powtórzone. */
  reset(now: number): void {
    this.turned = false;
    this.enter('SEARCHING', now);
  }

  private enter(state: CaptureState, now: number): void {
    if (state === this.state) return;
    this.otherSince = null;
    this.state = state;
    this.since = now;
  }
}
