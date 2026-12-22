import type { CaptureMode, Rotation } from './types';
import type { Calibration } from './vision/autocapture';

/** Lekki zapis "gdzie skończyłem". Same strony są w IndexedDB, więc utrata tych danych niczego nie psuje. */
interface Place {
  bookId: string;
  /** Pozycja pierwszego widocznego zdjęcia w galerii. */
  index: number;
}

function read<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* tryb prywatny */
  }
}

export const readPlace = (): Place | null => read<Place>('kartkuj.place');
export const writePlace = (place: Place | null): void => write('kartkuj.place', place);
export const readCapture = (): CaptureMode => read<CaptureMode>('kartkuj.capture') ?? 'spread';
export const writeCapture = (mode: CaptureMode): void => write('kartkuj.capture', mode);
export const readFlag = (name: string): boolean => read<boolean>(`kartkuj.${name}`) === true;
export const writeFlag = (name: string): void => write(`kartkuj.${name}`, true);

export const readCalibration = (): Partial<Calibration> => read<Partial<Calibration>>('kartkuj.calibration') ?? {};
export const writeCalibration = (value: Calibration | null): void => write('kartkuj.calibration', value);
export const readTurn = (): Rotation => read<Rotation>('kartkuj.turn') ?? 0;
export const writeTurn = (rotation: Rotation): void => write('kartkuj.turn', rotation);
