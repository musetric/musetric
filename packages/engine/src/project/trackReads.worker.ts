import { type PlayerStemLayout } from '../player/protocol.cross.js';
import { stemPlacement, trackWords } from './pageWindow.worker.js';
import { type StemPageSamples } from './stemPages.cross.js';

export type TrackPage = Omit<StemPageSamples, 'id'>;

export type TrackReads = {
  track: number;
  layout: PlayerStemLayout;
  words: Float64Array;
  read: (index: number, signal: AbortSignal) => Promise<TrackPage>;
  readMean:
    ((index: number, signal: AbortSignal) => Promise<TrackPage>) | undefined;
  setWanted: (indices: number[]) => void;
  wanted: number[];
  resident: Set<number>;
  reading: Map<number, AbortController>;
  meanOnly: Set<number>;
  asked: Set<number>;
  means: Map<number, Float32Array<ArrayBuffer>>;
  failed: Set<number>;
};

export const createTrackReads = (
  track: number,
  layout: PlayerStemLayout,
  read: TrackReads['read'],
  readMean?: TrackReads['readMean'],
): TrackReads => ({
  track,
  layout,
  words: trackWords(layout, stemPlacement),
  read,
  readMean,
  setWanted: () => undefined,
  wanted: [],
  resident: new Set(),
  reading: new Map(),
  meanOnly: new Set(),
  asked: new Set(),
  means: new Map(),
  failed: new Set(),
});

export const abortReads = (state: TrackReads) => {
  for (const controller of state.reading.values()) {
    controller.abort();
  }
  state.reading.clear();
  state.meanOnly.clear();
};

export const forgetUnwanted = (state: TrackReads) => {
  for (const index of state.failed) {
    if (!state.wanted.includes(index) && !state.asked.has(index)) {
      state.failed.delete(index);
    }
  }
};
