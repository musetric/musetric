import { type api } from '@musetric/api';
import {
  type CalibrationErrorCode,
  type EngineRange,
  type Place,
} from '@musetric/engine';
import { create } from 'zustand';
import { subscribeWithSelector } from 'zustand/middleware';
import { type PickerSide } from './pickerPlacement.js';
import { type PlacesChange } from './places/comparePlaces.js';

export type TakeKind = 'record' | 'recordTry';

export type CalibrationPrompt = TakeKind | 'settings' | 'take';

export const getAskedTake = (
  prompt: CalibrationPrompt | undefined,
): TakeKind | undefined =>
  prompt === 'settings' || prompt === 'take' ? undefined : prompt;

export type MovedTake = {
  projectId: number;
  takeId: string;
  laterSeconds: number;
  movedFrames: number;
};

export type RecordingFailure = {
  change: 'create' | 'activate' | 'rename' | 'remove';
  isMade: (recordings: api.recording.Item[]) => boolean;
};

export type CorrectedTake = {
  recordingId?: number;
  addedDb: number;
  putBack: () => Promise<void>;
};

export type CalibrationOutputChange = Extract<
  CalibrationErrorCode,
  'outputChanged' | 'outputLagGrew'
>;

export type LoopPress = {
  time: number;
};

export type LoopNext =
  | { kind: 'loop'; range: EngineRange }
  | { kind: 'recording'; name?: string; go: () => void }
  | { kind: 'away'; go: () => void }
  | { kind: 'reload'; go: () => void }
  | { kind: 'close'; go: () => void };

export type LoopLeaving = {
  phase: 'asked' | 'keeping' | 'failed';
  next?: LoopNext;
};

export type DetailsView = 'text' | 'tracks';

export type ProjectState = {
  visitedProjectId?: number;
  detailsView?: DetailsView;
  spectrogramOpen: boolean;
  chordsOpen: boolean;
  audioSettingsOpen: boolean;
  voiceLevelPrompt?: CalibrationPrompt;
  voiceCalibrationPrompt?: CalibrationPrompt;
  mixdownOpen: boolean;
  spectrogramSettingsOpen: boolean;
  headphonesQuestionOpen: boolean;
  calibrationPrompt?: CalibrationPrompt;
  calibrationFollows: boolean;
  calibrationOutputChange?: CalibrationOutputChange;
  pickerSide: PickerSide;
  mixAnchorEl?: HTMLElement;
  mixButtonEl?: HTMLElement;
  transposeAnchorEl?: HTMLElement;
  tempoAnchorEl?: HTMLElement;
  recordingListAnchorEl?: HTMLElement;
  deletingRecordingId?: number;
  renamingRecordingId?: number;
  creatingRecordingId?: number;
  loopPress?: LoopPress;
  loopLeaving?: LoopLeaving;
  openedPlace?: Place;
  aboutPlacesOpen: boolean;
  loopedPlace?: Place;
  placesChange?: PlacesChange;
  takeEndedInBackground: boolean;
  takeWaiting: boolean;
  recordingFailure?: RecordingFailure;
  movedTake?: MovedTake;
  correctedTake?: CorrectedTake;
  quietTakeWords: string[];
};

const initialState: ProjectState = {
  detailsView: 'text',
  spectrogramOpen: true,
  chordsOpen: false,
  audioSettingsOpen: false,
  mixdownOpen: false,
  spectrogramSettingsOpen: false,
  headphonesQuestionOpen: false,
  calibrationFollows: false,
  pickerSide: 'top',
  aboutPlacesOpen: false,
  takeEndedInBackground: false,
  takeWaiting: false,
  quietTakeWords: [],
};

type SetCalibrationPrompt = (
  value: CalibrationPrompt | undefined,
  follows?: boolean,
) => void;

export type ProjectActions = {
  setDetailsView: (value: DetailsView | undefined) => void;
  setSpectrogramOpen: (value: boolean) => void;
  setChordsOpen: (value: boolean) => void;
  setAudioSettingsOpen: (value: boolean) => void;
  setVoiceLevelPrompt: SetCalibrationPrompt;
  setVoiceCalibrationPrompt: SetCalibrationPrompt;
  setMixdownOpen: (value: boolean) => void;
  setSpectrogramSettingsOpen: (value: boolean) => void;
  setHeadphonesQuestionOpen: (value: boolean) => void;
  setCalibrationPrompt: SetCalibrationPrompt;
  setCalibrationOutputChange: (
    value: CalibrationOutputChange | undefined,
  ) => void;
  setMixAnchorEl: (
    anchorEl: HTMLElement | undefined,
    side?: PickerSide,
  ) => void;
  setMixButtonEl: (mixButtonEl: HTMLElement | null) => void;
  setTransposeAnchorEl: (
    anchorEl: HTMLElement | undefined,
    side?: PickerSide,
  ) => void;
  setTempoAnchorEl: (
    anchorEl: HTMLElement | undefined,
    side?: PickerSide,
  ) => void;
  setRecordingListAnchorEl: (anchorEl: HTMLElement | undefined) => void;
  setDeletingRecordingId: (recordingId: number | undefined) => void;
  setRenamingRecordingId: (recordingId: number | undefined) => void;
  setCreatingRecordingId: (recordingId: number | undefined) => void;
  setLoopPress: (value: LoopPress | undefined) => void;
  setLoopLeaving: (value: LoopLeaving | undefined) => void;
  setOpenedPlace: (value: Place | undefined) => void;
  setAboutPlacesOpen: (value: boolean) => void;
  setLoopedPlace: (value: Place | undefined) => void;
  setPlacesChange: (value: PlacesChange | undefined) => void;
  setTakeEndedInBackground: (value: boolean) => void;
  setTakeWaiting: (value: boolean) => void;
  setRecordingFailure: (value: RecordingFailure | undefined) => void;
  setMovedTake: (value: MovedTake | undefined) => void;
  setQuietTakeWords: (value: string[]) => void;
  setCorrectedTake: (value: CorrectedTake | undefined) => void;
};

type State = ProjectState & ProjectActions;

export const useProjectStore = create<State>()(
  subscribeWithSelector((set) => ({
    ...initialState,
    setDetailsView: (detailsView) => set({ detailsView }),
    setSpectrogramOpen: (spectrogramOpen) => set({ spectrogramOpen }),
    setChordsOpen: (chordsOpen) => set({ chordsOpen }),
    setAudioSettingsOpen: (audioSettingsOpen) => set({ audioSettingsOpen }),
    setVoiceLevelPrompt: (voiceLevelPrompt, calibrationFollows = false) =>
      set({ voiceLevelPrompt, calibrationFollows }),
    setVoiceCalibrationPrompt: (
      voiceCalibrationPrompt,
      calibrationFollows = false,
    ) => set({ voiceCalibrationPrompt, calibrationFollows }),
    setMixdownOpen: (mixdownOpen) => set({ mixdownOpen }),
    setSpectrogramSettingsOpen: (spectrogramSettingsOpen) =>
      set({ spectrogramSettingsOpen }),
    setHeadphonesQuestionOpen: (headphonesQuestionOpen) =>
      set({ headphonesQuestionOpen }),
    setCalibrationPrompt: (calibrationPrompt, calibrationFollows = false) =>
      set({ calibrationPrompt, calibrationFollows }),
    setCalibrationOutputChange: (calibrationOutputChange) =>
      set({ calibrationOutputChange }),
    setMixAnchorEl: (mixAnchorEl, side = 'top') =>
      set(mixAnchorEl ? { mixAnchorEl, pickerSide: side } : { mixAnchorEl }),
    setMixButtonEl: (mixButtonEl) =>
      set({ mixButtonEl: mixButtonEl ?? undefined }),
    setTransposeAnchorEl: (transposeAnchorEl, side = 'top') =>
      set(
        transposeAnchorEl
          ? { transposeAnchorEl, pickerSide: side }
          : { transposeAnchorEl },
      ),
    setTempoAnchorEl: (tempoAnchorEl, side = 'top') =>
      set(
        tempoAnchorEl ? { tempoAnchorEl, pickerSide: side } : { tempoAnchorEl },
      ),
    setRecordingListAnchorEl: (recordingListAnchorEl) =>
      set({
        recordingListAnchorEl,
      }),
    setDeletingRecordingId: (deletingRecordingId) =>
      set({
        deletingRecordingId,
      }),
    setRenamingRecordingId: (renamingRecordingId) =>
      set({
        renamingRecordingId,
        creatingRecordingId: undefined,
      }),
    setCreatingRecordingId: (creatingRecordingId) =>
      set({
        renamingRecordingId: creatingRecordingId,
        creatingRecordingId,
      }),
    setLoopPress: (loopPress) => set({ loopPress }),
    setLoopLeaving: (loopLeaving) => set({ loopLeaving }),
    setOpenedPlace: (openedPlace) => set({ openedPlace }),
    setAboutPlacesOpen: (aboutPlacesOpen) => set({ aboutPlacesOpen }),
    setLoopedPlace: (loopedPlace) => set({ loopedPlace }),
    setPlacesChange: (placesChange) => set({ placesChange }),
    setTakeEndedInBackground: (takeEndedInBackground) =>
      set({ takeEndedInBackground }),
    setTakeWaiting: (takeWaiting) => set({ takeWaiting }),
    setRecordingFailure: (recordingFailure) => set({ recordingFailure }),
    setMovedTake: (movedTake) => set({ movedTake }),
    setCorrectedTake: (correctedTake) => set({ correctedTake }),
    setQuietTakeWords: (quietTakeWords) => set({ quietTakeWords }),
  })),
);
