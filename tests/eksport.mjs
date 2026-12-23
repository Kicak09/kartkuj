// Test filtrów, eksportu i cięcia PDF. ZDJECIA=/katalog ze zdjęciami książki (rozkładówki poziome).
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const OUT = 'tests/out';
mkdirSync(OUT, { recursive: true });
const server = await preview({ preview: { port: 4197, strictPort: true } });
const browser = await chromium.launch({ executablePath: process.env.CHROME, channel: process.env.CHROME ? undefined : 'chrome' });
let failures = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'BŁĄD'} ${name}${extra ? ` (${extra})` : ''}`);
  if (!ok) failures++;
};
const phone = { width: 390, height: 844 };
const tablet = { width: 1180, height: 820 };
const context = await browser.newContext({ viewport: phone, deviceScaleFactor: 2, hasTouch: true, locale: 'pl-PL', acceptDownloads: true });
const page = await context.newPage();
page.on('pageerror', (e) => check('brak błędów JS', false, e.message));
page.on('console', (m) => ['error', 'warning'].includes(m.type()) && console.log('  konsola:', m.text()));
const button = (name) => page.getByRole('button', { name, exact: true }).filter({ visible: true });
const shot = (name) => page.screenshot({ path: `${OUT}/${name}.png` });
const get = async (trigger) => {
  const [download] = await Promise.all([page.waitForEvent('download'), trigger()]);
  const path = `${OUT}/${download.suggestedFilename()}`;
  await download.saveAs(path);
  const bytes = readFileSync(path);
  return { name: download.suggestedFilename(), bytes, pdf: await PDFDocument.load(bytes, { updateMetadata: false }) };
};

await page.goto('http://localhost:4197/');
await button('Nowa książka').click();
await page.getByLabel('Tytuł książki').fill('Przykładowa książka: źródła/łąki?');
await button('Utwórz książkę').click();
const files = readdirSync(process.env.ZDJECIA).filter((f) => f.endsWith('.jpg')).map((f) => join(process.env.ZDJECIA, f));
await page.setInputFiles('input[type=file]', files);
await page.getByText('Dodano').waitFor({ timeout: 60_000 });
await page.waitForTimeout(500);
await shot('30-ksiazka');
const total = Number(/(\d+) stron/.exec(await page.locator('.book-bar p').innerText())[1]);

// Studio
await button('Filtry').click();
const idle = () => page.waitForFunction(() => document.querySelector('.compare-busy').hidden && document.querySelector('.compare-after').naturalWidth > 0, null, { timeout: 30_000 });
await idle();
await page.waitForTimeout(300);
await shot('31-studio');
check('studio: rozkładówka daje dwie pionowe strony', await page.evaluate(() => { const i = document.querySelector('.compare-after'); return i.naturalHeight > i.naturalWidth; }));
await button('Litery').click();
await page.waitForTimeout(300);
await shot('32-litery');
await button('Prawa').click();
await button('Przypisy').click();
await page.waitForTimeout(300);
await shot('33-przypisy');
await page.locator('.preset', { hasText: 'Cienki papier' }).click();
await page.waitForTimeout(500);
await idle();
check('preset zaznaczony', (await page.locator('.preset[aria-pressed=true]').innerText()).startsWith('Cienki papier'));
await button('To zdjęcie').click();
await button('Obraz').click();
await button('Kolor').click();
await page.waitForTimeout(500);
await idle();
await shot('34-obraz');
check('własne ustawienia zdjęcia', await page.getByText('To zdjęcie ma własne ustawienia.').isVisible());
await button('Następne zdjęcie').click();
await page.waitForTimeout(400);
await idle();
check('następne zdjęcie ma ustawienia książki', await button('Szarość').getAttribute('aria-pressed') === 'true');
await button('Plik').click();
await page.getByText('Cała książka: około').waitFor({ timeout: 30_000 });
console.log('  ', await page.locator('.estimate').innerText());
await shot('35-plik');
await button('Kształt').click();
await button('Popraw rogi i grzbiet tego zdjęcia').click();
await page.waitForSelector('.outline-dialog[open]');
await page.waitForTimeout(900);
await shot('36-rogi');
const handle = await page.getByLabel('Grzbiet u góry').boundingBox();
await page.mouse.move(handle.x + 24, handle.y + 24);
await page.mouse.down();
await page.mouse.move(handle.x + 34, handle.y + 26, { steps: 4 });
await shot('37-lupa');
await page.mouse.up();
await button('Gotowe').click();
await page.getByText('Rogi tego zdjęcia są ustawione ręcznie.').waitFor();
await page.setViewportSize(tablet);
await button('Strona').click();
await page.waitForTimeout(500);
await idle();
await shot('38-studio-ipad');
await page.setViewportSize(phone);
await button('Wróć do książki').click();
await page.waitForSelector('.cell');

// Eksport
await button('PDF').click();
await page.getByText('Cała książka zajmie około').waitFor({ timeout: 30_000 });
await shot('40-eksport');
let t = Date.now();
await button('Zrób PDF').click();
await page.getByText('Wszystkie strony są gotowe').waitFor({ timeout: 120_000 });
check('po przygotowaniu przycisk znika', !(await button('Zrób PDF').isVisible()));
console.log(`   przygotowanie: ${Math.round((Date.now() - t) / files.length)} ms/zdjęcie`);
const names = () => page.locator('.part .file-name').allInnerTexts();
await page.getByText('Podział na pliki').click();
await page.getByText('Nazwy plików').click();
await page.getByLabel('Cała książka w jednym pliku').check();
check('całość: nazwa bez znaków zabronionych', (await names()).join() === 'Przykładowa książka źródła łąki.pdf', (await names()).join());
const whole = await get(() => button('Pobierz PDF').click());
check('całość: poprawny PDF ze wszystkimi stronami', whole.pdf.getPageCount() === total, `${total} stron, ${Math.round(whole.bytes.length / 1000)} KB, tytuł "${whole.pdf.getTitle()}"`);

await page.getByLabel('Równe części').check();
await page.waitForTimeout(100);
check('równe części: ułamek w aplikacji', (await page.locator('.part h3').allInnerTexts())[0].endsWith('— część 1/3'));
check('równe części: nazwy', (await names())[2] === 'Przykładowa książka źródła łąki (3 z 3).pdf', (await names())[2]);
await button('_1-3').click();
check('nazwy z kreską', (await names())[0] === 'Przykładowa książka źródła łąki_1-3.pdf');
await page.getByLabel('Dodaj zakres stron w nazwie').check();
await page.getByLabel('Usuń polskie znaki z nazwy pliku').check();
check('ASCII i zakres', (await names())[0] === `Przykladowa_ksiazka_zrodla_laki_1-3_s001-${String(Math.round(total / 3)).padStart(3, '0')}.pdf`, (await names())[0]);

await page.getByLabel('Limit stron na plik').check();
await page.getByLabel('Własny limit stron').fill('2');
await page.getByLabel('Własny limit stron').blur();
const many = await names();
check('10+ części: zera wiodące', many.length >= 10 && many[0].includes(`_01-${many.length}`), many[0]);
await page.getByLabel('Zakładka 1 strony').check();
await page.getByLabel('Własny limit stron').fill('5');
await page.getByLabel('Własny limit stron').blur();
const infos = await page.locator('.part > p:not(.file-name)').allInnerTexts();
check('zakładka: następna część zaczyna się ostatnią stroną poprzedniej', /Strony 1–5/.test(infos[0]) && /Strony 5–9/.test(infos[1]), infos.slice(0, 2).join(' | '));
const second = await get(() => page.locator('.part').nth(1).getByRole('button', { name: 'Pobierz' }).click());
check('część z zakładką ma 5 stron', second.pdf.getPageCount() === 5);
await page.getByLabel('Zakładka 1 strony').uncheck();

await page.getByLabel('Limit MB na plik').check();
await page.getByLabel('Własny limit MB').fill('1');
await page.getByLabel('Własny limit MB').blur();
const count = await page.locator('.part').count();
let largest = 0;
let sum = 0;
for (let i = 0; i < count; i++) {
  const part = await get(() => page.locator('.part').nth(i).getByRole('button', { name: 'Pobierz' }).click());
  largest = Math.max(largest, part.bytes.length);
  sum += part.pdf.getPageCount();
}
check('limit 1 MB: żaden plik go nie przekracza, nic nie ginie', largest <= 1e6 && sum === total, `${count} plików, największy ${Math.round(largest / 1000)} KB`);

await page.getByLabel('Ręczne cięcia').check();
await page.getByLabel('Nowa część od strony').or(page.locator('.manual-cuts input')).first().fill('4');
await button('Dodaj cięcie').click();
check('ręczne cięcie w środku rozkładówki', (await page.locator('.part').count()) === 2 && /Strony 4–/.test(await page.locator('.part > p:not(.file-name)').nth(1).innerText()));
await page.locator('.part').first().getByLabel('Wysłane do LLM').check();
await page.locator('.export-parts').scrollIntoViewIfNeeded();
await shot('41-czesci');
await page.setViewportSize(tablet);
await shot('42-eksport-ipad');
await page.setViewportSize(phone);
await page.waitForTimeout(400);
await page.reload();
await page.getByText('Wszystkie strony są gotowe').waitFor();
check('po odświeżeniu: strony gotowe, cięcia i „Wysłane” zapamiętane', (await page.locator('.part').count()) === 2 && (await page.locator('.part').first().getByLabel('Wysłane do LLM').isChecked()));
await button('Wróć do książki').click();
await page.waitForSelector('.cell');
await button('Zaznacz').click();
await page.locator('[data-index="4"]').click();
await button('Nowa część').click();
await page.waitForTimeout(300);
await shot('43-ciecie-w-galerii');
check('cięcie widać w galerii', (await page.locator('.cell.starts-part').count()) === 1);

// Rozdzielanie gotowego PDF-a
await page.getByRole('button', { name: 'Wszystkie książki' }).click();
await button('Rozdziel gotowy PDF').click();
await page.setInputFiles('input[type=file]', { name: 'Gruby skan.pdf', mimeType: 'application/pdf', buffer: whole.bytes });
await page.getByText(`${total} stron`).waitFor();
await page.getByLabel('Limit MB na plik').check();
await page.getByLabel('Własny limit MB').fill('1');
await page.getByLabel('Własny limit MB').blur();
await button('Podziel plik').click();
await page.getByText('Gotowe. Liczba plików').waitFor({ timeout: 60_000 });
await shot('44-rozdziel');
let pagesInParts = 0;
largest = 0;
for (let i = 0; i < (await page.locator('.part').count()); i++) {
  const part = await get(() => page.locator('.part').nth(i).getByRole('button', { name: 'Pobierz' }).click());
  pagesInParts += part.pdf.getPageCount();
  largest = Math.max(largest, part.bytes.length);
}
check('gotowy PDF podzielony po 1 MB', pagesInParts === total && largest <= 1e6, (await names())[0]);
await page.setInputFiles('input[type=file]', { name: 'zły.pdf', mimeType: 'application/pdf', buffer: Buffer.from('to nie pdf') });
check('uszkodzony PDF: zrozumiały komunikat', await page.getByText('Nie udało się odczytać tego pliku PDF.').waitFor().then(() => true));

await browser.close();
console.log(failures === 0 ? '\nWszystko działa.' : `\nBłędy: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
