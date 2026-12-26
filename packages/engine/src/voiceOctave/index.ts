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
  refused: readonly VoiceOctave[];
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

  const refuse = (octave: VoiceOctave) => {
    if (song) {
      song.refused = [...song.refused, octave];
    }
  };

  const moveNotes = async (octave: VoiceOctave): Promise<boolean> => {
    const { voiceOctave, takeId } = store.get();
    judge = createOctaveJudge();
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
    if (song.refused.includes(octaveHint.octave) || song.told) {
      return;
    }
    song.told = true;
    if (octaveHint.notice !== 'shifted') {
      setHint({ octave: octaveHint.octave, notice: 'sang' });
    }
  });

  return {
    open: (projectId) => {
      song = { projectId, refused: [], told: false };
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
      const { octaveHint, voiceOctave, takeId } = state;
      if (octave === voiceOctave) {
        if (octaveHint && octaveHint.notice !== 'shifted') {
          setHint(undefined);
          song.heardTakeId = undefined;
          judge = createOctaveJudge(2 * judge.heardSeconds);
        }
        return;
      }
      if (octave === undefined || octave === takeOctave) {
        return;
      }
      song.heardTakeId = takeId;
      if (octaveHint?.octave !== octave) {
        const refused = song.refused.includes(octave);
        setHint({ octave, notice: refused ? undefined : 'sings' });
      }
    },
    choose: (octave) => {
      const { octaveHint, voiceOctave } = store.get();
      if (octave === voiceOctave) {
        return;
      }
      if (octaveHint?.octave === octave) {
        setHint(undefined);
      } else if (octaveHint) {
        refuse(octaveHint.octave);
        hideNotice();
      }
      if (song) {
        song.refused = song.refused.filter((refused) => refused !== octave);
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
      const { octaveHint } = store.get();
      if (octaveHint) {
        refuse(octaveHint.octave);
      }
      hideNotice();
      void moveNotes(shiftedFrom);
    },
    closeNotice: () => {
      const { octaveHint } = store.get();
      if (octaveHint) {
        refuse(octaveHint.octave);
      }
      hideNotice();
    },
    passNotice: hideNotice,
  };
};
