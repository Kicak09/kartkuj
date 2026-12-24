// Test aparatu: Chrome dostaje film zamiast kamery (KAMERA=/plik.mjpeg z tests/film.mjs, 5 rozkładówek w pętli).
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const OUT = 'tests/out';
/** Film z kartką co 4 s: node tests/film.mjs … 1 1.12 4 i TEMPO=4. */
const PACE = Number(process.env.TEMPO ?? 2);
const [LEAST, MOST] = PACE === 2 ? [7, 9] : [Math.floor(15 / PACE), Math.ceil(15 / PACE) + 1];
const PORT = Number(process.env.PORT ?? 4198);
mkdirSync(OUT, { recursive: true });
const server = await preview({ preview: { port: PORT, strictPort: true } });
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  channel: process.env.CHROME ? undefined : 'chrome',
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${process.env.KAMERA}`],
});
let failures = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'BŁĄD'} ${name}${extra ? ` (${extra})` : ''}`);
  if (!ok) failures++;
};
for (const [label, size, removePhoto] of [['telefon poziomo', { width: 844, height: 390 }, false], ['iPad, bez ImageCapture jak w Safari', { width: 1180, height: 820 }, true]]) {
  const context = await browser.newContext({ viewport: size, deviceScaleFactor: 2, hasTouch: true, locale: 'pl-PL', permissions: ['camera'] });
  const page = await context.newPage();
  page.on('pageerror', (e) => check('brak błędów JS', false, e.message));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && console.log('  konsola:', m.text()));
  if (removePhoto) await page.addInitScript(() => delete window.ImageCapture);
  await page.goto(`http://localhost:${PORT}/`);
  await page.getByRole('button', { name: 'Nowa książka' }).click();
  await page.getByLabel('Tytuł książki').fill('Z aparatu');
  await page.getByRole('button', { name: 'Utwórz książkę' }).click();
  await page.getByRole('button', { name: 'Aparat', exact: true }).click();
  await page.waitForSelector('.camera video');
  await page.evaluate(() => {
    window.log = [];
    const start = performance.now();
    let last = '';
    new MutationObserver(() => {
      const el = document.querySelector('.camera');
      const now = `${el?.dataset.state}|${document.querySelector('.finder-hint')?.textContent}`;
      if (now !== last) window.log.push([Math.round(performance.now() - start), (last = now)]);
    }).observe(document.querySelector('.camera'), { attributes: true, childList: true, characterData: true, subtree: true });
  });
  const shots = () => page.evaluate(() => window.log.filter(([, s]) => s.startsWith('CAPTURING')).length);
  await page.waitForFunction(() => document.querySelector('.camera').dataset.state === 'WAITING_FOR_TURN', null, { timeout: 12000 }).catch(async () => { console.log(await page.evaluate(() => window.log.slice(0, 40).map(([t, s]) => t + ' ' + s).join('\n'))); await page.screenshot({ path: OUT + '/err.png' }); });
  const first = Date.now();
  await page.screenshot({ path: `${OUT}/20-aparat-${size.width}.png` });
  // Chrome odtwarza film w 30 kl./s: nowa rozkładówka co 2 s, w 15 s jest ich 7-9.
  await page.waitForTimeout(15000 - (Date.now() - first));
  const log = await page.evaluate(() => window.log);
  const count = await shots();
  check(`${label}: kartka co ${PACE} s, ${LEAST}-${MOST} zdjęć w 15 s`, count >= LEAST && count <= MOST, `${count}`);
  if (process.env.LOG) console.log(log.map(([t, s]) => `   ${t} ${s}`).join('\n'));
  await page.getByRole('button', { name: 'Ustawienia aparatu' }).click();
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/21-kalibracja-${size.width}.png` });
  await page.getByRole('button', { name: 'Zamknij ustawienia aparatu' }).click();
  await page.getByRole('button', { name: 'Automat', exact: true }).click();
  await page.waitForTimeout(1500);
  const text = async () => Number(/\d+/.exec(await page.locator('.last-shot span').innerText())[0]);
  const before = await text();
  await page.getByRole('button', { name: 'Zrób zdjęcie' }).click();
  await page.waitForTimeout(1500);
  check(`${label}: ręczne zdjęcie`, (await text()) === before + 2);
  await page.getByRole('button', { name: 'Usuń ostatnie' }).click();
  await page.waitForTimeout(800);
  check(`${label}: „Usuń ostatnie” usuwa ostatnie jednym dotknięciem`, (await text()) === before);
  await page.getByRole('button', { name: 'Zakończ fotografowanie' }).click();
  await page.waitForSelector('.cell');
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/22-po-aparacie-${size.width}.png` });
  const info = await page.evaluate(async () => {
    const db = await new Promise((r) => (indexedDB.open('kartkuj').onsuccess = (e) => r(e.target.result)));
    const pages = await new Promise((r) => (db.transaction('pages').objectStore('pages').getAll().onsuccess = (e) => r(e.target.result)));
    return pages.map((p) => `${p.layout} ${p.width}x${p.height} ${Math.round(p.bytes / 1000)}KB`);
  });
  console.log('  ', [...new Set(info)].join('; '));
  if (process.env.ZRZUT) {
    const data = await page.evaluate(async () => {
      const db = await new Promise((r) => (indexedDB.open('kartkuj').onsuccess = (e) => r(e.target.result)));
      const get = (s, k) => new Promise((r) => (db.transaction(s).objectStore(s)[k ? 'get' : 'getAll'](k).onsuccess = (e) => r(e.target.result)));
      const pages = (await get('pages')).filter((p) => p.shelf === 'live').sort((a, b) => a.order - b.order);
      return Promise.all(pages.map(async (p) => btoa(String.fromCharCode(...new Uint8Array(await (await get('thumbs', p.id)).arrayBuffer())))));
    });
    data.forEach((d, i) => writeFileSync(`${process.env.ZRZUT}/${size.width}-${String(i).padStart(2, '0')}.jpg`, Buffer.from(d, 'base64')));
  }
  await context.close();
}
await browser.close();
console.log(failures === 0 ? '\nWszystko działa.' : `\nBłędy: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
