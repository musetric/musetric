import { expect, it } from 'vitest';
import { createStore } from '../../common/store.js';
import { type EngineStoreState, initialEngineState } from '../../ownState.js';
import { createHeardTakes } from '../heardTakes.js';
import { type HeardTake } from '../protocol.cross.js';

const heardAs = (takeId: string, lateSeconds?: number): HeardTake => ({
  takeId,
  gainDb: 12,
  runs: [],
  lateSeconds,
});

const open = () => {
  const store = createStore<EngineStoreState>(initialEngineState);
  const setRecording = (recording: boolean) => {
    store.update((state) => {
      state.transport.recording = recording;
    });
  };
  const plug = (inputKey: string) => {
    store.update((state) => {
      state.voiceLevel = { ...state.voiceLevel, inputKey };
    });
  };
  return { store, heardTakes: createHeardTakes(store), setRecording, plug };
};

it('keeps the shift of the last take while a piece is sung for the microphone', () => {
  const { store, heardTakes } = open();
  heardTakes.expect('take');
  heardTakes.hear(heardAs('take', 0.2));
  store.update((state) => {
    state.songAside = { rangeRepeat: 'cycle', loopTries: [], frameIndex: 0 };
  });
  heardTakes.expect('piece');
  heardTakes.hear(heardAs('piece', 0.1));
  expect(store.get().heardTake?.takeId).toBe('piece');
  expect(store.get().takeShift).toEqual({ takeId: 'take', lateSeconds: 0.2 });
});

it('names the microphone of a take that one microphone heard', () => {
  const { store, heardTakes, setRecording, plug } = open();
  plug('audioinput:left');
  setRecording(true);
  setRecording(false);
  heardTakes.expect('take');
  heardTakes.hear(heardAs('take'));
  expect(store.get().heardTake?.microphone).toBe(store.get().voiceLevel);

  setRecording(true);
  plug('audioinput:right');
  setRecording(false);
  heardTakes.expect('changed');
  heardTakes.hear(heardAs('changed'));
  expect(store.get().heardTake?.takeId).toBe('changed');
  expect(store.get().heardTake?.microphone).toBeUndefined();
});

it('names a take that heard the song from the speaker, without its shift', () => {
  const { store, heardTakes } = open();
  store.update((state) => {
    state.voiceLevel = { ...state.voiceLevel, songReachesMicrophone: true };
  });
  heardTakes.expect('take');
  heardTakes.hear(heardAs('take', 0.2));
  expect(store.get().heardTake).toMatchObject({
    takeId: 'take',
    songReached: true,
  });
  expect(store.get().takeShift).toBeUndefined();
});

it('keeps what was heard of a take through Play, until the next recording', () => {
  const { store, heardTakes, setRecording } = open();
  heardTakes.expect('take');
  store.update((state) => {
    state.transport.playing = true;
  });
  heardTakes.hear(heardAs('take'));
  expect(store.get().heardTake?.takeId).toBe('take');
  setRecording(true);
  expect(store.get().heardTake).toBeUndefined();
});

const heard = { songSeconds: 0, tempo: 1, lufs: [-20], topDb: [-9] };

const sing = () => {
  const song = open();
  song.heardTakes.hearSinging({ heard });
  expect(song.store.get().sungLoudness).toBeUndefined();
  song.setRecording(true);
  song.heardTakes.hearSinging({ heard });
  song.setRecording(false);
  song.heardTakes.expect('take');
  expect(song.store.get().sungLoudness).toEqual(heard);
  return song;
};

it('knows how loud the singing was until the take itself is heard', () => {
  const { store, heardTakes } = sing();
  heardTakes.hear(heardAs('other'));
  expect(store.get().sungLoudness).toEqual(heard);
  heardTakes.hear(heardAs('take'));
  expect(store.get().sungLoudness).toBeUndefined();
});

it('forgets the singing of a take that is never heard, and at the next one', () => {
  const { store, heardTakes } = sing();
  heardTakes.miss({ takeId: 'other' });
  expect(store.get().sungLoudness).toEqual(heard);
  heardTakes.miss({ takeId: 'take' });
  expect(store.get().sungLoudness).toBeUndefined();

  const next = sing();
  next.setRecording(true);
  expect(next.store.get().sungLoudness).toBeUndefined();
});
