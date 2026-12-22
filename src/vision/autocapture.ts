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
  stableMs: 400,
  cooldownMs: 300,
  needCorners: true,
  maxAngle: 12,
  minArea: 0.25,
  minBrightness: 80,
  maxGlare: 4,
  minSharpness: 16,
  minContrast: 45,
  maxMotion: 2,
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

/** Pierwszy niespełniony warunek jako konkretna wskazówka; null = można fotografować. */
export function firstProblem(m: Metrics, c: Calibration): string | null {
  if (m.motion > c.maxMotion) return 'Ruch lub ręka w kadrze';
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
  if (m.contrast >= c.minContrast && m.sharpness < c.minSharpness) return 'Nieostro, chwila na ustawienie ostrości';
  if (m.curvature > c.maxCurvature) return 'Dociśnij kartkę: duże zgięcie';
  return null;
}

/** Pięciostanowy automat. Nie zna aparatu ani ekranu, dostaje tylko pomiary i czas. */
export class AutoCapture {
  state: CaptureState = 'SEARCHING';
  private since = 0;
  private turned = false;

  constructor(public calibration: Calibration) {}

  update(m: Metrics, now: number, savingBacklog: boolean): Decision {
    const c = this.calibration;
    const problem = firstProblem(m, c);
    const same = m.similarity !== null && m.similarity > c.sameAbove;
    const say = (hint: string, progress = 0, fire = false): Decision => ({ state: this.state, hint, progress, fire });

    switch (this.state) {
      case 'CAPTURING':
        return say('Robię zdjęcie', 1);

      case 'WAITING_FOR_TURN':
        if (m.motion > c.turnMotion) this.turned = true;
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
        if (problem || savingBacklog) {
          this.enter('SEARCHING', now);
          return say(problem ?? 'Zapisuję poprzednie zdjęcia');
        }
        if (same && !(this.turned && m.contrast < c.minContrast)) {
          // Ręka przemknęła nad kadrem, ale kartka jest ta sama: bez tego powstałby duplikat.
          this.enter('WAITING_FOR_TURN', now);
          return say('Ta strona jest już zapisana. Przewróć kartkę');
        }
        if (this.state === 'SEARCHING') this.enter('STABILIZING', now);
        // Pusta strona czeka dłużej: może to być kartka w trakcie przewracania.
        const needed = m.contrast < c.minContrast ? c.stableMs * 2.5 : c.stableMs;
        const progress = Math.min(1, (now - this.since) / needed);
        if (progress < 1) return say('Nie ruszaj', progress);
        this.enter('CAPTURING', now);
        return say('Robię zdjęcie', 1, true);
      }
    }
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
    this.state = state;
    this.since = now;
  }
}
