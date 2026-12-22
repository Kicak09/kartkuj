export type ColorMode = 'gray' | 'color' | 'binary';
export type PresetId = 'standard' | 'thin' | 'old' | 'color' | 'hard';

/** Opis obróbki. Nie zmienia zapisanego zdjęcia: wynik powstaje dopiero w podglądzie i eksporcie. */
export interface Filters {
  mode: ColorMode;
  /** Prostowanie perspektywy i przycięcie do kartki. */
  straighten: boolean;
  /** Wyrównanie przechyłu wierszy. */
  deskew: boolean;
  /** Prostowanie wierszy wygiętych przy grzbiecie. */
  unbend: boolean;
  /** Ile obciąć przy grzbiecie, % szerokości strony. */
  gutter: number;
  /** Biały margines dookoła, %. */
  margin: number;
  /** Wyrównanie oświetlenia i koloru papieru, 0-100. */
  flatten: number;
  /** Jasność, od której zaczyna się czysta biel: im niżej, tym mocniej znikają przebitki. */
  whitePoint: number;
  /** Jasność, poniżej której zaczyna się pełna czerń. */
  blackPoint: number;
  /** 100 = bez zmian, więcej = ciemniejszy, wyraźniejszy druk. */
  gamma: number;
  contrast: number;
  denoise: number;
  sharpen: number;
}

export interface Output {
  longEdge: number;
  /** Jakość JPEG, 50-85. */
  quality: number;
}

const STANDARD: Filters = {
  mode: 'gray',
  straighten: true,
  deskew: true,
  unbend: true,
  gutter: 1.5,
  margin: 1.5,
  flatten: 90,
  whitePoint: 225,
  blackPoint: 35,
  gamma: 110,
  contrast: 30,
  denoise: 25,
  sharpen: 35,
};

export const PRESETS: Record<PresetId, { label: string; hint: string; filters: Filters }> = {
  standard: { label: 'OCR Standard', hint: 'Złoty środek dla większości książek.', filters: STANDARD },
  thin: {
    label: 'Cienki papier (przebitki)',
    hint: 'Usuwa druk prześwitujący z drugiej strony kartki.',
    filters: { ...STANDARD, whitePoint: 192, blackPoint: 40, gamma: 120, contrast: 40, denoise: 35, sharpen: 30 },
  },
  old: {
    label: 'Stara / pożółkła książka',
    hint: 'Mocniej czyści tło i ziarno, pogrubia wyblakły druk.',
    filters: { ...STANDARD, flatten: 100, whitePoint: 218, blackPoint: 45, gamma: 140, contrast: 30, denoise: 50 },
  },
  color: {
    label: 'Kolor / wykresy',
    hint: 'Zachowuje kolory zdjęć i wykresów, tylko rozjaśnia papier.',
    filters: { ...STANDARD, mode: 'color', flatten: 70, whitePoint: 240, blackPoint: 12, gamma: 100, contrast: 12, denoise: 15, sharpen: 25 },
  },
  hard: {
    label: 'Twarda czerń/biel (eksperymentalnie)',
    hint: 'Tylko czerń i biel. Może ucinać ogonki ą i ę oraz kropki ż: sprawdź w powiększeniu.',
    filters: { ...STANDARD, mode: 'binary', flatten: 100, whitePoint: 235, blackPoint: 25, gamma: 100, contrast: 0, denoise: 30, sharpen: 20 },
  },
};

export const PRESET_IDS = Object.keys(PRESETS) as PresetId[];
export const DEFAULT_OUTPUT: Output = { longEdge: 1800, quality: 70 };

/** Który preset odpowiada ustawieniom; null = własne. */
export function presetOf(filters: Filters): PresetId | null {
  return (
    PRESET_IDS.find((id) => {
      const preset = PRESETS[id].filters;
      return (Object.keys(preset) as Array<keyof Filters>).every((key) => preset[key] === filters[key]);
    }) ?? null
  );
}

export interface NumberControl {
  key: 'gutter' | 'margin' | 'flatten' | 'whitePoint' | 'blackPoint' | 'gamma' | 'contrast' | 'denoise' | 'sharpen';
  label: string;
  hint: string;
  min: number;
  max: number;
  step: number;
}

export const TONE_CONTROLS: NumberControl[] = [
  { key: 'flatten', label: 'Wyrównanie tła', hint: 'Usuwa cienie i żółty papier', min: 0, max: 100, step: 5 },
  { key: 'whitePoint', label: 'Punkt bieli', hint: 'Niżej: mocniej znikają przebitki, ale też blady druk', min: 150, max: 255, step: 1 },
  { key: 'blackPoint', label: 'Punkt czerni', hint: 'Wyżej: ciemniejsze litery', min: 0, max: 100, step: 1 },
  { key: 'gamma', label: 'Gamma', hint: 'Wyżej: grubsze, ciemniejsze kreski', min: 60, max: 180, step: 5 },
  { key: 'contrast', label: 'Kontrast', hint: 'Miękka krzywa, nie zjada szeryfów', min: 0, max: 100, step: 5 },
  { key: 'denoise', label: 'Odszumianie', hint: 'Wygładza ziarno papieru przed wyostrzeniem', min: 0, max: 100, step: 5 },
  { key: 'sharpen', label: 'Wyostrzenie', hint: 'Podkreśla krawędzie liter', min: 0, max: 100, step: 5 },
];

export const SHAPE_CONTROLS: NumberControl[] = [
  { key: 'gutter', label: 'Przycięcie przy grzbiecie (%)', hint: 'Usuwa cień ze środka rozkładówki', min: 0, max: 8, step: 0.5 },
  { key: 'margin', label: 'Biały margines (%)', hint: 'Chroni znaki przy krawędzi przed ucięciem', min: 0, max: 4, step: 0.5 },
];
