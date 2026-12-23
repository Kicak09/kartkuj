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

// Na żądanie zwalnia obróbkę zdjęć z aparatu, tak jak na starszym telefonie.
await context.addInitScript(() => {
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (message, transfer) {
    if (window.slow && message?.job?.source && message.job.kind !== 'outline') setTimeout(() => post.call(this, message, transfer), 1200);
    else post.call(this, message, transfer);
  };
});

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
await tap('Następne zdjęcie');
await page.waitForTimeout(200);
await back();
await at('filtry wracają do podglądu', 'book podgląd');
check('i to tej strony, na której skończono', (await page.locator('.viewer h2').innerText()).startsWith('Strony 7–8'), await page.locator('.viewer h2').innerText());
await tap('Poprzednia strona');
await page.waitForTimeout(300);
await tap('Usuń');
await tap('Cofnij');
await page.waitForTimeout(400);
check('cofnięcie pokazuje przywróconą stronę', (await page.locator('.viewer h2').innerText()).startsWith('Strony 5–6'), await page.locator('.viewer h2').innerText());
await back();
await at('wstecz z podglądu', 'book');
await tap('Filtry');
await at('filtry z galerii', 'studio');
check('z galerii zmienia się cała książka', (await page.getByRole('button', { name: 'Cała książka' }).getAttribute('aria-pressed')) === 'true');
const preset = (name) => page.locator('.preset').filter({ hasText: name });
await preset('Cienki papier').click();
await tap('Następne zdjęcie');
await tap('Cofnij');
check('„Cofnij” dla książki działa też na następnym zdjęciu', (await preset('OCR Standard').getAttribute('aria-pressed')) === 'true');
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

// Wyjście z aparatu, zanim zdjęcia się zapiszą: mają same dojść do galerii i do PDF-a
await page.locator('.slab').click();
for (const [exit, name] of [[() => tap('Zakończ fotografowanie'), 'krzyżyk'], [back, 'gest wstecz']]) {
  await tap('Aparat');
  const automatic = page.getByRole('button', { name: 'Automat', exact: true });
  await automatic.click();
  await page.waitForTimeout(1200);
  await page.evaluate(() => (window.slow = true));
  for (let i = 0; i < 3; i++) {
    await tap('Zrób zdjęcie');
    await page.waitForTimeout(300);
  }
  const counter = await page.locator('.last-shot span').innerText();
  await exit();
  await page.waitForSelector('.book.busy');
  await page.waitForSelector('.book:not(.busy)');
  await page.waitForTimeout(400);
  const summary = await page.locator('.book-bar p').innerText();
  check(`${name}: galeria ma wszystkie zdjęcia z aparatu`, summary.startsWith(counter), `${counter} / ${summary}`);
  await page.evaluate(() => (window.slow = false));
}
await tap('Aparat');
await page.getByRole('button', { name: 'Automat', exact: true }).click();
await page.waitForTimeout(1200);
await page.evaluate(() => (window.slow = true));
for (let i = 0; i < 2; i++) {
  await tap('Zrób zdjęcie');
  await page.waitForTimeout(300);
}
const counter = await page.locator('.last-shot span').innerText();
// Powrót z tła w trakcie zapisu, a potem „Usuń ostatnie” i od razu wyjście
await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
await tap('Usuń ostatnie');
await tap('Zakończ fotografowanie');
await page.waitForSelector('.book.busy');
await page.waitForSelector('.book:not(.busy)');
await page.waitForTimeout(400);
const left = () => page.locator('.book-bar p').innerText();
check('„Usuń ostatnie” przed wyjściem usuwa jedno zdjęcie', parseInt(await left()) === parseInt(counter) - 2, `${counter} / ${await left()}`);
await tap('Przywróć');
await page.waitForTimeout(500);
check('„Przywróć” w galerii oddaje zdjęcie', (await left()).startsWith(counter), await left());

await tap('Aparat');
await page.getByRole('button', { name: 'Automat', exact: true }).click();
await page.waitForTimeout(1200);
for (let i = 0; i < 2; i++) {
  await tap('Zrób zdjęcie');
  await page.waitForTimeout(300);
}
const full = await page.locator('.last-shot span').innerText();
await page.evaluate(() => (location.hash = location.hash.replace('aparat', 'pdf')));
await page.getByRole('button', { name: /^(Zrób|Dokończ) PDF$/ }).waitFor();
const inPdf = await page.locator('.export .bar-title p').innerText();
check('PDF czeka na zapis ostatnich zdjęć', inPdf.endsWith(full), `${full} / ${inPdf}`);

await browser.close();
console.log(failures === 0 ? '\nWszystko działa.' : `\nBłędy: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
