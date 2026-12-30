import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  openStage,
  quiet,
  silent,
  underNoise,
} from './voiceCalibration.fixtures.js';

const holder = vi.hoisted(() => ({ engine: {} }));
vi.mock('../../../../engine/engine.js', () => ({
  get engine() {
    return holder.engine;
  },
}));
const pageLog = vi.hoisted(() => ({ write: vi.fn() }));
vi.mock('../../../../log/pageLog.js', () => ({ pageLog }));

const open = async (state?: object) => openStage(holder, state);

describe('what a singing gives', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('goes on when nobody is heard and doubts only until a voice comes', async () => {
    const { calibration, read, player, singLive } = await open();
    await calibration.sing();
    singLive({ ...silent, seconds: 4 });
    expect(read().doubt).toBeUndefined();
    singLive({ ...silent, seconds: 7 });
    expect(read()).toMatchObject({ step: 'singing', doubt: 'silent' });
    singLive({ ...quiet, seconds: 8 });
    expect(read()).toMatchObject({ step: 'singing', doubt: undefined });
    expect(player.stop).not.toHaveBeenCalled();
  });

  it.each([-20, 0, 18, 45])(
    'finds the same number for one voice from %d dB',
    async (gainDb) => {
      const stage = await open({ voiceLevel: { gainDb } });
      const { calibration, readGain, readHandle, singLive, endTry } = stage;
      await calibration.sing();
      const level = readGain() - 42;
      for (let blocks = 1; blocks <= 20; blocks += 1) {
        singLive({ level, seconds: blocks / 10 });
      }
      expect(readHandle().markDb).toBeGreaterThan(17);
      expect(readHandle().markDb).toBeLessThan(27);
      await endTry({ level });
      expect(readGain()).toBeCloseTo(22, 1);
    },
  );

  it.each([
    ['little', { ...quiet, silentAfter: 1 }, 22],
    ['room', underNoise, 28],
    ['close', { level: -14, topDb: 10 }, 4],
  ])('sets what there is and advises: %s', async (advice, sung, gainDb) => {
    const { calibration, read, readGain, player, endTry } = await open();
    await calibration.sing();
    await endTry(sung);
    expect(read()).toMatchObject({ missed: undefined, heard: { advice } });
    expect(Math.abs(readGain() - gainDb)).toBeLessThan(1.5);
    expect(player.play).toHaveBeenCalledOnce();
  });

  it('notes how a singing ended and what it gave', async () => {
    const { calibration, endTry } = await open();
    await calibration.sing();
    calibration.stop();
    await endTry({ ...quiet, seconds: 2 });
    expect(pageLog.write.mock.calls).toEqual([
      [
        'microphone volume: Stop was pressed, it stood at 10.0 dB, 1.7 s of singing heard, found 22.0 dB, advice: little',
      ],
    ]);
  });

  it('sets nothing when there was no voice at all', async () => {
    const { calibration, store, read, readGain, player, endTry } = await open();
    await calibration.sing();
    await endTry(silent);
    expect(read()).toMatchObject({
      step: 'open',
      missed: 'silent',
      heard: undefined,
    });
    expect(readGain()).toBe(10);
    expect(player.play).not.toHaveBeenCalled();
    expect(store.getState().loopTries).toEqual([]);
  });
});
