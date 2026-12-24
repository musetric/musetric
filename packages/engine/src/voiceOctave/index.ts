import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type SungPitch } from '../pitchAxis/axis.cross.js';
import { type EnginePlayer } from '../player/index.js';
import { type EngineProject } from '../project/index.js';
import { isRecording, type OctaveHint, type VoiceOctave } from '../state.js';
import { createOctaveJudge } from './octaveJudge.js';

const undoMs = 5000;

type OpenedSong = {
  projectId: number;
  heardTakeId?: string;
  closed: boolean;
  told: boolean;
};

export type EngineVoiceOctave = {
  open: (projectId: number) => () => void;
  hear: (sung: SungPitch) => void;
  choose: (octave: VoiceOctave) => void;
  shiftNotes: () => Promise<void>;
  undoShift: () => void;
  closeNotice: () => void;
  passNotice: () => void;
};

export type CreateEngineVoiceOctaveOptions = {
  store: Store<EngineStoreState>;
  readLeadLine: () => readonly number[];
  getPlayer: () => Pick<EnginePlayer, 'setVoiceOctave'>;
  getProject: () => Pick<EngineProject, 'changeTake'>;
};

export const createEngineVoiceOctave = (
  options: CreateEngineVoiceOctaveOptions,
): EngineVoiceOctave => {
  const { store, readLeadLine, getPlayer, getProject } = options;
  let judge = createOctaveJudge();
  let song: OpenedSong | undefined = undefined;
  let shiftedFrom: VoiceOctave = 0;
  let undoTimer: ReturnType<typeof setTimeout> | undefined = undefined;

  const setHint = (hint: OctaveHint | undefined) => {
    clearTimeout(undoTimer);
    store.update((state) => {
      state.octaveHint = hint;
    });
  };
  const isOpened = (projectId: number) => song?.projectId === projectId;
  const hideNotice = () => {
    const { octaveHint } = store.get();
    setHint(octaveHint && { octave: octaveHint.octave });
  };

  const moveNotes = async (octave: VoiceOctave): Promise<boolean> => {
    const { voiceOctave, takeId } = store.get();
    getPlayer().setVoiceOctave(octave);
    const changedId = isRecording(store.get()) ? takeId : song?.heardTakeId;
    if (!song || changedId === undefined) {
      return true;
    }
    const { projectId } = song;
    const change = { octave };
    const outcome = await getProject().changeTake(projectId, changedId, change);
    if (outcome.status !== 'failed') {
      return true;
    }
    if (store.get().voiceOctave === octave && isOpened(projectId)) {
      getPlayer().setVoiceOctave(voiceOctave);
    }
    return false;
  };

  store.subscribe(
    (state) => state.takeId,
    () => {
      if (!song || store.get().range) {
        return;
      }
      judge = createOctaveJudge();
      song = { ...song, heardTakeId: undefined, told: false };
      setHint(undefined);
    },
  );
  store.subscribe(isRecording, (recording) => {
    const { octaveHint, songAside } = store.get();
    if (recording || songAside || !song || !octaveHint) {
      return;
    }
    if (song.closed || song.told) {
      return;
    }
    song.told = true;
    if (octaveHint.notice !== 'shifted') {
      setHint({ octave: octaveHint.octave, notice: 'sang' });
    }
  });

  return {
    open: (projectId) => {
      song = { projectId, closed: false, told: false };
      return () => {
        song = undefined;
        judge = createOctaveJudge();
        setHint(undefined);
        getPlayer().setVoiceOctave(0);
      };
    },
    hear: (sung) => {
      const state = store.get();
      const { takeOctave } = sung;
      if (!song || takeOctave === undefined || !isRecording(state)) {
        return;
      }
      if (state.songAside) {
        return;
      }
      const semitones = sung.semitones.map((semitone) =>
        semitone > 0 ? semitone + 12 * takeOctave : 0,
      );
      const octave = judge.hear({ ...sung, semitones }, readLeadLine());
      if (
        octave === undefined ||
        octave === takeOctave ||
        octave === state.voiceOctave
      ) {
        return;
      }
      song.heardTakeId = state.takeId;
      if (state.octaveHint?.octave !== octave) {
        setHint({ octave, notice: song.closed ? undefined : 'sings' });
      }
    },
    choose: (octave) => {
      const { octaveHint, voiceOctave } = store.get();
      if (octave === voiceOctave) {
        return;
      }
      if (song?.heardTakeId !== undefined) {
        song.closed = true;
      }
      if (octaveHint?.octave === octave) {
        setHint(undefined);
      } else {
        hideNotice();
      }
      void moveNotes(octave);
    },
    shiftNotes: async () => {
      const { octaveHint, voiceOctave } = store.get();
      if (!octaveHint) {
        return;
      }
      const { octave } = octaveHint;
      shiftedFrom = voiceOctave;
      setHint({ octave, notice: 'shifted' });
      undoTimer = setTimeout(() => {
        setHint(undefined);
      }, undoMs);
      if (
        !(await moveNotes(octave)) &&
        store.get().octaveHint?.notice === 'shifted'
      ) {
        setHint(octaveHint);
      }
    },
    undoShift: () => {
      if (song) {
        song.closed = true;
      }
      hideNotice();
      void moveNotes(shiftedFrom);
    },
    closeNotice: () => {
      if (song) {
        song.closed = true;
      }
      hideNotice();
    },
    passNotice: hideNotice,
  };
};
