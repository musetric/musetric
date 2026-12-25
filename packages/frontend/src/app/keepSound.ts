import { type EngineState } from '@musetric/engine';
import { createThrottleTime } from '@musetric/utils/cross/throttleTime';
import { engine } from '../engine/engine.js';
import { keptSound } from '../engine/keptSound.js';

const betweenWritesMs = 300;

const isHeld = (state: EngineState): boolean =>
  state.take !== 'none' || state.soundAside;

const kept: ((state: EngineState) => unknown)[] = [
  isHeld,
  (state) => state.trackVolumes,
  (state) => state.audibleTrackVolumes,
  (state) => state.metronomeEnabled,
  (state) => state.singerVoice,
];

export const keepSound = (): void => {
  const write = createThrottleTime(() => {
    const state = engine.store.get();
    if (!isHeld(state)) {
      keptSound.write(state);
    }
  }, betweenWritesMs);
  for (const select of kept) {
    engine.store.subscribe(select, write);
  }
};
