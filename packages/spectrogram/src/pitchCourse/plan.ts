import { pitchStepSeconds } from '../pitchLine.js';
import { chooseCenters } from './centers.js';
import {
  getSpanMiddle,
  getSpanSize,
  type PitchCourse,
  type PitchMove,
  type PitchSpan,
  type SongStretch,
} from './course.js';
import { getPitchNeeds, type PitchNeed, planStepSeconds } from './needs.js';
import { findPhrases, type Phrase } from './phrases.js';
import { getPitchSpan, toLineBins } from './spanWindow.js';
import { keepSungRuns } from './sungRuns.js';

const marginSemitones = 1.5;
const leastWholeSize = 18;
const spanWithoutVoice: PitchSpan = { low: 57, high: 69 };
const openAroundSteps = Math.round(2 / planStepSeconds);
const leastGlideSeconds = 0.9;
const fastestSemitones = 6;

const toWholeSize = (span: PitchSpan): number =>
  Math.max(
    leastWholeSize,
    Math.ceil(getSpanSize(span) + 2 * marginSemitones + 1),
  );

export type PitchPlanStart = {
  seconds: number;
  center: number;
};

export type PitchPlanOptions = {
  size: number;
  mostSize: number;
  stretch?: SongStretch;
  start?: PitchPlanStart;
  nearestFirst?: boolean;
};

const openForWide = (
  needs: readonly PitchNeed[],
  options: PitchPlanOptions,
): number[] => {
  const { size, mostSize } = options;
  const sizes = new Array<number>(needs.length).fill(size);
  needs.forEach((need, step) => {
    if (!need) return;
    const wide = Math.min(
      mostSize,
      Math.ceil(getSpanSize(need) + 2 * marginSemitones),
    );
    if (wide <= size + 0.5) return;
    const end = Math.min(needs.length, step + openAroundSteps + 1);
    for (
      let near = Math.max(0, step - openAroundSteps);
      near < end;
      near += 1
    ) {
      sizes[near] = Math.max(sizes[near], wide);
    }
  });
  return sizes;
};

const findSungSteps = (
  phrases: readonly Phrase[],
  stretch: SongStretch,
  count: number,
): Uint8Array => {
  const sung = new Uint8Array(count);
  const toStep = (seconds: number) =>
    Math.max(0, Math.ceil((seconds - stretch.from) / planStepSeconds));
  for (const { from, to } of phrases) {
    sung.fill(1, toStep(from), toStep(to));
  }
  return sung;
};

type MoveOptions = {
  stretch: SongStretch;
  startsStill: boolean;
};

const toMoves = (
  values: readonly number[],
  part: 'center' | 'size',
  options: MoveOptions,
): PitchMove[] => {
  const { stretch, startsStill } = options;
  const moves: PitchMove[] = [];
  for (let step = 1; step < values.length; step += 1) {
    const by = values[step] - values[step - 1];
    if (by === 0) continue;
    const seconds = Math.max(
      leastGlideSeconds,
      ((Math.PI / 2) * Math.abs(by)) / fastestSemitones,
    );
    const startsAt = stretch.from + step * planStepSeconds - seconds / 2;
    moves.push({
      startsAt: startsStill ? Math.max(stretch.from, startsAt) : startsAt,
      seconds,
      center: 0,
      size: 0,
      [part]: by,
    });
  }
  return moves;
};

export type PitchPlanner = {
  wholeSize: number;
  plan: (options: PitchPlanOptions) => PitchCourse;
  planStill: (options: PitchPlanOptions) => PitchCourse | undefined;
};

export const createPitchPlanner = (line: readonly number[]): PitchPlanner => {
  const sungLine = keepSungRuns(line);
  const bins = toLineBins(sungLine);
  const phrases = findPhrases(sungLine);
  const song: SongStretch = { from: 0, to: line.length * pitchStepSeconds };
  const songSpan = getPitchSpan(bins, song.from, song.to) ?? spanWithoutVoice;
  const getSpan = (stretch: SongStretch) =>
    getPitchSpan(bins, stretch.from, stretch.to) ?? songSpan;

  return {
    wholeSize: toWholeSize(songSpan),
    plan: (options) => {
      const { size, start, nearestFirst } = options;
      const { from, to } = options.stretch ?? song;
      const stretch = start
        ? { from: Math.min(start.seconds, to), to }
        : { from, to };
      const needs = getPitchNeeds({
        line: bins,
        stretch,
        size,
        nearestFirst: nearestFirst === true,
      });
      const sizes = openForWide(needs, options);
      const sung = findSungSteps(phrases, stretch, needs.length);
      const centers = chooseCenters({
        whole: getSpan(stretch),
        needs,
        sizes,
        isSung: (step) => sung[step] === 1,
        start: start?.center,
      });
      const startsStill = start !== undefined;
      return {
        center: centers[0],
        size: sizes[0],
        moves: [
          ...toMoves(centers, 'center', { stretch, startsStill }),
          ...toMoves(sizes, 'size', { stretch, startsStill }),
        ],
      };
    },
    planStill: (options) => {
      const { size, mostSize, stretch = song } = options;
      const span = getSpan(stretch);
      const whole = toWholeSize(span);
      return whole > mostSize
        ? undefined
        : {
            center: getSpanMiddle(span),
            size: Math.max(size, whole),
            moves: [],
          };
    },
  };
};
