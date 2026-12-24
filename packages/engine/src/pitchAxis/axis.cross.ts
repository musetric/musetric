import {
  frequencyOf,
  type PitchCourse,
  type PitchSpan,
  readPitchCourse,
  semitoneOf,
} from '@musetric/spectrogram';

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

const addGlide = (
  span: PitchSpan,
  glide: PitchGlide | undefined,
  epochMs: number,
): PitchSpan => {
  if (!isPitchGliding(glide, epochMs)) {
    return span;
  }
  const progress = Math.max(0, epochMs - glide.startedAt) / glide.durationMs;
  const left = 0.5 + 0.5 * Math.cos(Math.PI * progress);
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
};

export type PitchMoment = {
  seconds: number;
  epochMs: number;
  playing: boolean;
};

export type PitchAxisReader = {
  setAxis: (axis: PitchAxis) => void;
  readStored: (moment: PitchMoment) => PitchSpan;
  read: (moment: PitchMoment) => PitchSpan;
  isGliding: (epochMs: number) => boolean;
};

type ShownPitch = {
  seconds: number;
  epochMs: number;
  span: PitchSpan;
};

export const createPitchAxisReader = (first: PitchAxis): PitchAxisReader => {
  let axis = first;
  let { glide } = first;
  let shown: ShownPitch | undefined = undefined;

  const readStored = (moment: PitchMoment) => {
    const { seconds, epochMs, playing } = moment;
    const place = readPitchCourse(axis.place, seconds);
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
    readStored,
    read: (moment) => shiftPitchSpan(readStored(moment), axis.shiftSemitones),
    isGliding: (epochMs) => isPitchGliding(glide, epochMs),
  };
};
