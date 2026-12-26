import { pitchStepSeconds } from '@musetric/spectrogram';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from '../../common/store.js';
import { type EngineStoreState, initialEngineState } from '../../ownState.js';
import { type TakeChange } from '../../project/takeChange.cross.js';
import { type VoiceOctave } from '../../state.js';
import { createEngineVoiceOctave } from '../index.js';

const projectId = 7;
const leadCents = 6000;
const stepSeconds = 0.005;

type ChangedTake = { projectId: number; takeId: string; change: TakeChange };

const openSong = () => {
  const store = createStore<EngineStoreState>({ ...initialEngineState });
  const changes: ChangedTake[] = [];
  let answer: 'changed' | 'failed' = 'changed';
  let seconds = 0;
  const voice = createEngineVoiceOctave({
    store,
    readLeadLine: () =>
      Array.from({ length: 100 / pitchStepSeconds }, () => leadCents),
    getPlayer: () => ({
      setVoiceOctave: (voiceOctave: VoiceOctave) => {
        store.update((state) => {
          state.voiceOctave = voiceOctave;
        });
      },
    }),
    getProject: () => ({
      changeTake: async (changedProjectId, takeId, change) => {
        changes.push({ projectId: changedProjectId, takeId, change });
        return Promise.resolve(
          answer === 'changed'
            ? { status: answer, before: {} }
            : { status: answer },
        );
      },
    }),
  });
  const leave = voice.open(projectId);
  const setRecording = (recording: boolean) => {
    store.update((state) => {
      state.transport = { ...state.transport, recording };
    });
  };
  return {
    voice,
    changes,
    leave,
    readHint: () => store.get().octaveHint,
    readOctave: () => store.get().voiceOctave,
    refuseChanges: () => {
      answer = 'failed';
    },
    setRange: () => {
      store.update((state) => {
        state.range = { fromFrame: 0, toFrame: 100 };
      });
    },
    setAside: (aside: boolean) => {
      store.update((state) => {
        state.songAside = aside
          ? { rangeRepeat: 'cycle', loopTries: [], frameIndex: 0 }
          : undefined;
      });
    },
    beginTake: (takeId: string) => {
      store.update((state) => {
        state.takeId = takeId;
      });
      setRecording(true);
    },
    stop: () => {
      setRecording(false);
    },
    sing: (awaySemitones: number, forSeconds: number, takeOctave = 0) => {
      const away = awaySemitones - 12 * takeOctave;
      voice.hear({
        startSeconds: seconds,
        stepSeconds,
        semitones: Array.from(
          { length: forSeconds / stepSeconds },
          () => leadCents / 100 + away,
        ),
        takeOctave,
      });
      seconds += forSeconds;
    },
  };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('The octave the user sings in', () => {
  it.each([
    [-12, -1],
    [12, 1],
  ])('is told while a voice %i semitones away is recorded', (away, octave) => {
    const song = openSong();
    song.beginTake('take');
    song.sing(away, 2.5);
    expect(song.readHint()).toBeUndefined();
    song.sing(away, 0.6);
    expect(song.readHint()).toEqual({ octave, notice: 'sings' });
  });

  it('is not judged while a take is only heard', () => {
    const song = openSong();
    song.sing(-12, 5);
    expect(song.readHint()).toBeUndefined();
  });

  it('is not judged by a piece sung for the microphone', () => {
    const song = openSong();
    song.beginTake('take');
    song.sing(-12, 5);
    song.voice.passNotice();
    song.setAside(true);
    song.setRange();
    song.stop();
    song.beginTake('piece');
    song.sing(12, 5);
    song.stop();
    expect(song.readHint()).toEqual({ octave: -1 });
    song.setAside(false);
    expect(song.readHint()).toEqual({ octave: -1 });
  });

  it('moves the notes and the take that records at one press', async () => {
    const song = openSong();
    song.beginTake('take');
    song.sing(-12, 5);
    await song.voice.shiftNotes();
    expect(song.readOctave()).toBe(-1);
    expect(song.changes).toEqual([
      { projectId, takeId: 'take', change: { octave: -1 } },
    ]);
    expect(song.readHint()).toEqual({ octave: -1, notice: 'shifted' });
    await vi.advanceTimersByTimeAsync(5000);
    song.sing(-12, 5, -1);
    expect(song.readHint()).toBeUndefined();
  });

  it('goes back at Undo, and is told no more but in the window of the key', async () => {
    const song = openSong();
    song.beginTake('take');
    song.sing(-12, 5);
    await song.voice.shiftNotes();
    song.voice.undoShift();
    expect(song.readOctave()).toBe(0);
    expect(song.changes.at(-1)).toEqual({
      projectId,
      takeId: 'take',
      change: { octave: 0 },
    });
    await vi.advanceTimersByTimeAsync(5000);
    song.stop();
    expect(song.readHint()).toEqual({ octave: -1 });
  });

  it('is told once more after the stop, of the take it was heard in', async () => {
    const song = openSong();
    song.beginTake('take');
    song.sing(-12, 5);
    song.voice.passNotice();
    song.sing(-12, 1);
    expect(song.readHint()).toEqual({ octave: -1 });
    song.stop();
    expect(song.readHint()).toEqual({ octave: -1, notice: 'sang' });
    await song.voice.shiftNotes();
    expect(song.changes).toEqual([
      { projectId, takeId: 'take', change: { octave: -1 } },
    ]);
  });

  it.each([
    [-12, -1, 0, 0],
    [12, 1, 0, 0],
    [-12, -1, 12, 1],
  ])(
    'is told of every other octave after the notes were shifted: %i, then %i',
    async (first, shifted, then, octave) => {
      const song = openSong();
      song.beginTake('take');
      song.sing(first, 5);
      await song.voice.shiftNotes();
      await vi.advanceTimersByTimeAsync(5000);
      song.sing(first, 5, shifted);
      expect(song.readHint()).toBeUndefined();
      song.sing(then, 4, shifted);
      expect(song.readHint()).toEqual({ octave, notice: 'sings' });
      await song.voice.shiftNotes();
      expect(song.readOctave()).toBe(octave);
      expect(song.changes.at(-1)?.change).toEqual({ octave });
    },
  );

  it('is told in the first phrase of a new take over shifted notes', async () => {
    const song = openSong();
    song.beginTake('first');
    song.sing(-12, 5);
    await song.voice.shiftNotes();
    song.stop();
    await vi.advanceTimersByTimeAsync(5000);
    song.beginTake('second');
    song.sing(0, 3.1, -1);
    expect(song.readHint()).toEqual({ octave: 0, notice: 'sings' });
    song.stop();
    expect(song.readHint()).toEqual({ octave: 0, notice: 'sang' });
  });

  it('is told after the notes were shifted by hand', () => {
    const song = openSong();
    song.voice.choose(-1);
    song.beginTake('take');
    song.sing(0, 4, -1);
    expect(song.readHint()).toEqual({ octave: 0, notice: 'sings' });
  });

  it('is no longer told when the voice comes to the notes by itself', () => {
    const song = openSong();
    song.beginTake('take');
    song.sing(-12, 4);
    expect(song.readHint()).toEqual({ octave: -1, notice: 'sings' });
    song.sing(0, 4);
    expect(song.readHint()).toBeUndefined();
    song.stop();
    expect(song.readHint()).toBeUndefined();
    song.voice.choose(-1);
    expect(song.changes).toEqual([]);
  });

  it('is told of another octave after one was closed', () => {
    const song = openSong();
    song.beginTake('take');
    song.sing(-12, 4);
    song.voice.closeNotice();
    song.sing(12, 4);
    expect(song.readHint()).toEqual({ octave: 1, notice: 'sings' });
  });

  it('is told again of a closed octave that was chosen since', () => {
    const song = openSong();
    song.beginTake('first');
    song.sing(-12, 4);
    song.voice.closeNotice();
    song.voice.choose(-1);
    song.sing(0, 4, -1);
    song.voice.choose(0);
    song.sing(-12, 4);
    expect(song.readHint()).toEqual({ octave: -1, notice: 'sings' });
  });

  it('is not told again for this song after it was closed', () => {
    const song = openSong();
    song.beginTake('first');
    song.sing(-12, 5);
    song.voice.closeNotice();
    song.stop();
    expect(song.readHint()).toEqual({ octave: -1 });
    song.beginTake('second');
    expect(song.readHint()).toBeUndefined();
    song.sing(-12, 5);
    expect(song.readHint()).toEqual({ octave: -1 });
  });

  it('is judged anew in a new take, and goes on over the tries of a loop', () => {
    const song = openSong();
    song.beginTake('first');
    song.sing(-12, 2);
    song.beginTake('second');
    song.sing(-12, 2);
    expect(song.readHint()).toBeUndefined();
    song.setRange();
    song.beginTake('third');
    song.sing(-12, 1.1);
    expect(song.readHint()).toEqual({ octave: -1, notice: 'sings' });
  });

  it('is offered again when the take could not be changed', async () => {
    const song = openSong();
    song.refuseChanges();
    song.beginTake('take');
    song.sing(-12, 5);
    await song.voice.shiftNotes();
    expect(song.readOctave()).toBe(0);
    expect(song.readHint()).toEqual({ octave: -1, notice: 'sings' });
  });

  it('is answered by a choice in the window of the key', () => {
    const song = openSong();
    song.beginTake('take');
    song.sing(-12, 5);
    song.voice.choose(-1);
    expect(song.readHint()).toBeUndefined();
    expect(song.changes).toEqual([
      { projectId, takeId: 'take', change: { octave: -1 } },
    ]);
  });

  it('leaves alone a take in which nothing was heard', () => {
    const song = openSong();
    song.beginTake('take');
    song.sing(0, 5);
    song.stop();
    song.voice.choose(1);
    expect(song.readOctave()).toBe(1);
    expect(song.changes).toEqual([]);
  });

  it('ends with the song', () => {
    const song = openSong();
    song.beginTake('take');
    song.sing(-12, 5);
    song.voice.choose(-1);
    song.stop();
    song.leave();
    expect(song.readOctave()).toBe(0);
    expect(song.readHint()).toBeUndefined();
    expect(song.changes).toHaveLength(1);
  });
});
