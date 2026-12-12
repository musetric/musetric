import { afterEach, describe, expect, it } from 'vitest';
import {
  createCursorStage,
  type CursorStage,
  type DrawnCursor,
} from './cursor.fixtures.js';
import { blockSize, rate } from './player.fixtures.js';
import { type StageEngineKind } from './stageEngine.fixtures.js';

const latencyFrames = 1024;
const framesPerMs = rate / 1000;
const loop = { fromFrame: rate, toFrame: 2 * rate };
const loopLength = loop.toFrame - loop.fromFrame;
const readLimitMs = 3000;

type Output = { engine: StageEngineKind; burstFrames: number };

const outputs: Output[] = [
  { engine: 'browser', burstFrames: 128 },
  { engine: 'browser', burstFrames: 512 },
  { engine: 'native', burstFrames: 128 },
  { engine: 'native', burstFrames: 256 },
];

const readSteps = (drawn: DrawnCursor[]): number[] =>
  drawn.slice(1).map((at, index) => at.frameIndex - drawn[index].frameIndex);

const passTurn = (step: number): number =>
  step < -loopLength / 2 ? step + loopLength : step;

const readFarthestBack = (drawn: DrawnCursor[]): number =>
  Math.min(0, ...readSteps(drawn).map(passTurn));

const readLast = (drawn: DrawnCursor[]): number =>
  drawn.at(-1)?.frameIndex ?? 0;

describe.each(outputs)(
  'the cursor after a Stop in the $engine engine, $burstFrames frames a burst',
  (output) => {
    let opened: CursorStage | undefined = undefined;

    afterEach(() => {
      opened?.close();
      opened = undefined;
    });

    const openStage = async (tempo = 1): Promise<CursorStage> => {
      const stage = await createCursorStage({
        ...output,
        latencyFrames,
        tempo,
      });
      opened = stage;
      return stage;
    };

    const stop = async (stage: CursorStage) => {
      await stage.settle(stage.player.stop());
      await stage.run(200);
    };

    const expectRest = (stage: CursorStage, soundEnd: number) => {
      const { cursor, spectrogram } = stage;
      const rest = readLast(cursor);
      expect({
        cursorBack: readFarthestBack(cursor),
        spectrogramBack: readFarthestBack(spectrogram),
        spectrogramApart: readLast(spectrogram) - rest,
        pastSound: Math.max(0, rest - soundEnd),
        beforeSound: Math.max(0, soundEnd - blockSize - rest),
      }).toEqual({
        cursorBack: 0,
        spectrogramBack: 0,
        spectrogramApart: 0,
        pastSound: 0,
        beforeSound: 0,
      });
    };

    it.each([0, 5, 10, 15])(
      'takes no step back when a late frame meets a late answer, pressed %i ms into a frame',
      async (phaseMs) => {
        const stage = await openStage();
        await stage.settle(stage.player.play());
        await stage.run(400 + phaseMs);
        stage.delayAnswers(45);
        stage.blockPage(40);
        await stop(stage);
        expectRest(stage, stage.soundFrames());
      },
    );

    it.each([30, 50, 70, 90])(
      'rests where the sound ended when only the page is late, by %i ms',
      async (blockedMs) => {
        const stage = await openStage();
        await stage.settle(stage.player.play());
        await stage.run(400);
        stage.blockPage(blockedMs);
        await stop(stage);
        expectRest(stage, stage.soundFrames());
      },
    );

    it.each([1, 20, 60, 120])(
      'rests where the sound ended when the answer takes %i ms',
      async (answerMs) => {
        const stage = await openStage();
        await stage.settle(stage.player.play());
        await stage.run(400);
        stage.delayAnswers(answerMs);
        await stop(stage);
        expectRest(stage, stage.soundFrames());
      },
    );

    it('takes no step back at another tempo', async () => {
      const stage = await openStage(0.75);
      await stage.settle(stage.player.play());
      await stage.run(1000);
      stage.delayAnswers(60);
      await stop(stage);
      expect(readFarthestBack(stage.cursor)).toBe(0);
      expect(readFarthestBack(stage.spectrogram)).toBe(0);
      expect(readLast(stage.spectrogram)).toBe(readLast(stage.cursor));
    });

    it.each([4, 12, 20, 28])(
      'rests past the turn of a loop when pressed %i ms before it',
      async (beforeMs) => {
        const stage = await openStage();
        const startFrame = loop.toFrame - 0.4 * rate;
        stage.player.setRange(loop);
        stage.player.seek(startFrame, 'playhead');
        await stage.run(50);
        stage.cursor.length = 0;
        stage.spectrogram.length = 0;
        await stage.settle(stage.player.play());
        const limitMs = stage.now() + readLimitMs;
        while (
          stage.player.readHeardFrame() <
            loop.toFrame - beforeMs * framesPerMs &&
          stage.now() < limitMs
        ) {
          await stage.run(1);
        }
        stage.delayAnswers(45);
        await stop(stage);
        const ended = startFrame + stage.soundFrames();
        expectRest(stage, ended > loop.toFrame ? ended - loopLength : ended);
      },
    );

    it('follows a Play right after the Stop', async () => {
      const stage = await openStage();
      await stage.settle(stage.player.play());
      await stage.run(400);
      stage.delayAnswers(60);
      const stopped = stage.player.stop();
      const started = stage.player.play();
      await stage.settle(stopped);
      await stage.settle(started);
      await stage.run(400);
      const behind = stage.soundFrames() - readLast(stage.cursor);
      expect(readFarthestBack(stage.cursor)).toBe(0);
      expect(readFarthestBack(stage.spectrogram)).toBe(0);
      expect(behind).toBeLessThanOrEqual(latencyFrames + 20 * framesPerMs);
    });
  },
);
