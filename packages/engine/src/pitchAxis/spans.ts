import {
  defaultSpectrogramConfig,
  getSpanSize,
  type PitchCourse,
  type PitchSpan,
  toStillCourse,
} from '@musetric/spectrogram';
import { type EngineState, getNoteShiftSemitones } from '../state.js';
import {
  type FrequencyRange,
  fromFrequencyRange,
  type PitchAxis,
  shiftPitchSpan,
  toFrequencyRange,
} from './axis.cross.js';

const notesMaxFrequency = 1100;

export const defaultNotesSpan: PitchSpan = fromFrequencyRange({
  minFrequency: defaultSpectrogramConfig.minFrequency,
  maxFrequency: notesMaxFrequency,
});

export const defaultSpectrumSpan: PitchSpan = fromFrequencyRange({
  minFrequency: defaultSpectrogramConfig.minFrequency,
  maxFrequency: defaultSpectrogramConfig.maxFrequency,
});

type SpectrumState = Pick<EngineState, 'spectrumSpan' | 'chosenSpectrumSpan'>;

const getSpectrumSpan = (state: SpectrumState): PitchSpan =>
  state.chosenSpectrumSpan ?? state.spectrumSpan;

type PlaceState = SpectrumState &
  Pick<EngineState, 'spectrogramView' | 'notesCourse'>;

export const getPlaceCourse = (state: PlaceState): PitchCourse =>
  state.spectrogramView === 'notes'
    ? state.notesCourse
    : toStillCourse(getSpectrumSpan(state));

type NoteShiftState = Pick<EngineState, 'transposeSemitones' | 'voiceOctave'>;

export type PitchAxisState = PlaceState &
  NoteShiftState &
  Pick<
    EngineState,
    'asideSpan' | 'pitchGlide' | 'range' | 'notesZoom' | 'notesMostSize'
  >;

const isOpenedByVoice = (state: PitchAxisState): boolean =>
  state.spectrogramView === 'notes' &&
  state.notesZoom === undefined &&
  state.asideSpan === undefined;

export const getPitchAxis = (state: PitchAxisState): PitchAxis => ({
  place: state.asideSpan
    ? toStillCourse(state.asideSpan)
    : getPlaceCourse(state),
  glide: state.pitchGlide,
  shiftSemitones: getNoteShiftSemitones(state),
  looped: state.range !== undefined,
  mostSize: isOpenedByVoice(state) ? state.notesMostSize : undefined,
});

export const toStoredSpan = (
  state: NoteShiftState,
  range: FrequencyRange,
): PitchSpan =>
  shiftPitchSpan(fromFrequencyRange(range), -getNoteShiftSemitones(state));

export const getSpectrumRange = (
  state: SpectrumState & NoteShiftState,
): FrequencyRange =>
  toFrequencyRange(
    shiftPitchSpan(getSpectrumSpan(state), getNoteShiftSemitones(state)),
  );

export const notesLeastSemitones = 12;
export const notesMostSemitones = 48;

export const getMostSemitones = (
  state: Pick<EngineState, 'spectrogramView' | 'notesUsualSize'>,
): number | undefined =>
  state.spectrogramView === 'notes'
    ? Math.max(notesMostSemitones, state.notesUsualSize)
    : undefined;

const nearSizeShare = 0.07;
const nearEdgesShare = 0.06;

const hasNearEdges = (span: PitchSpan, other: PitchSpan): boolean =>
  Math.abs(span.low - other.low) + Math.abs(span.high - other.high) <
  nearEdgesShare * getSpanSize(other);

export const isChoiceNearUsual = (
  state: SpectrumState & Pick<EngineState, 'spectrogramView' | 'notesZoom'>,
): boolean =>
  state.spectrogramView === 'notes'
    ? state.notesZoom !== undefined &&
      Math.abs(state.notesZoom - 1) < nearSizeShare
    : state.chosenSpectrumSpan !== undefined &&
      hasNearEdges(state.chosenSpectrumSpan, state.spectrumSpan);

export const isRangeByHand = (
  state: Pick<
    EngineState,
    'spectrogramView' | 'notesZoom' | 'chosenSpectrumSpan' | 'asideSpan'
  >,
): boolean =>
  state.spectrogramView === 'notes'
    ? state.notesZoom !== undefined
    : state.chosenSpectrumSpan !== undefined || state.asideSpan !== undefined;

const partShare = 0.52;

export type SpectrumPart = 'whole' | 'low' | 'high';

export const getSpectrumPartSpan = (
  whole: PitchSpan,
  part: SpectrumPart,
): PitchSpan => {
  const cut = (1 - partShare) * getSpanSize(whole);
  return {
    low: part === 'high' ? whole.low + cut : whole.low,
    high: part === 'low' ? whole.high - cut : whole.high,
  };
};

const spectrumParts: SpectrumPart[] = ['whole', 'low', 'high'];

export const getSpectrumPart = (
  state: SpectrumState,
): SpectrumPart | undefined =>
  spectrumParts.find((part) =>
    hasNearEdges(
      getSpectrumSpan(state),
      getSpectrumPartSpan(state.spectrumSpan, part),
    ),
  );
