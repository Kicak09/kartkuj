// Test automatycznego doboru i rozpoznawania tekstu na książce o znanej treści.
// node tests/ksiazka.mjs /katalog && npm run build && KSIAZKA=/katalog node tests/tekst.mjs   (wymaga pdftotext i pdfimages)
// Trudne strony: node tests/ksiazka.mjs /katalog2 trudne && TRUDNE=1 KSIAZKA=/katalog2 node tests/tekst.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const OUT = 'tests/out';
const SOURCE = process.env.KSIAZKA ?? 'tests/out/ksiazka';
mkdirSync(OUT, { recursive: true });
const PORT = process.env.TRUDNE ? 4195 : 4196; // oba testy mogą działać jednocześnie
const truth = JSON.parse(readFileSync(join(SOURCE, 'prawda.json'), 'utf8'));
const server = await preview({ preview: { port: PORT, strictPort: true } });
const browser = await chromium.launch({ executablePath: process.env.CHROME, channel: process.env.CHROME ? undefined : 'chrome', args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'], env: { ...process.env, LC_ALL: 'C.UTF-8' } }); // bez UTF-8 Chrome gubi polskie nazwy plików
let failures = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'BŁĄD'} ${name}${extra ? ` (${extra})` : ''}`);
  if (!ok) failures++;
};
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, locale: 'pl-PL', acceptDownloads: true });
const page = await context.newPage();
page.on('pageerror', (e) => check('brak błędów JS', false, e.message));
page.on('console', (m) => m.type() === 'error' && console.log('  konsola:', m.text()));
const button = (name) => page.getByRole('button', { name, exact: true }).filter({ visible: true });
const shot = (name) => page.screenshot({ path: `${OUT}/${name}.png` });
const idle = () => page.waitForFunction(() => document.querySelector('.compare-busy').hidden, null, { timeout: 30_000 });
const files = readdirSync(SOURCE).filter((f) => f.endsWith('.jpg'));

async function newBook(title, names) {
  await page.goto(`http://localhost:${PORT}/#/`);
  await button('Nowa książka').click();
  await page.getByLabel('Tytuł książki').fill(title);
  await button('Utwórz książkę').click();
  await page.setInputFiles('input[type=file]', names.map((f) => join(SOURCE, f)));
  await page.getByText('Dodano').waitFor({ timeout: 60_000 });
}
const download = async () => {
  const [file] = await Promise.all([page.waitForEvent('download'), button('Pobierz PDF').click()]);
  const path = `${OUT}/${file.suggestedFilename()}`;
  await file.saveAs(path);
  return { name: file.suggestedFilename(), path, text: execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' }) };
};
const images = (path) => execFileSync('pdfimages', ['-list', path], { encoding: 'utf8' }).split('\n').filter((l) => / image /.test(l)).length;
const clean = (s) => s.replace(/[„”"“]/g, '').replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim();
/** Najmniejsza liczba poprawek, po których akapit występuje w odczytanym tekście. */
function errors(expected, text) {
  let previous = new Uint32Array(text.length + 1);
  let current = new Uint32Array(text.length + 1);
  for (let i = 1; i <= expected.length; i++) {
    current[0] = i;
    for (let j = 1; j <= text.length; j++) current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (expected[i - 1] === text[j - 1] ? 0 : 1));
    [previous, current] = [current, previous];
  }
  return Math.min(...previous);
}

const finish = async () => {
  await browser.close();
  console.log(failures === 0 ? '\nWszystko działa.' : `\nBłędy: ${failures}`);
  process.exit(failures === 0 ? 0 : 1);
};
function errorRate(pages, text) {
  let wrong = 0;
  let all = 0;
  for (const { text: parts } of pages) {
    for (const part of parts.filter((p) => !['header', 'footer', 'note'].includes(p.role))) {
      const wanted = clean(part.text);
      wrong += errors(wanted, text);
      all += wanted.length;
    }
  }
  return { rate: wrong / all, info: `${((100 * wrong) / all).toFixed(2)}% z ${all} znaków` };
}

if (process.env.TRUDNE) {
  await newBook('Trudne strony', files);
  await button('PDF').click();
  await button('Tekst (OCR)').click();
  await page.getByText('Tylko napisy z rycin').click();
  await button('Zrób PDF z tekstem').click();
  await page.getByText('Tekst jest gotowy.').waitFor({ timeout: 300_000 });
  await page.getByText('Podział na pliki').click();
  await page.getByLabel('Cała książka w jednym pliku').check();
  const { text } = await download();
  const flat = clean(text);
  // Każda para stron osobno: grzbiet, ciemny grzbiet, łuk, małe zdjęcie, palec, wkładka bokiem.
  for (const { look, pages } of truth) {
    const { rate, info } = errorRate(pages, flat);
    if (look !== 'palec') check(`${look}: błąd odczytu poniżej 1%`, rate < 0.01, info);
  }
  const points = truth.flatMap((s) => s.pages).flatMap((p) => p.text).filter((t) => t.role === 'li').length;
  const read = (text.match(/^\s*• /gm) ?? []).length;
  check('listy: punkty zachowane (bez trzech zasłoniętych palcem)', read >= points - 3 && read <= points, `${read} z ${points}`);
  check('tabela sfotografowana bokiem odczytana', truth.some((s) => s.look === 'obrocona') && /Grupa \| Osoby \| Średnia \| Zmiana/.test(text.slice(text.lastIndexOf('Fot. 3'))));
  const weak = await page.locator('.doubts .chip').allInnerTexts();
  const covered = truth.flatMap((s) => s.pages).findIndex((_, i) => truth[Math.floor(i / 2)].look === 'palec') + 1;
  check('strona z palcem na liście do obejrzenia, dobre strony nie', weak.includes(String(covered)) && weak.length <= 2, `strony ${weak.join(', ')}, palec na ${covered}`);
  await page.locator('.doubts').scrollIntoViewIfNeeded();
  await shot('57-do-obejrzenia');

  // Ponowne zdjęcia, celowo w innej kolejności niż w książce
  const retake = (name) => join(SOURCE, 'ponownie', `${name}.jpg`);
  const count = () => page.locator('.bar-title p').innerText();
  const before = await count();
  await page.locator('.doubts input, input[type=file]').setInputFiles([retake('obca'), retake('palec'), retake('luk')]);
  await page.getByText('Podmienione strony').waitFor({ timeout: 180_000 });
  const spreads = truth.map(({ look }, i) => [look, `Strony ${2 * i + 1}–${2 * i + 2}`]);
  const wanted = spreads.filter(([look]) => ['luk', 'palec'].includes(look)).map(([, label]) => label);
  const done = await page.locator('.retakes li .link').allInnerTexts();
  check('ponowne zdjęcia trafiły na swoje strony', done.length === 2 && wanted.every((label) => done.includes(label)), done.join(', '));
  check('zdjęcie spoza książki: pytanie zamiast zgadywania', (await page.locator('.retake').count()) === 1);
  check('liczba stron bez zmian', (await count()) === before, before);
  check('strona z palcem zniknęła z listy', !(await page.locator('.doubts .chip').allInnerTexts()).includes(String(covered)));
  await page.locator('.retakes').scrollIntoViewIfNeeded();
  await shot('58-ponowne');
  await button('Do kosza').click();
  await page.locator('.retake').waitFor({ state: 'detached' });
  const again = await download();
  const { rate, info } = errorRate(truth.flatMap((s) => s.pages), clean(again.text));
  check('cała książka po ponownych zdjęciach: błąd poniżej 1%', rate < 0.01, info);
  const complete = (again.text.match(/^\s*• /gm) ?? []).length;
  check('po ponownych zdjęciach są wszystkie punkty list', complete === points, `${complete} z ${points}`);
  await page.getByRole('button', { name: `Cofnij podmianę strony ${wanted[1].slice(7)}` }).click();
  await page.locator('.doubts .chip', { hasText: String(covered) }).waitFor();
  check('cofnięcie podmiany przywraca stare zdjęcie', (await count()) === before);

  // Aparat w trybie ponownych zdjęć
  await button('Sfotografuj ponownie').click();
  await page.getByText(`Do powtórki: ${covered}`).waitFor();
  await shot('59-aparat-ponownie');
  await button('Zakończ fotografowanie').click();
  check('z aparatu wraca do eksportu', await page.locator('.export').waitFor().then(() => true));
  await finish();
}

// Automat na książce z przebitkami
await newBook('Przebitki', files.filter((f) => f.includes('przebitki')));
await button('Filtry').click();
await idle();
await shot('50-dobierz');
let t = Date.now();
await button('Dobierz automatycznie').click();
await page.getByText('Porównuję ustawienia').waitFor({ timeout: 60_000 });
await page.getByText(/Zmieniono całą książkę na podstawie|czytają się najlepiej/).waitFor({ timeout: 120_000 });
const result = await page.locator('.toast p').last().innerText();
await idle();
await shot('51-dobrane');
const white = async () => Number(await page.locator('.slider', { hasText: 'Punkt bieli' }).locator('input').inputValue());
check('automat: przy przebitkach wybiera mocniejsze czyszczenie tła', (await white()) < 215, `${result} biel ${await white()}, ${Math.round((Date.now() - t) / 1000)} s`);
await button('Cofnij').click();
check('automat: cofnięcie', (await white()) === 225);

// Presety
await button('Obraz').click();
await page.locator('.slider', { hasText: 'Gamma' }).locator('input').fill('175');
check('ręczna zmiana: propozycja powrotu', await page.getByText('Zmienione względem zestawu „OCR Standard”.').isVisible());
await shot('52-obraz');
await button('Przywróć zestaw').click();
check('preset przywrócony', (await page.locator('.slider', { hasText: 'Gamma' }).locator('input').inputValue()) === '110' && !(await button('Przywróć zestaw').isVisible()));
await page.locator('.slider', { hasText: 'Gamma' }).locator('input').fill('175');
await button('Zestawy').click();
await page.locator('.preset', { hasText: 'Stara' }).click();
await page.getByText('Zmieniono całą książkę.').waitFor();
check('preset zeruje suwaki', (await page.locator('.slider', { hasText: 'Gamma' }).locator('input').inputValue()) === '140');

// Tekst całej książki, bez strony z mocnymi przebitkami
await newBook('Próba: źródła', files.filter((f) => !f.includes('przebitki')));
const expected = truth.filter((s) => s.look !== 'przebitki').flatMap((s) => s.pages);
await button('PDF').click();
await button('Tekst (OCR)').click();
await shot('53-tekst');
t = Date.now();
await button('Zrób PDF z tekstem').click();
await page.getByText(/Czytam: [1-9]/).waitFor({ timeout: 90_000 });
await shot('54-czytam');
await button('Przerwij').click();
await button('Dokończ czytanie').waitFor({ timeout: 60_000 });
await page.reload();
check('przerwane rozpoznawanie: strony zostają po odświeżeniu', await page.getByText(/Odczytane [1-9] z 5 zdjęć/).waitFor().then(() => true));
await button('Dokończ czytanie').click();
await page.getByText('Tekst jest gotowy.').waitFor({ timeout: 180_000 });
console.log('  ', await page.locator('.prepare-status').innerText(), `${Math.round((Date.now() - t) / 5000)} s/zdjęcie`);
await page.getByText('Podział na pliki').click();
await page.getByLabel('Cała książka w jednym pliku').check();
await shot('55-gotowe');
const figures = expected.reduce((sum, p) => sum + p.figures.length, 0);
const full = await download();
const { rate, info } = errorRate(expected, clean(full.text));
check('błąd odczytu poniżej 1% znaków', rate < 0.01, info);
check('ryciny i tabele wstawione jako obrazy', images(full.path) === figures, `${images(full.path)} z ${figures}`);
check('napisy z rycin nie trafiają do tekstu', !/Świetlica\s+\d|2001\s+2002/.test(full.text));
await page.getByText('Tylko napisy z rycin').click();
const labels = await download();
check('tylko napisy: bez obrazów, z zawartością tabel', images(labels.path) === 0 && /Szkoła \| \d+ \| \d,\d\d \| \+\d+%/.test(labels.text));
await page.getByText('Pomiń ryciny').click();
const none = await download();
check('pomiń: sam tekst z podpisami', none.name === 'Próba źródła tekst.pdf' && images(none.path) === 0 && !none.text.includes('Szkoła') && none.text.includes('Tabela 1.'), none.name);

// Bez internetu: silnik jest już w pamięci urządzenia
await button('Usuń rozpoznany tekst i zacznij od nowa').click();
await button('Usuń').click();
await button('Zrób PDF z tekstem').waitFor(); // okno cofa historię, odświeżenie w tej samej chwili by się z tym zderzyło
await context.setOffline(true);
await page.reload();
await button('Zrób PDF z tekstem').click();
check('działa bez internetu', await page.getByText(/Czytam: [1-9]/).waitFor({ timeout: 90_000 }).then(() => true, () => false));
await context.setOffline(false);

await page.setViewportSize({ width: 1180, height: 820 });
await shot('56-ipad');
await finish();
