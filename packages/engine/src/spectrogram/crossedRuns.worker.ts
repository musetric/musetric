import { type SpectrogramSource } from '@musetric/spectrogram';
import {
  type CrossedEdges,
  crossedSpans,
  pieceGain,
  recordedAt,
  underWeight,
} from '../player/recordingPieces.cross.js';
import { type SpectrogramTake } from './protocol.cross.js';
import { type TrackPages } from './trackPages.worker.js';

type ForEachRun = SpectrogramSource['forEachRun'];

const readRun = (
  forEachRun: ForEachRun,
  from: number,
  count: number,
): Float32Array => {
  const read = new Float32Array(count);
  forEachRun(from, count, (samples, samplesStart, offset, runCount) => {
    if (samples) {
      read.set(samples.subarray(samplesStart, samplesStart + runCount), offset);
    }
  });
  return read;
};

type Layer = {
  below: number;
  at: number;
};

const findLayer = (
  takes: readonly SpectrogramTake[],
  index: number,
  songFrame: number,
): Layer | undefined => {
  for (let below = index - 1; below >= 0; below -= 1) {
    const at = recordedAt(takes[below], songFrame);
    if (at !== undefined) {
      return { below, at };
    }
  }
  return undefined;
};

const readLayers = (
  runs: readonly (ForEachRun | undefined)[],
  found: readonly (Layer | undefined)[],
  levels: readonly number[],
): number[] => {
  const spans = new Map<number, { first: number; last: number }>();
  for (const layer of found) {
    if (!layer) {
      continue;
    }
    const span = spans.get(layer.below);
    spans.set(layer.below, {
      first: Math.min(span?.first ?? layer.at, layer.at),
      last: Math.max(span?.last ?? layer.at, layer.at),
    });
  }
  const read = new Map<number, { first: number; samples: Float32Array }>();
  for (const [below, span] of spans) {
    const forEachRun = runs[below];
    if (forEachRun) {
      const count = span.last + 1 - span.first;
      const samples = readRun(forEachRun, span.first, count);
      read.set(below, { first: span.first, samples });
    }
  }
  return found.map((layer) => {
    const span = layer && read.get(layer.below);
    return layer && span
      ? span.samples[layer.at - span.first] * levels[layer.below]
      : 0;
  });
};

type Span = [number, number];

const reachedSpans = (
  spans: readonly Span[],
  first: number,
  count: number,
): Span[] => {
  const reached: Span[] = [];
  for (const [start, stop] of spans) {
    const reachedStart = Math.max(start, first);
    const reachedStop = Math.min(stop, first + count);
    if (reachedStart < reachedStop) {
      reached.push([reachedStart, reachedStop]);
    }
  }
  return reached;
};

type CrossedRun = {
  takes: readonly SpectrogramTake[];
  gains: readonly number[];
  runs: readonly (ForEachRun | undefined)[];
  index: number;
  pages: TrackPages;
  crossing: CrossedEdges;
};

const crossRun = (crossed: CrossedRun): ForEachRun => {
  const { takes, gains, runs, index, pages, crossing } = crossed;
  const take = takes[index];
  const levels = gains.map((gain) => gain / gains[index]);
  const spans = crossedSpans(take.frameCount, crossing);
  const soundUnder = (start: number, stop: number): number[] => {
    const found: (Layer | undefined)[] = [];
    for (let frame = start; frame < stop; frame += 1) {
      const songFrame = take.songStartFrame + frame * take.tempo;
      found.push(findLayer(takes, index, songFrame));
    }
    return readLayers(runs, found, levels);
  };
  return (from, count, run) => {
    pages.forEachRun(from, count, (samples, samplesStart, offset, runCount) => {
      const first = from + offset;
      const reached = reachedSpans(spans, first, runCount);
      if (!samples || reached.length === 0) {
        run(samples, samplesStart, offset, runCount);
        return;
      }
      const mixed = samples.slice(samplesStart, samplesStart + runCount);
      for (const [start, stop] of reached) {
        const sounding = soundUnder(start, stop);
        for (let frame = start; frame < stop; frame += 1) {
          mixed[frame - first] +=
            sounding[frame - start] *
            underWeight(frame, take.frameCount, crossing);
        }
      }
      run(mixed, 0, offset, runCount);
    });
  };
};

export const crossRuns = (
  takes: readonly SpectrogramTake[],
  tracks: ReadonlyMap<string, TrackPages>,
): (ForEachRun | undefined)[] => {
  const gains = takes.map(pieceGain);
  const runs: (ForEachRun | undefined)[] = [];
  for (const [index, take] of takes.entries()) {
    const pages = tracks.get(take.key);
    const { crossing } = take;
    runs.push(
      pages && crossing
        ? crossRun({ takes, gains, runs, index, pages, crossing })
        : pages?.forEachRun,
    );
  }
  return runs;
};
