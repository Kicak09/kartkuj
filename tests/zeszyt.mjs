// "Zdjęcia" starego zeszytu, w którym trudno znaleźć rogi: pożółkłe kartki w kratkę, pismo odręczne, jasny lub wzorzysty blat.
// node tests/zeszyt.mjs /katalog   tworzy podkatalogi: drewno, jasny-blat, szary-koc, bez-rogow; każdy to 5 rozkładówek dla tests/film.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const OUT = process.argv[2] ?? 'tests/out/zeszyt';
const SCENES = {
  drewno: { table: [176, 132, 88], grain: 26, paper: [205, 184, 140], edge: 0.35, ink: [52, 62, 120] },
  'jasny-blat': { table: [226, 222, 214], grain: 4, paper: [222, 208, 176], edge: 0.2, ink: [60, 60, 70] },
  'szary-koc': { table: [168, 164, 156], grain: 34, paper: [196, 186, 160], edge: 0.3, ink: [96, 96, 100] },
  'bez-rogow': { table: [90, 70, 50], grain: 20, paper: [208, 192, 150], edge: 0.35, ink: [50, 60, 110], zoom: 1.35 },
};
const browser = await chromium.launch({ executablePath: process.env.CHROME, channel: process.env.CHROME ? undefined : 'chrome' });
const page = await browser.newPage();
for (const [name, scene] of Object.entries(SCENES)) {
  mkdirSync(join(OUT, name), { recursive: true });
  for (let i = 0; i < 5; i++) {
    const jpeg = await page.evaluate(async ({ scene, i }) => {
      let s = 11 + i * 977;
      const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
      const W = 1920, H = 1440;
      const c = new OffscreenCanvas(W, H);
      const g = c.getContext('2d');
      const rgb = ([r, gr, b], k = 1) => `rgb(${r * k},${gr * k},${b * k})`;
      g.fillStyle = rgb(scene.table);
      g.fillRect(0, 0, W, H);
      // Słoje lub splot: ten sam blat pod każdą rozkładówką.
      let q = 5;
      const fixed = () => ((q = (q * 16807) % 2147483647) / 2147483647);
      for (let k = 0; k < 500; k++) {
        g.strokeStyle = rgb(scene.table, 1 + ((fixed() - 0.5) * scene.grain) / 60);
        g.lineWidth = 2 + fixed() * 7;
        const y = fixed() * H;
        g.beginPath(); g.moveTo(0, y); g.bezierCurveTo(W * 0.3, y + fixed() * 40, W * 0.6, y - fixed() * 40, W, y + fixed() * 20); g.stroke();
      }
      g.translate(W / 2, H / 2); g.scale(scene.zoom ?? 1, scene.zoom ?? 1); g.translate(-W / 2, -H / 2);
      const L = 230, R = 1690, T = 200, B = 1240, M = 960;
      // Nierówny, postrzępiony brzeg i zaokrąglone, zagięte rogi.
      const path = new Path2D();
      const jag = () => (fixed() - 0.5) * 7;
      path.moveTo(L + 45, T);
      for (let x = L + 60; x < R - 45; x += 30) path.lineTo(x, T + jag() + 14 * Math.exp(-(((x - M) / 160) ** 2)));
      path.quadraticCurveTo(R, T, R, T + 45);
      for (let y = T + 60; y < B - 70; y += 30) path.lineTo(R + jag(), y);
      path.lineTo(R - 70, B);
      for (let x = R - 90; x > L + 45; x -= 30) path.lineTo(x, B + jag() + 14 * Math.exp(-(((x - M) / 160) ** 2)));
      path.quadraticCurveTo(L, B, L, B - 45);
      for (let y = B - 60; y > T + 45; y -= 30) path.lineTo(L + jag(), y);
      path.closePath();
      g.save(); g.shadowColor = `rgba(0,0,0,${scene.edge})`; g.shadowBlur = 14; g.shadowOffsetY = 5; g.fillStyle = rgb(scene.paper); g.fill(path); g.restore();
      g.save(); g.clip(path);
      for (let k = 0; k < 40; k++) {
        const x = L + fixed() * (R - L), y = T + fixed() * (B - T), r = 40 + fixed() * 190;
        const stain = g.createRadialGradient(x, y, 0, x, y, r);
        stain.addColorStop(0, 'rgba(120,85,30,0.12)'); stain.addColorStop(1, 'rgba(120,85,30,0)');
        g.fillStyle = stain; g.fillRect(x - r, y - r, 2 * r, 2 * r);
      }
      g.strokeStyle = 'rgba(90,110,150,0.4)'; g.lineWidth = 1.3;
      for (let x = L; x < R; x += 26) { g.beginPath(); g.moveTo(x, T); g.lineTo(x, B); g.stroke(); }
      for (let y = T; y < B; y += 26) { g.beginPath(); g.moveTo(L, y); g.lineTo(R, y); g.stroke(); }
      const spine = g.createLinearGradient(M - 90, 0, M + 90, 0);
      spine.addColorStop(0, 'rgba(50,35,15,0)'); spine.addColorStop(0.5, 'rgba(50,35,15,0.5)'); spine.addColorStop(1, 'rgba(50,35,15,0)');
      g.fillStyle = spine; g.fillRect(M - 90, T, 180, B - T);
      g.strokeStyle = rgb(scene.ink); g.lineCap = 'round';
      for (const x0 of [L + 70, M + 80]) {
        const rows = 9 + Math.floor(rnd() * 8);
        for (let row = 0; row < rows; row++) {
          let x = x0 + rnd() * 30, y = T + 90 + row * 52;
          const end = x0 + 560 - rnd() * 240;
          while (x < end) {
            const letters = 3 + Math.floor(rnd() * 7);
            g.lineWidth = 2.2 + rnd() * 1.2;
            g.beginPath(); g.moveTo(x, y);
            for (let k = 0; k < letters; k++) { const tall = rnd() < 0.25 ? 30 : 15; g.bezierCurveTo(x + 4, y - tall, x + 13, y - tall, x + 8, y - 2); g.lineTo(x + 14, y + rnd() * 3); x += 14; }
            g.stroke(); x += 20;
          }
        }
      }
      g.restore(); g.setTransform(1, 0, 0, 1, 0, 0);
      const light = g.createLinearGradient(0, 0, W, H);
      light.addColorStop(0, 'rgba(0,0,0,0)'); light.addColorStop(1, 'rgba(0,0,0,0.28)');
      g.fillStyle = light; g.fillRect(0, 0, W, H);
      const bytes = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer());
      let text = '';
      for (let k = 0; k < bytes.length; k += 32768) text += String.fromCharCode(...bytes.subarray(k, k + 32768));
      return btoa(text);
    }, { scene, i });
    writeFileSync(join(OUT, name, `${i + 1}.jpg`), Buffer.from(jpeg, 'base64'));
  }
}
await browser.close();
