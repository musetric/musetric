import { type api } from '@musetric/api';
import { type PieceEdge } from '../piece/pieceModel.js';
import { getLineTimes, getWordTimes, type LoopTiming } from './loopRange.js';

const linePixels = 18;
const wordPixels = 9;
const leastStepSeconds = 0.1;

export type LoopStops = Record<'lines' | 'words', readonly number[]>;

export const getLoopStops = (
  subtitle: readonly api.subtitle.Segment[],
  edge: PieceEdge,
  timing: LoopTiming,
): LoopStops => {
  const { duration, sampleRate } = timing;
  const toFrame = (seconds: number) => Math.round(seconds * sampleRate);
  return {
    lines: subtitle.map((_, index) =>
      toFrame(getLineTimes(subtitle, index, duration)[edge]),
    ),
    words: subtitle.flatMap((segment, segmentIndex) =>
      segment.words.map((_, wordIndex) => {
        const word = { segmentIndex, wordIndex };
        return toFrame(getWordTimes(subtitle, word, word, duration)[edge]);
      }),
    ),
  };
};

const findNearest = (
  stops: readonly number[],
  position: number,
  reach: number,
): number | undefined => {
  let nearest: number | undefined = undefined;
  let distance = reach;
  for (const stop of stops) {
    if (Math.abs(stop - position) <= distance) {
      distance = Math.abs(stop - position);
      nearest = stop;
    }
  }
  return nearest;
};

export type LoopStop = {
  kind: 'line' | 'word';
  position: number;
};

export const findLoopStop = (
  stops: LoopStops,
  position: number,
  framesPerPixel: number,
): LoopStop | undefined => {
  const line = findNearest(stops.lines, position, linePixels * framesPerPixel);
  if (line !== undefined) {
    return { kind: 'line', position: line };
  }
  const word = findNearest(stops.words, position, wordPixels * framesPerPixel);
  return word === undefined ? undefined : { kind: 'word', position: word };
};

export const findLineBeyond = (
  stops: LoopStops,
  edge: PieceEdge,
  position: number,
  sampleRate: number,
): number | undefined => {
  const least = leastStepSeconds * sampleRate;
  return edge === 'to'
    ? stops.lines.find((line) => line > position + least)
    : stops.lines.findLast((line) => line < position - least);
};
