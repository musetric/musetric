import { type EngineSessionMachine } from '@musetric/transport';
import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { type Store } from '../common/store.js';
import { type EngineState, isPlaying } from '../state.js';
import { type EngineCommandQueue } from './commandQueue.js';
import { type StartWatch, wakeOutput } from './outputWake.js';
import { type EnginePlayback } from './playback.js';

export type Press = {
  playback: EnginePlayback;
  pauses: number;
};

export const pressPlayback = (playback: EnginePlayback): Press => ({
  playback,
  pauses: playback.readPauses(),
});

export const playPressed = async (
  press: Press,
  playback: EnginePlayback,
  watch: StartWatch,
) =>
  playback.play(watch, playback === press.playback ? press.pauses : undefined);

export type PressRecord = (
  command: (press: Press) => Promise<void>,
) => Promise<void>;

export const createPressRecord =
  (
    queue: EngineCommandQueue,
    getEnginePlayback: () => EnginePlayback,
    lost: () => void,
  ): PressRecord =>
  async (command) => {
    const press = pressPlayback(getEnginePlayback());
    return queue.runStart(async () => command(press), lost);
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
  watchStart: () => StartWatch;
  outputClock: Pick<EngineOutputClock, 'wake'>;
  getEnginePlayback: () => EnginePlayback;
};

export const createPressPlay = (options: CreatePressPlayOptions): PressPlay => {
  const { store, session, queue, revive, outputClock, getEnginePlayback } =
    options;

  const play = async (press: Press, watch: StartWatch) => {
    const { stopped, isWanted } = watch;
    if (!(await revive()) || !isWanted()) {
      return false;
    }
    const waking = wakeOutput(store, outputClock, isWanted);
    if (!(await Promise.race([waking, stopped]))) {
      return false;
    }
    return playPressed(press, getEnginePlayback(), watch);
  };

  return async (command) => {
    const press = pressPlayback(getEnginePlayback());

    const start = async (watch: StartWatch) => {
      if (isPlaying(store.get())) {
        return;
      }

      session.beginPlay();
      try {
        if (await play(press, watch)) {
          session.settlePlay();
        } else {
          session.failPlay();
        }
      } catch (error) {
        session.failPlay();
        throw error;
      }
    };

    return queue.runStart(async () => {
      const watch = options.watchStart();
      return command(async () => start(watch));
    });
  };
};
