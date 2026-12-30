import { describe, expect, it } from 'vitest';
import { type NativeClock } from '../bridge.js';
import { createNativeOutputClock } from '../outputClock.js';

const rate = 48_000;
const burst = 1_600;
const nanosPerFrame = 1_000_000_000 / rate;

const tell = (
  frame: number,
  aheadFrames: number,
  stand?: number,
): NativeClock => ({
  type: 'clock',
  frame,
  nanos: 1_000_000_000_000 + frame * nanosPerFrame,
  aheadFrames,
  xruns: 0,
  burstFrames: burst,
  processed: false,
  stand,
});

const toFrames = (seconds: number | undefined) =>
  Math.round((seconds ?? Number.NaN) * rate);

describe('the native output clock', () => {
  it('tells how far ahead the output is filled as the engine does', () => {
    const clock = createNativeOutputClock(rate);
    clock.open(0);
    const read = (frame: number, aheadFrames: number) => {
      clock.update(tell(frame, aheadFrames));
      const reading = clock.read();
      return [toFrames(reading?.renderAhead), toFrames(reading?.leastAhead)];
    };

    expect(read(0, 7_392)).toEqual([7_392, 5_792]);
    expect(read(4_800, 8_992)).toEqual([8_992, 7_392]);
    expect(read(9_600, 1_000)).toEqual([1_000, 0]);
  });

  it('keeps its delay while the engine tells it within a millisecond', () => {
    const clock = createNativeOutputClock(rate);
    clock.open(0);
    const delays: number[] = [];
    clock.subscribe((reading) => {
      delays.push(toFrames(reading.renderAhead));
    });
    [7_392, 7_430, 7_360, 7_435, 7_392, 7_441].forEach((ahead, reading) => {
      clock.update(tell(reading * 4_800, ahead));
    });

    expect(delays).toEqual([7_392, 7_441]);
  });

  it('tells where its output stands until the output moves again', () => {
    const clock = createNativeOutputClock(rate);
    clock.open(0);
    const told: (number | undefined)[] = [];
    const follow = (frame: number, stand?: number) => {
      clock.update(tell(frame, 7_392, stand));
      told.push(clock.readStand());
    };
    follow(0);
    follow(4_800);
    const playing = clock.read();
    follow(4_800, 4_700);
    follow(4_800, 4_700);
    const standing = clock.read();
    follow(9_600);
    follow(14_400, 14_300);
    clock.close();
    told.push(clock.readStand());

    expect(
      told.map((stand) => (stand === undefined ? undefined : toFrames(stand))),
    ).toEqual([
      undefined,
      undefined,
      4_700,
      4_700,
      undefined,
      14_300,
      undefined,
    ]);
    expect(standing).toBe(playing);
  });
});
