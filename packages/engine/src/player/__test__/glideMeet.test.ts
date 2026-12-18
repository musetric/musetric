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
const pageFrameMs = 16;
const glideFrames = 40;
const glideTimeConstant = 12;
const pressFrame = 9;
const endFrame = 3 * rate;
const largestStep = 0.25 * rate;

const engines: StageEngineKind[] = ['browser', 'native'];

const glideAt = (frame: number) =>
  Math.round(
    rate +
      ((endFrame - rate) * (1 - Math.exp(-frame / glideTimeConstant))) /
        (1 - Math.exp(-glideFrames / glideTimeConstant)),
  );

const readSteps = (drawn: DrawnCursor[]): number[] =>
  drawn.slice(1).map((at, index) => at.frameIndex - drawn[index].frameIndex);

const readLast = (drawn: DrawnCursor[]): number =>
  drawn.at(-1)?.frameIndex ?? 0;

const readWay = (drawn: DrawnCursor[]) => {
  const steps = readSteps(drawn);
  return {
    back: Math.min(0, ...steps),
    jump: Math.max(0, ...steps) > largestStep,
  };
};

describe.each(engines)(
  'a Play while the views glide in the %s engine',
  (engine) => {
    let opened: CursorStage | undefined = undefined;

    afterEach(() => {
      opened?.close();
      opened = undefined;
    });

    const openGlide = async () => {
      const stage = await createCursorStage({
        engine,
        burstFrames: 128,
        latencyFrames,
        tempo: 1,
      });
      opened = stage;
      stage.player.seek(rate, 'player');
      await stage.run(100);
      stage.cursor.length = 0;
      stage.spectrogram.length = 0;
      const hold = stage.player.hold('spectrogramVisualization');
      hold.glide(endFrame);
      return { stage, hold };
    };

    it('sounds at once from where the glide heads, and the views meet it', async () => {
      const { stage, hold } = await openGlide();
      let playing: Promise<void> | undefined = undefined;
      for (let frame = 1; frame <= glideFrames; frame += 1) {
        stage.player.seek(glideAt(frame), 'spectrogramVisualization');
        if (frame === pressFrame) {
          playing = stage.player.play();
        }
        await stage.run(pageFrameMs);
      }
      const soundedWhileGliding = stage.soundFrames();
      hold.release();
      if (playing) {
        await stage.settle(playing);
      }
      await stage.run(500);
      const heard = endFrame + stage.soundFrames();
      expect({
        soundedWhileGliding: soundedWhileGliding > 0,
        cursor: readWay(stage.cursor),
        spectrogram: readWay(stage.spectrogram),
        cursorBehindSound:
          Math.abs(heard - readLast(stage.cursor)) <=
          latencyFrames + 20 * framesPerMs,
        spectrogramApart:
          Math.abs(readLast(stage.spectrogram) - readLast(stage.cursor)) <=
          blockSize,
      }).toEqual({
        soundedWhileGliding: true,
        cursor: { back: 0, jump: false },
        spectrogram: { back: 0, jump: false },
        cursorBehindSound: true,
        spectrogramApart: true,
      });
    });

    it('holds the song where the view is when a press stops the glide', async () => {
      const { stage, hold } = await openGlide();
      let playing: Promise<void> | undefined = undefined;
      for (let frame = 1; frame <= glideFrames / 2; frame += 1) {
        stage.player.seek(glideAt(frame), 'spectrogramVisualization');
        if (frame === pressFrame) {
          playing = stage.player.play();
        }
        await stage.run(pageFrameMs);
      }
      const pressed = readLast(stage.cursor);
      hold.glide(undefined);
      await stage.run(50);
      const holding = readLast(stage.cursor);
      await stage.run(250);
      const held = readLast(stage.cursor);
      hold.release();
      if (playing) {
        await stage.settle(playing);
      }
      await stage.run(500);
      expect({
        stood: held - holding,
        nearPress: Math.abs(holding - pressed) <= pageFrameMs * 2 * framesPerMs,
        cursor: readWay(stage.cursor),
        spectrogram: readWay(stage.spectrogram),
        playsOn: readLast(stage.cursor) > held,
      }).toEqual({
        stood: 0,
        nearPress: true,
        cursor: { back: 0, jump: false },
        spectrogram: { back: 0, jump: false },
        playsOn: true,
      });
    });
  },
);
