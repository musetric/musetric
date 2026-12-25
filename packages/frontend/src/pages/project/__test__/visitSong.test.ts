import { type Place } from '@musetric/engine';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type ProjectState, useProjectStore } from '../store.js';
import { visitSong } from '../visitSong.js';

const { closeBox, leaveOctave } = vi.hoisted(() => ({
  closeBox: vi.fn(),
  leaveOctave: vi.fn(),
}));
vi.mock('../../../engine/engine.js', () => ({
  engine: {
    microphoneAccess: { closeBox },
    voiceOctave: { open: () => leaveOctave },
  },
}));

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const anchor = {} as HTMLElement;

const place: Place = {
  phraseIndex: 0,
  kind: 'pitch',
  start: 1,
  end: 2,
  piece: { start: 0.5, end: 2.5 },
  cents: 100,
  lateSeconds: 0,
  weight: 1,
  lowCents: 5000,
  highCents: 5100,
};

type Views = Pick<
  ProjectState,
  'detailsView' | 'spectrogramOpen' | 'chordsOpen'
>;

const chosenViews: Views = {
  detailsView: 'tracks',
  spectrogramOpen: false,
  chordsOpen: true,
};

const everythingOpened: Required<
  Omit<ProjectState, keyof Views | 'visitedProjectId'>
> = {
  audioSettingsOpen: true,
  voiceLevelPrompt: 'settings',
  voiceCalibrationPrompt: 'settings',
  mixdownOpen: true,
  spectrogramSettingsOpen: true,
  headphonesQuestionOpen: true,
  calibrationPrompt: 'record',
  calibrationFollows: true,
  calibrationOutputChange: 'outputChanged',
  pickerSide: 'end',
  mixAnchorEl: anchor,
  mixButtonEl: anchor,
  transposeAnchorEl: anchor,
  tempoAnchorEl: anchor,
  recordingListAnchorEl: anchor,
  deletingRecordingId: 1,
  renamingRecordingId: 1,
  creatingRecordingId: 1,
  loopPress: { time: 1 },
  loopLeaving: { phase: 'asked' },
  openedPlace: place,
  aboutPlacesOpen: true,
  loopedPlace: place,
  placesChange: { before: 1, gone: 1, come: 0 },
  takeEndedInBackground: true,
  takeWaiting: true,
  recordingFailure: { change: 'create', isMade: vi.fn() },
  movedTake: { projectId: 1, takeId: 'take', laterSeconds: 1, movedFrames: 0 },
  correctedTake: { recordingId: 1, addedDb: 2, putBack: vi.fn() },
  quietTakeWords: ['far'],
};

const nothingOpened = {
  ...useProjectStore.getInitialState(),
  ...chosenViews,
  visitedProjectId: undefined,
};

const openEverything = () => {
  useProjectStore.setState({ ...chosenViews, ...everythingOpened });
};

describe('the visit of a song', () => {
  beforeEach(() => {
    useProjectStore.setState(useProjectStore.getInitialState(), true);
    closeBox.mockClear();
    leaveOctave.mockClear();
  });

  it('closes all that was opened when it ends and keeps the views', () => {
    const leave = visitSong(1);
    openEverything();

    leave();

    expect(useProjectStore.getState()).toStrictEqual(nothingOpened);
  });

  it('closes the box about the microphone when it ends', () => {
    const leave = visitSong(1);
    closeBox.mockClear();

    leave();

    expect(closeBox).toHaveBeenCalledOnce();
  });

  it('ends the octave the user sang in when it ends', () => {
    const leave = visitSong(1);

    leave();

    expect(leaveOctave).toHaveBeenCalledOnce();
  });

  it('starts with nothing that was opened after the song before it', () => {
    visitSong(1)();
    openEverything();

    visitSong(2);

    expect(useProjectStore.getState()).toStrictEqual({
      ...nothingOpened,
      visitedProjectId: 2,
    });
  });
});
