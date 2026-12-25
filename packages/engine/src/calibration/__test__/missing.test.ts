import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initialEngineState } from '../../ownState.js';
import { getMarkedCalibration, getMissingCalibration } from '../missing.js';
import { calibrated, createStage, pairKey } from './correction.fixtures.js';

const heardFrameCount = 2000;
const route = calibrated(heardFrameCount, 500);
const otherPairKey = 'audioinput:microphone|audiooutput:headphones';

const openStage = (routes = [route]) => {
  const { store, correction, hear } = createStage('timestamp', routes);
  const setSession = (session: 'playing' | 'idle') => {
    store.update((state) => {
      state.outputRunning = session === 'playing';
      state.session = session;
    });
  };
  correction.restore(pairKey);
  return {
    correction,
    hear,
    play: () => {
      setSession('playing');
    },
    stop: () => {
      setSession('idle');
    },
    read: () => ({
      marked: getMarkedCalibration(store.get()),
      missing: getMissingCalibration(store.get()),
    }),
  };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('what is marked as missing before a take', () => {
  it('names the timing, the volume or both', () => {
    const name = (needed: boolean, missing: boolean) =>
      getMissingCalibration({
        ...initialEngineState,
        latencySource: needed ? 'estimated' : 'manual',
        voiceLevel: { ...initialEngineState.voiceLevel, missing },
      });
    expect([
      name(true, true),
      name(true, false),
      name(false, true),
      name(false, false),
    ]).toEqual(['both', 'timing', 'voice', undefined]);
  });

  it('marks an output nobody calibrated at once', () => {
    expect(openStage([]).read()).toEqual({
      marked: 'timing',
      missing: 'timing',
    });
  });

  it('does not mark a kept timing before its output is heard', () => {
    const { hear, play, stop, read } = openStage();
    expect(read().marked).toBeUndefined();
    play();
    hear(heardFrameCount);
    vi.advanceTimersByTime(5000);
    stop();
    expect(read()).toEqual({ marked: undefined, missing: undefined });
  });

  it('marks it once the output was heard and the kept timing does not fit', () => {
    const { hear, play, stop, read } = openStage();
    play();
    hear(heardFrameCount * 5);
    expect(read()).toEqual({ marked: undefined, missing: 'timing' });
    vi.advanceTimersByTime(1000);
    expect(read().marked).toBe('timing');
    stop();
    expect(read().marked).toBe('timing');
  });

  it('waits for the output to be heard again after another one', () => {
    const { correction, hear, play, stop, read } = openStage();
    play();
    hear(heardFrameCount * 5);
    vi.advanceTimersByTime(1000);
    stop();
    correction.restore(otherPairKey);
    expect(read().marked).toBe('timing');
    correction.restore(pairKey);
    expect(read().marked).toBeUndefined();
  });

  it('does not take a short Play for the whole answer', () => {
    const { play, stop, read } = openStage();
    play();
    vi.advanceTimersByTime(500);
    stop();
    vi.advanceTimersByTime(5000);
    expect(read().marked).toBeUndefined();
  });
});
