import { toEpochMs } from '../common/epochTime.cross.js';
import { type Heard, heardReaders } from './outputClockBasis.js';

export const readClockOffset = (heard: Heard) =>
  heard.contextTime - toEpochMs(heard.performanceMs) / 1000;

export const readReportedOffsets = async (
  readContext: () => AudioContext,
  delaysMs: readonly number[],
) => {
  const offsets: number[] = [];
  await Promise.all(
    delaysMs.map(async (delay) => {
      await new Promise<void>((resolve) => {
        setTimeout(() => {
          const context = readContext();
          const heard =
            context.state === 'running'
              ? heardReaders.timestamp(context, performance.now())
              : undefined;
          if (heard?.reported) {
            offsets.push(readClockOffset(heard));
          }
          resolve();
        }, delay);
      });
    }),
  );
  return offsets;
};
