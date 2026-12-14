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

    const playOverStand = async (standMs: number, shiftSeconds: number) => {
      const stage = await createCursorStage({
        engine: 'browser',
        latencyFrames,
        burstFrames,
        tempo: 1,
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
  },
);
