import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNativeOutputClock } from '../outputClock.js';

const rate = 48_000;
const burst = 192;
const nanosPerFrame = 1_000_000_000 / rate;
const delayFrames = 1_440;

describe('the native output clock', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps its delay when the written frames step by bursts', () => {
    let seed = 7;
    const jitter = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((seed / 2_147_483_648) * burst);
    };
    vi.stubGlobal('window', {
      MusetricClock: { now: () => performance.now() },
    });
    const clock = createNativeOutputClock(rate);
    const delays: number[] = [];
    clock.subscribe((reading) => {
      delays.push(reading.renderAhead);
    });
    for (let reading = 0; reading < 100; reading += 1) {
      const frame = reading * 960;
      const written = frame + delayFrames + jitter();
      const nanos = 1_000_000_000_000 + frame * nanosPerFrame;
      clock.update({
        type: 'clock',
        frame,
        nanos,
        written,
        readNanos: nanos,
        xruns: 0,
        bufferFrames: 2 * burst,
        burstFrames: burst,
      });
    }
    expect(delays.length).toBeLessThanOrEqual(3);
    const last = delays.at(-1) ?? Number.NaN;
    expect(last * rate).toBeGreaterThanOrEqual(delayFrames);
    expect(last * rate).toBeLessThanOrEqual(delayFrames + burst);
  });
});
