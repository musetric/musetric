import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOutputBreak } from '../outputBreak.worklet.js';
import {
  blockSize,
  burstCenters,
  burstLength,
  createHarness,
  noise,
  rate,
  type RecordedPiece,
  settle,
  timingTolerance,
} from './player.fixtures.js';

const quantumMs = (1000 * blockSize) / rate;

describe('a break of the output', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const createCalls = (breakMs = 150) => {
    const observe = createOutputBreak(rate, breakMs);
    let clockMs = Date.now();
    const pass = (ms: number) => {
      clockMs += ms;
      vi.setSystemTime(clockMs);
    };
    const call = (count: number, stepMs: number) => {
      let breaks = 0;
      for (let index = 0; index < count; index += 1) {
        breaks += Number(typeof observe(blockSize) === 'number');
        pass(stepMs);
      }
      return breaks;
    };
    return { call, pass, observe: () => observe(blockSize) };
  };

  it('is told once, at the first call after the output stood', () => {
    const calls = createCalls();
    expect(calls.call(1000, quantumMs)).toBe(0);
    expect(calls.observe()).toBeUndefined();
    const lastMs = Date.now();
    calls.pass(160);
    expect(calls.observe()).toBe(lastMs);
    expect(calls.call(1000, quantumMs)).toBe(0);
  });

  it('is not a short wait, as a late call or another output that was ready', () => {
    const calls = createCalls();
    calls.call(1000, quantumMs);
    calls.pass(120);
    expect(calls.call(1000, quantumMs)).toBe(0);
  });

  it('is told after a shorter wait where the limit is lower', () => {
    const calls = createCalls(40);
    calls.call(1000, quantumMs);
    calls.pass(34);
    expect(calls.call(1000, quantumMs)).toBe(0);
    calls.pass(47);
    expect(calls.call(1000, quantumMs)).toBe(1);
  });

  it('is not the first call, nor the first one after the computer slept', () => {
    const calls = createCalls();
    expect(calls.call(1000, quantumMs)).toBe(0);
    calls.pass(60_000);
    expect(calls.call(1000, quantumMs)).toBe(0);
  });

  it('is not a large buffer, which asks for its frames at once', () => {
    const calls = createCalls();
    for (let buffer = 0; buffer < 50; buffer += 1) {
      expect(calls.call(64, 0)).toBe(0);
      calls.pass(64 * quantumMs);
    }
  });

  it('is told after an output that came a second late and caught up', () => {
    const calls = createCalls(40);
    calls.call(1, 1001);
    calls.call(344, 0.1);
    expect(calls.call(1000, quantumMs)).toBe(0);
    calls.pass(75);
    expect(calls.call(1000, quantumMs)).toBe(1);
  });

  it('is told two seconds after the clock was set back, and not at that', () => {
    const calls = createCalls();
    calls.call(1000, quantumMs);
    calls.pass(-3_600_000);
    expect(calls.call(Math.ceil(2100 / quantumMs), quantumMs)).toBe(0);
    calls.pass(160);
    expect(calls.call(1000, quantumMs)).toBe(1);
  });

  it('is told after ten seconds of an output that runs faster than the clock', () => {
    const calls = createCalls();
    calls.call((10 * rate) / blockSize, quantumMs * 0.98);
    calls.pass(260);
    expect(calls.call(1, quantumMs)).toBe(1);
  });
});

describe('the player at a break of its output', () => {
  const songStart = 2 * rate;
  const brokeAtMs = 1_000_000;

  const noisePiece: RecordedPiece = {
    songStartFrame: songStart,
    tempo: 1,
    transpose: 0,
    octave: 0,
    samples: noise(4 * rate),
  };

  const open = async (pieces = [noisePiece]) => {
    let broke = false;
    const harness = await createHarness(pieces, [], () => {
      const told = broke;
      broke = false;
      return told ? brokeAtMs : undefined;
    });
    const breaks: number[] = [];
    harness.player.bindHandlers({
      booted: () => undefined,
      outputBroke: (message) => {
        breaks.push(message.sinceMs);
      },
      outputReady: () => undefined,
      recordingFlushed: () => undefined,
      measured: () => undefined,
      setPlaying: () => undefined,
      recordingPassStarted: () => undefined,
      recordingPassEnded: () => undefined,
      loopTurned: () => undefined,
      mounted: () => undefined,
      failed: () => undefined,
      outputClosed: () => undefined,
    });
    harness.player.methods.seek({
      command: 0,
      frameIndex: songStart,
      revision: 1,
    });
    await settle();
    const silence = new Float32Array(blockSize);
    const listen = (quanta: number) => {
      const heard = new Float32Array(quanta * blockSize);
      for (let index = 0; index < quanta; index += 1) {
        heard.set(harness.process(silence), index * blockSize);
      }
      return heard;
    };
    const loudest = (quanta: number) =>
      listen(quanta).reduce(
        (peak, sample) => Math.max(peak, Math.abs(sample)),
        0,
      );
    return {
      breaks,
      listen,
      breakOutput: () => {
        broke = true;
      },
      loudest,
      play: async (command: number) => {
        harness.player.methods.play({
          command,
          revision: 1,
          pauses: 0,
          latencyFrameCount: 0,
          inputLatencyFrameCount: 0,
        });
        await settle();
      },
      stop: async (command: number) => {
        harness.player.methods.stop({
          command,
          revision: 1,
          frameIndex: songStart,
        });
        await settle();
      },
      unmute: async () => {
        harness.player.methods.unmute();
        await settle();
      },
    };
  };

  it('is silent from the first frame after it and sounds again once told to', async () => {
    const player = await open();
    await player.play(1);
    expect(player.loudest(100)).toBeGreaterThan(0.1);
    player.breakOutput();
    expect(player.loudest(50)).toBe(0);
    await settle();
    expect(player.breaks).toEqual([brokeAtMs]);
    await player.unmute();
    expect(player.loudest(50)).toBeGreaterThan(0.1);
  });

  it('holds the place of the song while it is silent and goes on from there', async () => {
    const player = await open([]);
    await player.play(1);
    const playedQuanta = Math.round((0.25 * rate) / blockSize);
    player.listen(playedQuanta);
    player.breakOutput();
    expect(player.loudest(Math.round((0.3 * rate) / blockSize))).toBe(0);
    await player.unmute();
    const [first] = burstCenters(player.listen(Math.ceil(rate / blockSize)));
    const nextBurst = songStart + 0.5 * rate;
    const resumedAt = songStart + playedQuanta * blockSize;
    expect(
      Math.abs(first - (nextBurst - resumedAt + burstLength / 2)),
    ).toBeLessThan(timingTolerance);
  });

  it('is silent after a Stop and a Play until the loss is answered', async () => {
    const player = await open();
    await player.play(1);
    player.loudest(100);
    player.breakOutput();
    player.loudest(1);
    await player.stop(2);
    expect(player.loudest(100)).toBe(0);
    await player.play(3);
    expect(player.loudest(100)).toBe(0);
    await player.stop(4);
    await player.unmute();
    expect(player.loudest(100)).toBe(0);
    await player.play(5);
    expect(player.loudest(100)).toBeGreaterThan(0.1);
  });

  it('gives nothing of a stop that came while the output stood', async () => {
    const player = await open();
    await player.play(1);
    player.loudest(100);
    await player.stop(2);
    player.breakOutput();
    expect(player.loudest(1)).toBe(0);
    await settle();
    expect(player.breaks).toEqual([brokeAtMs]);
    await player.unmute();
    expect(player.loudest(100)).toBe(0);
    await player.play(3);
    expect(player.loudest(100)).toBeGreaterThan(0.1);
  });

  it('tells nothing of an output that stood before the song played', async () => {
    const player = await open();
    player.loudest(10);
    player.breakOutput();
    player.loudest(1);
    await player.play(1);
    expect(player.loudest(100)).toBeGreaterThan(0.1);
    expect(player.breaks).toEqual([]);
  });
});
