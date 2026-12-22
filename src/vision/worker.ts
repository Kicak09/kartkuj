import { FrameAnalyser, type Metrics } from './frame';
import type { Pixels } from './gray';

export type AnalysisRequest =
  | { kind: 'frame'; small: Pixels; crops: Pixels[]; spread: boolean }
  | { kind: 'remember' }
  | { kind: 'forget' };
export type AnalysisReply = { metrics: Metrics } | { error: string };

const scope = self as unknown as {
  postMessage(message: AnalysisReply): void;
  onmessage: ((event: MessageEvent<AnalysisRequest>) => void) | null;
};
const analyser = new FrameAnalyser();

scope.onmessage = ({ data }) => {
  if (data.kind === 'remember') return analyser.remember();
  if (data.kind === 'forget') return analyser.forget();
  try {
    scope.postMessage({ metrics: analyser.analyse(data.small, data.crops, data.spread) });
  } catch (error) {
    scope.postMessage({ error: String(error) });
  }
};
