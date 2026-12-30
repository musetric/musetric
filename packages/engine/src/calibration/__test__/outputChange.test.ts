import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createStage,
  expectBroken,
  tick,
  until,
} from './outputChange.fixtures.js';

describe('a calibration asked for before its microphone is there', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const askEarly = () => {
    const answer = Promise.withResolvers<void>();
    const ask = vi.fn(async () => answer.promise);
    const stage = createStage(undefined, ask);
    const close = stage.openPreview();
    return { stage, ask, answer, close, calibrated: stage.start() };
  };

  it('begins when the microphone opens', async () => {
    const { stage, ask, answer, calibrated } = askEarly();
    await tick();
    expect(stage.store.get().calibrating).toBe(false);

    answer.resolve();
    await until('the clicks', stage.clicks);
    expect(stage.store.get().calibrating).toBe(true);
    expect(ask).toHaveBeenCalledTimes(1);
    stage.finish();
    await expect(calibrated).resolves.toBe(true);
  });

  it('ends when the microphone does not open', async () => {
    const { stage, answer, calibrated } = askEarly();
    answer.reject(new Error('the device is gone'));

    await expect(calibrated).resolves.toBe(false);
    expect(stage.store.get().calibrationError).toBe('preview');
  });

  it('asks once more for a microphone that did not open', async () => {
    const answer = Promise.withResolvers<void>();
    const ask = vi
      .fn(async () => answer.promise)
      .mockRejectedValueOnce(new Error('another app holds the device'))
      .mockRejectedValueOnce(new Error('another app holds the device'));
    const stage = createStage(undefined, ask);
    stage.openPreview();
    await until(
      'the failure',
      () => stage.store.get().calibrationError === 'preview',
    );
    await expect(stage.start()).resolves.toBe(false);
    expect(stage.store.get().calibrationError).toBe('preview');

    const calibrated = stage.start();
    await tick();
    expect(ask).toHaveBeenCalledTimes(3);
    answer.resolve();
    await until('the clicks', stage.clicks);
    expect(ask).toHaveBeenCalledTimes(3);
    stage.finish();
    await expect(calibrated).resolves.toBe(true);
  });

  it('ends with its window while the question about the microphone stays open', async () => {
    const { stage, answer, close, calibrated } = askEarly();
    close();
    await expect(calibrated).resolves.toBe(false);

    stage.openPreview();
    answer.resolve();
    await until(
      'the next window',
      () => stage.store.get().inputLatencyFrameCount > 0,
    );
    expect(stage.clicks()).toBe(false);
    expect(stage.store.get().calibrationError).toBeUndefined();
  });
});

describe('a calibration that is stopped', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps nothing and says nothing', async () => {
    const stage = createStage();
    const { calibrated } = await stage.calibrate();
    stage.stop();
    await expect(calibrated).resolves.toBe(false);
    expect(stage.released()).toBe(true);
    expect(stage.store.get().calibrating).toBe(false);
    expect(stage.store.get().calibrationError).toBeUndefined();
    expect(stage.saved()).toEqual([]);
  });
});

describe('a calibration whose output changes', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps the delay of an output that stays', async () => {
    const stage = createStage();
    const { calibrated } = await stage.calibrate();
    stage.finish();
    await expect(calibrated).resolves.toBe(true);
    expect(stage.saved()).toEqual([
      'audioinput:microphone|audiooutput:speakers',
    ]);
    expect(stage.store.get().latencySource).toBe('calibrated');
  });

  it('stops at once and keeps nothing', async () => {
    const stage = createStage();
    const { calibrated } = await stage.calibrate();
    stage.switchOutput('headphones', true);
    await until('the stop', stage.released);
    stage.finish();
    await expect(calibrated).resolves.toBe(false);
    const state = stage.store.get();
    expectBroken(stage.store);
    expect(state.latencySource).toBe('estimated');
    expect(stage.saved()).toEqual([]);
  });

  it('keeps nothing when the page hears of the change only after the clicks', async () => {
    const stage = createStage();
    const { calibrated } = await stage.calibrate();
    stage.switchOutput('headphones', false);
    stage.finish();
    await expect(calibrated).resolves.toBe(false);
    expectBroken(stage.store);
    expect(stage.saved()).toEqual([]);
  });

  it('tells only the change of the output when its round trip moved with it', async () => {
    const stage = createStage();
    const { calibrated } = await stage.calibrate();
    stage.switchOutput('headphones', false);
    stage.moveRoundTrip();
    await tick();
    stage.fail();
    await expect(calibrated).resolves.toBe(false);
    expectBroken(stage.store);
    expect(stage.saved()).toEqual([]);
  });

  it('tells only the change of the output when its microphone was lost with it', async () => {
    const stage = createStage();
    const { calibrated } = await stage.calibrate();
    stage.switchOutput('headphones', true);
    stage.lose();
    await expect(calibrated).resolves.toBe(false);
    expectBroken(stage.store);
    expect(stage.saved()).toEqual([]);
  });

  it('tells only the change of the output when the clicks failed with it', async () => {
    const stage = createStage();
    const { calibrated } = await stage.calibrate();
    stage.switchOutput('headphones', false);
    stage.fail();
    await expect(calibrated).resolves.toBe(false);
    expectBroken(stage.store);
    expect(stage.saved()).toEqual([]);
  });
});

describe('a calibration that only begins when its output changes', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const wakeLate = () => {
    const woken = Promise.withResolvers<void>();
    const wakes = [Promise.resolve(), woken.promise];
    return { stage: createStage(async () => wakes.shift()), woken };
  };

  it('ends while its microphone opens', async () => {
    const answer = Promise.withResolvers<void>();
    const stage = createStage(undefined, async () => answer.promise);
    stage.openPreview();
    await tick();
    const calibrated = stage.start();
    stage.switchOutput('headphones', true);
    await expect(calibrated).resolves.toBe(false);
    expectBroken(stage.store);
    answer.resolve();
    await tick();
    expect(stage.clicks()).toBe(false);
    expect(stage.saved()).toEqual([]);
  });

  it('ends while its output wakes', async () => {
    const { stage, woken } = wakeLate();
    await stage.open();
    const calibrated = stage.start();
    await until('the wait', () => stage.store.get().calibrating);
    stage.switchOutput('headphones', true);
    await expect(calibrated).resolves.toBe(false);
    expectBroken(stage.store);
    woken.resolve();
    await tick();
    expect(stage.clicks()).toBe(false);
    expect(stage.saved()).toEqual([]);
  });

  it('ends its check clicks before they sound', async () => {
    const { stage, woken } = wakeLate();
    await stage.open();
    stage.playClicks(0);
    await tick();
    stage.switchOutput('headphones', true);
    await until('the stop', () => stage.store.get().routeStop !== undefined);
    expect(stage.store.get().routeStop).toEqual({
      device: 'output',
      run: 'clicks',
    });
    expect(stage.store.get().clickRound).toBeUndefined();
    woken.resolve();
    await tick();
    expect(stage.startRound).not.toHaveBeenCalled();
  });
});

describe('a calibration whose output does not wake', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('ends, stays ended when the output wakes later, and runs again', async () => {
    const woken = Promise.withResolvers<void>();
    const wakes = [Promise.resolve(), woken.promise];
    const stage = createStage(async () => wakes.shift());
    await stage.open();
    vi.useFakeTimers();

    const first = stage.start();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(stage.store.get().calibrating).toBe(true);
    await vi.advanceTimersByTimeAsync(4_000);
    await expect(first).resolves.toBe(false);
    const ended = stage.store.get();
    expect(ended.calibrating).toBe(false);
    expect(ended.calibrationError).toBe('calibration');
    expect(stage.saved()).toEqual([]);

    woken.resolve();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(stage.clicks()).toBe(false);
    expect(stage.store.get()).toBe(ended);

    const second = stage.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(stage.clicks()).toBe(true);
    stage.finish();
    await expect(second).resolves.toBe(true);
    expect(stage.store.get().latencySource).toBe('calibrated');
  });
});
