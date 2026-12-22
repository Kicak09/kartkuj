import { FrameAnalyser, type Metrics } from './frame';
import type { Pixels } from './gray';
import type { AnalysisReply, AnalysisRequest } from './worker';

/** Analiza podglądu w osobnym Workerze, żeby zapis zdjęć nie zatrzymywał wykrywania. Bez Workera liczy na miejscu. */
export class Analysis {
  private worker: Worker | null = null;
  private readonly local = new FrameAnalyser();
  private waiting: { resolve(m: Metrics): void; reject(e: Error): void } | null = null;

  constructor() {
    try {
      this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = ({ data }: MessageEvent<AnalysisReply>) => {
        const waiting = this.waiting;
        this.waiting = null;
        if ('metrics' in data) waiting?.resolve(data.metrics);
        else waiting?.reject(new Error(data.error));
      };
      this.worker.onerror = () => {
        this.worker?.terminate();
        this.worker = null;
        this.waiting?.reject(new Error('Analiza obrazu została przerwana.'));
        this.waiting = null;
      };
    } catch {
      this.worker = null;
    }
  }

  analyse(small: Pixels, crops: Pixels[], spread: boolean): Promise<Metrics> {
    const { worker } = this;
    if (!worker) return Promise.resolve(this.local.analyse(small, crops, spread));
    return new Promise((resolve, reject) => {
      this.waiting = { resolve, reject };
      const request: AnalysisRequest = { kind: 'frame', small, crops, spread };
      worker.postMessage(request, [small, ...crops].map((p) => p.data.buffer));
    });
  }

  remember(): void {
    this.local.remember();
    this.worker?.postMessage({ kind: 'remember' } satisfies AnalysisRequest);
  }

  forget(): void {
    this.local.forget();
    this.worker?.postMessage({ kind: 'forget' } satisfies AnalysisRequest);
  }

  destroy(): void {
    this.worker?.terminate();
    this.worker = null;
  }
}
