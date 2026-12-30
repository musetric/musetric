import { type AudioDevice } from '@musetric/audio/recording';
import { describe, expect, it } from 'vitest';
import { type EnginePlayer } from '../index.js';
import {
  fakeTimeAndStorage,
  headphonesGone,
  listSettleMs,
  type LossStage,
  openLossStage,
  readLimitMs,
  speakersFirst,
  without,
} from './lossStage.fixtures.js';
import { flush } from './seam.fixtures.js';

describe('a command around the loss of an output that the browser names', () => {
  fakeTimeAndStorage();

  it('begins the take of a Record held for the answer when the list comes while it arms', async () => {
    const stage = await openLossStage();
    await stage.player.play();
    const late = Promise.withResolvers<AudioDevice[]>();
    stage.readDevices(async () => late.promise);
    const answered = stage.lose();
    const recording = stage.player.record(1);
    await stage.pass(listSettleMs + readLimitMs);
    await answered;
    expect(stage.store.get().take).toBe('arming');
    late.resolve(headphonesGone);
    await flush();
    stage.microphone.open();
    await stage.pass(0);
    await recording;
    expect(stage.store.get().audioDevices).toEqual(headphonesGone);
    expect(stage.store.get().take).toBe('recording');
  });

  it('begins the take of a Record held for the answer when the reset of a chosen output is slow', async () => {
    const stage = await openLossStage();
    await stage.chooseOutput('headphones');
    await stage.player.play();
    const slow = Promise.withResolvers<void>();
    stage.resetOutput(async () => slow.promise);
    const answered = stage.lose();
    const recording = stage.player.record(1);
    stage.list(headphonesGone);
    await stage.pass(listSettleMs + readLimitMs);
    await answered;
    expect(stage.store.get().take).toBe('arming');
    slow.resolve();
    await flush();
    stage.microphone.open();
    await stage.pass(0);
    await recording;
    expect(stage.store.get().take).toBe('recording');
  });

  it('tells that the take is not recorded when the list that came late has not its microphone', async () => {
    const stage = await openLossStage();
    await stage.chooseInput('microphone');
    await stage.player.play();
    const late = Promise.withResolvers<AudioDevice[]>();
    stage.readDevices(async () => late.promise);
    const answered = stage.lose();
    const recording = stage.player.record(1);
    await stage.pass(listSettleMs + readLimitMs);
    await answered;
    expect(stage.store.get().take).toBe('arming');
    late.resolve(headphonesGone);
    await flush();
    stage.microphone.open();
    await recording;
    expect(stage.store.get().take).toBe('none');
    expect(stage.store.get().takeRefusal).toBeUndefined();
    expect(stage.store.get().routeStop).toEqual({
      device: 'microphone',
      run: 'take',
      kept: false,
    });
  });

  it.each([
    ['Play', 'browser', 'playing'],
    ['Play', 'native', 'playing'],
    ['Record', 'browser', 'taking'],
    ['Record', 'native', 'taking'],
  ])(
    'keeps a %s that waits for a take to finish when another output is chosen, the engine %s',
    async (command, engine, session) => {
      const stage = await openLossStage(engine);
      await stage.record();
      const stopping = stage.player.stop();
      stage.microphone.open();
      const pressed =
        command === 'Play' ? stage.player.play() : stage.player.record(1);
      const chosen = stage.chooseOutput('speakers');
      expect(stage.store.get().session).toBe('stopping');
      await stopping;
      await chosen;
      await stage.pass(0);
      await pressed;
      expect(stage.store.get().session).toBe(session);
    },
  );

  it('keeps a Play that waits for a take to finish when another output takes over', async () => {
    const stage = await openLossStage();
    await stage.record();
    const stopping = stage.player.stop();
    const playing = stage.player.play();
    stage.list(speakersFirst);
    await stopping;
    await playing;
    expect(stage.store.get().audioDevices).toEqual(speakersFirst);
    expect(stage.store.get().session).toBe('playing');
  });

  it.each([
    ['nothing', async () => Promise.resolve(), undefined],
    ['a Play', async (player: EnginePlayer) => player.play(), undefined],
    ['a Record', async (player: EnginePlayer) => player.record(1), 'stopped'],
  ])(
    'keeps a stopped take whole at a loss with its outputs hidden and drops %s that waited for it',
    async (_waited, press, takeRefusal) => {
      const finishTake = async (lost: boolean) => {
        const stage = await openLossStage();
        stage.list([]);
        await flush();
        await stage.record();
        const stopping = stage.player.stop();
        stage.microphone.open();
        const pressed = press(stage.player);
        const answered = lost ? stage.lose() : undefined;
        await stopping;
        const saved = stage.host.slice(0, 2);
        const take = [stage.hostFrames(), stage.position.read(), saved];
        await answered;
        return { ...stage, pressed, take };
      };
      const whole = await finishTake(false);
      const stage = await finishTake(true);
      await stage.pressed;
      expect(stage.take).toEqual(whole.take);
      expect(stage.store.get().session).toBe('idle');
      expect(stage.store.get().takeRefusal).toBe(takeRefusal);
    },
  );

  it('tells that a Record pressed before the loss was told is not recorded', async () => {
    const stage = await openLossStage();
    await stage.player.play();
    const stopping = stage.player.stop();
    const recording = stage.player.record(1);
    const answered = stage.lose();
    stage.list(headphonesGone);
    await stopping;
    await stage.pass(listSettleMs);
    await answered;
    await recording;
    expect(stage.store.get().take).toBe('none');
    expect(stage.store.get().takeRefusal).toBe('stopped');
  });

  it('keeps a Play pressed after the list told of the loss while the reset is slow', async () => {
    const stage = await openLossStage();
    await stage.chooseOutput('headphones');
    await stage.player.play();
    const slow = Promise.withResolvers<void>();
    stage.resetOutput(async () => slow.promise);
    stage.list(headphonesGone);
    await flush();
    await stage.pass(0);
    expect(stage.store.get().session).toBe('idle');
    await stage.player.play();
    const answered = stage.lose();
    await stage.pass(listSettleMs + readLimitMs);
    await answered;
    expect(stage.store.get().session).toBe('playing');
    slow.resolve();
  });

  it.each([0, 100, 400])(
    'stops the song when the output chosen in it goes %d ms after the choice',
    async (afterMs) => {
      const stage = await openLossStage();
      stage.list(without());
      await flush();
      await stage.player.play();
      await stage.chooseOutput('usb');
      await stage.pass(afterMs);
      expect(stage.toWorklet).not.toContain('stop');
      const answered = stage.lose();
      stage.list(without('usb'));
      await stage.pass(listSettleMs);
      await answered;
      expect(stage.store.get().audioOutputDeviceId).toBeUndefined();
      expect(stage.store.get().session).toBe('idle');
    },
  );

  it('stops the song when the output chosen in it goes while the browser switches to it', async () => {
    const stage = await openLossStage();
    stage.list(without());
    await flush();
    await stage.player.play();
    const slow = Promise.withResolvers<void>();
    stage.resetOutput(async () => slow.promise);
    const chosen = stage.chooseOutput('usb');
    stage.list(without('usb'));
    slow.resolve();
    await chosen;
    const answered = stage.lose();
    await stage.pass(listSettleMs);
    await answered;
    expect(stage.store.get().session).toBe('idle');
  });

  it.each([
    [
      'another output is chosen',
      async (stage: LossStage) => stage.chooseOutput('usb'),
      'headphones',
      'usb',
    ],
    [
      'two are chosen in a row',
      async (stage: LossStage) => {
        const first = stage.chooseOutput('usb');
        await stage.chooseOutput('speakers');
        await first;
      },
      'usb',
      'speakers',
    ],
    [
      'the default is chosen again',
      async (stage: LossStage) => {
        await stage.chooseOutput('usb');
        await stage.chooseOutput(undefined);
      },
      'usb',
      'headphones',
    ],
    [
      'a choice fails',
      async (stage: LossStage) => {
        stage.resetOutput(async () => Promise.reject(new Error('No output')));
        await stage.chooseOutput('usb');
      },
      'usb',
      'headphones',
    ],
  ])(
    'follows only the output in use after %s',
    async (_after, choose, spare, used) => {
      const stage = await openLossStage();
      stage.list(without());
      await flush();
      await stage.player.play();
      await choose(stage);
      stage.list(without(spare));
      await stage.pass(listSettleMs);
      expect(stage.store.get().session).toBe('playing');
      const answered = stage.lose();
      stage.list(without(spare, used));
      await stage.pass(listSettleMs);
      await answered;
      expect(stage.store.get().session).toBe('idle');
    },
  );

  it('begins a take after a choice with no wait for a list, and the next list leaves it', async () => {
    const stage = await openLossStage();
    stage.readDevices(async () => new Promise(() => undefined));
    await stage.chooseOutput('speakers');
    await stage.record();
    stage.list(without());
    await stage.pass(0);
    expect(stage.store.get().take).toBe('recording');
    expect(stage.store.get().takeRefusal).toBeUndefined();
  });
});
