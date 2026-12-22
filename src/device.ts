/** iPadOS przedstawia się jako Mac, stąd sprawdzenie ekranu dotykowego. */
export const isAppleMobile =
  /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export const isInstalled = (): boolean =>
  matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

export interface StorageState {
  /** null = przeglądarka nie podaje tej informacji (np. strona bez HTTPS). */
  persisted: boolean | null;
  usage: number | null;
  available: number | null;
}

export async function readStorage(): Promise<StorageState> {
  const storage = navigator.storage as Partial<StorageManager> | undefined;
  const persisted = (await storage?.persisted?.().catch(() => null)) ?? null;
  const estimate = await storage?.estimate?.().catch(() => null);
  const usage = estimate?.usage ?? null;
  const quota = estimate?.quota ?? null;
  return { persisted, usage, available: quota === null ? null : Math.max(0, quota - (usage ?? 0)) };
}

export async function requestPersistence(): Promise<boolean> {
  const storage = navigator.storage as Partial<StorageManager> | undefined;
  if (!storage?.persist) return false;
  try {
    return (await storage.persisted?.()) || (await storage.persist());
  } catch {
    return false;
  }
}

/** Ekran nie gaśnie w trakcie długiej pracy; po powrocie z tła blokada jest zakładana ponownie. */
export function keepAwake(): () => void {
  let lock: WakeLockSentinel | null = null;
  let active = true;
  const acquire = async (): Promise<void> => {
    if (!active || document.visibilityState !== 'visible') return;
    try {
      const next = await navigator.wakeLock?.request('screen');
      if (active) lock = next ?? null;
      else void next?.release();
    } catch {
      /* brak zgody lub tryb oszczędzania energii */
    }
  };
  document.addEventListener('visibilitychange', acquire);
  void acquire();
  return () => {
    active = false;
    document.removeEventListener('visibilitychange', acquire);
    void lock?.release().catch(() => undefined);
  };
}
