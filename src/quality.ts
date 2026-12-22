import type { MasterProfile, QualityId } from './types';

export const QUALITY: Record<QualityId, { label: string; hint: string; profile: MasterProfile }> = {
  light: {
    label: 'Oszczędna',
    hint: 'zwykle do 150 KB na stronę, wysokość strony 1800 px',
    profile: { longEdge: 1800, targetBytes: 150_000, startQuality: 0.8, minQuality: 0.5 },
  },
  standard: {
    label: 'Standardowa',
    hint: 'zwykle do 250 KB na stronę, wysokość strony 2200 px',
    profile: { longEdge: 2200, targetBytes: 250_000, startQuality: 0.82, minQuality: 0.5 },
  },
  high: {
    label: 'Wysoka',
    hint: 'zwykle do 600 KB na stronę, wysokość strony 2800 px; dla drobnych przypisów',
    profile: { longEdge: 2800, targetBytes: 600_000, startQuality: 0.86, minQuality: 0.55 },
  },
  max: {
    label: 'Pełna',
    hint: 'tyle pikseli, ile daje aparat (do 4000 px), zwykle 1–1,5 MB na stronę; rozmiar wybierzesz dopiero przy eksporcie',
    profile: { longEdge: 4000, targetBytes: 1_500_000, startQuality: 0.9, minQuality: 0.65 },
  },
};

export const QUALITY_IDS = Object.keys(QUALITY) as QualityId[];
