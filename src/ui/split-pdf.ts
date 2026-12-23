import { DEFAULT_NAMING, partFileName, partLabel, type Naming, type PartRange } from '../export/names';
import { DEFAULT_SPLIT, type Split } from '../export/plan';
import type { SplitReply, SplitRequest } from '../export/split.worker';
import { formatBytes, pagesText } from '../util';
import { h, icon, iconButton } from './dom';
import { namingControls, partList, splitControls } from './split-controls';
import { noticeSlot } from './toast';
import type { View } from './view';

/** Rozdzielanie gotowego PDF-a z dysku. Działa w całości na urządzeniu. */
export function splitPdfView(leave: (parent: string) => void): View {
  let worker: Worker | null = null;
  let title = '';
  let total = 0;
  let split: Split = DEFAULT_SPLIT;
  let naming: Naming = DEFAULT_NAMING;
  let results: Array<{ range: PartRange; blob: Blob }> = [];

  const picker = h('input', {
    type: 'file',
    accept: 'application/pdf,.pdf',
    hidden: true,
    onchange: () => {
      const file = picker.files?.[0];
      picker.value = '';
      if (file) openFile(file);
    },
  });
  const chooseButton = h('button', { type: 'button', class: 'button large primary', onclick: () => picker.click() }, icon('pdf'), 'Wybierz plik PDF');
  const status = h('p', { role: 'status' }, 'Wybierz plik PDF. Nic nie jest wysyłane do internetu.');
  const starts = h('input', { type: 'text', inputMode: 'numeric', placeholder: 'np. 15, 40, 72', 'aria-label': 'Strony, od których zaczynają się nowe części' });
  const splitting = splitControls(h('div', { class: 'chips' }, 'Nowe części od stron', starts), (value) => (split = value));
  splitting.set(split);
  const names = namingControls((value) => {
    naming = value;
    renderParts();
  });
  const splitButton = h('button', { type: 'button', class: 'button primary large', onclick: () => run() }, 'Podziel plik');
  const settings = h(
    'div',
    { class: 'export-settings', hidden: true },
    h('section', { class: 'export-section' }, h('h2', {}, 'Podział'), splitting.element),
    h('section', { class: 'export-section' }, h('h2', {}, 'Nazwy plików'), names.element),
    splitButton,
  );
  const parts = h('section', { class: 'export-section export-parts' });
  const element = h(
    'main',
    { class: 'export' },
    h(
      'header',
      { class: 'bar' },
      iconButton('back', 'Wszystkie książki', () => leave('#/')),
      h('div', { class: 'bar-title' }, h('h1', {}, 'Rozdziel gotowy PDF')),
    ),
    noticeSlot(),
    h(
      'div',
      { class: 'export-body' },
      h(
        'div',
        {},
        h('section', { class: 'export-section' }, status, chooseButton),
        settings,
      ),
      parts,
    ),
    picker,
  );

  function send(request: SplitRequest): void {
    worker!.postMessage(request);
  }

  function openFile(file: File): void {
    worker?.terminate();
    worker = new Worker(new URL('../export/split.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<SplitReply>) => receive(data, file);
    worker.onerror = () => (status.textContent = 'Zabrakło pamięci na ten plik. Spróbuj na komputerze.');
    title = file.name.replace(/\.pdf$/i, '').normalize('NFC');
    results = [];
    settings.hidden = true;
    parts.replaceChildren();
    status.textContent = `Otwieram ${file.name}`;
    send({ kind: 'open', file });
  }

  function run(): void {
    results = [];
    splitButton.disabled = true;
    parts.replaceChildren();
    const pages = starts.value.split(/[^\d]+/).map(Number).filter((n) => n > 0);
    send({ kind: 'split', split, starts: pages });
    status.textContent = 'Dzielę plik';
  }

  function receive(reply: SplitReply, file: File): void {
    switch (reply.kind) {
      case 'opened':
        total = reply.pages;
        status.textContent = `${file.name}: ${pagesText(total)}, ${formatBytes(file.size)}.`;
        names.set(naming, title);
        settings.hidden = false;
        chooseButton.className = 'button quiet';
        splitButton.disabled = false;
        return;
      case 'part':
        results.push({ range: reply.range, blob: new Blob([reply.bytes], { type: 'application/pdf' }) });
        status.textContent = `Podzielono ${reply.pagesDone} z ${total} stron.`;
        return;
      case 'finished':
        splitButton.disabled = false;
        status.textContent = `Gotowe. Liczba plików: ${results.length}.`;
        renderParts();
        return;
      case 'failed':
        splitButton.disabled = false;
        status.textContent = reply.message;
    }
  }

  function renderParts(): void {
    if (results.length === 0) return;
    parts.replaceChildren(
      h('h2', {}, `Pliki: ${results.length}`),
      partList(
        results.map(({ range, blob }, i) => ({
          label: partLabel(title, i, results.length),
          fileName: partFileName(title, i, results.length, range, total, naming),
          info: `Strony ${range.from}–${range.to}, ${formatBytes(blob.size)}`,
          ready: true,
          build: () => Promise.resolve(blob),
        })),
      ),
    );
  }

  return { element, refresh: () => Promise.resolve(), destroy: () => worker?.terminate() };
}
