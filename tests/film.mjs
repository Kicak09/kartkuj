// Film zamiast kamery do testu aparatu: 5 rozkładówek w pętli, nowa co 2 s lub rzadziej, telefon trzymany w ręku.
// node tests/film.mjs /katalog-ze-zdjeciami /film.mjpeg [drżenie: 0 = statyw, 1 = zwykła ręka, 2 = niespokojna] [zbliżenie: 1.12 chowa brzeg zdjęcia] [sekund na stronę: 2]
import { closeSync, openSync, readFileSync, readdirSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const [, , SOURCE, OUT, SHAKE = '1', ZOOM = '0.95', PACE = '2'] = process.argv;
const files = readdirSync(SOURCE).filter((f) => f.endsWith('.jpg')).slice(0, 5);
const browser = await chromium.launch({ executablePath: process.env.CHROME, channel: process.env.CHROME ? undefined : 'chrome' });
const page = await browser.newPage();
await page.evaluate(async ({ photos, shake, base, pace }) => {
  const W = 1920, H = 1440;
  const images = await Promise.all(photos.map(async (p) => createImageBitmap(await (await fetch(`data:image/jpeg;base64,${p}`)).blob(), { resizeWidth: W, resizeHeight: H, resizeQuality: 'high' })));
  const canvas = new OffscreenCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const LOOP = pace * 5; // s, wszystkie okresy drżenia mieszczą się w pętli całkowitą liczbę razy
  const wave = (t, parts) => parts.reduce((s, [n, size, phase]) => s + size * Math.sin((2 * Math.PI * Math.round((n * LOOP) / 10) * t) / LOOP + phase), 0);
  // Ułamki szerokości kadru: powolne pływanie ręki i szybkie drżenie 5-9 Hz.
  const pose = (t) => ({
    x: shake * W * wave(t, [[4, 0.008, 0], [11, 0.004, 1], [61, 0.0006, 2], [87, 0.0004, 4]]),
    y: shake * W * wave(t, [[3, 0.008, 3], [13, 0.0035, 0], [57, 0.0006, 5], [79, 0.0004, 1]]),
    angle: shake * wave(t, [[5, 0.007, 2], [17, 0.002, 1]]),
    zoom: base + shake * wave(t, [[3, 0.008, 1], [7, 0.004, 2]]),
  });
  const SPINE = W / 2;
  const scene = (t) => {
    const index = Math.floor(t / pace) % images.length;
    const now = images[index], before = images[(index + images.length - 1) % images.length];
    const turn = Math.min(1, (t % pace) / 0.55);
    if (turn >= 1) return void ctx.drawImage(now, 0, 0);
    // Kartka przechodzi z prawej na lewą, pod nią widać już następną stronę.
    ctx.drawImage(before, 0, 0, SPINE, H, 0, 0, SPINE, H);
    ctx.drawImage(now, SPINE, 0, SPINE, H, SPINE, 0, SPINE, H);
    const reach = Math.cos(Math.PI * turn) * SPINE * 0.92;
    const lift = Math.sin(Math.PI * turn) * 90;
    ctx.fillStyle = `rgb(${215 - 60 * Math.sin(Math.PI * turn)}, ${208 - 60 * Math.sin(Math.PI * turn)}, ${195 - 60 * Math.sin(Math.PI * turn)})`;
    ctx.beginPath();
    ctx.moveTo(SPINE, 80); ctx.lineTo(SPINE + reach, 80 - lift); ctx.lineTo(SPINE + reach, H - 80 + lift); ctx.lineTo(SPINE, H - 80);
    ctx.fill();
  };
  window.frame = async (i) => {
    // Rozmycie ruchu: średnia z 4 chwil w czasie naświetlania 1/50 s.
    for (let k = 0; k < 4; k++) {
      const t = i / 30 + (k / 4) * 0.02;
      const { x, y, angle, zoom } = pose(t);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1 / (k + 1);
      ctx.fillStyle = 'rgb(62,48,40)';
      ctx.fillRect(0, 0, W, H);
      ctx.translate(W / 2 + x, H / 2 + y);
      ctx.rotate(angle);
      ctx.scale(zoom, zoom);
      ctx.translate(-W / 2, -H / 2);
      scene((i / 30) % LOOP);
    }
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 })).arrayBuffer());
    let text = '';
    for (let j = 0; j < bytes.length; j += 32768) text += String.fromCharCode(...bytes.subarray(j, j + 32768));
    return btoa(text);
  };
}, { photos: files.map((f) => readFileSync(join(SOURCE, f)).toString('base64')), shake: Number(SHAKE), base: Number(ZOOM), pace: Number(PACE) });
const file = openSync(OUT, 'w');
for (let i = 0; i < 150 * Number(PACE); i++) writeSync(file, Buffer.from(await page.evaluate((n) => window.frame(n), i), 'base64'));
closeSync(file);
await browser.close();
