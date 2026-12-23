// Test nawigacji na telefonie: przycisk powrotu i gest wstecz zawsze prowadzą o jeden poziom wyżej.
import { chromium } from 'playwright-core';
import { preview } from 'vite';

await preview({ preview: { port: 4194, strictPort: true } });
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  channel: process.env.CHROME ? undefined : 'chrome',
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, locale: 'pl-PL', permissions: ['camera'] });
const page = await context.newPage();
page.setDefaultTimeout(10_000);
let failures = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'BŁĄD'} ${name}${extra ? ` (${extra})` : ''}`);
  if (!ok) failures++;
};
page.on('pageerror', (e) => check('brak błędów JS', false, e.message));
const tap = (name) => page.getByRole('button', { name, exact: true }).filter({ visible: true }).click();
const back = () => page.evaluate(() => history.back());
/** Ekran oraz otwarte nad nim okno lub tryb, np. „book okno”. */
const place = () =>
  page.evaluate(() =>
    [
      document.querySelector('#app > main').className.split(' ')[0],
      document.querySelector('.viewing') && 'podgląd',
      document.querySelector('.selecting') && 'zaznaczanie',
      document.querySelector('.calibrating') && 'panel',
      document.querySelector('dialog[open]') && 'okno',
    ].filter(Boolean).join(' '),
  );
const at = async (name, wanted) => {
  await page.waitForTimeout(250);
  const now = await place();
  check(name, now === wanted, now);
};

await page.goto('http://localhost:4194/');
await tap('Nowa książka');
await page.getByLabel('Tytuł książki').fill('Nawigacja');
await tap('Utwórz książkę');
await at('nowa książka od razu się otwiera', 'book');
await tap('Ustawienia książki');
await page.getByText('Test dużej książki').click();
await tap('Dodaj 20 stron');
await page.waitForFunction(() => document.querySelectorAll('.cell').length >= 10 && !document.querySelector('.book.busy'), null, { timeout: 60_000 });

await tap('Aparat');
await tap('Ustawienia aparatu');
await at('ustawienia aparatu', 'camera panel');
await back();
await at('wstecz zamyka ustawienia, a nie aparat', 'camera');
await tap('Ustawienia aparatu');
await tap('Zakończ fotografowanie');
await at('zakończenie przy otwartych ustawieniach', 'book');
await tap('PDF');
await at('PDF', 'export');
await tap('Wróć do książki');
await at('powrót z PDF', 'book');

await tap('Ustawienia książki');
await back();
await at('wstecz zamyka okno', 'book');
await tap('Zaznacz');
await tap('Zakres');
await at('okno w trybie zaznaczania', 'book zaznaczanie okno');
await back();
await at('wstecz: najpierw okno', 'book zaznaczanie');
await back();
await at('wstecz: potem zaznaczanie', 'book');

await page.locator('[data-index="1"]').click();
await tap('Następna strona');
await tap('Filtry');
await at('filtry z podglądu', 'studio');
check('z podglądu zmienia się tylko ta strona', (await page.getByRole('button', { name: 'To zdjęcie' }).getAttribute('aria-pressed')) === 'true');
await tap('Wróć do książki');
await at('filtry wracają do podglądu', 'book podgląd');
await tap('Usuń');
await tap('Cofnij');
await page.waitForTimeout(400);
check('cofnięcie pokazuje przywróconą stronę', (await page.locator('.viewer h2').innerText()).startsWith('Strony 5–6'), await page.locator('.viewer h2').innerText());
await back();
await at('wstecz z podglądu', 'book');
await tap('Filtry');
await at('filtry z galerii', 'studio');
check('z galerii zmienia się cała książka', (await page.getByRole('button', { name: 'Cała książka' }).getAttribute('aria-pressed')) === 'true');
await back();
await at('wstecz z filtrów', 'book');
await back();
await at('wstecz z książki, bez powrotu do zamkniętych ekranów', 'home');

await page.locator('.slab').click();
await tap('Ustawienia książki');
await page.reload();
await page.waitForSelector('.cell');
await at('odświeżenie przy otwartym oknie', 'book');
await tap('Wszystkie książki');
await at('i jeden powrót na półkę', 'home');
await page.locator('.slab').click();
await page.waitForSelector('.cell');
await page.goto('about:blank');
await page.goto('http://localhost:4194/');
await page.waitForSelector('.cell');
await back();
await at('zimny start w książce, wstecz na półkę', 'home');

// Powiększenie nie może rozepchnąć ekranu: duży telefon poziomo i iPad poziomo
for (const [width, height] of [[932, 430], [1180, 820], [390, 844]]) {
  await page.setViewportSize({ width, height });
  await page.locator('.slab').click();
  await page.locator('[data-index="1"]').click();
  await page.waitForSelector('.viewer img[src]');
  await tap('Powiększ do 100%');
  await page.waitForTimeout(200);
  const wide = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.querySelector('.viewer .bar').getBoundingClientRect().right));
  check(`${width}×${height}: powiększenie mieści się w ekranie`, wide <= width, `${wide}`);
  await tap('Zamknij podgląd');
  await page.waitForTimeout(200);
  await tap('Wszystkie książki');
}

await browser.close();
console.log(failures === 0 ? '\nWszystko działa.' : `\nBłędy: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
