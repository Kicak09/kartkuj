// Generator sztucznej książki o znanej treści: "zdjęcia" rozkładówek + prawda.json do mierzenia błędu odczytu.
// node tests/ksiazka.mjs /katalog [trudne]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const OUT = process.argv[2] ?? 'tests/out/ksiazka';
const HARD = process.argv[3] === 'trudne';
mkdirSync(OUT, { recursive: true });

let seed = 7;
const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const pick = (list) => list[Math.floor(random() * list.length)];

const SENTENCES = `Zespół nie zmienia się od samej decyzji, lecz od powtarzanych rozmów, w których ludzie słyszą własne wątpliwości.
Już w pierwszym tygodniu okazało się, że źródłem oporu nie była niechęć, tylko zwykłe zmęczenie.
Kierownik działu zapisał na tablicy trzy pytania i poprosił, żeby każdy odpowiedział na nie w ciszy.
Wbrew oczekiwaniom najwięcej uwag zgłosili pracownicy z najdłuższym stażem.
Różnica między życzeniem a planem polega na tym, że plan ma datę, właściciela i pierwszy krok.
Gdy żółte światło miga zbyt długo, wszyscy przestają je zauważać.
Badania prowadzone w latach 1998–2004 objęły 312 osób z czterech województw.
Łatwo jest ogłosić zwycięstwo, trudniej utrzymać nowe nawyki przez następne pół roku.
Każda wątpliwość wypowiedziana na głos kosztuje mniej niż ta, która wraca po miesiącu jako błąd.
Późną jesienią warsztat przeniesiono do mniejszej sali, gdzie krzesła ustawiono w okrąg.
Nie chodzi o to, by mówić więcej, ale by słuchać dłużej, niż wydaje się to wygodne.
Uczestnicy często mylą zgodę z brakiem sprzeciwu, a to dwie zupełnie różne rzeczy.
Według Kowalskiej (2011, s. 47) zaufanie rośnie powoli, a znika w ciągu jednego popołudnia.
Dźwięk dzwonka oznaczał koniec ćwiczenia, lecz nikt nie ruszył się z miejsca.
Wskaźnik rotacji spadł z 18,5% do 11,2%, choć budżet szkoleń pozostał bez zmian.
Mała zmiana w kolejności punktów zebrania przyniosła więcej niż kosztowna reorganizacja.
Ćwiczenie powtórzono trzykrotnie, za każdym razem skracając czas na odpowiedź.
Zdarza się, że najcichsza osoba przy stole widzi problem najwyraźniej.
Ostrożność bywa mądrością, ale bywa też wygodną nazwą dla lęku.
Następnego dnia spisano ustalenia, a kopię powieszono obok wejścia do kuchni.
Pojęcie współodpowiedzialności brzmi dobrze, dopóki nie trzeba podzielić się skutkami.
Ludzie wspierają to, co sami pomogli zbudować, i poprawiają to, co mogą zrozumieć.
Żaden schemat nie zastąpi rozmowy, lecz dobry schemat potrafi ją rozpocząć.
Wójt gminy poparł pomysł, zastrzegając jednak, że środki pojawią się dopiero w marcu.
Jeśli cel da się zapisać jednym zdaniem, łatwiej sprawdzić, czy został osiągnięty.
Przełożeni rzadko pytają, co przeszkadza w pracy, bo obawiają się długiej listy.
W drugiej grupie zastosowano odwrotną kolejność, żeby wykluczyć wpływ zmęczenia.
Sześć osób zrezygnowało przed końcem, z czego dwie wróciły po rozmowie z opiekunem.
Pamięć zbiorowa organizacji mieści się częściej w anegdotach niż w procedurach.
Najgorsze, co można zrobić z pomysłem, to przyjąć go zbyt szybko i bez pytań.
Obserwator notował nie tylko słowa, ale też przerwy, westchnienia i spojrzenia.
Tak powstała mapa zależności, którą później uzupełniano przez całą zimę.`.split('\n');
const HEADS = ['Rozmowa przed decyzją', 'Skąd bierze się opór', 'Pierwsze sto dni', 'Źródła zaufania', 'Mapa zależności', 'Gdy zespół milknie'];
const NOTES = [
  'Szerzej na ten temat: J. Wiśniewski, Praca zespołowa w małej gminie, Łódź 2009, s. 112–118.',
  'Autorka używa tu określenia „cichy sprzeciw”, które przejęła z badań terenowych z 2003 r.',
  'Dane za sprawozdaniem rocznym; różnice w sumach wynikają z zaokrągleń.',
];

/** Tekst innej książki. */
const FOREIGN = `Pomidory sadzimy dopiero po ostatnich przymrozkach, zwykle w drugiej połowie maja.
Glebę pod warzywa warto wzbogacić kompostem i przekopać jeszcze jesienią.
Nasiona marchwi kiełkują długo, dlatego rzędy oznacza się szybko wschodzącą rzodkiewką.
Podlewanie wieczorem ogranicza parowanie, ale sprzyja ślimakom.
Krzewy porzeczek przycina się zimą, zostawiając najmłodsze pędy.
Ściółka ze skoszonej trawy hamuje chwasty i utrzymuje wilgoć.
Bazylia nie znosi chłodnych przeciągów, więc lepiej rośnie na parapecie.
Jabłonie owocują obficiej, gdy w pobliżu stoją ule.`.split('\n');
const paragraph = (n) => Array.from({ length: n }, () => pick(SENTENCES)).join(' ');
const box = (kind, html, style = '') => `<div class="fig" data-kind="${kind}" style="${style}">${html}</div>`;
const chart = () => {
  const bars = Array.from({ length: 6 }, (_, i) => {
    const v = 30 + random() * 130;
    return `<rect x="${60 + i * 70}" y="${200 - v}" width="42" height="${v}" fill="${pick(['#2a5d84', '#b3522e', '#5a7d3a', '#444'])}"/><text x="${81 + i * 70}" y="222" text-anchor="middle">${2001 + i}</text>`;
  }).join('');
  return `<svg viewBox="0 0 500 235" width="100%" font-size="15" font-family="Liberation Sans"><path d="M50 10V200H490" fill="none" stroke="#222" stroke-width="1.6"/>${bars}<text x="44" y="60" text-anchor="end">150</text><text x="44" y="130" text-anchor="end">75</text></svg>`;
};
const scheme = () => `<svg viewBox="0 0 500 220" width="100%" font-size="16" font-family="Liberation Sans" text-anchor="middle"><g fill="none" stroke="#222" stroke-width="1.8"><rect x="15" y="20" width="130" height="50"/><rect x="185" y="20" width="130" height="50"/><rect x="355" y="20" width="130" height="50"/><ellipse cx="250" cy="165" rx="110" ry="38"/><path d="M145 45h40M315 45h40M420 70L340 140M80 70L160 140"/></g><text x="80" y="50">Diagnoza</text><text x="250" y="50">Rozmowa</text><text x="420" y="50">Działanie</text><text x="250" y="170">Wspólna ocena</text></svg>`;
const photo = () => `<svg viewBox="0 0 500 260" width="100%"><defs><linearGradient id="n" x2="0" y2="1"><stop stop-color="#cfd6da"/><stop offset="1" stop-color="#8d979c"/></linearGradient></defs><rect width="500" height="260" fill="url(#n)"/><path d="M0 190L120 90l90 70 80-95 210 130v65H0z" fill="#54605f"/><path d="M0 215L160 170l140 40 200-35v85H0z" fill="#2e3733"/><circle cx="395" cy="60" r="26" fill="#eef0ee"/></svg>`;
const table = (lines) => `<table class="${lines}"><tr><th>Grupa</th><th>Osoby</th><th>Średnia</th><th>Zmiana</th></tr>${['Urząd', 'Szkoła', 'Świetlica', 'Łącznie'].map((n) => `<tr><td>${n}</td><td>${Math.round(20 + random() * 90)}</td><td>${(2 + random() * 3).toFixed(2).replace('.', ',')}</td><td>+${Math.round(random() * 30)}%</td></tr>`).join('')}</table>`;

const FIGURES = [
  () => box('wykres', chart()) + '<p class="cap">Rys. 1. Liczba zgłoszeń w kolejnych latach</p>',
  () => '<p class="cap">Tabela 1. Wyniki według grup</p>' + box('tabela', table('grid')),
  () => box('schemat', scheme()) + '<p class="cap">Rys. 2. Przebieg wspólnej pracy</p>',
  () => '<p class="cap">Tabela 2. Wyniki po pół roku</p>' + box('tabela', table('rules')),
  () => box('zdjęcie', photo()) + '<p class="cap">Fot. 3. Widok z okna świetlicy</p>',
  () => '<p class="cap">Tabela 3. Zestawienie końcowe</p>' + box('tabela', table('bare')),
];

/** Miejsca możliwego przeniesienia wyrazu: Chrome nie zna polskich reguł, a przybliżenie wystarcza. */
const soft = (text) => text.replace(/([aeiouyąęó][bcdfghjklmnprstwzłńśćźż]?)(?=[bcdfghjklmnprstwz][aeiouyąęó]\p{L}{2})/gu, '$1\u00ad');
const bullets = () => `<ul>${Array.from({ length: 4 }, () => `<li>${pick(SENTENCES)}</li>`).join('')}</ul>`;

function pageHtml(kind, index, number, look) {
  const body = [];
  if (look.turned && kind === 'figure') return `<section lang="pl"><div class="turned">${table('grid')}</div></section>`;
  if (kind === 'figure') {
    body.push(`<p>${paragraph(4)}</p>`, FIGURES[index % FIGURES.length](), `<p>${paragraph(4)}</p>`, `<p>${paragraph(4)}</p>`);
  } else {
    if (index % 2 === 0) body.push(`<h2>${HEADS[index % HEADS.length]}</h2>`);
    for (let i = 0; i < (HARD ? 3 : 5); i++) body.push(`<p>${HARD ? soft(paragraph(4)) : paragraph(4)}</p>`);
    if (HARD) body.push(bullets(), `<p>${soft(paragraph(3))}</p>`);
    body.push(`<div class="note"><p><sup>1</sup> ${NOTES[index % NOTES.length]}</p></div>`);
  }
  const spine = kind === 'x' ? '' : `style="padding-${number % 2 ? 'right' : 'left'}:${look.inner ?? 150}px"`;
  return `<section lang="pl" ${spine}><header>${number % 2 ? 'Przykładowa książka' : 'Rozdział drugi'}</header>${body.join('')}<footer>${number}</footer></section>`;
}
const CSS = `*{box-sizing:border-box}body{margin:0;width:1400px;background:#fff}section{position:relative;width:1400px;height:2000px;padding:150px 150px 0;font:33px/1.36 'Liberation Serif';color:#111;overflow:hidden}
p{margin:0;text-align:justify;text-indent:44px;hyphens:manual}h2{font-size:50px;margin:10px 0 28px}header{position:absolute;top:80px;left:150px;right:150px;text-align:center;font-size:26px;font-style:italic}
footer{position:absolute;bottom:80px;left:0;right:0;text-align:center;font-size:30px}.fig{margin:26px 60px}.cap{font-size:27px;text-indent:0;text-align:center;margin:14px 0 26px}.note{position:absolute;bottom:150px;left:150px;right:150px;font-size:25px}.note::before{content:'';display:block;width:280px;border-top:2px solid #222;margin-bottom:10px}.note p{text-indent:0}
ul{margin:16px 0 16px 44px;padding:0;list-style:none}li{position:relative;padding-left:36px;margin:6px 0}li::before{content:'•';position:absolute;left:0}.turned{position:absolute;left:0;top:2000px;width:2000px;height:1400px;padding:220px 160px;transform:rotate(-90deg);transform-origin:0 0}.turned table{font-size:48px}
table{border-collapse:collapse;width:100%;font-size:28px}td,th{padding:9px 16px;text-align:left}.grid td,.grid th{border:2px solid #222}.rules{border-top:3px solid #222;border-bottom:3px solid #222}.rules tr:first-child{border-bottom:2px solid #222}`;

const good = { paper: [244, 240, 231], fade: 30, show: 0.05, shade: 0.4, blur: 0.7, noise: 6, light: 0.15 };
/**
 * inner: margines przy grzbiecie w px strony (150 = zwykły), curl: opadanie wierszy przy grzbiecie,
 * wave: łuk inny u góry i u dołu strony, size: szerokość zdjęcia, finger: palec na brzegu, turned: strona z tabelą obrócona o 90°.
 */
const HARD_LOOKS = [
  { ...good, name: 'grzbiet', inner: 45, shade: 0.72, curl: 0.02 },
  { ...good, name: 'grzbiet-ciemny', inner: 40, shade: 0.88, curl: 0.02, light: 0.35 },
  { ...good, name: 'luk', curl: 0.03, wave: 0.02 },
  { ...good, name: 'male', size: 1100, blur: 1 },
  { ...good, name: 'palec', finger: true },
  { ...good, name: 'obrocona', turned: true },
];

/** Wady zdjęcia. fade: jasność druku, show: siła przebitek, shade: cień grzbietu, blur: nieostrość, noise: szum. */
const LOOKS = [
  { name: 'dobre', paper: [246, 243, 236], fade: 25, show: 0.04, shade: 0.35, blur: 0.6, noise: 5, light: 0.12 },
  { name: 'zolte', paper: [228, 205, 158], fade: 60, show: 0.06, shade: 0.45, blur: 0.8, noise: 8, light: 0.25 },
  { name: 'przebitki', paper: [242, 240, 232], fade: 35, show: 0.3, shade: 0.35, blur: 0.7, noise: 6, light: 0.15 },
  { name: 'blade', paper: [238, 233, 222], fade: 125, show: 0.05, shade: 0.4, blur: 0.8, noise: 7, light: 0.2 },
  { name: 'nieostre', paper: [240, 237, 228], fade: 40, show: 0.05, shade: 0.4, blur: 2.1, noise: 7, light: 0.2 },
  { name: 'ciemne', paper: [150, 143, 128], fade: 35, show: 0.08, shade: 0.55, blur: 0.9, noise: 12, light: 0.4 },
];

const browser = await chromium.launch({ executablePath: process.env.CHROME, channel: process.env.CHROME ? undefined : 'chrome' });
const page = await browser.newPage({ viewport: { width: 1400, height: 2000 } });
const truth = [];
const retakes = new Map();
let number = 11;

/** "Fotografuje" dwie strony (PNG w base64) i zwraca JPEG. */
const photograph = (pngs, look, seed) =>
  page.evaluate(async ({ pngs, look, seed }) => {
    const load = async (b64) => {
      const image = new Image();
      image.src = `data:image/png;base64,${b64}`;
      await image.decode();
      const c = new OffscreenCanvas(1400, 2000);
      const g = c.getContext('2d');
      g.drawImage(image, 0, 0);
      return g.getImageData(0, 0, 1400, 2000).data;
    };
    const flat = await Promise.all(pngs.map(load));
    const W = 4032, H = 3024;
    const out = new OffscreenCanvas(W, H);
    const ctx = out.getContext('2d');
    const pixels = ctx.createImageData(W, H);
    const d = pixels.data;
    // Kartka lekko przechylona, z perspektywą i wierszami opadającymi przy grzbiecie.
    const left = 170, right = 3860, top = 150, bottom = 2860, tilt = 0.008;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4;
      const squeeze = 1 + 0.03 * ((H / 2 - y) / H);
      const u = ((x - W / 2) * squeeze - (left + right - W) / 2 + (y - H / 2) * tilt) / (right - left) + 0.5;
      const near = Math.max(0, 1 - Math.abs(u - 0.5) / 0.13);
      const v = (y - (x - W / 2) * tilt - top) / (bottom - top) - ((look.curl ?? 0.013) + (look.wave ?? 0) * ((2 * y) / H - 1)) * near * near;
      let r = 62, g = 48, b = 40;
      if (u > 0 && u < 1 && v > 0 && v < 1) {
        const side = u < 0.5 ? 0 : 1;
        const px = (side ? u - 0.5 : u) * 2 * 1399, py = v * 1999;
        const ix = px | 0, iy = py | 0, fx = px - ix, fy = py - iy;
        const at = (data, xx, yy, c) => data[(Math.min(1999, yy) * 1400 + Math.min(1399, xx)) * 4 + c];
        const mix = (data, c) => (at(data, ix, iy, c) * (1 - fx) + at(data, ix + 1, iy, c) * fx) * (1 - fy) + (at(data, ix, iy + 1, c) * (1 - fx) + at(data, ix + 1, iy + 1, c) * fx) * fy;
        const back = at(flat[1 - side], 1399 - ix, iy, 1);
        const shadow = 1 - look.shade * near ** 1.5;
        const light = (1 - look.light * (x / W)) * shadow * (1 - look.show * (1 - back / 255));
        const tone = (c) => { const m = mix(flat[side], c) / 255; return (look.fade / 255) + (1 - look.fade / 255) * m; };
        r = look.paper[0] * tone(0) * light; g = look.paper[1] * tone(1) * light; b = look.paper[2] * tone(2) * light;
      }
      // Kciuk trzymający kartkę: z lewego brzegu, w połowie wysokości.
      if (look.finger) {
        const reach = 1 - ((x - 260) / 460) ** 2 - ((y - 1500) / 190) ** 2;
        if (reach > 0) { const t = 0.75 + 0.25 * Math.min(1, reach * 2); r = 205 * t; g = 150 * t; b = 122 * t; }
      }
      d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = 255;
    }
    ctx.putImageData(pixels, 0, 0);
    ctx.filter = `blur(${look.blur}px)`;
    ctx.drawImage(out, 0, 0);
    const noisy = ctx.getImageData(0, 0, W, H);
    let s = seed;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < noisy.data.length; i += 4) {
      const n = (rnd() + rnd() + rnd() - 1.5) * look.noise;
      noisy.data[i] += n; noisy.data[i + 1] += n; noisy.data[i + 2] += n;
    }
    ctx.putImageData(noisy, 0, 0);
    const small = look.size ? new OffscreenCanvas(look.size, Math.round((look.size * H) / W)) : null;
    if (small) {
      const g = small.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(out, 0, 0, small.width, small.height);
    }
    const bytes = new Uint8Array(await (await (small ?? out).convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer());
    let text = '';
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(text);
  }, { pngs, look, seed });
for (const [i, look] of (HARD ? HARD_LOOKS : LOOKS).entries()) {
  const sides = [];
  for (const kind of i % 2 ? ['figure', 'text'] : ['text', 'figure']) {
    await page.setContent(`<style>${CSS}</style>${pageHtml(kind, i, number, look)}`);
    const info = await page.evaluate(() => ({
      text: [...document.querySelectorAll('header,h2,p,li,footer')].map((e) => ({ role: e.className || e.closest('.note')?.className || e.tagName.toLowerCase(), text: e.textContent.replaceAll('\u00ad', '').trim() })),
      figures: [...document.querySelectorAll('.fig')].map((e) => { const b = e.getBoundingClientRect(); return { kind: e.dataset.kind, box: [b.left / 1400, b.top / 2000, b.right / 1400, b.bottom / 2000] }; }),
    }));
    sides.push({ number: number++, ...info, png: (await page.screenshot({ type: 'png' })).toString('base64') });
  }
  await page.setContent('');
  const pngs = sides.map((s) => s.png);
  const jpeg = Buffer.from(await photograph(pngs, look, 100 + i), 'base64');
  const file = `${String(i + 1).padStart(2, '0')}-${look.name}.jpg`;
  writeFileSync(join(OUT, file), jpeg);
  if (['palec', 'luk'].includes(look.name)) retakes.set(look.name, pngs);
  truth.push({ file, look: look.name, pages: sides.map(({ png, ...rest }) => rest) });
}
if (HARD) {
  // Ponowne zdjęcia: strona po zdjęciu palca, wygięta strona w innym świetle i kartki spoza książki.
  mkdirSync(join(OUT, 'ponownie'), { recursive: true });
  const foreign = [];
  for (const side of [0, 1]) {
    await page.setContent(`<style>${CSS}</style><section><header>Poradnik ogrodnika</header>${`<p>${FOREIGN.slice(side * 4, side * 4 + 4).join(' ')}</p>`.repeat(4)}<footer>${481 + side}</footer></section>`);
    foreign.push((await page.screenshot({ type: 'png' })).toString('base64'));
  }
  await page.setContent('');
  for (const [name, pngs] of [...retakes, ['obca', foreign]]) {
    writeFileSync(join(OUT, 'ponownie', `${name}.jpg`), Buffer.from(await photograph(pngs, { ...good, light: 0.3 }, 300), 'base64'));
  }
}
writeFileSync(join(OUT, 'prawda.json'), JSON.stringify(truth, null, 1));
await browser.close();
console.log(`Zapisano ${truth.length} rozkładówek w ${OUT}`);
