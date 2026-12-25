import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createFakeContext,
  heardDelay,
} from '../../audioOutput/__test__/fakeOutputContext.js';
import { followClockNeed } from '../../audioOutput/clockNeed.js';
import { createEngineOutputClock } from '../../audioOutput/outputClock.js';
import { followOutputLatency } from '../../audioOutput/outputLatency.js';
import { calibrated, createStage } from './correction.fixtures.js';

const sampleRate = 48_000;
const lateDelay = heardDelay + 0.13;
const route = calibrated(Math.round(heardDelay * sampleRate), 1000);
const lateRoute = calibrated(Math.round(lateDelay * sampleRate), 200);

const playSong = async (routes = [route]) => {
  const { store, correction, open } = createStage('timestamp', routes);
  const { context, report } = createFakeContext();
  const outputClock = createEngineOutputClock(context, 'timestamp');
  followClockNeed(store, outputClock);
  followOutputLatency({
    store,
    outputClock,
    sampleRate,
    onChanged: () => undefined,
  });
  const setSession = (session: 'playing' | 'idle') => {
    store.update((state) => {
      state.session = session;
    });
  };
  open();
  setSession('playing');
  await vi.advanceTimersByTimeAsync(3000);
  return {
    stop: () => {
      setSession('idle');
    },
    tell: (delay: number) => {
      report((currentTime) => currentTime - delay);
    },
    recheck: correction.recheck,
    read: () => {
      const { latencySource, outputCorrectionFrameCount } = store.get();
      return { latencySource, correction: outputCorrectionFrameCount };
    },
    isWatched: () => store.get().delayWatchCount > 0,
  };
};

const kept = { latencySource: 'calibrated', correction: 1000 };
const none = { latencySource: 'estimated', correction: undefined };

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
      'performance',
    ],
  });
  vi.advanceTimersByTime(1000);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a calibration while the output tells another delay', () => {
  it.each([
    ['in the middle of a take', false],
    ['at the end of a take', true],
  ])('stays when that lasts for two seconds, %s', async (_, stops) => {
    const song = await playSong();
    expect(song.read()).toEqual(kept);

    song.tell(lateDelay);
    await vi.advanceTimersByTimeAsync(1500);
    expect(song.isWatched()).toBe(true);
    if (stops) {
      song.stop();
    }
    await vi.advanceTimersByTimeAsync(500);
    song.tell(heardDelay);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(song.read()).toEqual(kept);
    expect(song.isWatched()).toBe(false);
  });

  it.each([
    ['while the song plays', false],
    ['though the song stops at once', true],
  ])('is let go when the output stays there, %s', async (_, stops) => {
    const song = await playSong();
    song.tell(lateDelay);
    await vi.advanceTimersByTimeAsync(1000);
    if (stops) {
      song.stop();
    }
    expect(song.read()).toEqual(kept);
    await vi.advanceTimersByTimeAsync(4000);

    expect(song.read()).toEqual(none);
    expect(song.isWatched()).toBe(false);
  });

  it('gives way at once to the calibration kept for that delay', async () => {
    const song = await playSong([route, lateRoute]);
    expect(song.read()).toEqual(kept);
    song.tell(lateDelay);
    await vi.advanceTimersByTimeAsync(1500);

    expect(song.read()).toEqual({ ...kept, correction: 200 });
  });
});

describe('a Record after a rest', () => {
  it('has to ask when another output took over in the rest, and asking the output again changes nothing', async () => {
    const song = await playSong();
    song.stop();
    await vi.advanceTimersByTimeAsync(5000);
    song.tell(lateDelay);
    await vi.advanceTimersByTimeAsync(35_000);
    expect(song.read()).toEqual(none);

    const rechecked = song.recheck();
    await vi.advanceTimersByTimeAsync(1000);
    await rechecked;
    expect(song.read()).toEqual(none);
  });

  it('finds the calibration again when the output is right by then', async () => {
    const song = await playSong();
    song.tell(lateDelay);
    await vi.advanceTimersByTimeAsync(6000);
    song.stop();
    song.tell(heardDelay);
    await vi.advanceTimersByTimeAsync(5000);
    expect(song.read()).toEqual(none);

    const rechecked = song.recheck();
    await vi.advanceTimersByTimeAsync(200);
    await rechecked;
    expect(song.read()).toEqual(kept);
    expect(song.isWatched()).toBe(false);
  });

  it('does not wait for an output that was never calibrated', async () => {
    const song = await playSong([]);
    song.stop();
    await song.recheck();

    expect(song.read()).toEqual(none);
  });

  it('wakes a silent output and gives it the whole time to be heard', async () => {
    const { store, correction, open, hear, wakeOutput } = createStage(
      'timestamp',
      [route],
    );
    const woken = Promise.withResolvers<boolean>();
    wakeOutput.mockReturnValueOnce(woken.promise);
    open();
    expect(store.get().latencyUnheard).toBe(true);
    const rechecked = correction.recheck();
    await vi.advanceTimersByTimeAsync(900);
    woken.resolve(true);
    await vi.advanceTimersByTimeAsync(900);
    hear(route.outputLatencyFrameCount);
    await rechecked;
    expect(store.get().latencySource).toBe('calibrated');
    expect(store.get().delayWatchCount).toBe(0);
  });
});
