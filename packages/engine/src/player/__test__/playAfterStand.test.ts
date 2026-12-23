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
const toleranceMs = 2;
const shortStandMs = 64;
const lossMs = 320;

const readPlace = (drawn: DrawnCursor[]): number =>
  drawn.at(-1)?.frameIndex ?? 0;

const readFarthestBack = (drawn: DrawnCursor[]): number =>
  Math.min(
    0,
    ...drawn
      .slice(1)
      .map((at, index) => at.frameIndex - drawn[index].frameIndex),
  );

describe.each([128, 512])(
  'a Play after the output stood, %i frames a burst',
  (burstFrames) => {
    let opened: CursorStage | undefined = undefined;

    afterEach(() => {
      opened?.close();
      opened = undefined;
    });

    const openPlaying = async (answered: 'answered' | 'unanswered') => {
      const stage = await createCursorStage({
        engine: 'browser',
        latencyFrames,
        burstFrames,
        tempo: 1,
        outputBreakMs: 100,
        readDevices:
          answered === 'answered' ? async () => Promise.resolve([]) : undefined,
      });
      opened = stage;
      await stage.settle(stage.player.play());
      await stage.run(1000);
      return stage;
    };

    const readHeardMs = (stage: CursorStage) => stage.heardStartsMs.at(-1) ?? 0;

    const follow = (stage: CursorStage, sinceMs: number) =>
      [stage.cursor, stage.spectrogram].map((drawn) => {
        const place = readPlace(drawn.filter((at) => at.atMs <= sinceMs));
        const after = drawn.filter((at) => at.atMs > sinceMs);
        const aheadMs = after.map(
          (at) =>
            (at.frameIndex - place) / framesPerMs -
            Math.max(0, at.atMs - readHeardMs(stage)),
        );
        return {
          back: readFarthestBack(after),
          ahead: Math.max(...aheadMs) > toleranceMs,
          behind: Math.min(...aheadMs) < -toleranceMs,
        };
      });

    const withSound = { back: 0, ahead: false, behind: false };

    const readCard = (stage: CursorStage, sinceMs: number) =>
      stage.card
        .filter((told) => told.atMs >= sinceMs)
        .map((told) => ({ afterMs: told.atMs - sinceMs, moves: told.moves }));

    it.each([
      ['no stand', 0, 1],
      ['a short stand', shortStandMs, 1],
      ['a lost output', lossMs, 1],
      ['a lost output with late messages', lossMs, 60],
    ])(
      'starts with its sound when the Stop came after %s',
      async (_name, standMs, answerMs) => {
        const stage = await openPlaying('answered');
        const stoodAt = stage.now();
        stage.delayAnswers(answerMs);
        stage.standOutput(standMs);
        await stage.run(standMs + 2 * pageFrameMs);
        const held = readCard(stage, stoodAt);
        await stage.settle(stage.player.stop());
        stage.delayAnswers(1);
        await stage.run(500);
        const pressedAt = stage.now();
        await stage.settle(stage.player.play());
        await stage.run(1500);
        const heldLate = held.some(
          (told) => told.afterMs > latencyFrames / framesPerMs + pageFrameMs,
        );
        expect(held.map((told) => told.moves)).toEqual(standMs ? [false] : []);
        expect(heldLate).toBe(false);
        expect(readFarthestBack(stage.cursor)).toBe(0);
        expect(readCard(stage, pressedAt)).toEqual([
          { afterMs: 0, moves: true },
        ]);
        expect(readHeardMs(stage)).toBeGreaterThan(pressedAt);
        expect(follow(stage, pressedAt)).toEqual([withSound, withSound]);
      },
    );

    it('starts with its sound when the Stop came inside the stand', async () => {
      const stage = await openPlaying('answered');
      stage.standOutput(lossMs);
      await stage.run(100);
      await stage.settle(stage.player.stop());
      await stage.run(500);
      const pressedAt = stage.now();
      await stage.settle(stage.player.play());
      await stage.run(1500);
      expect(readFarthestBack(stage.cursor)).toBe(0);
      expect(readHeardMs(stage)).toBeGreaterThan(pressedAt);
      expect(follow(stage, pressedAt)).toEqual([withSound, withSound]);
    });

    it('waits for its sound when the Stop and the Play came inside the stand', async () => {
      const stage = await openPlaying('unanswered');
      stage.standOutput(lossMs);
      await stage.run(100);
      const pressedAt = stage.now();
      const place = readPlace(stage.cursor);
      const stopped = stage.player.stop();
      const started = stage.player.play();
      await stage.settle(stopped);
      await stage.settle(started);
      await stage.run(200);
      expect(readCard(stage, pressedAt)).toEqual([]);
      expect(readPlace(stage.cursor)).toBe(place);
      const unmutedAt = stage.now();
      stage.player.unmute();
      await stage.run(1500);
      const [told, ...rest] = readCard(stage, unmutedAt);
      expect(told.moves).toBe(true);
      expect(told.afterMs + pageFrameMs).toBeGreaterThanOrEqual(
        readHeardMs(stage) - unmutedAt,
      );
      expect(rest).toEqual([]);
      expect(readFarthestBack(stage.cursor)).toBe(0);
      expect(follow(stage, unmutedAt)).toMatchObject([
        { back: 0, ahead: false },
        { back: 0, ahead: false },
      ]);
    });
  },
);
