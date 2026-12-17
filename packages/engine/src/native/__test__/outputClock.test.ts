import { describe, expect, it } from 'vitest';
import { createNativeOutputClock } from '../outputClock.js';

const rate = 48_000;
const burst = 192;
const nanosPerFrame = 1_000_000_000 / rate;
const delayFrames = 1_440;

describe('the native output clock', () => {
  it('keeps its delay when the written frames step by bursts', () => {
    let seed = 7;
    const jitter = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((seed / 2_147_483_648) * burst);
    };
    const clock = createNativeOutputClock(rate);
    clock.open(0);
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
        processed: false,
      });
    }
    expect(delays.length).toBeLessThanOrEqual(3);
    const last = delays.at(-1) ?? Number.NaN;
    expect(last * rate).toBeGreaterThanOrEqual(delayFrames);
    expect(last * rate).toBeLessThanOrEqual(delayFrames + burst);
  });

  it('tells the delay of a wider buffer, however long a burst is', () => {
    const clock = createNativeOutputClock(rate);
    clock.open(0);
    const play = (from: number, bufferFrames: number, written: number) => {
      for (let reading = from; reading < from + 20; reading += 1) {
        const frame = reading * 4_800;
        const nanos = frame * nanosPerFrame;
        clock.update({
          type: 'clock',
          frame,
          nanos,
          written: frame + written,
          readNanos: nanos,
          xruns: 0,
          bufferFrames,
          burstFrames: bufferFrames,
          processed: false,
        });
      }
      return Math.round((clock.read()?.renderAhead ?? Number.NaN) * rate);
    };
    expect(play(0, 256, 1_088)).toBe(1_088);
    expect(play(20, 512, 1_343)).toBe(1_343);
    expect(play(40, 256, 1_088)).toBe(1_088);
  });

  it('tells the delay of a reopened output at its first reading', () => {
    const clock = createNativeOutputClock(rate);
    clock.open(0);
    const read = (frame: number, written: number) => {
      const nanos = frame * nanosPerFrame;
      clock.update({
        type: 'clock',
        frame,
        nanos,
        written: frame + written,
        readNanos: nanos,
        xruns: 0,
        bufferFrames: 2 * burst,
        burstFrames: burst,
        processed: false,
      });
      return Math.round((clock.read()?.renderAhead ?? Number.NaN) * rate);
    };
    expect(read(0, 9_600)).toBe(9_600);
    clock.reopen();
    expect(read(4_800, 480)).toBe(480);
  });

  it('keeps its delay when the host tells the last reading again after the stream stopped', () => {
    const clock = createNativeOutputClock(rate);
    clock.open(0);
    const wideBurst = 1_922;
    const reading = (index: number) => {
      const frame = index * wideBurst;
      const nanos = frame * nanosPerFrame;
      const fill = index % 2 === 0 ? 2 * wideBurst : wideBurst;
      return {
        type: 'clock' as const,
        frame,
        nanos,
        written: frame + 7_680 + fill,
        readNanos: nanos,
        xruns: 0,
        bufferFrames: 2 * wideBurst,
        burstFrames: wideBurst,
        processed: false,
      };
    };
    for (let index = 0; index < 20; index += 1) {
      clock.update(reading(index));
    }
    const playing = clock.read()?.renderAhead;
    for (let again = 0; again < 20; again += 1) {
      clock.update(reading(19));
    }

    expect(Math.round((playing ?? Number.NaN) * rate)).toBe(
      7_680 + 2 * wideBurst,
    );
    expect(clock.read()?.renderAhead).toBe(playing);
  });

  it('tells where its output stands until the output moves again', () => {
    const clock = createNativeOutputClock(rate);
    clock.open(0);
    const reading = (frame: number, stand?: number) => {
      const nanos = frame * nanosPerFrame;
      return {
        type: 'clock' as const,
        frame,
        nanos,
        written: frame + delayFrames,
        readNanos: nanos,
        xruns: 0,
        bufferFrames: 2 * burst,
        burstFrames: burst,
        processed: false,
        stand,
      };
    };
    const told: (number | undefined)[] = [];
    const follow = (frame: number, stand?: number) => {
      clock.update(reading(frame, stand));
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
      told.map((stand) =>
        stand === undefined ? undefined : Math.round(stand * rate),
      ),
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
