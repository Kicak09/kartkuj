import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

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
        .filter(({ url }) => url !== 'sw.js' && !url.endsWith('.map') && !url.startsWith('.'))
        .sort((a, b) => (a.url < b.url ? -1 : 1));
      for (const { path, url } of files) hash.update(url).update(readFileSync(path));
      // './' zamiast 'index.html': część hostingów przekierowuje /index.html na /,
      // a Safari odrzuca przekierowane odpowiedzi podane przez Service Workera.
      const urls = files.map(({ url }) => (url === 'index.html' ? './' : `./${url}`));
      writeFileSync(
        join(outDir, 'sw.js'),
        template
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
  plugins: [serviceWorker()],
});
