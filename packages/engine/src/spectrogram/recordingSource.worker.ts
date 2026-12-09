import {
  createMappedSource,
  type SpectrogramSource,
} from '@musetric/spectrogram';
import { toRecordingSegments } from '../player/recordingPieces.cross.js';
import {
  type SpectrogramTake,
  type SpectrogramTakes,
} from './protocol.cross.js';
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

const taperEdges =
  (forEachRun: ForEachRun, edges: () => SilentEdges): ForEachRun =>
  (from, count, run) => {
    const { start, end } = edges();
    forEachRun(from, count, (samples, samplesStart, offset, runCount) => {
      const first = from + offset;
      const nearStart = start !== undefined && first < start + taperFrames;
      const nearEnd = end !== undefined && first + runCount > end - taperFrames;
      if (!samples || !(nearStart || nearEnd)) {
        run(samples, samplesStart, offset, runCount);
        return;
      }
      const tapered = new Float32Array(runCount);
      for (let index = 0; index < runCount; index += 1) {
        const frame = first + index;
        const rising = start === undefined ? 1 : taper(frame - start);
        const falling = end === undefined ? 1 : taper(end - 1 - frame);
        tapered[index] = samples[samplesStart + index] * rising * falling;
      }
      run(tapered, 0, offset, runCount);
    });
  };

export type LiveTakePreview = {
  songFrame: number;
  revision: number;
  held: boolean;
  samples: Float32Array;
};

export type TakePagesRequest = {
  key: string;
  indices: number[];
};

export type RecordingSource = {
  setTakes: (takes: SpectrogramTakes) => void;
  put: (
    key: string,
    index: number,
    samples: Float32Array,
  ) => SongRange | undefined;
  writeLiveTake: (
    offset: number,
    samples: Float32Array,
  ) => SongRange | undefined;
  previewLiveTake: (preview: LiveTakePreview) => SongRange | undefined;
  liveEnd: () => number | undefined;
  prepare: (span: ViewSpan | undefined) => void;
  get: (songLength: number) => SpectrogramSource | undefined;
  takeWanted: () => TakePagesRequest[];
  sweep: () => void;
  clear: () => void;
};

type LiveTail = {
  key: string;
  written: number;
  previewEnd: number;
  revision: number | undefined;
  joinAt: number | undefined;
};

export const createRecordingSource = (): RecordingSource => {
  const tracks = new Map<string, TrackPages>();
  let drawn: SpectrogramTake[] = [];
  let target: SpectrogramTakes = { takes: [] };
  let changed = false;
  let tail: LiveTail | undefined = undefined;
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

  const isReady = (span: ViewSpan) => {
    let ready = true;
    for (const segment of toRecordingSegments(target.takes)) {
      const { piece } = segment;
      const from = Math.max(segment.songStartFrame, span.from);
      const to = Math.min(segment.songEndFrame, span.to);
      const pages = tracks.get(piece.key);
      if (!pages || from >= to) {
        continue;
      }
      const end = piece.key === tail?.key ? tail.written : piece.frameCount;
      const missing = pages.missing(
        Math.floor((from - piece.songStartFrame) / piece.tempo),
        Math.min(end, Math.ceil((to - piece.songStartFrame) / piece.tempo)),
      );
      ready &&= !missing;
    }
    return ready;
  };

  const liveRawEnd = () => tail && Math.max(tail.written, tail.previewEnd);

  const buildSource = (songLength: number): SpectrogramSource => {
    const segments = toRecordingSegments(drawn);
    return createMappedSource(
      segments.flatMap((segment, index) => {
        const { piece } = segment;
        const pages = tracks.get(piece.key);
        if (!pages) {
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
            transpose: piece.transpose + 12 * piece.octave,
            forEachRun: taperEdges(pages.forEachRun, () => ({
              start,
              end: live ? liveRawEnd() : end,
            })),
          },
        ];
      }),
      songLength,
    );
  };

  return {
    setTakes: (next) => {
      target = next;
      changed = true;
      if (tail?.key !== next.live) {
        tail =
          next.live === undefined
            ? undefined
            : {
                key: next.live,
                written: 0,
                previewEnd: 0,
                revision: undefined,
                joinAt: undefined,
              };
      }
      for (const take of next.takes) {
        const pages = tracks.get(take.key);
        if (pages) {
          pages.relayout(take);
        } else {
          tracks.set(take.key, createTrackPages(take));
        }
      }
      keepTracks();
    },
    put: (key, index, samples) => {
      const range = tracks.get(key)?.put(index, samples);
      const take = findTake(drawn, key);
      return range && take
        ? toSongRange(take, range.frameIndex, range.frameCount)
        : undefined;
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
    previewLiveTake: (preview) => {
      const take = liveTake();
      const pages = tail && tracks.get(tail.key);
      if (!tail || !take || !pages) {
        return undefined;
      }
      const { samples } = preview;
      const placed = Math.round(
        (preview.songFrame - take.songStartFrame) / take.tempo,
      );
      if (preview.held) {
        tail.joinAt ??= placed;
        return undefined;
      }
      if (tail.revision !== preview.revision && tail.previewEnd > 0) {
        tail.joinAt ??= tail.previewEnd;
      }
      tail.revision = preview.revision;
      if (tail.joinAt !== undefined && tail.written < tail.joinAt) {
        return undefined;
      }
      tail.joinAt = undefined;
      const start =
        Math.abs(placed - tail.previewEnd) <= samples.length / 2
          ? tail.previewEnd
          : placed;
      const offset = Math.max(start, tail.written);
      if (offset >= Math.min(take.frameCount, start + samples.length)) {
        return undefined;
      }
      const end = pages.write(offset, samples.subarray(offset - start));
      tail.previewEnd = start + samples.length;
      return toLiveRange(take, offset, end - offset);
    },
    liveEnd: () => {
      const take = liveTake();
      if (!tail || !take) {
        return undefined;
      }
      const end = Math.max(tail.written, tail.previewEnd);
      return Math.floor(take.songStartFrame + end * take.tempo);
    },
    prepare: (span) => {
      if (!changed || (span && !isReady(span))) {
        return;
      }
      drawn = target.takes;
      changed = false;
      cached = undefined;
      keepTracks();
    },
    get: (songLength) => {
      if (cached?.songLength === songLength) {
        return cached.source;
      }
      const source = drawn.length > 0 ? buildSource(songLength) : undefined;
      cached = { songLength, source };
      return source;
    },
    takeWanted: () =>
      [...tracks].flatMap((entry) => {
        const [key, pages] = entry;
        const indices = pages.takeWanted();
        return indices.length > 0 ? [{ key, indices }] : [];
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
    },
  };
};
