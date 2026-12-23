import { canShare, download, share, toFile } from '../export/save';
import { partFileName, type Naming } from '../export/names';
import type { Split, SplitMode } from '../export/plan';
import { errorText } from '../util';
import { check, segments } from './controls';
import { h, icon } from './dom';
import { toast } from './toast';

const PAGE_LIMITS = [15, 20, 30, 50];
const SIZE_LIMITS = [5, 10, 15, 20, 25];

/** Wybór trybu podziału. `manual` to treść pokazywana przy ręcznych cięciach. */
export function splitControls(manual: Node, changed: (split: Split) => void): { element: HTMLElement; set(split: Split): void } {
  let split: Split;
  const update = (part: Partial<Split>): void => {
    split = { ...split, ...part };
    render();
    changed(split);
  };
  const number = (key: 'pages' | 'megabytes' | 'parts', label: string, min: number, max: number): HTMLInputElement =>
    h('input', {
      type: 'number',
      inputMode: 'numeric',
      min: String(min),
      max: String(max),
      'aria-label': label,
      onchange: (event: Event) => {
        const value = (event.target as HTMLInputElement).valueAsNumber;
        update({ [key]: Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : split[key] });
      },
    });
  const pagesInput = number('pages', 'Własny limit stron', 1, 2000);
  const sizeInput = number('megabytes', 'Własny limit MB', 1, 2000);
  const partsInput = number('parts', 'Liczba części', 2, 200);
  const chips = (key: 'pages' | 'megabytes', values: number[]): HTMLButtonElement[] =>
    values.map((value) => h('button', { type: 'button', class: 'chip', 'data-value': String(value), onclick: () => update({ [key]: value }) }, String(value)));
  const pageChips = chips('pages', PAGE_LIMITS);
  const sizeChips = chips('megabytes', SIZE_LIMITS);

  const name = `split-${Math.random().toString(36).slice(2)}`;
  const options = (
    [
      ['whole', 'Cała książka w jednym pliku', null],
      ['pages', 'Limit stron na plik', h('div', { class: 'chips' }, ...pageChips, pagesInput, 'stron')],
      ['size', 'Limit MB na plik', h('div', { class: 'chips' }, ...sizeChips, sizeInput, 'MB')],
      ['equal', 'Równe części', h('div', { class: 'chips' }, partsInput, 'części')],
      ['manual', 'Ręczne cięcia, np. rozdziały', manual],
    ] as Array<[SplitMode, string, Node | null]>
  ).map(([mode, label, details]) => {
    const input = h('input', { type: 'radio', name, onchange: () => update({ mode }) });
    const body = h('div', { class: 'option-details' }, details);
    return { mode, input, body, element: h('div', { class: 'option' }, h('label', { class: 'choice' }, input, h('span', {}, h('strong', {}, label))), body) };
  });
  const overlap = check('Zakładka 1 strony: powtórz ostatnią stronę na początku następnej części', (on) => update({ overlap: on }));

  function render(): void {
    for (const { mode, input, body } of options) {
      input.checked = mode === split.mode;
      body.hidden = mode !== split.mode || mode === 'whole';
    }
    pageChips.forEach((chip) => chip.setAttribute('aria-pressed', String(Number(chip.dataset.value) === split.pages)));
    sizeChips.forEach((chip) => chip.setAttribute('aria-pressed', String(Number(chip.dataset.value) === split.megabytes)));
    pagesInput.value = String(split.pages);
    sizeInput.value = String(split.megabytes);
    partsInput.value = String(split.parts);
    overlap.set(split.overlap);
  }

  return {
    element: h('div', { class: 'split-controls' }, ...options.map((o) => o.element), overlap.element),
    set(value) {
      split = value;
      render();
    },
  };
}

export function namingControls(changed: (naming: Naming) => void): { element: HTMLElement; set(naming: Naming, title: string): void } {
  let naming: Naming;
  let title = '';
  const update = (part: Partial<Naming>): void => {
    naming = { ...naming, ...part };
    render();
    changed(naming);
  };
  const format = segments<Naming['format']>(
    'Zapis numeru części',
    [{ id: 'paren', label: '(1 z 3)' }, { id: 'dash', label: '_1-3' }],
    (id) => update({ format: id }),
  );
  const range = check('Dodaj zakres stron w nazwie', (on) => update({ pageRange: on }));
  const ascii = check('Usuń polskie znaki z nazwy pliku', (on) => update({ ascii: on }));
  const example = h('p', { class: 'file-name' });
  function render(): void {
    format.set(naming.ascii ? 'dash' : naming.format);
    range.set(naming.pageRange);
    ascii.set(naming.ascii);
    example.textContent = partFileName(title, 0, 3, { from: 1, to: 80 }, 240, naming);
  }
  return {
    element: h('div', { class: 'naming-controls' }, format.element, range.element, ascii.element, example),
    set(value, nextTitle) {
      naming = value;
      title = nextTitle;
      render();
    },
  };
}

export interface PartView {
  label: string;
  fileName: string;
  info: string;
  ready: boolean;
  build(): Promise<Blob>;
  sent?: { on: boolean; toggle(on: boolean): void };
}

const sharing = canShare();

/**
 * Przyciski „Udostępnij” i „Pobierz”. `main` wyróżnia pierwszy z nich.
 * Postęp i prośba o drugie dotknięcie pojawiają się na samym przycisku.
 */
export function deliveryButtons(parts: PartView[], suffix: string, enabled: boolean, main = false): HTMLButtonElement[] {
  const buttons: HTMLButtonElement[] = [];
  /** Złożone pliki, gdy przeglądarka chce jeszcze jednego dotknięcia. */
  let waiting: File[] | null = null;

  async function deliver(how: 'share' | 'download', say: (text: string | null) => void): Promise<void> {
    buttons.forEach((b) => (b.disabled = true));
    const step = (i: number): void => say(parts.length > 1 ? `Składam ${i + 1} z ${parts.length}` : 'Składam plik');
    try {
      if (how === 'download') {
        for (const [i, part] of parts.entries()) {
          step(i);
          download(await toFile(await part.build(), part.fileName));
          // Przeglądarki gubią pobrania uruchomione w tej samej chwili.
          if (parts.length > 1) await new Promise((resolve) => setTimeout(resolve, 700));
        }
        toast(parts.length === 1 ? 'Plik przekazany do pobrania.' : `Pliki przekazane do pobrania: ${parts.length}.`);
        say(null);
        return;
      }
      const files = waiting ?? [];
      if (!waiting) {
        for (const [i, part] of parts.entries()) {
          step(i);
          files.push(await toFile(await part.build(), part.fileName));
        }
      }
      waiting = (await share(files)) === 'needs-tap' ? files : null;
      say(waiting && 'Gotowe, dotknij, żeby udostępnić');
    } catch (error) {
      say(null);
      toast(errorText(error), { sticky: true });
    } finally {
      buttons.forEach((b) => (b.disabled = false));
    }
  }

  const add = (how: 'share' | 'download', label: string): void => {
    const text = h('span', {}, label + suffix);
    const button = h(
      'button',
      {
        type: 'button',
        class: main && buttons.length === 0 ? 'button primary large' : `button quiet${main ? ' large' : ''}`,
        disabled: !enabled,
        onclick: () => void deliver(how, (message) => (text.textContent = message ?? label + suffix)),
      },
      icon(how === 'share' ? 'share' : 'save'),
      text,
    );
    buttons.push(button);
  };
  if (sharing) add('share', 'Udostępnij');
  add('download', 'Pobierz');
  return buttons;
}

/** Lista gotowych części z przyciskami i śledzeniem wysyłki. `docked`: główny przycisk jest już w pasku na dole ekranu. */
export function partList(parts: PartView[], docked = false): HTMLElement {
  const ready = parts.length > 0 && parts.every((p) => p.ready);
  return h(
    'div',
    { class: 'parts' },
    parts.length > 1 && !docked && h('div', { class: 'button-row' }, ...deliveryButtons(parts, ' wszystkie', ready)),
    ...parts.map((part) => {
      const sent = part.sent;
      const box =
        sent &&
        h('input', {
          type: 'checkbox',
          checked: sent.on,
          onchange: () => {
            sent.toggle(box!.checked);
            row.classList.toggle('sent', box!.checked);
          },
        });
      const row: HTMLElement = h(
        'article',
        { class: sent?.on ? 'part sent' : 'part' },
        h('h3', {}, part.label),
        h('p', { class: 'file-name' }, part.fileName),
        h('p', {}, part.info),
        !(docked && parts.length === 1) && h('div', { class: 'button-row' }, ...deliveryButtons([part], '', part.ready)),
        box && h('label', { class: 'check' }, box, h('span', {}, 'Wysłane do LLM')),
      );
      return row;
    }),
  );
}

/** Obecny podział jednym zdaniem, do nagłówka zwiniętych opcji. */
export function splitText(split: Split): string {
  switch (split.mode) {
    case 'whole': return 'jeden plik';
    case 'pages': return `co ${split.pages} stron`;
    case 'size': return `do ${split.megabytes} MB`;
    case 'equal': return `równe części: ${split.parts}`;
    case 'manual': return 'ręczne cięcia';
  }
}
