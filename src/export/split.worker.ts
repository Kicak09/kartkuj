import { PDFDocument } from 'pdf-lib';
import type { PartRange } from './names';
import { planParts, type Split } from './plan';

export type SplitRequest =
  | { kind: 'open'; file: Blob }
  | { kind: 'split'; split: Split; starts: number[] };
export type SplitReply =
  | { kind: 'opened'; pages: number }
  | { kind: 'part'; range: PartRange; bytes: Uint8Array<ArrayBuffer>; pagesDone: number }
  | { kind: 'finished' }
  | { kind: 'failed'; message: string };

const scope = self as unknown as {
  postMessage(message: SplitReply, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<SplitRequest>) => void) | null;
};

let source: PDFDocument | null = null;

async function open(file: Blob): Promise<void> {
  source = null;
  try {
    source = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false });
  } catch (error) {
    const locked = /encrypt/i.test(String(error));
    throw new Error(locked ? 'Ten PDF jest zabezpieczony hasłem, więc nie da się go podzielić.' : 'Nie udało się odczytać tego pliku PDF.');
  }
  scope.postMessage({ kind: 'opened', pages: source.getPageCount() });
}

async function build({ from, to }: PartRange): Promise<Uint8Array<ArrayBuffer>> {
  const part = await PDFDocument.create();
  const indices = Array.from({ length: to - from + 1 }, (_, i) => from - 1 + i);
  for (const page of await part.copyPages(source!, indices)) part.addPage(page);
  return (await part.save()) as Uint8Array<ArrayBuffer>;
}

const send = (range: PartRange, bytes: Uint8Array<ArrayBuffer>): void =>
  scope.postMessage({ kind: 'part', range, bytes, pagesDone: range.to }, [bytes.buffer]);

async function split(settings: Split, starts: number[], averagePage: number): Promise<void> {
  const total = source!.getPageCount();
  if (settings.mode !== 'size') {
    for (const range of planParts(new Array<number>(total).fill(0), settings, starts)) send(range, await build(range));
    return scope.postMessage({ kind: 'finished' });
  }
  // Wagi stron w cudzym PDF-ie nie znamy z góry: składamy część, mierzymy i korygujemy liczbę stron.
  const limit = settings.megabytes * 1e6;
  let next = 1;
  let guess = Math.max(1, Math.floor(limit / averagePage));
  while (next <= total) {
    const from = next > 1 && settings.overlap ? next - 1 : next;
    let count = Math.min(guess, total - next + 1);
    let bytes = await build({ from, to: next + count - 1 });
    while (bytes.length > limit && count > 1) {
      count = Math.max(1, Math.min(count - 1, Math.floor((count * limit * 0.96) / bytes.length)));
      bytes = await build({ from, to: next + count - 1 });
    }
    const more = Math.min(total - next + 1, Math.floor((count * limit * 0.96) / bytes.length));
    if (more > count) {
      const larger = await build({ from, to: next + more - 1 });
      if (larger.length <= limit) {
        bytes = larger;
        count = more;
      }
    }
    guess = count;
    send({ from, to: next + count - 1 }, bytes);
    next += count;
  }
  scope.postMessage({ kind: 'finished' });
}

let averagePage = 200_000;
scope.onmessage = async ({ data }) => {
  try {
    if (data.kind === 'open') {
      await open(data.file);
      averagePage = Math.max(1000, data.file.size / source!.getPageCount());
    } else await split(data.split, data.starts, averagePage);
  } catch (error) {
    scope.postMessage({ kind: 'failed', message: error instanceof Error ? error.message : String(error) });
  }
};
