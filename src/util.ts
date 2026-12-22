/** randomUUID działa tylko w bezpiecznym kontekście (HTTPS), getRandomValues - wszędzie. */
export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1e6) return `${Math.round(bytes / 1000)} KB`;
  const [value, unit] = bytes < 1e9 ? [bytes / 1e6, 'MB'] : [bytes / 1e9, 'GB'];
  return `${value.toLocaleString('pl-PL', { maximumFractionDigits: value < 100 ? 1 : 0 })} ${unit}`;
}

/** plural(5, 'strona', 'strony', 'stron') -> "5 stron" */
export function plural(n: number, one: string, few: string, many: string): string {
  const d = n % 10;
  const h = n % 100;
  const form = n === 1 ? one : d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many;
  return `${n.toLocaleString('pl-PL')} ${form}`;
}

export const pagesText = (n: number): string => plural(n, 'strona', 'strony', 'stron');
export const photosText = (n: number): string => plural(n, 'zdjęcie', 'zdjęcia', 'zdjęć');

export function formatWhen(time: number): string {
  const date = new Date(time);
  const clock = date.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
  const startOfToday = new Date().setHours(0, 0, 0, 0);
  if (time >= startOfToday) return `dziś o ${clock}`;
  if (time >= startOfToday - 86_400_000) return `wczoraj o ${clock}`;
  return date.toLocaleDateString('pl-PL', { day: 'numeric', month: 'long', year: 'numeric' });
}

export function errorText(error: unknown): string {
  if (error instanceof DOMException && error.name === 'QuotaExceededError') {
    return 'Brak miejsca w pamięci przeglądarki. Zwolnij miejsce na urządzeniu lub opróżnij kosz.';
  }
  return error instanceof Error && error.message ? error.message : String(error);
}
