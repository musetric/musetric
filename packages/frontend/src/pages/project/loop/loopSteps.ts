import { type api } from '@musetric/api';
import { type EngineRange } from '@musetric/engine';
import { type PieceEdge } from '../piece/pieceModel.js';
import { getSubtitleLoopEdges } from '../subtitle/subtitleLoopBands.js';
import { getSubtitleSegmentEndTime } from '../subtitle/subtitleTiming.js';
import { getLoopOfLine, type LoopTiming, minLoopSeconds } from './loopRange.js';

const barTolerance = 0.25;

const getLineBeside = (
  subtitle: readonly api.subtitle.Segment[],
  range: EngineRange,
  edge: PieceEdge,
  sampleRate: number,
): number => {
  const words = getSubtitleLoopEdges(subtitle, range, sampleRate);
  if (words) {
    return edge === 'from'
      ? words.first.segmentIndex - 1
      : words.last.segmentIndex + 1;
  }
  const middle = (range.fromFrame + range.toFrame) / 2 / sampleRate;
  return edge === 'from'
    ? subtitle.findLastIndex(
        (segment) => getSubtitleSegmentEndTime(segment) <= middle,
      )
    : subtitle.findIndex((segment) => segment.start >= middle);
};

const isAtBar =
  (time: number) =>
  (downbeat: number): boolean =>
    Math.abs(downbeat - time) < barTolerance;

const snapToBar = (time: number, downbeats: readonly number[]): number =>
  downbeats.find(isAtBar(time)) ?? time;

const getBarBeside = (
  range: EngineRange,
  edge: PieceEdge,
  timing: LoopTiming,
): number | undefined => {
  const { sampleRate, metronomeDownbeats: downbeats } = timing;
  const first = downbeats.findIndex(isAtBar(range.fromFrame / sampleRate));
  const last = downbeats.findIndex(isAtBar(range.toFrame / sampleRate));
  if (first < 0 || last < 0) {
    return undefined;
  }
  const bars = last - first;
  const beside = edge === 'from' ? first - bars : last + bars;
  return beside < 0 ? undefined : downbeats.at(beside);
};

const getPartBeside = (
  range: EngineRange,
  edge: PieceEdge,
  timing: LoopTiming,
): EngineRange | undefined => {
  const { sampleRate, duration, metronomeDownbeats } = timing;
  const length = (range.toFrame - range.fromFrame) / sampleRate;
  const near = (edge === 'from' ? range.fromFrame : range.toFrame) / sampleRate;
  const far = edge === 'from' ? near - length : near + length;
  const bar =
    getBarBeside(range, edge, timing) ?? snapToBar(far, metronomeDownbeats);

  const getPart = (end: number): EngineRange | undefined => {
    const from = Math.max(0, Math.min(near, end));
    const to = Math.min(duration, Math.max(near, end));
    const fromFrame = Math.round(from * sampleRate);
    const toFrame = Math.round(to * sampleRate);
    return toFrame - fromFrame < minLoopSeconds * sampleRate
      ? undefined
      : { fromFrame, toFrame };
  };

  return getPart(bar) ?? getPart(far);
};

export const getLoopBeside = (
  subtitle: readonly api.subtitle.Segment[],
  range: EngineRange,
  edge: PieceEdge,
  timing: LoopTiming,
): EngineRange | undefined => {
  if (subtitle.length === 0) {
    return getPartBeside(range, edge, timing);
  }
  const line = getLineBeside(subtitle, range, edge, timing.sampleRate);
  return line >= 0 && line < subtitle.length
    ? getLoopOfLine(subtitle, line, timing)
    : undefined;
};
