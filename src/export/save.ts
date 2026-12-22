/** Plik gotowy do wysłania. Małe pliki kopiujemy do pamięci: Safari gubi czasem Bloby złożone z danych bazy. */
export async function toFile(blob: Blob, name: string): Promise<File> {
  const content = blob.size < 80e6 ? await blob.arrayBuffer() : blob;
  return new File([content], name, { type: 'application/pdf' });
}

export const canShare = (): boolean => {
  try {
    const probe = new File(['%PDF'], 'test.pdf', { type: 'application/pdf' });
    return navigator.canShare?.({ files: [probe] }) === true;
  } catch {
    return false;
  }
};

export function download(file: File): void {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  // Safari czyta plik dopiero po zatwierdzeniu okna pobierania.
  setTimeout(() => URL.revokeObjectURL(url), 120_000);
}

export type ShareResult = 'shared' | 'cancelled' | 'needs-tap';

/** 'needs-tap': składanie pliku trwało zbyt długo i przeglądarka wymaga ponownego dotknięcia. */
export async function share(files: File[]): Promise<ShareResult> {
  try {
    await navigator.share({ files });
    return 'shared';
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled';
    if (error instanceof DOMException && error.name === 'NotAllowedError') return 'needs-tap';
    throw error;
  }
}
