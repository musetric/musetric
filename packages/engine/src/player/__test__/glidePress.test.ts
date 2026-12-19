import { afterEach, describe, expect, it } from 'vitest';
import {
  createCursorStage,
  type CursorStage,
  type DrawnCursor,
} from './cursor.fixtures.js';
import { rate } from './player.fixtures.js';
import { type StageEngineKind } from './stageEngine.fixtures.js';

const latencyFrames = 1024;
const framesPerMs = rate / 1000;
const pageFrameMs = 16;
const glideFrames = 40;
const glideTimeConstant = 12;
const glideLength = 2 * rate;
const pressFrame = 9;
const switchFrames = 3;
const largestStep = 0.25 * rate;

const engines: StageEngineKind[] = ['browser', 'native'];

const readGlide = (from: number) => {
  const at = (frame: number) =>
    Math.round(
      from +
        (glideLength * (1 - Math.exp(-frame / glideTimeConstant))) /
          (1 - Math.exp(-glideFrames / glideTimeConstant)),
    );
  return { at, end: at(glideFrames) };
};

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
  'Play and Stop while the views glide in the %s engine',
  (engine) => {
    let opened: CursorStage | undefined = undefined;

    afterEach(() => {
      opened?.close();
      opened = undefined;
    });

    const openStage = async () => {
      const stage = await createCursorStage({
        engine,
        burstFrames: 128,
        latencyFrames,
        tempo: 1,
      });
      opened = stage;
      stage.player.seek(rate, 'player');
      await stage.run(100);
      return stage;
    };

    const glide = async (stage: CursorStage, press: () => Promise<unknown>) => {
      const { at, end } = readGlide(readLast(stage.cursor));
      stage.cursor.length = 0;
      stage.spectrogram.length = 0;
      const release = stage.player.hold();
      let pressed: Promise<unknown> | undefined = undefined;
      let switched = false;
      let soundAtPress = 0;
      for (let frame = 1; frame <= glideFrames; frame += 1) {
        stage.player.seek(at(frame), 'spectrogramVisualization');
        if (frame === pressFrame) {
          soundAtPress = stage.soundFrames();
          pressed = press();
        }
        await stage.run(pageFrameMs);
        if (frame === pressFrame + switchFrames) {
          switched = stage.playing();
        }
      }
      const soundedWhileGliding = stage.soundFrames() - soundAtPress;
      const soundAtEnd = stage.soundFrames();
      const glided = new Set(
        Array.from({ length: glideFrames }, (_, index) => at(index + 1)),
      );
      const offGlide = (drawn: DrawnCursor[]) =>
        drawn.filter((shown) => !glided.has(shown.frameIndex)).length;
      const offWhileGliding = {
        cursor: offGlide(stage.cursor),
        spectrogram: offGlide(stage.spectrogram.slice(1)),
      };
      release();
      if (pressed) {
        await stage.settle(pressed.then(() => undefined));
      }
      const released = stage.cursor.length;
      await stage.run(500);
      return {
        end,
        switched,
        soundedWhileGliding,
        offWhileGliding,
        soundedAfter: stage.soundFrames() - soundAtEnd,
        afterRelease: stage.cursor.slice(released),
      };
    };

    it('plays at once, sounds nothing until the glide ends, then sounds from where it stopped', async () => {
      const stage = await openStage();
      const {
        end,
        switched,
        soundedWhileGliding,
        offWhileGliding,
        soundedAfter,
      } = await glide(stage, async () => stage.player.play());
      expect({
        switched,
        soundedWhileGliding,
        offWhileGliding,
        sounds: soundedAfter > 0,
        cursor: readWay(stage.cursor),
        spectrogram: readWay(stage.spectrogram),
        cursorBehindSound:
          Math.abs(end + soundedAfter - readLast(stage.cursor)) <=
          latencyFrames + 20 * framesPerMs,
      }).toEqual({
        switched: true,
        soundedWhileGliding: 0,
        offWhileGliding: { cursor: 0, spectrogram: 0 },
        sounds: true,
        cursor: { back: 0, jump: false },
        spectrogram: { back: 0, jump: false },
        cursorBehindSound: true,
      });
    });

    it('stops at once and stays where the glide stops', async () => {
      const stage = await openStage();
      await stage.settle(stage.player.play());
      await stage.run(300);
      const {
        end,
        switched,
        soundedWhileGliding,
        offWhileGliding,
        soundedAfter,
        afterRelease,
      } = await glide(stage, async () => stage.player.stop());
      expect({
        switched,
        soundedWhileGliding,
        offWhileGliding,
        soundedAfter,
        cursor: readWay(stage.cursor),
        spectrogram: readWay(stage.spectrogram),
        standsAtEnd: afterRelease.every((drawn) => drawn.frameIndex === end),
      }).toEqual({
        switched: false,
        soundedWhileGliding: 0,
        offWhileGliding: { cursor: 0, spectrogram: 0 },
        soundedAfter: 0,
        cursor: { back: 0, jump: false },
        spectrogram: { back: 0, jump: false },
        standsAtEnd: true,
      });
    });
  },
);
