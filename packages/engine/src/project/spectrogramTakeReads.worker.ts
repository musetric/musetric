import { type SpectrogramPage } from '../spectrogram/protocol.cross.js';
import { type TakeSource } from './takeTracks.worker.js';

export type SpectrogramTakeReadOptions = {
  key: string;
  indices: number[];
  requestId?: number;
  signal: AbortSignal;
  isCurrentProject: () => boolean;
  findSource: () => Pick<TakeSource, 'read'> | undefined;
  put: (page: SpectrogramPage) => void;
  failed: (page: { key: string; index: number; requestId: number }) => void;
};

export const readSpectrogramTakePages = (
  options: SpectrogramTakeReadOptions,
): void => {
  const { key, indices, requestId, signal, findSource } = options;
  const source = findSource();
  const fail = (index: number) => {
    if (
      !signal.aborted &&
      options.isCurrentProject() &&
      requestId !== undefined
    ) {
      options.failed({ key, index, requestId });
    }
  };
  if (!source) {
    indices.forEach(fail);
    return;
  }
  for (const index of indices) {
    source
      .read(index, signal)
      .then((page) => {
        if (signal.aborted || !options.isCurrentProject()) return;
        if (findSource() !== source) {
          fail(index);
          return;
        }
        if (!page.samples)
          throw new Error(`The page ${String(index)} of ${key} is empty`);
        options.put({ key, index, requestId, samples: page.samples });
      })
      .catch((error: unknown) => {
        if (!signal.aborted && options.isCurrentProject()) {
          console.error('Failed to read a page of a take', error);
          fail(index);
        }
      });
  }
};
