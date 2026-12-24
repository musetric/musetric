import { defaultSpectrogramConfig } from '@musetric/spectrogram';
import {
  type EngineState,
  type FrequencyGlide,
  type FrequencyRange,
  getNoteShiftSemitones,
  type SpectrogramViewMode,
} from './state.js';

const notesMaxFrequency = 1100;

export const defaultFrequencyRanges: Record<
  SpectrogramViewMode,
  FrequencyRange
> = {
  notes: {
    minFrequency: defaultSpectrogramConfig.minFrequency,
    maxFrequency: notesMaxFrequency,
  },
  spectrum: {
    minFrequency: defaultSpectrogramConfig.minFrequency,
    maxFrequency: defaultSpectrogramConfig.maxFrequency,
  },
};

const toSemitones = (from: number, to: number): number =>
  12 * Math.log2(to / from);

const shiftFrequency = (frequency: number, semitones: number): number =>
  frequency * 2 ** (semitones / 12);

const getSize = (range: FrequencyRange): number =>
  toSemitones(range.minFrequency, range.maxFrequency);

type PlaceState = Pick<
  EngineState,
  'frequencyRanges' | 'chosenFrequencyRanges' | 'spectrogramView'
>;

export const getPlaceFrequencyRange = (state: PlaceState): FrequencyRange =>
  state.chosenFrequencyRanges[state.spectrogramView] ??
  state.frequencyRanges[state.spectrogramView];

type NoteShiftState = Pick<EngineState, 'transposeSemitones' | 'voiceOctave'>;

export type FrequencyRangeState = PlaceState &
  NoteShiftState &
  Pick<EngineState, 'asideFrequencyRange' | 'frequencyGlide'>;

export const getShownFrequencyRange = (
  state: FrequencyRangeState,
): FrequencyRange => {
  const range = state.asideFrequencyRange ?? getPlaceFrequencyRange(state);
  const { frequencyGlide } = state;
  if (!frequencyGlide) return range;
  const { low, high, left } = frequencyGlide;
  return {
    minFrequency: shiftFrequency(range.minFrequency, low * left),
    maxFrequency: shiftFrequency(range.maxFrequency, high * left),
  };
};

export const createFrequencyGlide = (
  shown: FrequencyRange,
  place: FrequencyRange,
): FrequencyGlide => ({
  low: toSemitones(place.minFrequency, shown.minFrequency),
  high: toSemitones(place.maxFrequency, shown.maxFrequency),
  left: 1,
});

const shiftFrequencyRange = (
  range: FrequencyRange,
  semitones: number,
): FrequencyRange => ({
  minFrequency: shiftFrequency(range.minFrequency, semitones),
  maxFrequency: shiftFrequency(range.maxFrequency, semitones),
});

export const toStoredFrequencyRange = (
  state: NoteShiftState,
  range: FrequencyRange,
): FrequencyRange => shiftFrequencyRange(range, -getNoteShiftSemitones(state));

export const getFrequencyRange = (state: FrequencyRangeState): FrequencyRange =>
  shiftFrequencyRange(
    getShownFrequencyRange(state),
    getNoteShiftSemitones(state),
  );

export const getStandingFrequencyRange = (
  state: PlaceState & NoteShiftState,
): FrequencyRange =>
  shiftFrequencyRange(
    getPlaceFrequencyRange(state),
    getNoteShiftSemitones(state),
  );

const notesMostSemitones = 48;

export const getMostSemitones = (state: PlaceState): number | undefined =>
  state.spectrogramView === 'notes'
    ? Math.max(notesMostSemitones, getSize(state.frequencyRanges.notes))
    : undefined;

const nearSizeShare = 0.07;
const nearEdgesShare = 0.06;

const hasNearSize = (range: FrequencyRange, usual: FrequencyRange): boolean =>
  Math.abs(getSize(usual) / getSize(range) - 1) < nearSizeShare;

const hasNearEdges = (range: FrequencyRange, other: FrequencyRange): boolean =>
  Math.abs(toSemitones(other.minFrequency, range.minFrequency)) +
    Math.abs(toSemitones(other.maxFrequency, range.maxFrequency)) <
  nearEdgesShare * getSize(other);

export const isChoiceNearUsual = (state: PlaceState): boolean => {
  const { spectrogramView, frequencyRanges, chosenFrequencyRanges } = state;
  const chosen = chosenFrequencyRanges[spectrogramView];
  if (!chosen) return false;
  const isNear = spectrogramView === 'notes' ? hasNearSize : hasNearEdges;
  return isNear(chosen, frequencyRanges[spectrogramView]);
};

export const isFrequencyRangeByHand = (
  state: PlaceState & Pick<EngineState, 'asideFrequencyRange'>,
): boolean =>
  state.chosenFrequencyRanges[state.spectrogramView] !== undefined ||
  (state.spectrogramView === 'spectrum' &&
    state.asideFrequencyRange !== undefined);

export const getAsideSemitones = (
  state: PlaceState & Pick<EngineState, 'asideFrequencyRange'>,
): number => {
  const aside = state.asideFrequencyRange;
  if (!aside) return 0;
  const place = getPlaceFrequencyRange(state);
  return (
    (toSemitones(place.minFrequency, aside.minFrequency) +
      toSemitones(place.maxFrequency, aside.maxFrequency)) /
    2
  );
};

const partShare = 0.52;

export type SpectrumPart = 'whole' | 'low' | 'high';

export const getSpectrumPartRange = (
  whole: FrequencyRange,
  part: SpectrumPart,
): FrequencyRange => {
  const cut = (1 - partShare) * getSize(whole);
  return {
    minFrequency:
      part === 'high'
        ? shiftFrequency(whole.minFrequency, cut)
        : whole.minFrequency,
    maxFrequency:
      part === 'low'
        ? shiftFrequency(whole.maxFrequency, -cut)
        : whole.maxFrequency,
  };
};

const spectrumParts: SpectrumPart[] = ['whole', 'low', 'high'];

export const getSpectrumPart = (
  state: Pick<EngineState, 'frequencyRanges' | 'chosenFrequencyRanges'>,
): SpectrumPart | undefined => {
  const whole = state.frequencyRanges.spectrum;
  const { spectrum = whole } = state.chosenFrequencyRanges;
  return spectrumParts.find((part) =>
    hasNearEdges(spectrum, getSpectrumPartRange(whole, part)),
  );
};
