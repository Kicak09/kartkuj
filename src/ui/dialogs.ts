import { QUALITY, QUALITY_IDS } from '../quality';
import type { CaptureMode, QualityId } from '../types';
import { h } from './dom';

/** Okno z formularzem. Zwraca wynik `read()` po zatwierdzeniu albo null po anulowaniu. */
export function ask<T>(options: {
  title: string;
  body: Node[];
  confirm: string;
  danger?: boolean;
  read: () => T;
}): Promise<T | null> {
  return new Promise((resolve) => {
    let result: T | null = null;
    const dialog = h(
      'dialog',
      { class: 'dialog', 'aria-label': options.title },
      h(
        'form',
        {
          onsubmit: (event: Event) => {
            event.preventDefault();
            result = options.read();
            dialog.close();
          },
        },
        h('h2', {}, options.title),
        ...options.body,
        h(
          'div',
          { class: 'dialog-actions' },
          h('button', { type: 'button', class: 'button quiet', onclick: () => dialog.close() }, 'Anuluj'),
          h('button', { type: 'submit', class: `button ${options.danger ? 'danger' : 'primary'}` }, options.confirm),
        ),
      ),
    );
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(result);
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}

export const confirmAction = async (title: string, text: string, confirm: string): Promise<boolean> =>
  (await ask({ title, body: [h('p', {}, text)], confirm, danger: true, read: () => true })) === true;

export function askNumber(options: {
  title: string;
  label: string;
  confirm: string;
  min: number;
  max: number;
  value: number;
}): Promise<number | null> {
  const input = numberInput(options.min, options.max, options.value);
  return ask({
    title: options.title,
    body: [h('label', { class: 'field' }, h('span', {}, options.label), input)],
    confirm: options.confirm,
    read: () => input.valueAsNumber,
  });
}

export function numberInput(min: number, max: number, value: number): HTMLInputElement {
  return h('input', {
    type: 'number',
    inputMode: 'numeric',
    required: true,
    min: String(min),
    max: String(max),
    step: '1',
    value: String(value),
    onfocus: (event: Event) => (event.target as HTMLInputElement).select(),
  });
}

export interface BookSettings {
  title: string;
  capture: CaptureMode;
  quality: QualityId;
}

const CAPTURE: Array<{ id: CaptureMode; label: string; hint: string }> = [
  { id: 'spread', label: 'Dwie strony', hint: 'Cała rozkładówka na jednym zdjęciu, dwa razy szybciej. Pionowe zdjęcia liczą się za jedną stronę.' },
  { id: 'single', label: 'Jedna strona', hint: 'Każda strona na osobnym zdjęciu.' },
];

function choices<T extends string>(
  legend: string,
  name: string,
  options: Array<{ id: T; label: string; hint: string }>,
  chosen: T,
): { node: HTMLElement; read: () => T } {
  const node = h(
    'fieldset',
    {},
    h('legend', {}, legend),
    ...options.map(({ id, label, hint }) =>
      h(
        'label',
        { class: 'choice' },
        h('input', { type: 'radio', name, value: id, checked: id === chosen }),
        h('span', {}, h('strong', {}, label), h('small', {}, hint)),
      ),
    ),
  );
  return { node, read: () => node.querySelector<HTMLInputElement>('input:checked')!.value as T };
}

/** Pola wspólne dla nowej książki i jej ustawień. */
export function bookFields(initial: BookSettings): { nodes: Node[]; read: () => BookSettings } {
  const input = h('input', {
    type: 'text',
    value: initial.title,
    required: true,
    maxLength: 150,
    autocomplete: 'off',
    pattern: '.*\\S.*',
    placeholder: 'np. Współtworzenie zmiany',
  });
  const capture = choices('Na nowych zdjęciach są', 'capture', CAPTURE, initial.capture);
  const quality = choices(
    'Jakość zapisu nowych zdjęć',
    'quality',
    QUALITY_IDS.map((id) => ({ id, label: QUALITY[id].label, hint: QUALITY[id].hint })),
    initial.quality,
  );
  return {
    nodes: [h('label', { class: 'field' }, h('span', {}, 'Tytuł książki'), input), capture.node, quality.node],
    read: () => ({
      title: input.value.trim().replace(/\s+/g, ' '),
      capture: capture.read(),
      quality: quality.read(),
    }),
  };
}
