import { type EngineSessionMachine } from '@musetric/transport';
import { type Store } from '../common/store.js';
import { type EngineState, isPlaying } from '../state.js';
import { type EngineCommandQueue } from './commandQueue.js';
import { type EnginePlayback } from './playback.js';

export type Press = {
  playback: EnginePlayback;
  pauses: number;
};

export const pressPlayback = (playback: EnginePlayback): Press => ({
  playback,
  pauses: playback.readPauses(),
});

export const playPressed = async (press: Press, playback: EnginePlayback) =>
  playback.play(playback === press.playback ? press.pauses : undefined);

export type PressRecord = (
  command: (press: Press) => Promise<void>,
) => Promise<void>;

export const createPressRecord =
  (
    queue: EngineCommandQueue,
    getEnginePlayback: () => EnginePlayback,
  ): PressRecord =>
  async (command) => {
    const press = pressPlayback(getEnginePlayback());
    return queue.run(async () => command(press));
  };

type Start = () => Promise<void>;

export type PressPlay = (
  command: (start: Start) => Promise<void>,
) => Promise<void>;

export type CreatePressPlayOptions = {
  store: Store<EngineState>;
  session: EngineSessionMachine;
  queue: EngineCommandQueue;
  revive: () => Promise<boolean>;
  wake: () => Promise<void>;
  getEnginePlayback: () => EnginePlayback;
};

export const createPressPlay = (options: CreatePressPlayOptions): PressPlay => {
  const { store, session, queue, revive, wake, getEnginePlayback } = options;

  const wakeOutput = async () => {
    try {
      await wake();
      return true;
    } catch (error) {
      console.error('The output did not wake for Play', error);
      store.update((state) => {
        state.outputClosed = true;
      });
      return false;
    }
  };

  const play = async (press: Press) => {
    if (!(await revive()) || !(await wakeOutput())) {
      return false;
    }
    return playPressed(press, getEnginePlayback());
  };

  return async (command) => {
    const press = pressPlayback(getEnginePlayback());

    const start = async () => {
      if (isPlaying(store.get())) {
        return;
      }

      session.beginPlay();
      try {
        if (await play(press)) {
          session.settlePlay();
        } else {
          session.failPlay();
        }
      } catch (error) {
        session.failPlay();
        throw error;
      }
    };

    return queue.run(async () => command(start));
  };
};
