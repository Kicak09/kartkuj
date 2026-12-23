import type { Calibration } from '../vision/autocapture';
import type { Metrics } from '../vision/frame';
import { fold, h, iconButton } from './dom';

type NumberKey = { [K in keyof Calibration]: Calibration[K] extends number ? K : never }[keyof Calibration];

interface Gate {
  key: NumberKey;
  label: string;
  min: number;
  max: number;
  step: number;
  unit?: string;
  /** Bieżący pomiar do pokazania obok progu. */
  value?: (m: Metrics) => number | null;
  /** Czy pomiar ma być większy, czy mniejszy od progu. */
  wants?: 'more' | 'less';
}

const GATES: Gate[] = [
  { key: 'stableMs', label: 'Czas bez ruchu przed zdjęciem', min: 200, max: 1200, step: 50, unit: ' ms' },
  { key: 'cooldownMs', label: 'Przerwa po przewróceniu kartki', min: 150, max: 1000, step: 50, unit: ' ms' },
  { key: 'maxMotion', label: 'Dopuszczalny ruch', min: 0.5, max: 10, step: 0.5, value: (m) => m.motion, wants: 'less' },
  { key: 'minSharpness', label: 'Wymagana ostrość', min: 0, max: 50, step: 1, value: (m) => m.sharpness, wants: 'more' },
  { key: 'minContrast', label: 'Kontrast, od którego strona ma tekst', min: 10, max: 120, step: 5, value: (m) => m.contrast, wants: 'more' },
  { key: 'minBrightness', label: 'Wymagana jasność papieru', min: 20, max: 200, step: 5, value: (m) => m.brightness, wants: 'more' },
  { key: 'maxGlare', label: 'Dopuszczalny odblask', min: 0.5, max: 100, step: 0.5, unit: '%', value: (m) => m.glare, wants: 'less' },
  { key: 'maxCurvature', label: 'Dopuszczalne zgięcie kartki', min: 1, max: 10, step: 0.5, unit: '%', value: (m) => m.curvature, wants: 'less' },
  { key: 'maxHand', label: 'Dopuszczalne zasłonięcie dłonią', min: 1, max: 100, step: 1, unit: '%', value: (m) => m.hand, wants: 'less' },
  { key: 'maxAngle', label: 'Dopuszczalne pochylenie telefonu', min: 3, max: 30, step: 1, unit: '°', value: (m) => m.angle, wants: 'less' },
  { key: 'minArea', label: 'Jaką część kadru ma zająć książka', min: 0.1, max: 0.9, step: 0.05, value: (m) => m.area, wants: 'more' },
  { key: 'sameAbove', label: 'Podobieństwo uznawane za tę samą stronę', min: 0.3, max: 0.95, step: 0.01, value: (m) => m.similarity, wants: 'less' },
  { key: 'turnMotion', label: 'Ruch uznawany za przewrócenie kartki', min: 2, max: 30, step: 1, value: (m) => m.motion },
];

const round = (value: number, step: number): string =>
  value.toLocaleString('pl-PL', { maximumFractionDigits: step < 0.1 ? 2 : step < 1 ? 1 : 0 });

export function calibrationPanel(
  calibration: Calibration,
  events: { changed(): void; reset(): void; close(): void; restartCamera(): void },
): { element: HTMLElement; show(m: Metrics): void } {
  const rows = GATES.map((gate) => {
    const { key, min, max, step } = gate;
    const threshold = h('output', {});
    const live = h('span', { class: 'live' });
    const input = h('input', {
      type: 'range',
      min: String(min),
      max: String(max),
      step: String(step),
      oninput: () => {
        calibration[key] = input.valueAsNumber;
        update();
        events.changed();
      },
    });
    const update = (): void => {
      input.value = String(calibration[key]);
      threshold.textContent = `${round(calibration[key], step)}${gate.unit ?? ''}`;
    };
    update();
    const element = h('label', { class: 'slider' }, h('span', {}, gate.label), h('span', { class: 'slider-values' }, live, threshold), input);
    return { gate, live, update, element };
  });

  const toggles: Array<{ key: 'needCorners' | 'sound' | 'fullPhoto'; label: string; camera?: boolean }> = [
    { key: 'needCorners', label: 'Wymagaj widocznych rogów (wyłącz na jasnym blacie)' },
    { key: 'sound', label: 'Dźwięk po zdjęciu' },
    { key: 'fullPhoto', label: 'Pełna rozdzielczość aparatu, gdy przeglądarka ją udostępnia (wolniej)', camera: true },
  ];
  const switches = toggles.map(({ key, label, camera }) => {
    const input = h('input', {
      type: 'checkbox',
      onchange: () => {
        calibration[key] = input.checked;
        events.changed();
        if (camera) events.restartCamera();
      },
    });
    input.checked = calibration[key];
    return { key, input, element: h('label', { class: 'check' }, input, h('span', {}, label)) };
  });

  const element = h(
    'section',
    { class: 'calibration', 'aria-label': 'Ustawienia aparatu' },
    h('header', {}, h('h2', {}, 'Ustawienia aparatu'), iconButton('close', 'Zamknij ustawienia aparatu', events.close)),
    ...switches.map((s) => s.element),
    fold(
      'Kiedy automat robi zdjęcie',
      'zaawansowane',
      h('p', {}, 'Liczba po lewej to pomiar na żywo, po prawej próg. Czerwony pomiar blokuje zdjęcie.'),
      ...rows.map((r) => r.element),
    ),
    h(
      'button',
      {
        type: 'button',
        class: 'button quiet',
        onclick: () => {
          events.reset();
          rows.forEach((r) => r.update());
          switches.forEach((s) => (s.input.checked = calibration[s.key]));
        },
      },
      'Przywróć domyślne',
    ),
  );

  return {
    element,
    show(metrics) {
      if (element.offsetParent === null) return;
      for (const { gate, live } of rows) {
        const value = gate.value?.(metrics) ?? null;
        live.textContent = value === null ? '' : round(value, gate.step);
        const blocked =
          value !== null &&
          ((gate.wants === 'less' && value > calibration[gate.key]) || (gate.wants === 'more' && value < calibration[gate.key]));
        live.classList.toggle('blocked', blocked);
      }
    },
  };
}
