import { h } from './dom';

export interface Slider {
  element: HTMLElement;
  set(value: number): void;
}

export function slider(
  options: { label: string; hint?: string; min: number; max: number; step: number; unit?: string },
  changed: (value: number) => void,
): Slider {
  const output = h('output', {});
  const show = (value: number): void => {
    output.textContent = `${value.toLocaleString('pl-PL')}${options.unit ?? ''}`;
  };
  const input = h('input', {
    type: 'range',
    min: String(options.min),
    max: String(options.max),
    step: String(options.step),
    oninput: () => {
      show(input.valueAsNumber);
      changed(input.valueAsNumber);
    },
  });
  return {
    element: h('label', { class: 'slider' }, h('span', {}, options.label), output, input, options.hint && h('small', {}, options.hint)),
    set(value) {
      input.value = String(value);
      show(value);
    },
  };
}

export function check(label: string, changed: (on: boolean) => void): { element: HTMLElement; set(on: boolean): void } {
  const input = h('input', { type: 'checkbox', onchange: () => changed(input.checked) });
  return { element: h('label', { class: 'check' }, input, h('span', {}, label)), set: (on) => (input.checked = on) };
}

/** Grupa przycisków, z których aktywny jest jeden. */
export function segments<T extends string>(
  label: string,
  options: Array<{ id: T; label: string }>,
  changed: (id: T) => void,
): { element: HTMLElement; set(id: T | null): void } {
  const buttons = options.map(({ id, label: text }) => ({
    id,
    button: h('button', { type: 'button', onclick: () => changed(id) }, text),
  }));
  return {
    element: h('div', { class: 'segments', role: 'group', 'aria-label': label }, ...buttons.map((b) => b.button)),
    set: (id) => buttons.forEach((b) => b.button.setAttribute('aria-pressed', String(b.id === id))),
  };
}
