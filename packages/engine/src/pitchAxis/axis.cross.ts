import {
  frequencyOf,
  type PitchCourse,
  type PitchSpan,
  readPitchCourse,
  semitoneOf,
} from '@musetric/spectrogram';
import {
  isPitchOpeningMoving,
  openPitchSpan,
  type PitchOpening,
  readPitchReach,
} from './opening.cross.js';

const returnMs = 1000;
const backSeconds = 0.05;
const staleMs = 300;

export type FrequencyRange = {
  minFrequency: number;
  maxFrequency: number;
};

export const fromFrequencyRange = (range: FrequencyRange): PitchSpan => ({
  low: semitoneOf(range.minFrequency),
  high: semitoneOf(range.maxFrequency),
});

export const toFrequencyRange = (span: PitchSpan): FrequencyRange => ({
  minFrequency: frequencyOf(span.low),
  maxFrequency: frequencyOf(span.high),
});

export type PitchGlide = {
  low: number;
  high: number;
  startedAt: number;
  durationMs: number;
};

export const isPitchGliding = (
  glide: PitchGlide | undefined,
  epochMs: number,
): glide is PitchGlide =>
  glide !== undefined && epochMs < glide.startedAt + glide.durationMs;

export const getGlideLeft = (
  glide: Pick<PitchGlide, 'startedAt' | 'durationMs'>,
  epochMs: number,
): number => {
  const progress = Math.max(0, epochMs - glide.startedAt) / glide.durationMs;
  return 0.5 + 0.5 * Math.cos(Math.PI * Math.min(1, progress));
};

const addGlide = (
  span: PitchSpan,
  glide: PitchGlide | undefined,
  epochMs: number,
): PitchSpan => {
  if (!isPitchGliding(glide, epochMs)) {
    return span;
  }
  const left = getGlideLeft(glide, epochMs);
  return {
    low: span.low + glide.low * left,
    high: span.high + glide.high * left,
  };
};

export const createPitchGlide = (
  shown: PitchSpan,
  place: PitchSpan,
  timing: Pick<PitchGlide, 'startedAt' | 'durationMs'>,
): PitchGlide => ({
  low: shown.low - place.low,
  high: shown.high - place.high,
  ...timing,
});

export const shiftPitchSpan = (
  span: PitchSpan,
  semitones: number,
): PitchSpan => ({
  low: span.low + semitones,
  high: span.high + semitones,
});

export type PitchAxis = {
  place: PitchCourse;
  glide?: PitchGlide;
  shiftSemitones: number;
  looped: boolean;
  mostSize?: number;
};

export type SungPitch = {
  startSeconds: number;
  stepSeconds: number;
  semitones: number[];
  takeOctave?: number;
};

export type PitchMoment = {
  seconds: number;
  epochMs: number;
  playing: boolean;
};

export const readPitchPlace = (
  axis: Pick<PitchAxis, 'place' | 'mostSize'>,
  opening: PitchOpening | undefined,
  moment: Pick<PitchMoment, 'seconds' | 'epochMs'>,
): PitchSpan => {
  const place = readPitchCourse(axis.place, moment.seconds);
  return opening && axis.mostSize !== undefined
    ? openPitchSpan(
        place,
        readPitchReach(opening, moment.epochMs),
        axis.mostSize,
      )
    : place;
};

export type PitchAxisReader = {
  setAxis: (axis: PitchAxis) => void;
  setOpening: (opening: PitchOpening | undefined) => void;
  readStored: (moment: PitchMoment) => PitchSpan;
  read: (moment: PitchMoment) => PitchSpan;
  isGliding: (epochMs: number) => boolean;
  isMoving: (epochMs: number) => boolean;
};

type ShownPitch = {
  seconds: number;
  epochMs: number;
  span: PitchSpan;
};

export const createPitchAxisReader = (
  first: PitchAxis,
  firstOpening?: PitchOpening,
): PitchAxisReader => {
  let axis = first;
  let opening = firstOpening;
  let { glide } = first;
  let shown: ShownPitch | undefined = undefined;

  const readStored = (moment: PitchMoment) => {
    const { seconds, epochMs, playing } = moment;
    const place = readPitchPlace(axis, opening, moment);
    if (
      shown &&
      playing &&
      axis.looped &&
      axis.place.moves.length > 0 &&
      epochMs - shown.epochMs < staleMs &&
      seconds < shown.seconds - backSeconds
    ) {
      glide = createPitchGlide(shown.span, place, {
        startedAt: epochMs,
        durationMs: returnMs,
      });
    }
    const span = addGlide(place, glide, epochMs);
    shown = { seconds, epochMs, span };
    return span;
  };

  return {
    setAxis: (next) => {
      axis = next;
      glide = next.glide;
    },
    setOpening: (next) => {
      opening = next;
    },
    readStored,
    read: (moment) => shiftPitchSpan(readStored(moment), axis.shiftSemitones),
    isGliding: (epochMs) => isPitchGliding(glide, epochMs),
    isMoving: (epochMs) =>
      isPitchGliding(glide, epochMs) ||
      (axis.mostSize !== undefined && isPitchOpeningMoving(opening, epochMs)),
  };
};
