import {
  averageMetrics,
  type SpectrogramProcessorMetrics,
} from '@musetric/spectrogram/gpu';
import { createThrottleTime } from '@musetric/utils/cross/throttleTime';

const logMs = 500;

export type RenderMetrics = {
  onMetrics?: (metrics: SpectrogramProcessorMetrics) => void;
  last: () => SpectrogramProcessorMetrics | undefined;
  forget: () => void;
};

export const createRenderMetrics = (profiling: boolean): RenderMetrics => {
  const collected: SpectrogramProcessorMetrics[] = [];
  let last: SpectrogramProcessorMetrics | undefined = undefined;
  const log = createThrottleTime(() => {
    console.table(averageMetrics(collected.splice(0)));
  }, logMs);

  return {
    onMetrics: profiling
      ? (metrics) => {
          last = metrics;
          collected.push(metrics);
          log();
        }
      : undefined,
    last: () => last,
    forget: () => {
      last = undefined;
    },
  };
};
