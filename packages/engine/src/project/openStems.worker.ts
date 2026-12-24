import { stemTypes } from '@musetric/audio/es';
import {
  type PlayerStemLayout,
  type PlayerStemLayouts,
} from '../player/protocol.cross.js';
import { type StemPageReaders } from './stemPageReaders.worker.js';
import { type RecordingPlace } from './takeSources.worker.js';

export type OpenedStems = {
  frameCount: number;
  layouts: PlayerStemLayouts;
};

export const openStems = async (
  readers: StemPageReaders,
  place: RecordingPlace,
  signal: AbortSignal,
): Promise<OpenedStems> => {
  const [lead, backing, instrumental] = await Promise.all(
    stemTypes.map(async (stem): Promise<PlayerStemLayout> => {
      const { projectId, sampleRate } = place;
      const opened = await readers[stem].open(projectId, sampleRate, signal);
      return { frameCount: opened.frameCount, pageStarts: opened.pageStarts };
    }),
  );
  return {
    frameCount: Math.max(
      lead.frameCount,
      backing.frameCount,
      instrumental.frameCount,
    ),
    layouts: { lead, backing, instrumental },
  };
};
