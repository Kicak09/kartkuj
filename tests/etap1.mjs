// Test Etapu 1 w prawdziwej przeglądarce na zbudowanej wersji (npm run build && npm test).
// Zdjęcia do importu: PHOTOS=/katalog, przeglądarka: CHROME=/ścieżka.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const OUT = 'tests/out';
mkdirSync(OUT, { recursive: true });
const server = await preview({ preview: { port: 4199, strictPort: true } });
const URL_ = 'http://localhost:4199/';
const profile = mkdtempSync(join(tmpdir(), 'kartkuj-'));
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true };
const launch = (options = phone) =>
  chromium.launchPersistentContext(profile, { executablePath: process.env.CHROME, channel: process.env.CHROME ? undefined : 'chrome', locale: 'pl-PL', ...options });

let failures = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'BŁĄD'} ${name}${extra ? ` (${extra})` : ''}`);
  if (!ok) failures++;
};
/** Stan prosto z bazy, z pominięciem interfejsu. */
const state = (page) =>
  page.evaluate(async () => {
    const db = await new Promise((r) => (indexedDB.open('kartkuj').onsuccess = (e) => r(e.target.result)));
    const all = (s, m = 'getAll') => new Promise((r) => (db.transaction(s).objectStore(s)[m]().onsuccess = (e) => r(e.target.result)));
    const [books, pages, masters, thumbs] = [await all('books'), await all('pages'), await all('masters', 'getAllKeys'), await all('thumbs', 'getAllKeys')];
    db.close();
    const live = pages.filter((p) => p.shelf === 'live').sort((a, b) => a.order - b.order);
    const onPhoto = (p) => {
      const landscape = p.rotation % 180 === 0 ? p.width > p.height : p.height > p.width;
      return p.layout === 'spread' || (p.layout === 'auto' && landscape) ? 2 : 1;
    };
    const count = (list) => list.reduce((n, p) => n + onPhoto(p), 0);
    const consistent = books.every((b) => {
      const own = pages.filter((p) => p.bookId === b.id);
      const sum = (shelf) => own.filter((p) => p.shelf === shelf);
      const bytes = (list) => list.reduce((s, p) => s + p.bytes, 0);
      return b.pageCount === count(sum('live')) && b.trashCount === count(sum('trash')) && b.bytes === bytes(sum('live')) && b.trashBytes === bytes(sum('trash'));
    }) && masters.length === pages.length && thumbs.length === pages.length;
    return { books, live, total: pages.length, consistent };
  });
const names = (s) => s.live.map((p) => p.sourceName);
const watch = (page) => {
  page.on('pageerror', (e) => check('brak błędów JS', false, e.message));
  page.on('console', (m) => m.type() === 'error' && console.log('  konsola:', m.text()));
};
const addTest = async (page, n) => {
  await page.getByText('Test dużej książki').click();
  await button(page, `Dodaj ${n} stron`).click();
};
const idle = (page) => page.waitForFunction(() => !document.querySelector('.book.busy'), null, { timeout: 600_000 });
const button = (page, name) => page.getByRole('button', { name, exact: true }).filter({ visible: true });

let context = await launch();
let page = context.pages()[0];
watch(page);
await page.goto(URL_);
await page.screenshot({ path: `${OUT}/01-pusto.png` });

// Książka i import
await button(page, 'Nowa książka').click();
await page.getByLabel('Tytuł książki').fill('Przykładowa książka');
check('nowa książka domyślnie: dwie strony na zdjęciu', await page.getByLabel('Dwie strony').isChecked());
await page.screenshot({ path: `${OUT}/02-nowa.png` });
await page.getByLabel('Jedna strona').check();
await button(page, 'Utwórz książkę').click();
await page.waitForSelector('.book.no-pages');
await page.screenshot({ path: `${OUT}/03-bez-stron.png` });
let base = 0;
if (process.env.PHOTOS) {
  const files = readdirSync(process.env.PHOTOS).sort().reverse().map((f) => join(process.env.PHOTOS, f));
  const t = Date.now();
  await page.setInputFiles('input[type=file]', files);
  await page.waitForSelector('.book.busy');
  await idle(page);
  const s = await state(page);
  base = s.live.length;
  console.log('  ', (await page.locator('.toast p').innerText()), `${Math.round((Date.now() - t) / files.length)} ms/zdjęcie`);
  console.log('  ', s.live.map((p) => `${p.sourceName} ${p.width}x${p.height} ${Math.round(p.bytes / 1000)}KB`).join('; '));
  check('import: wszystkie poprawne pliki', base === files.length - 1, `${base}`);
  check('import: kolejność według numerów w nazwach', names(s)[1] === 'IMG_2.jpg' && names(s)[9] === 'IMG_10.jpg');
  check('import: orientacja EXIF', s.live[2].height > s.live[2].width);
  await page.screenshot({ path: `${OUT}/04-import.png` });
  await page.locator('.toast button').last().click();
}

// 600 stron
const heap = async () => {
  const cdp = await context.newCDPSession(page);
  await cdp.send('HeapProfiler.collectGarbage');
  const { usedSize } = await cdp.send('Runtime.getHeapUsage');
  await cdp.detach();
  return usedSize / 1e6;
};
const heapBefore = await heap();
let t = Date.now();
await button(page, 'Ustawienia książki').click();
await page.screenshot({ path: `${OUT}/05-ustawienia.png` });
await addTest(page, 600);
await page.waitForTimeout(4000);
await page.screenshot({ path: `${OUT}/06-w-trakcie.png` });
await idle(page);
let s = await state(page);
check('600 stron zapisanych', s.live.length === base + 600 && s.consistent, `${Math.round((Date.now() - t) / 600)} ms/stronę, ${Math.round(s.books[0].bytes / 1e6)} MB w książce`);
const heapAfter = await heap();
check('sterta JS nie rośnie z liczbą stron', heapAfter - heapBefore < 5, `${heapBefore.toFixed(1)} -> ${heapAfter.toFixed(1)} MB`);
check('w DOM tylko widoczne strony', (await page.locator('.cell').count()) < 60, `${await page.locator('.cell').count()} elementów`);

// Krawędź i wznowienie
const edge = await page.locator('.edge').boundingBox();
await page.mouse.move(edge.x + 20, edge.y + 5);
await page.mouse.down();
await page.mouse.move(edge.x + 20, edge.y + edge.height * 0.5, { steps: 5 });
await page.waitForTimeout(500);
await page.screenshot({ path: `${OUT}/07-krawedz.png` });
await page.mouse.up();
const topPage = () => page.evaluate(() => {
  const top = document.querySelector('.grid-scroll').getBoundingClientRect().top;
  return Math.min(...[...document.querySelectorAll('.cell')].filter((c) => c.getBoundingClientRect().top >= top - 5).map((c) => +c.dataset.index));
});
const before = await topPage();
await page.reload();
await page.waitForSelector('.cell');
await page.waitForTimeout(300);
check('odświeżenie wraca w to samo miejsce', Math.abs((await topPage()) - before) <= 3, `strona ${before + 1}`);
await context.close();

// Zimny start offline: zamknięta przeglądarka, brak sieci, adres bez #
context = await launch();
await context.setOffline(true);
await new Promise((r) => server.httpServer.close(r) && server.httpServer.closeAllConnections?.());
page = context.pages()[0];
watch(page);
await page.goto(URL_);
await page.waitForSelector('.cell');
await page.waitForTimeout(500);
check('zimny start bez sieci otwiera ostatnią książkę', Math.abs((await topPage()) - before) <= 3);
check('czcionka i miniatury offline', await page.evaluate(async () => (await document.fonts.ready, document.fonts.check('16px "Literata Variable"')) && [...document.querySelectorAll('.cell img')].some((i) => i.naturalWidth > 0)));

// Kolejność
await page.locator('.grid-scroll').evaluate((el) => (el.scrollTop = 0));
await page.locator('[data-index="0"]').waitFor();
await page.waitForTimeout(200);
const original = names(await state(page));
await page.locator('[data-index="4"]').click();
await page.waitForSelector('.viewer img[src]');
await page.waitForTimeout(300);
await page.screenshot({ path: `${OUT}/08-podglad.png` });
await button(page, 'Przenieś').click();
await button(page, 'O jedno dalej').click();
await page.getByText('Strona 6 z').waitFor();
let now = names(await state(page));
check('strona o jedno miejsce dalej', now[5] === original[4] && now[4] === original[5]);
await button(page, 'Przenieś').click();
await button(page, 'O jedno wcześniej').click();
await page.getByText('Strona 5 z').waitFor();
await button(page, 'Przenieś').click();
await page.getByLabel('Nowy numer strony').fill('300');
await page.getByRole('dialog').getByRole('button', { name: 'Przenieś' }).click();
await page.getByText('Strona 300 z').waitFor();
now = names(await state(page));
check('przeniesienie pod podany numer', now[299] === original[4] && now.length === original.length);
await button(page, 'Cofnij').click();
await page.getByText('Strona 5 z').waitFor();
check('cofnięcie przeniesienia', JSON.stringify(names(await state(page))) === JSON.stringify(original));
await button(page, 'Usuń').click();
await page.getByText('w koszu').waitFor();
await page.waitForTimeout(200);
s = await state(page);
check('usunięcie z podglądu przechodzi do następnej', names(s)[4] === original[5] && s.consistent && /Strona 5 z/.test(await page.locator('.viewer h2').innerText()));
await button(page, 'Cofnij').click();
await page.waitForTimeout(300);
check('cofnięcie usunięcia', JSON.stringify(names(await state(page))) === JSON.stringify(original));
await button(page, 'Zamknij podgląd').click();

// Zaznaczanie, zakres, kosz
await page.locator('.grid-scroll').evaluate((el) => (el.scrollTop = 0));
await page.waitForTimeout(300);
const box = await page.locator('[data-index="1"]').boundingBox();
await page.mouse.move(box.x + 30, box.y + 30);
await page.mouse.down();
await page.waitForTimeout(600);
await page.mouse.up();
check('przytrzymanie włącza zaznaczanie', (await page.getByText('Zaznaczono: 1').count()) === 1);
await button(page, 'Zakres').click();
await page.getByLabel('Od strony').fill('5');
await page.getByLabel('Do strony').fill('9');
await button(page, 'Zaznacz').click();
await page.screenshot({ path: `${OUT}/09-zaznaczanie.png` });
await button(page, 'Obróć').click();
await page.waitForTimeout(300);
await page.screenshot({ path: `${OUT}/10-obrot.png` });
await button(page, 'Usuń').click();
await page.waitForTimeout(300);
s = await state(page);
check('usunięcie 6 zaznaczonych', s.live.length === original.length - 6 && s.books[0].trashCount === 6 && s.consistent);
await button(page, 'Ustawienia książki').click();
await button(page, 'Przywróć wszystkie').click();
await page.waitForTimeout(300);
s = await state(page);
check('kosz przywraca na dawne miejsca', JSON.stringify(names(s)) === JSON.stringify(original) && s.consistent);

// Nagłe zabicie przeglądarki w trakcie dodawania
await button(page, 'Ustawienia książki').click();
await addTest(page, 600);
await page.waitForFunction(() => /Zapisano (1[2-9]|[2-9]\d) z/.test(document.querySelector('.working').innerText), null, { timeout: 60_000 });
const seen = Number(/Zapisano (\d+)/.exec(await page.locator('.working').innerText())[1]);
spawnSync("pkill", ["-9", "-f", "--", `user-data-dir=${profile}`]);
await context.close().catch(() => {});
context = await launch({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, hasTouch: true });
await context.setOffline(true);
page = context.pages()[0];
watch(page);
await page.goto(URL_);
await page.waitForSelector('.cell');
s = await state(page);
check('zabicie procesu: zapisane strony zostają, baza spójna', s.consistent && s.live.length >= original.length + seen, `licznik pokazywał ${seen}, w bazie ${s.live.length - original.length}`);
s = await state(page);
const notice = await page.locator('.toast.sticky p').innerText().catch(() => '');
check('komunikat o przerwanym dodawaniu', notice.includes(`przerwało się po ${s.live.length - original.length} z 600`) && notice.includes(names(s).at(-1)), notice);
await page.locator('.toast button').click();

// iPad i ciemny motyw
await page.locator('.grid-scroll').evaluate((el) => (el.scrollTop = 0));
await page.waitForTimeout(300);
await page.locator('[data-index="2"]').click();
await page.waitForSelector('.viewer img[src]');
await page.waitForTimeout(400);
await page.screenshot({ path: `${OUT}/11-ipad.png` });
await page.emulateMedia({ colorScheme: 'dark' });
await page.screenshot({ path: `${OUT}/12-ipad-ciemny.png` });
await page.emulateMedia({ colorScheme: 'light' });
await page.getByRole('button', { name: 'Wszystkie książki' }).click();
await page.waitForSelector('.slab');
for (const [title, mode] of [['Źródła i pojęcia', 'Jedna strona'], ['Historia pewnej półki', 'Dwie strony']]) {
  await button(page, 'Nowa książka').click();
  await page.getByLabel('Tytuł książki').fill(title);
  await page.getByLabel(mode).check();
  await button(page, 'Utwórz książkę').click();
  await page.waitForSelector('.book.no-pages');
  await button(page, 'Ustawienia książki').click();
  await addTest(page, 20);
  await page.waitForSelector('.book.busy');
  await page.getByRole('button', { name: 'Wszystkie książki' }).click();
  await page.locator('.slab', { hasText: title }).getByText('20 stron').waitFor();
  await page.locator('.slab', { hasText: title }).getByText('dziś').waitFor();
}
s = await state(page);
check('wyjście z książki nie przerywa dodawania', s.books.filter((b) => b.pageCount === 20 && b.importing === null).length === 2);

// Rozkładówki: jedno zdjęcie = dwie strony
const spreads = () => state(page).then((x) => {
  const own = x.books.find((b) => b.title.startsWith('Historia'));
  return { ...x, book: own, live: x.live.filter((p) => p.bookId === own.id) };
});
s = await spreads();
check('rozkładówki: 10 zdjęć = 20 stron', s.live.length === 10 && s.book.pageCount === 20, `${s.live[0].width}x${s.live[0].height}, ${Math.round(s.live[0].bytes / 1000)} KB na zdjęcie`);
await page.setViewportSize({ width: 390, height: 844 });
await page.locator('.slab', { hasText: 'Historia' }).click();
await page.waitForSelector('.cell');
await page.waitForTimeout(400);
await page.screenshot({ path: `${OUT}/14-rozkladowki.png` });
const labels = () => page.locator('.cell').evaluateAll((c) => c.sort((a, b) => a.dataset.index - b.dataset.index).map((x) => x.innerText.trim()));
check('numeracja par stron', (await labels()).slice(0, 3).join() === '1–2,3–4,5–6');
await page.locator('[data-index="0"]').click();
await page.getByText('Strony 1–2 z 20').waitFor();
await page.waitForTimeout(400);
await page.screenshot({ path: `${OUT}/15-rozkladowka-podglad.png` });
await button(page, '2 strony').click();
await page.getByText('Strona 1 z 19').waitFor();
s = await spreads();
check('zdjęcie można uznać za jedną stronę (okładka)', s.book.pageCount === 19 && s.consistent);
await button(page, 'Przenieś').click();
await page.getByLabel('Nowy numer strony').fill('4');
await page.getByRole('dialog').getByRole('button', { name: 'Przenieś' }).click();
await page.getByText('mają teraz numery 5.').waitFor();
await page.getByText('Strona 5 z 19').waitFor();
check('przenoszenie nie rozrywa rozkładówki', true);
await button(page, 'Zamknij podgląd').click();
await button(page, 'Zaznacz').click();
await button(page, 'Zakres').click();
await page.getByLabel('Od strony').fill('2');
await page.getByLabel('Do strony').fill('6');
await page.getByRole('dialog').getByRole('button', { name: 'Zaznacz' }).click();
await page.getByText('Zaznaczono: 7 stron').waitFor();
await button(page, 'Usuń').click();
await page.getByText('7 stron w koszu').waitFor();
s = await spreads();
check('kosz liczy strony, nie zdjęcia', s.book.pageCount === 12 && s.book.trashCount === 7 && s.consistent);
await button(page, 'Cofnij').click();
await page.getByText('19 stron').waitFor();
if (process.env.PHOTOS) {
  await page.setInputFiles('input[type=file]', ['IMG_1.jpg', 'IMG_15.jpg'].map((f) => join(process.env.PHOTOS, f)));
  await page.getByText('Dodano 2 zdjęcia').waitFor();
  s = await spreads();
  check('pionowe zdjęcie = 1 strona, poziome = 2', s.book.pageCount === 22 && s.consistent, `poziome ${s.live.at(-1).width}x${s.live.at(-1).height}`);
}
await page.getByRole('button', { name: 'Wszystkie książki' }).click();
await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(300);
await page.screenshot({ path: `${OUT}/13-stos.png` });

// Usunięcie książki czyści też obrazy
await page.locator('.slab', { hasText: 'Źródła' }).click();
await page.waitForSelector('.cell');
await button(page, 'Ustawienia książki').click();
await button(page, 'Usuń książkę').click();
await page.getByRole('dialog').getByRole('button', { name: 'Usuń książkę' }).click();
await page.getByText('Książka usunięta').waitFor();
s = await state(page);
check('usunięcie książki czyści obrazy', s.books.length === 2 && s.consistent);
await context.close();

// Starszy WebKit: brak OffscreenCanvas; tryb, w którym baza odrzuca Bloby
context = await launch();
await context.setOffline(true);
await context.addInitScript(() => {
  delete window.OffscreenCanvas;
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (value, key) {
    if (value instanceof Blob) throw new DOMException('Error preparing Blob/File data to be stored in object store', 'UnknownError');
    return key === undefined ? put.call(this, value) : put.call(this, value, key);
  };
});
page = context.pages()[0];
watch(page);
await page.goto(URL_);
await button(page, 'Nowa książka').click();
await page.getByLabel('Tytuł książki').fill('Stary Safari');
await button(page, 'Utwórz książkę').click();
await button(page, 'Ustawienia książki').click();
await addTest(page, 20);
await page.waitForSelector('.book.busy');
await idle(page);
await page.waitForTimeout(500);
s = await state(page);
check('ścieżka zapasowa: bez OffscreenCanvas i bez Blobów w bazie', s.books.some((b) => b.title === 'Stary Safari' && b.pageCount === 20) && s.consistent && (await page.locator('.cell img').first().evaluate((i) => i.naturalWidth > 0)));
await context.close();

console.log(failures === 0 ? '\nWszystko działa.' : `\nBłędy: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
