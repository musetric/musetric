import { createControlledPromise } from '@musetric/utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from '../../common/store.js';
import { type EngineStoreState, initialEngineState } from '../../ownState.js';
import { type SungPitch } from '../../pitchAxis/axis.cross.js';
import { createEnginePlaces } from '../index.js';
import { judgeInWorker } from '../judgeInWorker.js';
import { type FoundVoice, type JudgedVoice } from '../judgeVoice.cross.js';
import { type FoundPlace } from '../places.cross.js';

vi.mock('../judgeInWorker.js', () => ({ judgeInWorker: vi.fn() }));

const place: FoundPlace = {
  phraseIndex: 0,
  start: 2,
  end: 4,
  lowCents: 5000,
  highCents: 5200,
  cents: 200,
  lateSeconds: 0,
  kind: 'pitch',
  weight: 1,
};

const createVoice = (end: number): JudgedVoice => ({
  stretches: [{ start: 0, end, closeness: 'near' }],
  arrows: [],
});

const answerWith = (voice: JudgedVoice, places = [place]) => {
  const found: FoundVoice = { places, judgedSeconds: 20, voice };
  vi.mocked(judgeInWorker).mockResolvedValue(found);
};

const line = new Float32Array(6000);

const sing = (takeId: string, start = 0, end = 30) => [
  { start, end, takeId, transpose: 0 },
];

const overlay = (tryId: string) => [
  ...sing('take', 0, 10),
  ...sing(tryId, 10, 14),
  ...sing('take', 14, 30),
];

const range = { fromFrame: 480_000, toFrame: 672_000 };

const createTry = (id: string) => ({
  id,
  number: 1,
  startFrame: range.fromFrame,
  frameCount: 192_000,
  tempoRatio: 1,
});

const openSong = (pieces: EngineStoreState['recordingPieces'] = []) => {
  const store = createStore<EngineStoreState>({
    ...initialEngineState,
    statuses: { ...initialEngineState.statuses, spectrogram: 'success' },
    pictureOpen: true,
    frameCount: 48_000 * 60,
    recordingPieces: pieces,
  });
  let pitch = createControlledPromise<Float32Array | undefined>();
  let hear: ((sung: SungPitch) => void) | undefined = undefined;
  const places = createEnginePlaces({
    store,
    spectrogram: {
      readRecordingPitch: async () => {
        pitch = createControlledPromise();
        return await pitch.promise;
      },
      listenToSinger: (listener) => {
        hear = listener;
      },
    },
    getProject: () => ({
      readLeadLevel: async () => Promise.resolve(undefined),
    }),
  });
  const leave = places.follow({
    lead: new Float32Array(6000).fill(6000),
    words: [],
    phrases: [{ start: 0, end: 58 }],
  });
  const change = (recipe: (state: EngineStoreState) => void) => {
    store.update(recipe);
  };
  const beginTake = () => {
    change((state) => {
      state.transport = { ...state.transport, recording: true };
      state.recordingPieces = undefined;
    });
  };
  const endTake = (next: EngineStoreState['recordingPieces']) => {
    change((state) => {
      state.transport = { ...state.transport, recording: false };
      state.recordingPieces = next;
    });
  };
  const givePitch = async (given: Float32Array | undefined = line) => {
    pitch.resolve(given);
    await vi.waitFor(async () => pitch.promise);
    await new Promise((done) => {
      setTimeout(done);
    });
  };
  return {
    leave,
    change,
    beginTake,
    endTake,
    givePitch,
    hear: (sung: SungPitch) => hear?.(sung),
    read: store.get,
    readSought: () => store.get().placesSought,
    readPlaces: () => store.get().places,
    beginTry: (tryId: string) => {
      change((state) => {
        state.range = range;
        state.loopTryPhase = 'armed';
        state.takeId = tryId;
      });
      beginTake();
    },
    endTry: (tryId: string) => {
      change((state) => {
        state.loopTryPhase = undefined;
        state.loopTries.push(createTry(tryId));
      });
      endTake(overlay(tryId));
    },
  };
};

const openJudged = async () => {
  const song = openSong(sing('take'));
  await song.givePitch();
  return song;
};

describe('The search of the places to sing again', () => {
  beforeEach(() => {
    vi.mocked(judgeInWorker).mockReset();
    answerWith(createVoice(30));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('is told from the end of a take until the answer', async () => {
    const song = openSong();
    expect(song.readSought()).toBe(false);
    song.endTake(sing('take'));
    expect(song.readSought()).toBe(true);
    await song.givePitch();
    expect(song.readSought()).toBe(false);
    expect(song.readPlaces()).toEqual([
      { ...place, piece: { start: 2, end: 4 } },
    ]);
    expect(song.read().placesJudgedSeconds).toBe(20);
    expect(song.read().judgedVoice).toEqual(createVoice(30));
  });

  it('is told once when the stored take follows the kept one', async () => {
    const song = openSong();
    song.endTake(sing('take'));
    await song.givePitch();
    song.change((state) => {
      state.recordingPieces = sing('take', 0, 30.5);
    });
    expect(song.readSought()).toBe(false);
  });

  it('is not told for a song that is only opened', async () => {
    const song = openSong(sing('old'));
    expect(song.readSought()).toBe(false);
    song.endTake([...sing('old'), ...sing('take', 30, 50)]);
    expect(song.readSought()).toBe(true);
    await song.givePitch();
    expect(song.readSought()).toBe(false);
  });

  it('is not told for a take outside the phrases', async () => {
    const song = openSong();
    await song.givePitch();
    song.endTake(sing('take', 58, 60));
    expect(song.readSought()).toBe(false);
  });

  it('is not told for a try that was thrown away', () => {
    const song = openSong();
    song.change((state) => {
      state.droppedTryIds = ['try'];
      state.recordingPieces = sing('try');
    });
    expect(song.readSought()).toBe(false);
  });

  it.each([
    ['the pitch is not given', undefined],
    ['the search fails', line],
  ])('ends when %s', async (_, given) => {
    vi.mocked(judgeInWorker).mockRejectedValue(new Error('failed'));
    const song = openSong();
    song.endTake(sing('take'));
    await song.givePitch(given);
    expect(song.readSought()).toBe(false);
  });

  it('goes on with the picture closed and waits while it opens', async () => {
    const song = openSong();
    song.change((state) => {
      state.pictureOpen = false;
      state.statuses.spectrogram = 'pending';
    });
    song.endTake(sing('take'));
    expect(song.readSought()).toBe(true);
    await song.givePitch();
    expect(song.readPlaces()).toHaveLength(1);

    song.change((state) => {
      state.pictureOpen = true;
      state.recordingPieces = sing('other');
    });
    expect(song.readSought()).toBe(false);
    song.change((state) => {
      state.statuses.spectrogram = 'success';
    });
    expect(song.readSought()).toBe(true);
  });

  it('ends when the song is left', () => {
    const song = openSong();
    song.endTake(sing('take'));
    song.leave();
    expect(song.readSought()).toBe(false);
  });
});

describe('The voice of the chosen try', () => {
  beforeEach(() => {
    vi.mocked(judgeInWorker).mockReset();
    answerWith(createVoice(30));
  });

  it('is judged without touching the places, and known when chosen again', async () => {
    const song = await openJudged();
    const before = song.readPlaces();
    song.beginTry('try');
    answerWith(createVoice(14), []);
    song.endTry('try');
    expect(song.readSought()).toBe(false);
    await song.givePitch();
    expect(song.read().judgedVoice).toEqual(createVoice(14));
    expect(song.readPlaces()).toBe(before);

    song.change((state) => {
      state.recordingPieces = sing('take');
    });
    expect(song.read().judgedVoice).toEqual(createVoice(30));
    song.change((state) => {
      state.recordingPieces = overlay('try');
    });
    expect(song.read().judgedVoice).toEqual(createVoice(14));
    expect(judgeInWorker).toHaveBeenCalledTimes(2);
  });

  it('gives the places anew once the try is kept, the loop still open', async () => {
    const song = await openJudged();
    song.beginTry('try');
    song.endTry('try');
    await song.givePitch();
    answerWith(createVoice(14), []);
    song.change((state) => {
      state.recordingPieces = overlay('try');
    });
    song.change((state) => {
      state.loopTries = [];
    });
    expect(song.readSought()).toBe(true);
    expect(song.readPlaces()).toHaveLength(1);
    await song.givePitch();
    expect(song.read().range).toBe(range);
    expect(song.readSought()).toBe(false);
    expect(song.readPlaces()).toEqual([]);
  });

  it('is told while it is sung and stays until it is judged', async () => {
    const song = await openJudged();
    song.beginTry('try');
    expect(song.read().judgedVoice).toEqual({ stretches: [], arrows: [] });
    song.hear({
      startSeconds: 10,
      stepSeconds: 0.01,
      semitones: Array.from({ length: 50 }, () => 60),
      takeOctave: 0,
    });
    const live = {
      stretches: [{ start: 10, end: 10.5, closeness: 'near' }],
      arrows: [],
    };
    expect(song.read().judgedVoice).toEqual(live);
    answerWith(createVoice(14));
    song.endTry('try');
    expect(song.read().judgedVoice).toEqual(live);
    await song.givePitch();
    expect(song.read().judgedVoice).toEqual(createVoice(14));
  });

  it('is not known while it is sung with the picture closed', async () => {
    const song = await openJudged();
    const before = song.read().judgedVoice;
    song.change((state) => {
      state.pictureOpen = false;
    });
    song.beginTry('try');
    expect(before).toBeDefined();
    expect(song.read().judgedVoice).toBeUndefined();
    song.change((state) => {
      state.loopTryPhase = undefined;
    });
    song.endTake(sing('take', 0, 30));
    expect(song.read().judgedVoice).toEqual(before);
  });
});
