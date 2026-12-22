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
