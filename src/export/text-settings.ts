import type { Language } from '../ocr/engine';

/** Co zrobić z rycinami i tabelami: wstawić jako obrazy, zostawić same napisy albo pominąć. */
export type FigureMode = 'image' | 'labels' | 'none';
export interface TextSettings {
  language: Language;
  figures: FigureMode;
}
export const DEFAULT_TEXT: TextSettings = { language: 'pol', figures: 'image' };
