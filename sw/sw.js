/* Service Worker: cała aplikacja w pamięci podręcznej, zero sieci po pierwszym uruchomieniu.
   Zdjęcia stron nie przechodzą przez ten plik - leżą wyłącznie w IndexedDB. */
const VERSION = '__VERSION__';
const CACHE = `kartkuj-${VERSION}`;
/* Silnik OCR, słowniki i czcionki (ponad 10 MB): osobno, pobierane dopiero przy pierwszym użyciu. */
const OCR_CACHE = 'ocr-kartkuj-__OCR__';
const OCR_BASE = new URL('ocr/', self.location).href;
const PRECACHE = /* __PRECACHE__ */ [];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(PRECACHE.map((url) => new Request(url, { cache: 'reload' })))),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((n) => (n.startsWith('kartkuj-') && n !== CACHE) || (n.startsWith('ocr-kartkuj-') && n !== OCR_CACHE)).map((n) => caches.delete(n)));
      await self.clients.claim();
    })(),
  );
});

// Nowa wersja czeka, aż użytkownik sam kliknie "Odśwież" - nigdy nie przerywa pracy.
self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(
    (async () => {
      const isOcr = request.url.startsWith(OCR_BASE);
      const cache = await caches.open(isOcr ? OCR_CACHE : CACHE);
      const cached = await cache.match(request.mode === 'navigate' ? './' : request, {
        ignoreSearch: true,
        ignoreVary: true, // hostingi dodają nagłówek Vary, który inaczej unieważnia trafienie
      });
      if (cached) return cached;
      const response = await fetch(request);
      // Wszystkie strony na *.github.io jednego konta dzielą pamięć podręczną i mogą ją sobie wyczyścić.
      // Brakujące pliki aplikacji dopisujemy z powrotem przy pierwszym połączeniu z siecią.
      const url = request.mode === 'navigate' ? './' : request.url;
      const own = PRECACHE.some((entry) => new URL(entry, self.location).href === new URL(url, self.location).href);
      if ((own || isOcr) && response.ok && !response.redirected) await cache.put(url, response.clone());
      return response;
    })(),
  );
});
