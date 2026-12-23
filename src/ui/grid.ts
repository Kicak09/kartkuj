import { getThumbs } from '../db';
import { isSpread, numberPages, numbersText, type PageNumbers } from '../spread';
import type { PageMeta } from '../types';
import { h } from './dom';

const GAP = 10;
const LABEL = 24;
const OVERSCAN = 2;
const THUMB_CACHE = 240;

interface GridEvents {
  open(page: PageMeta): void;
  toggle(page: PageMeta): void;
  /** Przytrzymanie palca na stronie. */
  hold(page: PageMeta): void;
  scrolled(firstVisible: number): void;
}

/**
 * Galeria rysująca tylko widoczne wiersze: 60 i 6000 stron kosztuje tyle samo pamięci.
 * Miniatury są wczytywane paczkami, a najdawniej używane zwalniane.
 */
export class PageGrid {
  readonly element: HTMLElement;
  private readonly scroller: HTMLElement;
  private readonly space: HTMLElement;
  private readonly edge: HTMLElement;
  private readonly marker: HTMLElement;
  private readonly bubble: HTMLElement;
  private pages: PageMeta[] = [];
  private numbers: PageNumbers[] = [];
  /** Kafelki poziome, gdy większość zdjęć to rozkładówki. */
  private wide = false;
  private cells = new Map<string, HTMLButtonElement>();
  private thumbs = new Map<string, string>();
  private loading = new Set<string>();
  private selected: ReadonlySet<string> = new Set();
  private selecting = false;
  private current: string | null = null;
  private columns = 1;
  private cellWidth = 0;
  private rowHeight = 1;
  private frame = 0;
  private pendingIndex: number | null = null;
  private readonly resize: ResizeObserver;

  constructor(private readonly events: GridEvents) {
    this.space = h('div', { class: 'grid-space' });
    this.scroller = h('div', { class: 'grid-scroll', onscroll: () => this.onScroll() }, this.space);
    this.marker = h('div', { class: 'edge-marker' });
    this.bubble = h('div', { class: 'edge-bubble' });
    this.edge = h(
      'div',
      { class: 'edge', role: 'slider', tabIndex: 0, 'aria-label': 'Przewijanie książki', 'aria-orientation': 'vertical' },
      this.marker,
      this.bubble,
    );
    this.element = h('div', { class: 'grid' }, this.scroller, this.edge);
    this.bindEdge();
    this.resize = new ResizeObserver(() => this.measure());
    this.resize.observe(this.scroller);
  }

  destroy(): void {
    this.resize.disconnect();
    cancelAnimationFrame(this.frame);
    this.thumbs.forEach((url) => URL.revokeObjectURL(url));
    this.thumbs.clear();
  }

  setPages(pages: PageMeta[]): void {
    this.pages = pages;
    this.numbers = numberPages(pages);
    const wide = pages.filter(isSpread).length * 2 > pages.length;
    if (wide !== this.wide) {
      this.wide = wide;
      this.element.classList.toggle('wide', wide);
      this.measure();
    } else this.layout();
  }

  setSelection(selecting: boolean, selected: ReadonlySet<string>): void {
    this.selecting = selecting;
    this.selected = selected;
    this.render();
  }

  setCurrent(pageId: string | null): void {
    this.current = pageId;
    const index = this.pages.findIndex((p) => p.id === pageId);
    if (index >= 0) this.reveal(index);
    this.render();
  }

  /** Ustawia stronę na górze widoku; działa także przed pierwszym pomiarem. */
  scrollTo(index: number): void {
    this.pendingIndex = index;
    this.applyPending();
  }

  private reveal(index: number): void {
    const top = Math.floor(index / this.columns) * this.rowHeight;
    const { scrollTop, clientHeight } = this.scroller;
    if (top < scrollTop) this.scroller.scrollTop = top;
    else if (top + this.rowHeight > scrollTop + clientHeight) {
      this.scroller.scrollTop = top + this.rowHeight - clientHeight;
    }
  }

  private applyPending(): void {
    if (this.pendingIndex === null || this.cellWidth === 0 || this.pages.length === 0) return;
    this.scroller.scrollTop = Math.floor(this.pendingIndex / this.columns) * this.rowHeight;
    this.pendingIndex = null;
    this.render();
  }

  private measure(): void {
    const width = this.space.clientWidth;
    if (width === 0) return;
    const anchor = this.cellWidth > 0 ? this.firstVisible() : null;
    const minimum = this.wide ? (width < 500 ? 140 : 180) : width < 500 ? 96 : 124;
    this.columns = Math.max(2, Math.floor((width + GAP) / (minimum + GAP)));
    this.cellWidth = (width - GAP * (this.columns - 1)) / this.columns;
    this.rowHeight = Math.round(this.cellWidth * (this.wide ? 3 / 4 : 4 / 3)) + LABEL + GAP;
    this.layout();
    // Obrót ekranu zmienia liczbę kolumn; ta sama strona zostaje na górze.
    if (anchor !== null && this.pendingIndex === null) this.pendingIndex = anchor;
    this.applyPending();
  }

  private layout(): void {
    this.space.style.height = `${Math.ceil(this.pages.length / this.columns) * this.rowHeight}px`;
    this.render();
    this.applyPending();
  }

  topIndex(): number {
    return this.firstVisible();
  }

  private firstVisible(): number {
    return Math.min(
      Math.max(0, this.pages.length - 1),
      Math.max(0, Math.round(this.scroller.scrollTop / this.rowHeight)) * this.columns,
    );
  }

  private onScroll(): void {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => {
      this.render();
      this.events.scrolled(this.firstVisible());
    });
  }

  private render(): void {
    if (this.cellWidth === 0) return;
    const { scrollTop, clientHeight } = this.scroller;
    const first = Math.max(0, Math.floor(scrollTop / this.rowHeight) - OVERSCAN) * this.columns;
    const last = Math.min(
      this.pages.length,
      (Math.ceil((scrollTop + clientHeight) / this.rowHeight) + OVERSCAN) * this.columns,
    );
    const visible = new Set<string>();
    const missing: string[] = [];
    for (let i = first; i < last; i++) {
      const page = this.pages[i]!;
      visible.add(page.id);
      let cell = this.cells.get(page.id);
      if (!cell) {
        cell = this.createCell(page.id);
        this.cells.set(page.id, cell);
        this.space.append(cell);
      }
      this.updateCell(cell, page, i);
      const url = this.thumbs.get(page.id);
      if (url) {
        // Ponowne wstawienie przesuwa wpis na koniec kolejki do zwolnienia.
        this.thumbs.delete(page.id);
        this.thumbs.set(page.id, url);
      } else if (!this.loading.has(page.id)) missing.push(page.id);
    }
    for (const [id, cell] of this.cells) {
      if (visible.has(id)) continue;
      cell.remove();
      this.cells.delete(id);
    }
    if (missing.length > 0) void this.load(missing);
    this.updateEdge();
  }

  private createCell(id: string): HTMLButtonElement {
    const image = h('img', { alt: '', decoding: 'async' });
    const url = this.thumbs.get(id);
    if (url) image.src = url;
    const find = (): PageMeta | undefined => this.pages.find((p) => p.id === id);
    let timer = 0;
    let held = false;
    const cancel = (): void => clearTimeout(timer);
    return h(
      'button',
      {
        type: 'button',
        class: 'cell',
        onclick: () => {
          const page = find();
          if (!page || held) return;
          if (this.selecting) this.events.toggle(page);
          else this.events.open(page);
        },
        onpointerdown: () => {
          held = false;
          timer = window.setTimeout(() => {
            const page = find();
            if (!page || this.selecting) return;
            held = true;
            this.events.hold(page);
          }, 450);
        },
        onpointerup: cancel,
        onpointerleave: cancel,
        onpointercancel: cancel,
        oncontextmenu: (event: Event) => event.preventDefault(),
      },
      h('span', { class: 'cell-image' }, image),
      h('span', { class: 'cell-number' }),
    );
  }

  private updateCell(cell: HTMLButtonElement, page: PageMeta, index: number): void {
    const x = (index % this.columns) * (this.cellWidth + GAP);
    const y = Math.floor(index / this.columns) * this.rowHeight;
    cell.style.transform = `translate(${x}px, ${y}px)`;
    cell.style.width = `${this.cellWidth}px`;
    cell.style.height = `${this.rowHeight - GAP}px`;
    const chosen = this.selecting && this.selected.has(page.id);
    cell.classList.toggle('chosen', chosen);
    cell.classList.toggle('current', page.id === this.current);
    cell.dataset.rotation = String(page.rotation);
    cell.dataset.index = String(index);
    cell.classList.toggle('starts-part', (page.cuts & 1) !== 0 && index > 0);
    cell.classList.toggle('own-filters', page.filters !== null);
    const label = numbersText(this.numbers[index]!);
    cell.setAttribute('aria-label', label.includes('–') ? `Strony ${label}` : `Strona ${label}`);
    if (this.selecting) cell.setAttribute('aria-pressed', String(chosen));
    else cell.removeAttribute('aria-pressed');
    cell.lastElementChild!.textContent = label;
  }

  private async load(ids: string[]): Promise<void> {
    ids.forEach((id) => this.loading.add(id));
    try {
      const blobs = await getThumbs(ids);
      for (const [id, blob] of blobs) {
        const url = URL.createObjectURL(blob);
        this.thumbs.set(id, url);
        const image = this.cells.get(id)?.querySelector('img');
        if (image) image.src = url;
      }
      for (const [id, url] of this.thumbs) {
        if (this.thumbs.size <= THUMB_CACHE) break;
        if (this.cells.has(id)) continue;
        URL.revokeObjectURL(url);
        this.thumbs.delete(id);
      }
    } catch (error) {
      console.warn('Nie udało się wczytać miniatur:', error);
    } finally {
      ids.forEach((id) => this.loading.delete(id));
    }
  }

  /* Krawędź bloku książki: przeciągnięcie palcem przewija całość, z numerem strony obok. */

  private range(): number {
    return Math.max(0, this.scroller.scrollHeight - this.scroller.clientHeight);
  }

  private updateEdge(): void {
    const range = this.range();
    // Krawędź zwęża kafelki, więc galeria robi się niższa. Bez zapasu pokazywałaby się i chowała w kółko.
    const shown = this.element.classList.contains('has-edge');
    const useful = range > this.scroller.clientHeight * (shown ? 0.6 : 1);
    this.element.classList.toggle('has-edge', useful);
    if (!useful) return;
    const ratio = Math.min(1, Math.max(0, this.scroller.scrollTop / range));
    const middle = Math.floor((this.scroller.scrollTop + this.scroller.clientHeight / 2) / this.rowHeight) * this.columns;
    const total = this.numbers.at(-1)?.to ?? 0;
    const page = ratio === 0 ? 1 : ratio >= 0.999 ? total : (this.numbers[middle]?.from ?? total);
    this.marker.style.top = this.bubble.style.top = `${ratio * 100}%`;
    this.bubble.textContent = String(page);
    this.edge.setAttribute('aria-valuemin', '1');
    this.edge.setAttribute('aria-valuemax', String(total));
    this.edge.setAttribute('aria-valuenow', String(page));
  }

  private bindEdge(): void {
    const follow = (event: PointerEvent): void => {
      const box = this.edge.getBoundingClientRect();
      const ratio = Math.min(1, Math.max(0, (event.clientY - box.top) / box.height));
      this.scroller.scrollTop = ratio * this.range();
    };
    this.edge.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      this.edge.setPointerCapture(event.pointerId);
      this.edge.classList.add('dragging');
      follow(event);
    });
    this.edge.addEventListener('pointermove', (event) => {
      if (this.edge.classList.contains('dragging')) follow(event);
    });
    for (const type of ['pointerup', 'pointercancel'] as const) {
      this.edge.addEventListener(type, () => this.edge.classList.remove('dragging'));
    }
    this.edge.addEventListener('keydown', (event) => {
      const view = this.scroller.clientHeight;
      const step: Record<string, number> = {
        ArrowDown: this.rowHeight,
        ArrowUp: -this.rowHeight,
        PageDown: view,
        PageUp: -view,
        Home: -Infinity,
        End: Infinity,
      };
      const by = step[event.key];
      if (by === undefined) return;
      event.preventDefault();
      this.scroller.scrollTop = Math.min(this.range(), Math.max(0, this.scroller.scrollTop + by));
    });
  }
}
