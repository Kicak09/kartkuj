import type { PageImage } from '../imaging/tasks';
import { h } from './dom';

type Zoom = 'fit' | 'text' | 'notes';

/** Podgląd Przed / Po z przesuwanym podziałem i powiększeniem na litery. */
export class Compare {
  readonly element: HTMLElement;
  /** Pasek pod podglądem; widok może dołożyć do niego własne przyciski. */
  readonly bar: HTMLElement;
  private readonly before = h('img', { alt: 'Przed obróbką', class: 'compare-before' });
  private readonly after = h('img', { alt: 'Po obróbce', class: 'compare-after' });
  private readonly sheet: HTMLElement;
  private readonly scroller: HTMLElement;
  private readonly divider: HTMLElement;
  private readonly busy = h('p', { class: 'compare-busy' }, 'Przeliczam');
  private readonly zoomButtons: Record<Zoom, HTMLButtonElement>;
  private urls: string[] = [];
  private size = { width: 1, height: 1 };
  private zoom: Zoom = 'fit';
  /** Położenie podziału w widocznym oknie, 0-1. */
  private split = 0.5;
  private readonly resize: ResizeObserver;

  constructor() {
    this.sheet = h('div', { class: 'compare-sheet' }, this.after, this.before);
    this.scroller = h('div', { class: 'compare-scroll', onscroll: () => this.clip() }, this.sheet);
    this.divider = h('div', {
      class: 'compare-divider',
      role: 'slider',
      tabIndex: 0,
      'aria-label': 'Podział Przed i Po',
      'aria-valuemin': '0',
      'aria-valuemax': '100',
    });
    const zoomButton = (zoom: Zoom, label: string): HTMLButtonElement =>
      h('button', { type: 'button', onclick: () => this.setZoom(zoom) }, label);
    this.zoomButtons = {
      fit: zoomButton('fit', 'Strona'),
      text: zoomButton('text', 'Litery'),
      notes: zoomButton('notes', 'Przypisy'),
    };
    const frame = h(
      'div',
      { class: 'compare-frame' },
      this.scroller,
      this.divider,
      h('span', { class: 'compare-label left' }, 'Przed'),
      h('span', { class: 'compare-label right' }, 'Po'),
      this.busy,
    );
    this.bar = h(
      'div',
      { class: 'compare-bar' },
      h('div', { class: 'segments', role: 'group', 'aria-label': 'Powiększenie' }, ...Object.values(this.zoomButtons)),
    );
    this.element = h('div', { class: 'compare' }, frame, this.bar);
    this.bindDivider(frame);
    this.setZoom('fit');
    this.resize = new ResizeObserver(() => this.layout());
    this.resize.observe(this.scroller);
  }

  destroy(): void {
    this.resize.disconnect();
    this.urls.forEach((url) => URL.revokeObjectURL(url));
  }

  setBusy(on: boolean): void {
    this.busy.hidden = !on;
  }

  show(page: PageImage): void {
    const old = this.urls;
    const after = URL.createObjectURL(page.image);
    const before = URL.createObjectURL(page.before ?? page.image);
    this.urls = [after, before];
    this.after.src = after;
    this.before.src = before;
    const resized = page.width !== this.size.width || page.height !== this.size.height;
    this.size = { width: page.width, height: page.height };
    if (resized) this.layout();
    this.clip();
    setTimeout(() => old.forEach((url) => URL.revokeObjectURL(url)), 1000);
  }

  private setZoom(zoom: Zoom): void {
    this.zoom = zoom;
    for (const [id, button] of Object.entries(this.zoomButtons)) button.setAttribute('aria-pressed', String(id === zoom));
    this.layout();
    // "Litery": środek górnej części kolumny tekstu, "Przypisy": dół strony.
    const { scroller } = this;
    if (zoom === 'fit') return;
    scroller.scrollLeft = scroller.scrollWidth * 0.36 - scroller.clientWidth / 2;
    scroller.scrollTop = scroller.scrollHeight * (zoom === 'text' ? 0.3 : 0.87) - scroller.clientHeight / 2;
  }

  private layout(): void {
    const { clientWidth, clientHeight } = this.scroller;
    if (clientWidth === 0) return;
    const { width, height } = this.size;
    const scale = this.zoom === 'fit' ? Math.min((clientWidth - 16) / width, (clientHeight - 16) / height) : 1.5;
    this.sheet.style.width = `${width * scale}px`;
    this.sheet.style.height = `${height * scale}px`;
    this.clip();
  }

  private clip(): void {
    const view = this.scroller.getBoundingClientRect();
    const sheet = this.sheet.getBoundingClientRect();
    const x = view.left + view.width * this.split - sheet.left;
    const visible = Math.min(100, Math.max(0, (100 * x) / (sheet.width || 1)));
    this.before.style.clipPath = `inset(0 ${100 - visible}% 0 0)`;
    this.divider.style.left = `${this.split * 100}%`;
    this.divider.setAttribute('aria-valuenow', String(Math.round(this.split * 100)));
  }

  private bindDivider(frame: HTMLElement): void {
    const move = (event: PointerEvent): void => {
      const box = frame.getBoundingClientRect();
      this.split = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
      this.clip();
    };
    this.divider.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      this.divider.setPointerCapture(event.pointerId);
      this.divider.addEventListener('pointermove', move);
    });
    for (const type of ['pointerup', 'pointercancel'] as const) {
      this.divider.addEventListener(type, () => this.divider.removeEventListener('pointermove', move));
    }
    this.divider.addEventListener('keydown', (event) => {
      const step = event.key === 'ArrowLeft' ? -0.05 : event.key === 'ArrowRight' ? 0.05 : 0;
      if (step === 0) return;
      event.preventDefault();
      event.stopPropagation();
      this.split = Math.min(1, Math.max(0, this.split + step));
      this.clip();
    });
  }
}

