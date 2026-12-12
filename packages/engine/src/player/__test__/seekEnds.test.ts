import { afterEach, describe, expect, it } from 'vitest';
import {
  createCursorStage,
  type CursorStage,
  songSeconds,
} from './cursor.fixtures.js';
import { rate } from './player.fixtures.js';
import { type StageEngineKind } from './stageEngine.fixtures.js';

const songEnd = songSeconds * rate;
const pastFrames = 3 * rate;
const engines: StageEngineKind[] = ['browser', 'native'];

describe.each(engines)(
  'a seek past the ends of the song in the %s engine',
  (engine) => {
    let opened: CursorStage | undefined = undefined;

    afterEach(() => {
      opened?.close();
      opened = undefined;
    });

    const openStage = async (): Promise<CursorStage> => {
      const stage = await createCursorStage({
        engine,
        burstFrames: 128,
        latencyFrames: 1024,
        tempo: 1,
      });
      opened = stage;
      return stage;
    };

    it.each([
      { name: 'start', target: -pastFrames, rest: 0 },
      { name: 'end', target: songEnd + pastFrames, rest: songEnd },
    ])('rests at the $name', async (songEdge) => {
      const { target, rest } = songEdge;
      const stage = await openStage();
      stage.player.seek(target, 'player');
      await stage.run(100);
      expect(stage.player.readHeardFrame()).toBe(rest);
      expect(stage.cursor.at(-1)?.frameIndex).toBe(rest);
    });

    it('sounds at once when it plays past the start', async () => {
      const stage = await openStage();
      await stage.settle(stage.player.play());
      await stage.run(400);
      stage.player.seek(-pastFrames, 'player');
      const before = stage.soundFrames();
      await stage.run(400);
      expect(stage.soundFrames() - before).toBeGreaterThan(0.3 * rate);
    });
  },
);
