import { afterEach, describe, expect, it } from 'vitest';
import {
  createCursorStage,
  type CursorStage,
  type DrawnCursor,
} from './cursor.fixtures.js';
import { rate } from './player.fixtures.js';

const latencyFrames = 2048;
const framesPerMs = rate / 1000;
const pageFrameMs = 16;

const readLast = (drawn: DrawnCursor[]): DrawnCursor => {
  const last = drawn.at(-1);
  if (!last) {
    throw new Error('Nothing is drawn');
  }
  return last;
};

const readFarthestBack = (drawn: DrawnCursor[]): number =>
  Math.min(
    0,
    ...drawn
      .slice(1)
      .map((at, index) => at.frameIndex - drawn[index].frameIndex),
  );

describe.each([128, 512])(
  'the cursor while the output stands in a song, %i frames a burst',
  (burstFrames) => {
    let opened: CursorStage | undefined = undefined;

    afterEach(() => {
      opened?.close();
      opened = undefined;
    });

    const playOverStand = async (
      standMs: number,
      shiftSeconds: number,
      outputBreakMs?: number,
    ) => {
      const stage = await createCursorStage({
        engine: 'browser',
        latencyFrames,
        burstFrames,
        tempo: 1,
        outputBreakMs,
      });
      opened = stage;
      await stage.settle(stage.player.play());
      await stage.run(1000);
      const before = {
        cursor: readLast(stage.cursor),
        spectrogram: readLast(stage.spectrogram),
      };
      stage.shiftClock(shiftSeconds);
      stage.standOutput(standMs);
      await stage.run(standMs + 600);
      const follow = (
        drawn: DrawnCursor[],
        start: DrawnCursor,
        lateFrames: number,
      ) => {
        const aheadMs = drawn
          .filter((at) => at.atMs > start.atMs)
          .map((at) => {
            const ms = at.atMs - start.atMs;
            const soundMs = Math.max(
              Math.min(ms, latencyFrames / framesPerMs),
              ms - standMs,
            );
            return (at.frameIndex - start.frameIndex) / framesPerMs - soundMs;
          });
        return {
          back: readFarthestBack(drawn),
          ahead: Math.max(...aheadMs) > lateFrames * pageFrameMs,
          behind: Math.min(...aheadMs) < -2 * pageFrameMs,
          apart: Math.abs(aheadMs.at(-1) ?? 0) > 1,
        };
      };
      return {
        cursor: follow(stage.cursor, before.cursor, 1),
        spectrogram: follow(stage.spectrogram, before.spectrogram, 2),
      };
    };

    const withSound = { back: 0, ahead: false, behind: false, apart: false };

    it.each([60, 110, 200, 400, 1000])(
      'stands with the sound for %i ms and goes on with it',
      async (standMs) => {
        expect(await playOverStand(standMs, 0)).toEqual({
          cursor: withSound,
          spectrogram: withSound,
        });
      },
    );

    it('does so when the line before the stand has an older offset', async () => {
      expect(await playOverStand(200, 0.0005)).toEqual({
        cursor: withSound,
        spectrogram: withSound,
      });
    });

    it('continues through a short stand that is not an output break', async () => {
      const stage = await createCursorStage({
        engine: 'browser',
        latencyFrames,
        burstFrames,
        tempo: 1,
        outputBreakMs: 40,
      });
      opened = stage;
      await stage.settle(stage.player.play());
      await stage.run(1000);
      const before = readLast(stage.cursor).frameIndex;
      stage.standOutput(20);
      await stage.run(600);
      expect(stage.playing()).toBe(true);
      expect(readLast(stage.cursor).frameIndex).toBeGreaterThan(before);
    });

    it('plays again after Stop during a stand', async () => {
      const stage = await createCursorStage({
        engine: 'browser',
        latencyFrames,
        burstFrames,
        tempo: 1,
        outputBreakMs: 40,
      });
      opened = stage;
      await stage.settle(stage.player.play());
      await stage.run(1000);
      stage.standOutput(1400);
      await stage.run(100);
      await stage.settle(stage.player.stop());
      const held = readLast(stage.cursor).frameIndex;
      await stage.settle(stage.player.play());
      stage.player.unmute();
      await stage.run(800);
      expect(stage.playing()).toBe(true);
      expect(readLast(stage.cursor).frameIndex).toBeGreaterThan(held);
    });

    it('does not run ahead and back when a broken output is muted and its messages are late', async () => {
      const stage = await createCursorStage({
        engine: 'browser',
        latencyFrames,
        burstFrames,
        tempo: 1,
        outputBreakMs: 40,
      });
      opened = stage;
      await stage.settle(stage.player.play());
      await stage.run(1000);
      stage.delayAnswers(300);
      const standAt = stage.now();
      stage.standOutput(1400);
      await stage.run(1900);
      const sound = stage.soundFrames();
      const during = stage.cursor.filter((at) => at.atMs >= standAt);
      expect(readFarthestBack(during)).toBe(0);
      await stage.run(200);
      expect(stage.soundFrames()).toBe(sound);
      stage.player.unmute();
      await stage.run(800);
      expect(stage.soundFrames()).toBeGreaterThan(sound);
      expect(
        readFarthestBack(stage.cursor.filter((at) => at.atMs >= standAt)),
      ).toBe(0);
    });
  },
);

describe.each([128, 256])(
  'the cursor while a native output stands untold, %i frames a burst',
  (burstFrames) => {
    let opened: CursorStage | undefined = undefined;

    afterEach(() => {
      opened?.close();
      opened = undefined;
    });

    const playOverStand = async (standMs: number, tellsStandMs: number) => {
      const stage = await createCursorStage({
        engine: 'native',
        latencyFrames,
        burstFrames,
        tellsStandMs,
        tempo: 1,
      });
      opened = stage;
      await stage.settle(stage.player.play());
      await stage.run(1000);
      const before = {
        cursor: readLast(stage.cursor),
        spectrogram: readLast(stage.spectrogram),
      };
      const stoodAtMs = stage.standOutput(standMs);
      await stage.run(standMs + 600);
      const follow = (
        drawn: DrawnCursor[],
        start: DrawnCursor,
        lateFrames: number,
      ) => {
        const soundsForMs = stoodAtMs - start.atMs;
        const aheadMs = drawn
          .filter((at) => at.atMs > start.atMs)
          .map((at) => {
            const ms = at.atMs - start.atMs;
            const soundMs = Math.max(Math.min(ms, soundsForMs), ms - standMs);
            return (at.frameIndex - start.frameIndex) / framesPerMs - soundMs;
          });
        return {
          back: readFarthestBack(drawn),
          ahead: Math.max(...aheadMs) > tellsStandMs + lateFrames * pageFrameMs,
          behind: Math.min(...aheadMs) < -2 * pageFrameMs,
          apart: Math.abs(aheadMs.at(-1) ?? 0) > 1,
        };
      };
      return {
        cursor: follow(stage.cursor, before.cursor, 1),
        spectrogram: follow(stage.spectrogram, before.spectrogram, 2),
      };
    };

    const withSound = { back: 0, ahead: false, behind: false, apart: false };

    it.each([
      [200, 0],
      [200, 40],
      [1000, 40],
    ])(
      'waits where the sound stood for %i ms when the engine tells it %i ms late, and goes on with it',
      async (standMs, tellsStandMs) => {
        expect(await playOverStand(standMs, tellsStandMs)).toEqual({
          cursor: withSound,
          spectrogram: withSound,
        });
      },
    );
  },
);
