import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/** Silnik OCR, słowniki i czcionki PDF-a: kopiowane z paczek npm do public/ocr, pobierane dopiero przy pierwszym użyciu. */
function ocrAssets(): Plugin {
  const core = ['lstm', 'simd-lstm', 'relaxedsimd-lstm'].map((name) => `tesseract.js-core/tesseract-core-${name}.wasm.js`);
  const languages = ['pol', 'eng'].map((lang) => `@tesseract.js-data/${lang}/4.0.0_best_int/${lang}.traineddata.gz`);
  const files = [
    'tesseract.js/dist/worker.min.js',
    ...core,
    ...languages,
    'dejavu-fonts-ttf/ttf/DejaVuSerifCondensed.ttf',
    'dejavu-fonts-ttf/ttf/DejaVuSerifCondensed-Bold.ttf',
  ];
  return {
    name: 'kartkuj-ocr',
    buildStart() {
      mkdirSync('public/ocr', { recursive: true });
      for (const file of files) copyFileSync(join('node_modules', file), join('public/ocr', basename(file)));
    },
  };
}

/** Po zbudowaniu wpisuje do sw.js pełną listę plików aplikacji i wersję liczoną z ich treści. */
function serviceWorker(): Plugin {
  let outDir = 'dist';
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? walk(path) : [path];
    });
  return {
    name: 'kartkuj-service-worker',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    closeBundle() {
      const template = readFileSync('sw/sw.js', 'utf8');
      const hash = createHash('sha256').update(template);
      const files = walk(outDir)
        .map((path) => ({ path, url: relative(outDir, path).split(sep).join('/') }))
        .filter(({ url }) => url !== 'sw.js' && !url.endsWith('.map') && !url.startsWith('.') && !url.startsWith('ocr/'))
        .sort((a, b) => (a.url < b.url ? -1 : 1));
      for (const { path, url } of files) hash.update(url).update(readFileSync(path));
      const ocr = createHash('sha256');
      for (const name of readdirSync(join(outDir, 'ocr')).sort()) ocr.update(name).update(readFileSync(join(outDir, 'ocr', name)));
      // './' zamiast 'index.html': część hostingów przekierowuje /index.html na /,
      // a Safari odrzuca przekierowane odpowiedzi podane przez Service Workera.
      const urls = files.map(({ url }) => (url === 'index.html' ? './' : `./${url}`));
      writeFileSync(
        join(outDir, 'sw.js'),
        template
          .replace('__OCR__', ocr.digest('hex').slice(0, 12))
          .replace('__VERSION__', hash.digest('hex').slice(0, 12))
          .replace('/* __PRECACHE__ */ []', JSON.stringify(urls)),
      );
    },
  };
}

export default defineConfig({
  // Ścieżki względne: ten sam build działa w katalogu głównym i w podkatalogu (GitHub Pages).
  base: './',
  build: { target: ['safari15.4', 'chrome100'], assetsInlineLimit: 0 },
  plugins: [ocrAssets(), serviceWorker()],
});
