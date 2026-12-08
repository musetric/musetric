import { describe, expect, it, vi } from 'vitest';
import {
  type EngineAudioSession,
  type EngineMicrophone,
} from '../engineAudioSession.js';
import { keepOutputWhileListening } from '../listeningOutput.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const createKeeper = () => {
  let keepers = 0;
  return {
    keepRunning: () => {
      keepers += 1;
      let kept = true;
      return () => {
        if (kept) {
          kept = false;
          keepers -= 1;
        }
      };
    },
    readKeepers: () => keepers,
  };
};

const createSession = (opening: () => Promise<EngineMicrophone>) => {
  const closeMicrophone = vi.fn();
  const session = fake<EngineAudioSession>({
    openMicrophone: opening,
    closeMicrophone,
  });
  return { session, closeMicrophone };
};

describe('output while listening', () => {
  it('keeps the output running from the opening of a microphone to its close', async () => {
    const keeper = createKeeper();
    const { session, closeMicrophone } = createSession(async () =>
      Promise.resolve(fake<EngineMicrophone>({})),
    );
    const listening = keepOutputWhileListening(session, keeper);
    const first = await listening.openMicrophone({});
    const second = await listening.openMicrophone({});
    expect(keeper.readKeepers()).toBe(2);

    listening.closeMicrophone(first);
    expect(keeper.readKeepers()).toBe(1);
    listening.closeMicrophone(first);
    expect(keeper.readKeepers()).toBe(1);
    listening.closeMicrophone(second);
    expect(keeper.readKeepers()).toBe(0);
    expect(closeMicrophone).toHaveBeenCalledTimes(3);
  });

  it('keeps the output running while a microphone opens, and lets it rest when the opening fails', async () => {
    const keeper = createKeeper();
    const denial = new Error('The microphone was denied');
    let answer: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const { session } = createSession(async () => {
      await answered;
      throw denial;
    });
    const listening = keepOutputWhileListening(session, keeper);
    const opening = listening.openMicrophone({});
    expect(keeper.readKeepers()).toBe(1);

    answer();
    await expect(opening).rejects.toBe(denial);
    expect(keeper.readKeepers()).toBe(0);
  });
});
