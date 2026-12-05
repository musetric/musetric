import { type EngineSessionMachine } from '@musetric/transport';
import { type Store } from '../common/store.js';
import { type EngineState, isPlaying } from '../state.js';
import { type EngineCommandQueue } from './commandQueue.js';
import { type EnginePlayback } from './playback.js';

type Start = () => Promise<void>;

export type PressPlay = (
  command: (start: Start) => Promise<void>,
) => Promise<void>;

export type CreatePressPlayOptions = {
  store: Store<EngineState>;
  session: EngineSessionMachine;
  queue: EngineCommandQueue;
  revive: () => Promise<boolean>;
  getEnginePlayback: () => EnginePlayback;
};

export const createPressPlay = (options: CreatePressPlayOptions): PressPlay => {
  const { store, session, queue, revive, getEnginePlayback } = options;

  const play = async (pressed: EnginePlayback, pauses: number) => {
    if (!(await revive())) {
      return false;
    }
    const playback = getEnginePlayback();
    return playback.play(playback === pressed ? pauses : undefined);
  };

  return async (command) => {
    const pressed = getEnginePlayback();
    const pauses = pressed.readPauses();

    const start = async () => {
      if (isPlaying(store.get())) {
        return;
      }

      session.beginPlay();
      try {
        if (await play(pressed, pauses)) {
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
