import { getMaster } from '../db';
import { isSpread, numbersText, type PageNumbers } from '../spread';
import type { PageMeta } from '../types';
import { formatBytes } from '../util';
import { h, icon, iconButton, tool } from './dom';

interface ViewerEvents {
  step(by: 1 | -1): void;
  close(): void;
  shift(by: 1 | -1): void;
  move(): void;
  rotate(): void;
  setSpread(on: boolean): void;
  filters(): void;
  trash(): void;
}

/** Podgląd jednej strony. W pamięci jest zawsze najwyżej jeden pełny obraz. */
export class PageViewer {
  readonly element: HTMLElement;
  private readonly image = h('img', { alt: '' });
  private readonly sheet: HTMLElement;
  private readonly stage: HTMLElement;
  private readonly heading = h('h2', {});
  private readonly details = h('p', {});
  private readonly previous: HTMLButtonElement;
  private readonly following: HTMLButtonElement;
  private readonly earlier: HTMLButtonElement;
  private readonly later: HTMLButtonElement;
  private readonly zoomButton: HTMLButtonElement;
  private readonly spreadButton: HTMLButtonElement;
  private page: PageMeta | null = null;
  private url: string | null = null;
  private zoomed = false;
  private readonly resize: ResizeObserver;

  constructor(events: ViewerEvents) {
    this.sheet = h('div', { class: 'sheet' }, this.image);
    this.stage = h('div', { class: 'stage', ondblclick: (e: MouseEvent) => this.toggleZoom(e) }, this.sheet);
    this.previous = iconButton('back', 'Poprzednia strona', () => events.step(-1), 'turn turn-back');
    this.following = iconButton('next', 'Następna strona', () => events.step(1), 'turn turn-next');
    this.earlier = tool('back', 'Wcześniej', () => events.shift(-1));
    this.later = tool('next', 'Później', () => events.shift(1));
    this.spreadButton = tool('spread', '2 strony', () => this.page && events.setSpread(!isSpread(this.page)));
    this.zoomButton = iconButton('zoom', 'Powiększ do 100%', () => this.toggleZoom());
    this.element = h(
      'section',
      { class: 'viewer', 'aria-label': 'Podgląd strony' },
      h(
        'header',
        { class: 'bar' },
        iconButton('close', 'Zamknij podgląd', events.close, 'viewer-close'),
        h('div', { class: 'bar-title' }, this.heading, this.details),
        iconButton('filters', 'Filtry i kształt tej strony', events.filters),
        this.zoomButton,
      ),
      h('div', { class: 'stage-frame' }, this.stage, this.previous, this.following),
      h(
        'div',
        { class: 'tools' },
        this.earlier,
        this.later,
        tool('move', 'Przenieś', events.move),
        tool('rotate', 'Obróć', events.rotate),
        this.spreadButton,
        tool('trash', 'Usuń', events.trash),
      ),
      h('div', { class: 'viewer-empty' }, icon('photos'), h('p', {}, 'Dotknij strony, żeby obejrzeć ją tutaj.')),
    );
    this.bindSwipe(events);
    this.resize = new ResizeObserver(() => this.fit());
    this.resize.observe(this.stage);
  }

  destroy(): void {
    this.resize.disconnect();
    this.unload();
  }

  async show(page: PageMeta | null, all: PageNumbers[], index: number): Promise<void> {
    this.element.classList.toggle('empty', page === null);
    const changed = page?.id !== this.page?.id;
    this.page = page;
    if (!page) return this.unload();
    const numbers = numbersText(all[index]!);
    const spread = isSpread(page);
    this.spreadButton.setAttribute('aria-pressed', String(spread));
    this.heading.textContent = `${numbers.includes('–') ? 'Strony' : 'Strona'} ${numbers} z ${all.at(-1)!.to}`;
    this.details.textContent = `${page.width} × ${page.height} px, ${formatBytes(page.bytes)}`;
    this.image.alt = this.heading.textContent;
    this.previous.disabled = this.earlier.disabled = index === 0;
    this.following.disabled = this.later.disabled = index === all.length - 1;
    if (!changed) return this.fit();
    this.setZoom(false);
    const blob = await getMaster(page.id).catch(() => undefined);
    if (this.page?.id !== page.id) return; // w międzyczasie wybrano inną stronę
    this.unload();
    if (!blob) {
      this.details.textContent = 'Nie udało się wczytać obrazu tej strony.';
      return;
    }
    this.url = URL.createObjectURL(blob);
    this.image.src = this.url;
    this.fit();
  }

  private unload(): void {
    this.image.removeAttribute('src');
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = null;
  }

  private setZoom(on: boolean): void {
    this.zoomed = on;
    this.stage.classList.toggle('zoomed', on);
    this.zoomButton.setAttribute('aria-pressed', String(on));
    this.fit();
  }

  private toggleZoom(event?: MouseEvent): void {
    const box = this.sheet.getBoundingClientRect();
    const x = event ? (event.clientX - box.left) / box.width : 0.5;
    const y = event ? (event.clientY - box.top) / box.height : 0.5;
    this.setZoom(!this.zoomed);
    this.stage.scrollLeft = x * this.stage.scrollWidth - this.stage.clientWidth / 2;
    this.stage.scrollTop = y * this.stage.scrollHeight - this.stage.clientHeight / 2;
  }

  private fit(): void {
    const { page, stage } = this;
    if (!page || stage.clientWidth === 0) return;
    const sideways = page.rotation % 180 !== 0;
    const width = sideways ? page.height : page.width;
    const height = sideways ? page.width : page.height;
    const scale = this.zoomed ? 1 : Math.min((stage.clientWidth - 24) / width, (stage.clientHeight - 24) / height, 1);
    this.sheet.style.width = `${width * scale}px`;
    this.sheet.style.height = `${height * scale}px`;
    this.image.style.width = `${page.width * scale}px`;
    this.image.style.height = `${page.height * scale}px`;
    this.image.style.transform = `translate(-50%, -50%) rotate(${page.rotation}deg)`;
  }

  private bindSwipe(events: ViewerEvents): void {
    let start: { x: number; y: number } | null = null;
    this.stage.addEventListener(
      'touchstart',
      (event) => {
        const touch = event.touches[0]!;
        start = event.touches.length === 1 && !this.zoomed ? { x: touch.clientX, y: touch.clientY } : null;
      },
      { passive: true },
    );
    this.stage.addEventListener('touchend', (event) => {
      if (!start) return;
      const touch = event.changedTouches[0]!;
      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;
      start = null;
      if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      const button = dx < 0 ? this.following : this.previous;
      if (!button.disabled) events.step(dx < 0 ? 1 : -1);
    });
  }
}
