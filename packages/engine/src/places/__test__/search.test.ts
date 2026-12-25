import { createControlledPromise } from '@musetric/utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from '../../common/store.js';
import { type EngineStoreState, initialEngineState } from '../../ownState.js';
import { findInWorker } from '../findInWorker.js';
import { createEnginePlaces } from '../index.js';
import { type FoundPlace } from '../places.es.js';

vi.mock('../findInWorker.js', () => ({ findInWorker: vi.fn() }));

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

const sing = (takeId: string, end = 30) => [{ start: 0, end, takeId }];

const openSong = (pieces: EngineStoreState['recordingPieces'] = []) => {
  const store = createStore<EngineStoreState>({
    ...initialEngineState,
    statuses: { ...initialEngineState.statuses, spectrogram: 'success' },
    frameCount: 48_000 * 60,
    recordingPieces: pieces,
  });
  let pitch = createControlledPromise<Float32Array | undefined>();
  const places = createEnginePlaces({
    store,
    readRecordingPitch: async () => {
      pitch = createControlledPromise();
      return await pitch.promise;
    },
    getProject: () => ({
      readLeadLevel: async () => Promise.resolve(undefined),
    }),
  });
  const leave = places.follow({
    lead: new Float32Array(6000),
    words: [],
    phrases: [{ start: 0, end: 60 }],
  });
  const change = (recipe: (state: EngineStoreState) => void) => {
    store.update(recipe);
  };
  return {
    leave,
    change,
    readSought: () => store.get().placesSought,
    readPlaces: () => store.get().places,
    endTake: (next: EngineStoreState['recordingPieces']) => {
      change((state) => {
        state.transport = { ...state.transport, recording: true };
        state.recordingPieces = undefined;
      });
      change((state) => {
        state.transport = { ...state.transport, recording: false };
        state.recordingPieces = next;
      });
    },
    givePitch: async (line: Float32Array | undefined) => {
      pitch.resolve(line);
      await vi.waitFor(async () => pitch.promise);
      await new Promise((done) => {
        setTimeout(done);
      });
    },
  };
};

describe('The search of the places to sing again', () => {
  beforeEach(() => {
    vi.mocked(findInWorker).mockReset().mockResolvedValue([place]);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('is told from the end of a take until the answer', async () => {
    const song = openSong();
    expect(song.readSought()).toBe(false);
    song.endTake(sing('take'));
    expect(song.readSought()).toBe(true);
    await song.givePitch(new Float32Array(6000));
    expect(song.readSought()).toBe(false);
    expect(song.readPlaces()).toEqual([
      { ...place, piece: { start: 2, end: 4 } },
    ]);
  });

  it('is told once when the stored take follows the kept one', async () => {
    const song = openSong();
    song.endTake(sing('take'));
    await song.givePitch(new Float32Array(6000));
    song.change((state) => {
      state.recordingPieces = sing('take', 30.5);
    });
    expect(song.readSought()).toBe(false);
  });

  it('is not told for a song that is only opened', async () => {
    const song = openSong(sing('old'));
    expect(song.readSought()).toBe(false);
    song.endTake([...sing('old'), ...sing('take')]);
    expect(song.readSought()).toBe(true);
    await song.givePitch(new Float32Array(6000));
    expect(song.readSought()).toBe(false);
  });

  it('is not told below the least that must be sung', () => {
    const song = openSong();
    song.endTake(sing('take', 14));
    expect(song.readSought()).toBe(false);
    expect(song.readPlaces()).toEqual([]);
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
    ['the search fails', new Float32Array(6000)],
  ])('ends when %s', async (_, line) => {
    vi.mocked(findInWorker).mockRejectedValue(new Error('failed'));
    const song = openSong();
    song.endTake(sing('take'));
    await song.givePitch(line);
    expect(song.readSought()).toBe(false);
  });

  it('ends when the picture closes and when the song is left', () => {
    const closed = openSong();
    closed.endTake(sing('take'));
    closed.change((state) => {
      state.statuses.spectrogram = 'pending';
      state.recordingPieces = undefined;
    });
    expect(closed.readSought()).toBe(false);

    const left = openSong();
    left.endTake(sing('take'));
    left.leave();
    expect(left.readSought()).toBe(false);
  });
});
