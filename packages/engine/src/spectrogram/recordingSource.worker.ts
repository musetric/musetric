import {
  createMappedSource,
  type SpectrogramSource,
} from '@musetric/spectrogram';
import { nextNumber } from '@musetric/utils';
import {
  pieceGain,
  type RecordingSegment,
  toRecordingSegments,
} from '../player/recordingPieces.cross.js';
import { crossRuns } from './crossedRuns.worker.js';
import {
  type SpectrogramTake,
  type SpectrogramTakes,
} from './protocol.cross.js';
import { createShownTransposes } from './shownTransposes.worker.js';
import { createTrackPages, type TrackPages } from './trackPages.worker.js';
import { type ViewSpan } from './viewWindow.worker.js';

export const taperFrames = 1024;

export type SongRange = {
  frameIndex: number;
  frameCount: number;
};

const toSongRange = (
  take: SpectrogramTake,
  offset: number,
  frameCount: number,
): SongRange => ({
  frameIndex: Math.floor(take.songStartFrame + offset * take.tempo),
  frameCount: Math.ceil(frameCount * take.tempo) + 1,
});

const toLiveRange = (
  take: SpectrogramTake,
  offset: number,
  frameCount: number,
): SongRange => {
  const tapered = Math.max(0, offset - taperFrames);
  return toSongRange(take, tapered, frameCount + offset - tapered);
};

const taper = (distance: number): number => {
  if (distance < 0) {
    return 0;
  }
  if (distance >= taperFrames) {
    return 1;
  }
  const left = 1 - (distance + 1) / (taperFrames + 1);
  return 1 - left * left * (3 - 2 * left);
};

type SilentEdges = {
  start: number | undefined;
  end: number | undefined;
};

type ForEachRun = SpectrogramSource['forEachRun'];

const gainAndTaper =
  (
    forEachRun: ForEachRun,
    gain: number,
    edges: () => SilentEdges,
  ): ForEachRun =>
  (from, count, run) => {
    const { start, end } = edges();
    forEachRun(from, count, (samples, samplesStart, offset, runCount) => {
      const first = from + offset;
      const nearStart = start !== undefined && first < start + taperFrames;
      const nearEnd = end !== undefined && first + runCount > end - taperFrames;
      if (!samples || (gain === 1 && !(nearStart || nearEnd))) {
        run(samples, samplesStart, offset, runCount);
        return;
      }
      const tapered = new Float32Array(runCount);
      for (let index = 0; index < runCount; index += 1) {
        const frame = first + index;
        const rising = start === undefined ? 1 : taper(frame - start);
        const falling = end === undefined ? 1 : taper(end - 1 - frame);
        tapered[index] =
          samples[samplesStart + index] * gain * rising * falling;
      }
      run(tapered, 0, offset, runCount);
    });
  };

const isSameSound = (
  takes: readonly SpectrogramTake[],
  next: readonly SpectrogramTake[],
): boolean => {
  const describe = (list: readonly SpectrogramTake[]) =>
    JSON.stringify(list.map((take) => ({ ...take, octave: 0 })));
  return takes.length === next.length && describe(takes) === describe(next);
};

export type TakePagesRequest = {
  key: string;
  indices: number[];
  requestId: number;
};

export type RecordingSource = {
  setTakes: (takes: SpectrogramTakes) => void;
  put: (
    key: string,
    index: number,
    samples: Float32Array,
    requestId?: number,
  ) => SongRange | undefined;
  fail: (key: string, index: number, requestId: number) => boolean;
  nextRetryAt: (now: number) => number | undefined;
  writeLiveTake: (
    offset: number,
    samples: Float32Array,
  ) => SongRange | undefined;
  setLiveVoice: (message: { ownDb: number }) => void;
  liveEnd: () => number | undefined;
  liveOctave: () => number | undefined;
  prepare: (span: ViewSpan | undefined, epochMs: number) => void;
  isGliding: () => boolean;
  missingFrames: (span: ViewSpan) => number;
  get: (songLength: number) => SpectrogramSource | undefined;
  segments: () => RecordingSegment<SpectrogramTake>[];
  takeWanted: () => TakePagesRequest[];
  sweep: () => void;
  clear: () => void;
};

type LiveTail = {
  key: string;
  written: number;
  ownDb?: number;
};

export type RecordingSourceOptions = {
  keptSweeps?: number;
};

export const createRecordingSource = (
  options: RecordingSourceOptions = {},
): RecordingSource => {
  const tracks = new Map<string, TrackPages>();
  let lastRequestId = 0;
  let drawn: SpectrogramTake[] = [];
  let target: SpectrogramTakes = { takes: [] };
  let changed = false;
  let tail: LiveTail | undefined = undefined;
  const transposes = createShownTransposes();
  let cached:
    { songLength: number; source: SpectrogramSource | undefined } | undefined =
    undefined;

  const keepTracks = () => {
    const kept = new Set([...drawn, ...target.takes].map((take) => take.key));
    for (const key of tracks.keys()) {
      if (!kept.has(key)) {
        tracks.delete(key);
      }
    }
  };

  const findTake = (takes: readonly SpectrogramTake[], key: string) =>
    takes.find((take) => take.key === key);

  const liveTake = () => tail && findTake(target.takes, tail.key);

  const countMissing = (takes: readonly SpectrogramTake[], span: ViewSpan) => {
    let missing = 0;
    for (const segment of toRecordingSegments(takes)) {
      const { piece } = segment;
      const from = Math.max(segment.songStartFrame, span.from);
      const to = Math.min(segment.songEndFrame, span.to);
      const pages = tracks.get(piece.key);
      if (!pages || from >= to) {
        continue;
      }
      const end = piece.key === tail?.key ? tail.written : piece.frameCount;
      const raw = pages.missingFrames(
        Math.floor((from - piece.songStartFrame) / piece.tempo),
        Math.min(end, Math.ceil((to - piece.songStartFrame) / piece.tempo)),
      );
      missing += raw * piece.tempo;
    }
    return missing;
  };

  const buildSource = (songLength: number): SpectrogramSource => {
    const segments = toRecordingSegments(drawn);
    const runs = crossRuns(drawn, tracks);
    return createMappedSource(
      segments.flatMap((segment, index) => {
        const { piece } = segment;
        const forEachRun = runs[drawn.indexOf(piece)];
        if (!forEachRun) {
          return [];
        }
        const before = index > 0 ? segments[index - 1] : undefined;
        const after = segments.at(index + 1);
        const rawStartFrame =
          (segment.songStartFrame - piece.songStartFrame) / piece.tempo;
        const rawEndFrame =
          rawStartFrame +
          (segment.songEndFrame - segment.songStartFrame) / piece.tempo;
        const start =
          !before || before.songEndFrame < segment.songStartFrame
            ? rawStartFrame
            : undefined;
        const end =
          !after || after.songStartFrame > segment.songEndFrame
            ? rawEndFrame
            : undefined;
        const live = piece.key === tail?.key;
        return [
          {
            songStartFrame: segment.songStartFrame,
            songEndFrame: segment.songEndFrame,
            rawStartFrame,
            tempo: piece.tempo,
            readTranspose: () => transposes.read(piece.key),
            readShownTranspose: () => transposes.readShown(piece.key),
            readVoiceDb: () =>
              live && tail?.ownDb !== undefined
                ? tail.ownDb + piece.gainDb
                : piece.voiceDb,
            forEachRun: gainAndTaper(forEachRun, pieceGain(piece), () => ({
              start,
              end: live ? tail?.written : end,
            })),
          },
        ];
      }),
      songLength,
      transposes.readStamp,
    );
  };

  return {
    setTakes: (next) => {
      target = next;
      changed = true;
      if (tail?.key !== next.live) {
        tail =
          next.live === undefined ? undefined : { key: next.live, written: 0 };
      }
      for (const take of next.takes) {
        const pages = tracks.get(take.key);
        if (pages) {
          pages.relayout(take);
        } else {
          tracks.set(take.key, createTrackPages(take, options.keptSweeps));
        }
      }
      keepTracks();
    },
    put: (key, index, samples, requestId) => {
      const range = tracks.get(key)?.put(index, samples, requestId);
      const take = findTake(drawn, key);
      return range && take
        ? toSongRange(take, range.frameIndex, range.frameCount)
        : undefined;
    },
    fail: (key, index, requestId) =>
      tracks.get(key)?.fail(index, requestId) ?? false,
    nextRetryAt: (now) => {
      const times = [...tracks.values()].flatMap((pages) => {
        const at = pages.nextRetryAt(now);
        return at === undefined ? [] : [at];
      });
      return times.length > 0 ? Math.min(...times) : undefined;
    },
    writeLiveTake: (offset, samples) => {
      const take = liveTake();
      const pages = tail && tracks.get(tail.key);
      if (!tail || !take || !pages || offset >= take.frameCount) {
        return undefined;
      }
      tail.written = Math.max(tail.written, pages.write(offset, samples));
      return toLiveRange(take, offset, samples.length);
    },
    setLiveVoice: (message) => {
      if (tail) {
        tail.ownDb = message.ownDb;
      }
    },
    liveEnd: () => {
      const take = liveTake();
      if (!tail || !take) {
        return undefined;
      }
      return Math.floor(take.songStartFrame + tail.written * take.tempo);
    },
    liveOctave: () => liveTake()?.octave,
    prepare: (span, epochMs) => {
      transposes.glide(epochMs);
      if (!changed || (span && countMissing(target.takes, span) > 0)) {
        return;
      }
      if (!isSameSound(drawn, target.takes)) {
        cached = undefined;
      }
      drawn = target.takes;
      changed = false;
      transposes.set(drawn, epochMs);
      keepTracks();
    },
    isGliding: transposes.isGliding,
    missingFrames: (span) => countMissing(drawn, span),
    get: (songLength) => {
      if (cached?.songLength === songLength) {
        return cached.source;
      }
      const source = drawn.length > 0 ? buildSource(songLength) : undefined;
      cached = { songLength, source };
      return source;
    },
    segments: () => toRecordingSegments(drawn),
    takeWanted: () =>
      [...tracks].flatMap((entry) => {
        const [key, pages] = entry;
        const indices = pages.takeWanted();
        if (indices.length === 0) return [];
        lastRequestId = nextNumber(lastRequestId);
        pages.identifyRequests(indices, lastRequestId);
        return [{ key, indices, requestId: lastRequestId }];
      }),
    sweep: () => {
      for (const pages of tracks.values()) {
        pages.sweep();
      }
    },
    clear: () => {
      tracks.clear();
      drawn = [];
      target = { takes: [] };
      changed = false;
      tail = undefined;
      cached = undefined;
      transposes.set([], 0);
    },
  };
};
