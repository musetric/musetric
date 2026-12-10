import { type HeldRun, type HeldTake, laidStart } from './takePages.worker.js';

const fadeFrames = 256;

const fade = (frame: number, reach: number): number => {
  if (frame >= reach) {
    return 0;
  }
  const left = 1 - (frame + 1) / (reach + 1);
  return left * left * (3 - 2 * left);
};

const rise = (frame: number): number => 1 - fade(frame, fadeFrames);

const liesOn = (earlier: HeldRun, later: HeldRun, tempo: number): boolean =>
  Math.abs(laidStart(earlier) + earlier.frameCount * tempo - laidStart(later)) <
  1;

export type UnderPiece = {
  songStartFrame: number;
  tempo: number;
  frameCount: number;
};

const recordedAt = (
  piece: UnderPiece,
  songFrame: number,
): number | undefined => {
  const at = Math.round((songFrame - piece.songStartFrame) / piece.tempo);
  return at >= 0 && at < piece.frameCount ? at : undefined;
};

export type TakeUnder<Piece extends UnderPiece> = {
  pieces: Piece[];
  read: (
    piece: Piece,
    from: number,
    to: number,
    signal: AbortSignal,
  ) => Promise<Float32Array | undefined>;
};

type Found = {
  key: string;
  at: number;
  read: (from: number, to: number) => Promise<Float32Array | undefined>;
};

type Below<Piece extends UnderPiece> = {
  take: HeldTake;
  under: TakeUnder<Piece>;
  runIndex: number;
  readRun: (
    runIndex: number,
    from: number,
    to: number,
  ) => Promise<Float32Array | undefined>;
  signal: AbortSignal;
};

const soundUnder = async <Piece extends UnderPiece>(
  below: Below<Piece>,
  songFrames: number[],
): Promise<Float32Array> => {
  const { take, under, runIndex, readRun, signal } = below;
  const find = (songFrame: number): Found | undefined => {
    for (let index = runIndex - 1; index >= 0; index -= 1) {
      const run = take.runs[index];
      const at = recordedAt(
        {
          songStartFrame: laidStart(run),
          tempo: take.tempo,
          frameCount: run.frameCount,
        },
        songFrame,
      );
      if (at !== undefined) {
        return {
          key: `run ${String(index)}`,
          at,
          read: async (from, to) => readRun(index, from, to),
        };
      }
    }
    for (let index = under.pieces.length - 1; index >= 0; index -= 1) {
      const piece = under.pieces[index];
      const at = recordedAt(piece, songFrame);
      if (at !== undefined) {
        return {
          key: `piece ${String(index)}`,
          at,
          read: async (from, to) => under.read(piece, from, to, signal),
        };
      }
    }
    return undefined;
  };
  const found = songFrames.map(find);
  const spans = new Map<string, Found & { last: number }>();
  for (const layer of found) {
    if (!layer) {
      continue;
    }
    const span = spans.get(layer.key);
    if (span) {
      span.at = Math.min(span.at, layer.at);
      span.last = Math.max(span.last, layer.at);
    } else {
      spans.set(layer.key, { ...layer, last: layer.at });
    }
  }
  const read = new Map<string, { first: number; samples?: Float32Array }>();
  for (const [key, span] of spans) {
    const samples = await span.read(span.at, span.last + 1);
    read.set(key, { first: span.at, samples });
  }
  const sounding = new Float32Array(songFrames.length);
  found.forEach((layer, index) => {
    if (!layer) {
      return;
    }
    const span = read.get(layer.key);
    sounding[index] = span?.samples?.[layer.at - span.first] ?? 0;
  });
  return sounding;
};

type CrossedFrames = {
  from: number;
  to: number;
  signal: AbortSignal;
};

export const readCrossed = async <Piece extends UnderPiece>(
  take: HeldTake,
  under: TakeUnder<Piece>,
  runIndex: number,
  frames: CrossedFrames,
): Promise<Float32Array<ArrayBuffer>> => {
  const { from, to, signal } = frames;
  const samples = take.read(runIndex, from, to);
  const run = take.runs[runIndex];
  const previous = runIndex > 0 ? take.runs[runIndex - 1] : undefined;
  const next = take.runs.at(runIndex + 1);
  const rose = !previous || !liesOn(previous, run, take.tempo);
  const falls = !next || !liesOn(run, next, take.tempo);
  const length = run.frameCount;
  const reach = Math.min(fadeFrames, length);
  const headEnd = rose ? reach : 0;
  const tailStart = Math.max(headEnd, falls ? length - reach : length);
  const end = from + samples.length;
  const below: Below<Piece> = {
    take,
    under,
    runIndex,
    readRun: async (index, first, last) =>
      readCrossed(take, under, index, { from: first, to: last, signal }),
    signal,
  };
  for (const [start, stop] of [
    [0, headEnd],
    [tailStart, length],
  ]) {
    const first = Math.max(start, from);
    const last = Math.min(stop, end);
    if (first >= last) {
      continue;
    }
    const songFrames = Array.from(
      { length: last - first },
      (_, index) => laidStart(run) + (first + index) * take.tempo,
    );
    const sounding = await soundUnder(below, songFrames);
    for (let frame = first; frame < last; frame += 1) {
      const rising = rose ? rise(frame) : 1;
      const falling =
        falls && frame >= length - reach
          ? fade(frame - (length - reach), reach)
          : 1;
      samples[frame - from] += sounding[frame - first] * (1 - rising * falling);
    }
  }
  return samples;
};
