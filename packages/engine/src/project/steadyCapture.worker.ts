import { median, pushWithin } from '../audioOutput/clockReadings.es.js';
import { type CapturedPreview } from './protocol.cross.js';

const steadyCount = 15;

export const createSteadyCapture = () => {
  const starts: number[] = [];
  let heardMs = 0;
  let endAt: number | undefined = undefined;

  return (chunk: CapturedPreview): CapturedPreview => {
    const { capturedAt, sampleRate, samples } = chunk;
    const durationMs = (samples.length / sampleRate) * 1000;
    if (endAt !== undefined && capturedAt - endAt > durationMs / 2) {
      heardMs += capturedAt - endAt;
    }
    pushWithin(starts, capturedAt - heardMs, steadyCount);
    const steadyAt = median(starts) + heardMs;
    heardMs += durationMs;
    endAt = capturedAt + durationMs;
    return { ...chunk, capturedAt: steadyAt };
  };
};
