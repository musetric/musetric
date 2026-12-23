import { describe, expect, it } from 'vitest';
import {
  fakeTimeAndStorage,
  headphonesGone,
  listSettleMs,
  openLossStage,
  speakersFirst,
} from './lossStage.fixtures.js';

describe('a take the user stopped as its output goes', () => {
  fakeTimeAndStorage();

  it.each([
    ['Stop', 'goes', headphonesGone, 'idle'],
    ['Stop', 'gives way to another', speakersFirst, 'idle'],
    ['Stop recording', 'goes', headphonesGone, 'idle'],
    ['Stop recording', 'gives way to another', speakersFirst, 'playing'],
  ] as const)(
    'keeps a take whole after %s and tells nothing of its output that %s meanwhile',
    async (command, _change, listed, session) => {
      const finishTake = async (changed: boolean) => {
        const stage = await openLossStage();
        await stage.record();
        const stopping =
          command === 'Stop'
            ? stage.player.stop()
            : stage.player.stopRecording();
        const answered = changed ? stage.lose() : undefined;
        if (changed) {
          stage.list([...listed]);
        }
        await stopping;
        const take = [stage.hostFrames(), stage.host.slice(0, 2)];
        await stage.pass(listSettleMs);
        await answered;
        return { ...stage, take };
      };
      const whole = await finishTake(false);
      const stage = await finishTake(true);
      expect(stage.take).toEqual(whole.take);
      expect(stage.store.get().takeRefusal).toBeUndefined();
      expect(stage.store.get().session).toBe(session);
    },
  );
});
