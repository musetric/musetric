import { stemTypes } from '@musetric/audio/es';
import { type PlayerTakeTrack } from '../player/protocol.cross.js';
import { type PageWindow, trackWords } from './pageWindow.worker.js';
import { takePageFrameCount } from './takePages.worker.js';
import {
  createTrackReads,
  type TrackPage,
  type TrackReads,
} from './trackReads.worker.js';

export type TakeSource = Omit<
  PlayerTakeTrack,
  'track' | 'sounding' | 'take'
> & {
  takeId: string;
  read: (index: number, signal: AbortSignal) => Promise<TrackPage>;
};

const toWords = (source: TakeSource) =>
  trackWords(source, {
    take: true,
    songStartFrame: source.songStartFrame,
    tempo: source.tempo,
  });

type Take = {
  source: TakeSource;
  state: TrackReads;
};

const openTake = (source: TakeSource, track: number): Take => ({
  source,
  state: {
    ...createTrackReads(track, source, source.read),
    words: toWords(source),
  },
});

export type TakeTracksOptions = {
  sources: TakeSource[];
  sampleRate: number;
  pageWindow: PageWindow;
};

export type TakeTracks = {
  held: () => TrackReads[];
  layouts: () => PlayerTakeTrack[];
  pageLimit: () => number;
  set: (sources: TakeSource[]) => TrackReads[];
  waiting: () => TrackReads[] | undefined;
  commit: () => TrackReads[];
};

export const createTakeTracks = (options: TakeTracksOptions): TakeTracks => {
  const { sampleRate, pageWindow } = options;
  let sounding: Take[] = [];
  let incoming: Take[] | undefined = undefined;

  const held = () => [
    ...sounding,
    ...(incoming ?? []).filter((take) => !sounding.includes(take)),
  ];

  const place = (sources: TakeSource[]) => {
    const known = new Map(held().map((take) => [take.source.key, take]));
    const used = new Set(held().map((take) => take.state.track));
    return sources.map((source) => {
      const found = known.get(source.key);
      if (found) {
        const { songStartFrame, movedFrames, octave, gainDb, correctionDb } =
          source;
        found.source = {
          ...found.source,
          songStartFrame,
          movedFrames,
          octave,
          gainDb,
          correctionDb,
        };
        found.state.words = toWords(found.source);
        return found;
      }
      let track = stemTypes.length;
      while (used.has(track)) {
        track += 1;
      }
      used.add(track);
      return openTake(source, track);
    });
  };

  const change = (next: () => void) => {
    const before = held();
    next();
    const after = held();
    return before
      .filter((take) => !after.includes(take))
      .map((take) => take.state);
  };

  sounding = place(options.sources);

  return {
    held: () => held().map((take) => take.state),
    layouts: () => {
      const takeIds = held().map((take) => take.source.takeId);
      return held().map((take) => ({
        track: take.state.track,
        key: take.source.key,
        frameCount: take.source.frameCount,
        pageStarts: take.source.pageStarts,
        songStartFrame: take.source.songStartFrame,
        movedFrames: take.source.movedFrames,
        tempo: take.source.tempo,
        transpose: take.source.transpose,
        octave: take.source.octave,
        gainDb: take.source.gainDb,
        correctionDb: take.source.correctionDb,
        take: takeIds.indexOf(take.source.takeId),
        sounding: sounding.includes(take),
      }));
    },
    pageLimit: () =>
      pageWindow.takePages(
        held().map((take) => ({
          pageCount: take.state.layout.pageStarts.length,
          tempo: take.source.tempo,
        })),
        takePageFrameCount(sampleRate),
      ),
    set: (sources) =>
      change(() => {
        incoming = place(sources);
      }),
    waiting: () =>
      incoming
        ?.filter((take) => !sounding.includes(take))
        .map((take) => take.state),
    commit: () =>
      change(() => {
        sounding = incoming ?? sounding;
        incoming = undefined;
      }),
  };
};
