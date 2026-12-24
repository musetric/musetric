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
