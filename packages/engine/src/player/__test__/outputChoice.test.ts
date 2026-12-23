import { describe, expect, it } from 'vitest';
import {
  fakeTimeAndStorage,
  type LossStage,
  openLossStage,
  without,
} from './lossStage.fixtures.js';
import { flush } from './seam.fixtures.js';

const countWatches = (store: LossStage['store']) => {
  const { subscribe } = store;
  let watches = 0;
  store.subscribe = (selector, callback) => {
    watches += 1;
    const unsubscribe = subscribe(selector, callback);
    return () => {
      watches -= 1;
      unsubscribe();
    };
  };
  return () => watches;
};

const holdSwitches = (stage: LossStage) => {
  let used: string | undefined = undefined;
  const held: { deviceId?: string; done: PromiseWithResolvers<void> }[] = [];
  stage.resetOutput(async (deviceId) => {
    const done = Promise.withResolvers<void>();
    held.push({ deviceId, done });
    return done.promise;
  });
  return {
    used: () => used,
    end: async (order: 'oldest first' | 'newest first', failed?: string) => {
      for (;;) {
        await flush();
        const next = order === 'oldest first' ? held.shift() : held.pop();
        if (!next) {
          return;
        }
        if (failed !== undefined && next.deviceId === failed) {
          next.done.reject(new Error('No output'));
        } else {
          used = next.deviceId;
          next.done.resolve();
        }
      }
    },
  };
};

describe('a command while the browser switches to a chosen output', () => {
  fakeTimeAndStorage();

  it.each([
    ['the previous one again', ['usb', undefined]],
    ['a second one', ['usb', 'speakers']],
    ['a second one, then the previous one', ['usb', 'speakers', undefined]],
    ['a second one, then the first', ['usb', 'speakers', 'usb']],
  ])(
    'uses the last output chosen while the browser still switches: %s',
    async (_last, choices) => {
      const chosen = choices.at(-1);
      for (const order of ['oldest first', 'newest first'] as const) {
        for (const failed of [undefined, 'usb'].filter(
          (deviceId) => !deviceId || deviceId !== chosen,
        )) {
          const stage = await openLossStage();
          stage.list(without());
          await flush();
          await stage.player.play();
          const switches = holdSwitches(stage);
          const settled = choices.map(stage.chooseOutput);
          await switches.end(order, failed);
          await Promise.all(settled);
          expect(switches.used()).toBe(chosen);
          expect(stage.store.get().audioOutputDeviceId).toBe(chosen);
          expect(stage.store.get().calibrationError).toBeUndefined();
          expect(stage.store.get().session).toBe('playing');
          expect(stage.toWorklet).not.toContain('stop');
        }
      }
    },
  );

  it.each([
    ['the chosen output', undefined, 'usb'],
    ['the default output when the switch fails', 'usb', undefined],
  ])(
    'uses %s when the one used before it goes while the browser switches',
    async (_used, failed, used) => {
      const stage = await openLossStage();
      stage.list(without());
      await stage.chooseOutput('headphones');
      const switches = holdSwitches(stage);
      const chosen = stage.chooseOutput('usb');
      stage.list(without('headphones'));
      await switches.end('oldest first', failed);
      await chosen;
      expect(switches.used()).toBe(used);
      expect(stage.store.get().audioOutputDeviceId).toBe(used);
    },
  );

  it.each([
    ['browser', 'after', undefined],
    ['browser', 'before', undefined],
    ['browser', 'after', 'usb'],
    ['native', 'after', undefined],
  ])(
    'records a take pressed while the output still switches, the engine %s, its microphone open %s the switch, failed %s',
    async (engine, opened, failed) => {
      const used = failed ? undefined : 'usb';
      const stage = await openLossStage(engine === 'native');
      stage.list(without());
      await flush();
      const switches = holdSwitches(stage);
      const chosen = stage.chooseOutput('usb');
      const recording = stage.player.record(1);
      if (opened === 'before') {
        stage.microphone.open();
      }
      await stage.pass(0);
      expect(stage.store.get().take).toBe('arming');
      await switches.end('oldest first', failed);
      await chosen;
      stage.microphone.open();
      await stage.pass(0);
      expect(stage.store.get().takeRefusal).toBeUndefined();
      expect(stage.store.get().take).toBe('recording');
      await recording;
      expect(stage.store.get().audioOutputDeviceId).toBe(used);
    },
  );

  it('cancels at a Stop a Record that waits for the output to switch and leaves nothing of it', async () => {
    const stage = await openLossStage();
    const switches = holdSwitches(stage);
    const chosen = stage.chooseOutput('speakers');
    const readWatches = countWatches(stage.store);
    for (let press = 0; press < 3; press += 1) {
      const recording = stage.player.record(1);
      await flush();
      const stopping = stage.player.stop();
      stage.microphone.open();
      await stopping;
      await recording;
      expect(stage.store.get().session).toBe('idle');
      expect(stage.store.get().take).toBe('none');
      expect(stage.store.get().takeRefusal).toBeUndefined();
    }
    expect(readWatches()).toBe(0);
    await switches.end('oldest first');
    await chosen;
    expect(stage.store.get().audioOutputDeviceId).toBe('speakers');
  });
});
