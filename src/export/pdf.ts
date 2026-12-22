export interface PdfPage {
  /** JPEG, wstawiany bez ponownej kompresji. */
  image: Blob;
  width: number;
  height: number;
}

const PAGE_EDGE = 842; // dłuższy bok A4 w punktach

/**
 * Składa PDF z gotowych JPEG-ów. Plik powstaje jako lista fragmentów, w której zdjęcia są tylko
 * odwołaniami do danych na dysku, więc nawet 600 stron nie trafia naraz do RAM-u.
 */
export function buildPdf(title: string, pages: PdfPage[], firstPageNumber: number): Blob {
  const parts: BlobPart[] = [];
  const offsets: number[] = [];
  let length = 0;
  const write = (part: string | Blob | Uint8Array<ArrayBuffer>): void => {
    parts.push(part);
    // Wszystkie napisy w pliku są czystym ASCII, więc znak to jeden bajt.
    length += typeof part === 'string' ? part.length : part instanceof Blob ? part.size : part.length;
  };
  const object = (id: number, ...content: Array<string | Blob>): void => {
    offsets[id] = length;
    write(`${id} 0 obj\n`);
    content.forEach(write);
    write('\nendobj\n');
  };

  write('%PDF-1.4\n%');
  write(new Uint8Array([0xe2, 0xe3, 0xcf, 0xd3]));
  write('\n');
  const pageId = (i: number): number => 4 + i * 3;
  object(1, `<< /Type /Catalog /Pages 2 0 R /PageLabels << /Nums [0 << /S /D /St ${firstPageNumber} >>] >> >>`);
  object(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${pageId(i)} 0 R`).join(' ')}] >>`);
  object(3, `<< /Title <${utf16Hex(title)}> /Producer (Kartkuj) >>`);
  pages.forEach(({ image, width, height }, i) => {
    const id = pageId(i);
    const scale = PAGE_EDGE / Math.max(width, height);
    const w = (width * scale).toFixed(2);
    const h = (height * scale).toFixed(2);
    const draw = `q ${w} 0 0 ${h} 0 0 cm /I Do Q`;
    object(
      id,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /I ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`,
    );
    object(id + 1, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
    object(
      id + 2,
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.size} >>\nstream\n`,
      image,
      '\nendstream',
    );
  });
  const start = length;
  const count = offsets.length;
  write(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let id = 1; id < count; id++) write(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  write(`trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${start}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}

function utf16Hex(text: string): string {
  let hex = 'FEFF';
  for (let i = 0; i < text.length; i++) hex += text.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  return hex;
}
