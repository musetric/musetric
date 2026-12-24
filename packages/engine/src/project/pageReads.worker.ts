import { type StemType, stemTypes } from '@musetric/audio/es';
import {
  type PlayerPage,
  type PlayerPageKey,
  type PlayerStemLayout,
  type PlayerTakes,
  type PlayerWindow,
  stemTracks,
} from '../player/protocol.cross.js';
import { type SpectrogramPage } from '../spectrogram/protocol.cross.js';
import { createPageWindow } from './pageWindow.worker.js';
import { type StemPageReaders } from './stemPageReaders.worker.js';
import { createTakeTracks, type TakeSource } from './takeTracks.worker.js';
import {
  abortReads,
  createTrackReads,
  forgetUnwanted,
  type TrackPage,
  type TrackReads,
} from './trackReads.worker.js';

const readsPerStem = 2;

export type PageReadsOptions = {
  readers: StemPageReaders;
  layouts: Record<StemType, PlayerStemLayout>;
  takes: TakeSource[];
  sampleRate: number;
  putPage: (page: PlayerPage) => void;
  dropPages: (pages: PlayerPageKey[]) => void;
  setTakes: (takes: PlayerTakes) => void;
  putLeadPage: (page: Omit<SpectrogramPage, 'key'>) => void;
  failed: (error: unknown) => void;
  settled: (failing: boolean) => void;
};

export type PageReads = {
  takes: () => PlayerTakes;
  setTakes: (sources: TakeSource[]) => void;
  requestWindow: (window: PlayerWindow) => void;
  requestTarget: (window: PlayerWindow) => void;
  requestLeadPages: (indices: number[]) => void;
  readAgain: () => void;
  reconnect: () => void;
  forgetPlayer: () => void;
  leavePlayer: () => void;
  close: () => void;
};

export const createPageReads = (options: PageReadsOptions): PageReads => {
  const { readers, layouts, sampleRate } = options;
  const pageWindow = createPageWindow(sampleRate);
  const stems = stemTypes.map((stem) => ({
    ...createTrackReads(
      stemTracks[stem],
      layouts[stem],
      async (index, signal) =>
        readers[stem].read(
          index,
          { samples: true, mean: stem === 'lead' },
          signal,
        ),
      stem === 'lead'
        ? async (index, signal) =>
            readers[stem].read(index, { samples: false, mean: true }, signal)
        : undefined,
    ),
    setWanted: readers[stem].setWanted,
  }));
  const [lead] = stems;
  const stemLimit = stemTypes.reduce(
    (sum, stem) => sum + pageWindow.stemPages(layouts[stem]),
    0,
  );
  const takes = createTakeTracks({
    sources: options.takes,
    sampleRate,
    pageWindow,
  });
  let window: PlayerWindow = { frameIndex: 0 };
  let played = window;
  let playerPages = true;

  const tracks = () => [...stems, ...takes.held()];

  const takePlan = (): PlayerTakes => ({
    takes: takes.layouts(),
    residentPageLimit: stemLimit + takes.pageLimit(),
  });

  const relay = (dropped: TrackReads[]) => {
    dropped.forEach(abortReads);
    options.setTakes(takePlan());
    // eslint-disable-next-line @typescript-eslint/no-use-before-define
    reads.requestTarget(window);
  };

  const settle = () => {
    const waiting = takes.waiting();
    if (
      waiting?.every(
        (state) =>
          state.failed.size > 0 ||
          !state.wanted.some((index) => !state.resident.has(index)),
      )
    ) {
      relay(takes.commit());
      return;
    }
    options.settled(tracks().some((state) => state.failed.size > 0));
  };

  const deliver = (state: TrackReads, page: TrackPage) => {
    const { index } = page;
    state.failed.delete(index);
    if (
      page.samples &&
      state.wanted.includes(index) &&
      !state.resident.has(index)
    ) {
      state.resident.add(index);
      options.putPage({
        track: state.track,
        index,
        frameCount: page.frameCount,
        channelCount: page.samples.length / page.frameCount,
        samples: page.samples,
      });
    }
    if (!page.mean) {
      return;
    }
    if (state.asked.delete(index)) {
      options.putLeadPage({ index, samples: page.mean });
    } else if (state.resident.has(index)) {
      state.means.set(index, page.mean);
    }
  };

  const pump = (state: TrackReads) => {
    const missing = state.wanted.filter((index) => !state.resident.has(index));
    for (const index of missing) {
      if (state.meanOnly.delete(index)) {
        state.reading.get(index)?.abort();
        state.reading.delete(index);
      }
    }
    const queue =
      state.asked.size > 0
        ? [
            ...missing,
            ...pageWindow
              .aim(window, window)
              .order(state.words, [...state.asked]),
          ]
        : missing;
    for (const index of queue) {
      if (
        state.reading.has(index) ||
        (!missing.includes(index) && state.reading.size >= readsPerStem)
      ) {
        continue;
      }
      const controller = new AbortController();
      state.reading.set(index, controller);
      const meanOnly = !missing.includes(index) && state.readMean;
      if (meanOnly) {
        state.meanOnly.add(index);
      }
      (meanOnly || state.read)(index, controller.signal)
        .then((page) => {
          if (state.reading.get(index) !== controller) {
            return;
          }
          state.reading.delete(index);
          state.meanOnly.delete(index);
          deliver(state, page);
          pump(state);
          settle();
        })
        .catch((error: unknown) => {
          if (state.reading.get(index) !== controller) {
            return;
          }
          state.reading.delete(index);
          state.meanOnly.delete(index);
          state.failed.add(index);
          options.failed(error);
          settle();
        });
    }
  };

  const reads: PageReads = {
    takes: takePlan,
    setTakes: (sources) => {
      relay(takes.set(sources));
    },
    requestWindow: (next) => {
      played = next;
      reads.requestTarget(next);
    },
    requestTarget: (next) => {
      window = next;
      const aim = pageWindow.aim(next, played);
      const dropped: PlayerPageKey[] = [];
      for (const state of tracks()) {
        const keep = new Set(aim.kept(state.words));
        for (const index of state.resident) {
          if (!keep.has(index)) {
            state.resident.delete(index);
            state.means.delete(index);
            dropped.push({ track: state.track, index });
          }
        }
        state.wanted = playerPages ? aim.wanted(state.words) : [];
        for (const [index, controller] of state.reading) {
          if (!state.wanted.includes(index) && !state.asked.has(index)) {
            controller.abort();
            state.reading.delete(index);
            state.meanOnly.delete(index);
          }
        }
        forgetUnwanted(state);
        state.setWanted(
          state.wanted.filter((index) => !state.resident.has(index)),
        );
      }
      if (dropped.length > 0) {
        options.dropPages(dropped);
      }
      tracks().forEach(pump);
      settle();
    },
    requestLeadPages: (indices) => {
      for (const index of indices) {
        const mean = lead.means.get(index);
        if (mean) {
          lead.means.delete(index);
          options.putLeadPage({ index, samples: mean });
        } else if (index >= 0 && index < lead.layout.pageStarts.length) {
          lead.asked.add(index);
        } else {
          options.failed(
            new Error(
              `The lead has no page ${index} of its ${lead.layout.pageStarts.length}`,
            ),
          );
        }
      }
      pump(lead);
    },
    readAgain: () => {
      tracks().forEach(pump);
    },
    reconnect: () => {
      tracks().forEach(abortReads);
      reads.readAgain();
    },
    forgetPlayer: () => {
      takes.commit().forEach(abortReads);
      for (const state of tracks()) {
        state.resident.clear();
        state.means.clear();
      }
    },
    leavePlayer: () => {
      playerPages = false;
      reads.forgetPlayer();
      reads.requestTarget(window);
    },
    close: () => {
      tracks().forEach(abortReads);
    },
  };
  return reads;
};
