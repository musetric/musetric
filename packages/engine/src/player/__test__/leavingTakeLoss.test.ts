import { describe, expect, it } from 'vitest';
import { type EnginePlayer } from '../index.js';
import { fakeTimeAndStorage, openLossStage } from './lossStage.fixtures.js';
import { rate } from './player.fixtures.js';
import { flush } from './seam.fixtures.js';

describe('a take on its way out at a loss with its outputs hidden', () => {
  fakeTimeAndStorage();

  it.each([
    ['Play', async (player: EnginePlayer) => player.play(), undefined],
    ['Record', async (player: EnginePlayer) => player.record(1), 'stopped'],
  ])(
    'drops a %s that waits for a cancelled Record at a loss with its outputs hidden',
    async (_command, press, takeRefusal) => {
      const stage = await openLossStage();
      stage.list([]);
      await flush();
      await stage.player.play();
      const recording = stage.player.record(1);
      await flush();
      const stopping = stage.player.stop();
      const pressed = press(stage.player);
      expect(stage.store.get().take).not.toBe('none');
      const answered = stage.lose();
      await stage.pass(0);
      stage.microphone.open();
      await stage.pass(0);
      await recording;
      await stopping;
      await answered;
      expect(stage.store.get().takeRefusal).toBe(takeRefusal);
      expect(stage.store.get().session).toBe('idle');
      await pressed;
    },
  );

  it.each([
    [
      'a take',
      async (player: EnginePlayer) => player.record(1),
      async (player: EnginePlayer) => player.stopRecording(),
    ],
    [
      'a try',
      async (player: EnginePlayer) => player.recordTry(1),
      async (player: EnginePlayer) => player.cancelTry(),
    ],
  ])(
    'stops the song that plays on while %s is finished at a loss with its outputs hidden',
    async (_take, start, finish) => {
      const finishTake = async (lost: boolean) => {
        const stage = await openLossStage();
        stage.list([]);
        await flush();
        stage.player.openLoop({ fromFrame: 0, toFrame: 4 * rate });
        stage.player.lockLoop();
        const starting = start(stage.player);
        await flush();
        stage.microphone.open();
        await starting;
        await stage.pass(0);
        const finishing = finish(stage.player);
        const answered = lost ? stage.lose() : undefined;
        await stage.pass(0);
        await finishing;
        await answered;
        const take = [stage.hostFrames(), stage.host];
        return { ...stage, take };
      };
      const whole = await finishTake(false);
      expect(whole.store.get().session).toBe('playing');
      const stage = await finishTake(true);
      expect(stage.take).toEqual(whole.take);
      expect(stage.store.get().session).toBe('idle');
    },
  );
});
