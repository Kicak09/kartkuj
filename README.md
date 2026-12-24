# Kartkuj

PWA do szybkiego fotografowania grubych książek i robienia z nich lekkich PDF-ów gotowych do OCR-u w modelu językowym.
Działa bez internetu i bez serwera: zdjęcia zostają na urządzeniu.

1. **Aparat** sam robi zdjęcie, gdy strona leży nieruchomo, jest ostra i dobrze oświetlona, a potem czeka na przewrócenie kartki.
2. **Filtry** prostują kartkę, rozcinają rozkładówkę, wyrównują wiersze i czyszczą tło. Zapisane zdjęcie się nie zmienia.
3. **Automat filtrów** odczytuje próbkę 10 losowych zdjęć i wybiera ustawienia, przy których tekst czyta się najlepiej.
4. **PDF** powstaje w całości albo w częściach: według stron, megabajtów, równych części lub ręcznych cięć.
5. **Tekst (OCR)**: ta sama książka jako lekki PDF z samymi znakami. Ryciny i tabele można wstawić jako obrazy, zamienić na same napisy albo pominąć.
6. **Ponowne zdjęcia**: aplikacja wskazuje strony odczytane słabo lub zasłonięte. Przycisk „Sfotografuj ponownie” włącza aparat, a nowe zdjęcia same trafiają na miejsce starych: rozpoznaje je treść strony i wydrukowany numer. Przy wątpliwościach aplikacja pyta, a każdą podmianę można cofnąć.

## Uruchomienie

Wymagany Node.js 22 (lub 20.19+).

```bash
npm ci
npm run dev        # praca na komputerze: http://localhost:5173
npm run build      # typy + gotowa strona w katalogu dist/
npm run preview    # podgląd zbudowanej wersji razem z trybem offline
npm test           # galeria, zapis i tryb offline, w Chrome na zbudowanej wersji
node tests/nawigacja.mjs                       # przyciski powrotu i gest wstecz na telefonie
ZDJECIA=/katalog node tests/eksport.mjs         # filtry, eksport i cięcie PDF
node tests/ksiazka.mjs /katalog                 # sztuczna książka o znanej treści
TRUDNE=1 KSIAZKA=/katalog2 node tests/tekst.mjs  # trudne strony i ponowne zdjęcia (ksiazka.mjs /katalog2 trudne)
KSIAZKA=/katalog node tests/tekst.mjs           # automat filtrów i OCR, z pomiarem błędu odczytu
node tests/film.mjs /katalog /film.mjpeg 1       # film z telefonu trzymanego w ręku (0 = statyw, 2 = niespokojna ręka)
node tests/zeszyt.mjs /katalog3                  # stary zeszyt bez wyraźnych rogów (film.mjs … 1 1.12 4, potem TEMPO=4)
KAMERA=/film.mjpeg node tests/aparat.mjs        # aparat, z filmem zamiast kamery
```

## Adres dla telefonu i iPada

Instalacja, tryb offline i (od etapu 2) aparat wymagają adresu **HTTPS**. Daje go GitHub Pages:
w repozytorium wejdź w Settings → Pages i jako źródło wybierz „GitHub Actions”.
Każda zmiana na gałęzi `main` sama się zbuduje i opublikuje (`.github/workflows/deploy.yml`).

Repozytorium zawiera tylko kod aplikacji. Zdjęcia i książki nie opuszczają urządzenia.

**Trzymaj się jednego adresu.** Przeglądarka wiąże dane z adresem, więc pod nowym adresem aplikacja będzie pusta. Kolejne etapy wgrywaj w to samo miejsce.

**iPhone i iPad:** najpierw dodaj aplikację do ekranu początkowego, potem zacznij książkę. Safari i aplikacja z ekranu mają osobną pamięć.

## Struktura

| Plik | Zadanie |
| --- | --- |
| `src/db.ts` | IndexedDB: książki, zdjęcia, miniatury, strony gotowe do eksportu, kolejność, kosz |
| `src/camera.ts` | strumień aparatu, `ImageCapture.takePhoto()` lub klatka wideo |
| `src/vision/detect.ts` | wykrywanie rogów kartki i linii grzbietu |
| `src/vision/lines.ts` | przechył i wygięcie wierszy tekstu |
| `src/vision/frame.ts` | pomiary klatki: ruch, ostrość, odblask, dłoń, odcisk strony |
| `src/retake.ts` | dopasowanie ponownego zdjęcia do strony książki |
| `src/imaging/curl.ts` | prostowanie wierszy wygiętych przy grzbiecie |
| `src/vision/autocapture.ts` | pięciostanowy automat i progi bramek |
| `src/imaging/geometry.ts` | perspektywa, przechył, łuk i przycięcie jednym próbkowaniem |
| `src/imaging/tone.ts` | tło, odszumianie, biel i czerń, kontrast, wyostrzenie, Sauvola |
| `src/imaging/filters.ts` | pięć presetów i zakresy suwaków |
| `src/imaging/worker.ts`, `client.ts` | przetwarzanie w Web Workerze, ze ścieżką zapasową na wątku głównym |
| `src/imaging/figures.ts` | wykrywanie rycin, zdjęć i tabel |
| `src/ocr/engine.ts`, `page.ts` | Tesseract.js i zamiana odczytu na akapity, nagłówki i ryciny |
| `src/auto.ts` | dobór filtrów na podstawie czytelności próbki |
| `src/export/text.ts`, `text.worker.ts` | rozpoznawanie całej książki i PDF z tekstem |
| `src/export/plan.ts`, `names.ts` | podział na części i nazwy plików |
| `src/export/pdf.ts` | składanie PDF-a z gotowych JPEG-ów, bez wczytywania ich do RAM-u |
| `src/export/split.worker.ts` | dzielenie gotowego PDF-a (`pdf-lib`) |
| `src/nav.ts` | historia ekranów: „wróć” i gest wstecz prowadzą o jeden poziom wyżej, najpierw zamykając okna |
| `src/ui/` | ekrany |
| `sw/sw.js`, `vite.config.ts` | Service Worker; listę plików i wersję wpisuje build |

## Zasady danych

- Rozpoznawanie tekstu działa na urządzeniu. Silnik, słowniki i czcionki leżą w `ocr/` na tym samym serwerze, pobierają się przy pierwszym użyciu i zostają w osobnej pamięci podręcznej.
- Akapit odczytany z małą pewnością nie zamienia się w przypadkowe znaki: zostaje obrazem albo dopiskiem „[nieczytelny fragment]”.
- Zdjęcie po zapisie nigdy się nie zmienia. Obrót, podział, rogi i filtry to opis, z którego podgląd i eksport tworzą wynik.
- Zapis zdjęcia, metadanych i liczników to jedna transakcja: przerwana nie zostawia po sobie połowy strony.
- Liczniki książki liczą strony, nie zdjęcia: rozkładówka to dwie.
- Strony przygotowane do eksportu mają skrót ustawień. Po zmianie filtrów powstają od nowa tylko te, których zmiana dotyczy.
