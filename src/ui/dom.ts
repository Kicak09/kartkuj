type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;

/** h('button', { class: 'x', onclick: fn }, 'Tekst') - tworzy element bez frameworka i bez innerHTML. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value as EventListener);
    else if (key === 'style') el.setAttribute('style', value as string);
    else if (key in el && !key.startsWith('aria') && key !== 'list' && key !== 'role') {
      (el as unknown as Props)[key] = value;
    } else el.setAttribute(key === 'class' ? 'class' : key, value === true ? '' : String(value));
  }
  el.append(...children.filter((c): c is Node | string => c !== null && c !== undefined && c !== false));
  return el;
}

const ICONS = {
  back: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  close: 'M6 6l12 12M18 6L6 18',
  add: 'M12 5v14M5 12h14',
  photos: 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15.5 9.5h.01',
  select: 'M4 5h7v14H4zM15 5h5M15 12h5M15 19h5M6 12l1.5 1.5L10 10',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  rotate: 'M19 12a7 7 0 1 1-2.5-5.4M19 4v4h-4',
  move: 'M4 6h16M4 18h16M12 9v6M9.5 12.5L12 15l2.5-2.5',
  trash: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13',
  camera: 'M4 8h3.5L9 5.5h6L16.5 8H20v11H4zM12 10a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7z',
  pdf: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 15h6M9 18h4',
  filters: 'M12 4a8 8 0 1 1 0 16 8 8 0 0 1 0-16zM12 4v16M12 8h7M12 12h8M12 16h7',
  repeat: 'M5 12a7 7 0 1 1 2.5 5.4M5 20v-4h4',
  torch: 'M8 3h8v4l-2 3v11h-4V10L8 7zM8 7h8M12 13v2',
  color: 'M12 4a8 8 0 0 0 0 16c1.5 0 2-1 1.5-2.2-.6-1.4.2-2.3 1.5-2.3h2c2 0 3-1.5 3-3.5C20 7.5 16.5 4 12 4zM8 11h.01M11 8h.01M15 8.5h.01',
  cut: 'M4 12h3M10 12h4M17 12h3M8 5l4 5 4-5M8 19l4-5 4 5',
  share: 'M12 14V4M8.5 7L12 3.5 15.5 7M6 11H5v9h14v-9h-1',
  save: 'M12 4v11M8 11.5l4 4 4-4M5 20h14',
  corners: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  zoom: 'M10.5 4a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13zM15.5 15.5L20 20M10.5 8v5M8 10.5h5',
  spread: 'M12 6v14M12 6C9.5 4.5 6 4.5 3 5v14c3-.5 6.5-.5 9 1 2.5-1.5 6-1.5 9-1V5c-3-.5-6.5-.5-9 1z',
  range: 'M5 5v14M19 5v14M8 12h8M10 10l-2 2 2 2M14 10l2 2-2 2',
} as const;
export type IconName = keyof typeof ICONS;

export function icon(name: IconName): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

/** Przycisk paska narzędzi: ikona z podpisem. */
export function tool(name: IconName, label: string, run: () => void, cls = ''): HTMLButtonElement {
  return h('button', { type: 'button', class: `tool ${cls}`.trim(), onclick: run }, icon(name), h('span', {}, label));
}

/** Przycisk z samą ikoną; podpis trafia do czytników ekranu. */
export function iconButton(name: IconName, label: string, run: () => void, cls = ''): HTMLButtonElement {
  return h(
    'button',
    { type: 'button', class: `icon-button ${cls}`.trim(), 'aria-label': label, title: label, onclick: run },
    icon(name),
  );
}

/** Zwijana grupa rzadziej używanych opcji. W nagłówku widać obecne ustawienie. */
export function fold(label: string, value: string | HTMLElement, ...children: Child[]): HTMLDetailsElement {
  return h(
    'details',
    { class: 'fold' },
    h('summary', {}, h('span', { class: 'fold-label' }, label), typeof value === 'string' ? h('span', { class: 'fold-value' }, value) : value, icon('next')),
    h('div', { class: 'fold-body' }, ...children),
  );
}
