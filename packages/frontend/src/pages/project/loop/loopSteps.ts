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

const snapToBar = (time: number, downbeats: readonly number[]): number =>
  downbeats.find((downbeat) => Math.abs(downbeat - time) < barTolerance) ??
  time;

const getLengthBeside = (
  range: EngineRange,
  edge: PieceEdge,
  timing: LoopTiming,
): EngineRange | undefined => {
  const { sampleRate, duration, metronomeDownbeats } = timing;
  const length = (range.toFrame - range.fromFrame) / sampleRate;
  const near = (edge === 'from' ? range.fromFrame : range.toFrame) / sampleRate;
  const far = snapToBar(
    edge === 'from' ? near - length : near + length,
    metronomeDownbeats,
  );
  const from = Math.max(0, Math.min(near, far));
  const to = Math.min(duration, Math.max(near, far));
  return to - from < minLoopSeconds
    ? undefined
    : {
        fromFrame: Math.round(from * sampleRate),
        toFrame: Math.round(to * sampleRate),
      };
};

export const getLoopBeside = (
  subtitle: readonly api.subtitle.Segment[],
  range: EngineRange,
  edge: PieceEdge,
  timing: LoopTiming,
): EngineRange | undefined => {
  if (subtitle.length === 0) {
    return getLengthBeside(range, edge, timing);
  }
  const line = getLineBeside(subtitle, range, edge, timing.sampleRate);
  return line >= 0 && line < subtitle.length
    ? getLoopOfLine(subtitle, line, timing)
    : undefined;
};
