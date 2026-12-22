# Kartkuj – etap 1 z 4

PWA do fotografowania grubych książek. Działa bez internetu i bez serwera: zdjęcia zostają na urządzeniu.

## Uruchomienie

Wymagany Node.js 22 (lub 20.19+).

```bash
npm ci
npm run dev        # praca na komputerze: http://localhost:5173
npm run build      # typy + gotowa strona w katalogu dist/
npm run preview    # podgląd zbudowanej wersji razem z trybem offline
npm test           # testy w Chrome na zbudowanej wersji (najpierw npm run build)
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
| `src/db.ts` | IndexedDB: książki, metadane zdjęć, obrazy i miniatury w osobnych magazynach, kolejność, kosz |
| `src/spread.ts` | rozkładówki: jedno zdjęcie = dwie strony, numeracja, większy master |
| `src/imaging/worker.ts` | Web Worker: dekodowanie, orientacja EXIF, skalowanie, JPEG o zadanej wadze |
| `src/imaging/client.ts` | kolejka do Workera i ścieżka zapasowa na zwykłym canvasie |
| `src/import.ts`, `src/job.ts` | dodawanie zdjęć po jednym, działa też po wyjściu z książki |
| `src/ui/grid.ts` | galeria rysująca tylko widoczne wiersze |
| `src/ui/book.ts`, `viewer.ts`, `home.ts` | widoki książki, podglądu i stosu książek |
| `src/resume.ts` | powrót do ostatniej książki i miejsca |
| `sw/sw.js`, `vite.config.ts` | Service Worker; listę plików i wersję wpisuje build |

## Model danych

- **books**: tytuł, tryb zdjęć, jakość, liczniki (liczą strony książki, nie zdjęcia), znacznik trwającego dodawania
- **pages**: metadane zdjęcia: `order`, `rotation`, `layout` (`auto` / `spread` / `single`), wymiary, waga
- **masters** / **thumbs**: obrazy pod tym samym `id`

Obrazu nic nie zmienia po zapisie. Obrót, podział i (od etapu 3) filtry to opis, z którego dopiero podgląd i eksport tworzą wynik.
Zapis zdjęcia, metadanych i liczników to jedna transakcja: przerwana nie zostawia po sobie połowy strony.
