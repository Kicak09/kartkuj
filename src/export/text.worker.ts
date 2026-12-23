import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, PDFName, PDFNumber, rgb, type PDFFont, type PDFImage } from 'pdf-lib';
import type { TextItem } from '../ocr/page';
import type { FigureMode } from './text-settings';

export interface TextRequest {
  title: string;
  firstPage: number;
  pages: TextItem[][];
  mode: FigureMode;
  fonts: { regular: ArrayBuffer; bold: ArrayBuffer };
}
export type TextReply = { bytes: Uint8Array<ArrayBuffer> } | { error: string };

const scope = self as unknown as {
  postMessage(message: TextReply, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<TextRequest>) => void) | null;
};

const WIDTH = 595;
const HEIGHT = 842;
const MARGIN = 56;
const COLUMN = WIDTH - 2 * MARGIN;

interface Line {
  text: string;
  font: PDFFont;
  size: number;
}
type Piece = { height: number; gap: number } & ({ lines: Line[]; leading: number } | { image: PDFImage; width: number });

/** Jedna strona książki to jedna strona PDF-a; gdy treść się nie mieści, strona jest dłuższa. */
async function build({ title, firstPage, pages, mode, fonts }: TextRequest): Promise<Uint8Array<ArrayBuffer>> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(title);
  pdf.setProducer('Kartkuj');
  // Bez ligatur: przy kopiowaniu „fi” ma pozostać dwiema literami.
  const features = { liga: false, dlig: false, clig: false };
  const regular = await pdf.embedFont(fonts.regular, { features });
  const bold = await pdf.embedFont(fonts.bold, { features });
  const widths = new Map<string, number>();
  const widthOf = (word: string, font: PDFFont, size: number): number => {
    const key = font === bold ? `*${word}` : word;
    let width = widths.get(key);
    if (width === undefined) widths.set(key, (width = font.widthOfTextAtSize(word, 1)));
    return width * size;
  };
  const wrap = (text: string, font: PDFFont, size: number): Line[] => {
    const lines: Line[] = [];
    const space = widthOf(' ', font, size);
    for (const row of text.split('\n')) {
      let line = '';
      let used = 0;
      for (const word of row.split(' ')) {
        const width = widthOf(word, font, size);
        if (line && used + space + width > COLUMN) {
          lines.push({ text: line, font, size });
          line = word;
          used = width;
        } else {
          line += (line && ' ') + word;
          used += (used && space) + width;
        }
      }
      lines.push({ text: line, font, size });
    }
    return lines;
  };
  const paragraph = (text: string, heading = false): Piece => {
    const size = heading ? 15 : 11;
    const leading = size * 1.42;
    const lines = wrap(text, heading ? bold : regular, size);
    return { lines, leading, height: lines.length * leading, gap: heading ? 9 : 7 };
  };

  for (const items of pages) {
    const pieces: Piece[] = [];
    for (const item of items) {
      if (item.kind === 'text') pieces.push(paragraph(item.text, item.heading));
      else if (mode === 'image') {
        const image = await pdf.embedJpg(await item.picture.image.arrayBuffer());
        // Rycina zajmuje w kolumnie tyle miejsca, ile zajmowała w książce (tekst to ok. 80% szerokości strony).
        const width = Math.min(COLUMN, COLUMN * Math.max(0.3, item.picture.share / 0.8));
        pieces.push({ image, width, height: (width * item.picture.height) / item.picture.width, gap: 10 });
      } else if (item.kind === 'unsure') pieces.push(paragraph('[nieczytelny fragment]'));
      else if (mode === 'labels' && item.labels) pieces.push(paragraph(`[Napisy z ryciny]\n${item.labels}`));
    }
    const needed = pieces.reduce((sum, piece) => sum + piece.height + piece.gap, 0) + 2 * MARGIN;
    const height = Math.max(HEIGHT, Math.ceil(needed));
    const page = pdf.addPage([WIDTH, height]);
    let y = height - MARGIN;
    for (const piece of pieces) {
      if ('image' in piece) {
        page.drawImage(piece.image, { x: MARGIN + (COLUMN - piece.width) / 2, y: y - piece.height, width: piece.width, height: piece.height });
      } else {
        piece.lines.forEach(({ text, font, size }, i) => {
          if (text) page.drawText(text, { x: MARGIN, y: y - i * piece.leading - size, font, size, color: rgb(0, 0, 0) });
        });
      }
      y -= piece.height + piece.gap;
    }
  }
  pdf.catalog.set(
    PDFName.of('PageLabels'),
    pdf.context.obj({ Nums: [PDFNumber.of(0), pdf.context.obj({ S: PDFName.of('D'), St: PDFNumber.of(firstPage) })] }),
  );
  return (await pdf.save()) as Uint8Array<ArrayBuffer>;
}

scope.onmessage = async ({ data }) => {
  try {
    const bytes = await build(data);
    scope.postMessage({ bytes }, [bytes.buffer]);
  } catch (error) {
    scope.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
