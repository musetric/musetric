import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { type ReadonlyStore } from '../common/store.js';
import { type EngineProject } from '../project/index.js';
import { type EngineOpened } from '../protocol.cross.js';
import { type EngineState, isPlaying } from '../state.js';
import { type EnginePlayer } from './index.js';

export type StopWhenLeftOptions = {
  opened: Pick<EngineOpened, 'engine'>;
  store: ReadonlyStore<EngineState>;
  project: Pick<EngineProject, 'leavePage'>;
  player: Pick<EnginePlayer, 'stop' | 'leavePage'>;
  outputClock: Pick<EngineOutputClock, 'leave' | 'comeBack'>;
};

export const stopWhenLeft = (options: StopWhenLeftOptions): void => {
  const { opened, store, project, player, outputClock } = options;
  if (opened.engine !== 'browser') {
    return;
  }
  window.addEventListener('pagehide', () => {
    project.leavePage();
    if (isPlaying(store.get())) {
      void player.stop();
    }
    outputClock.leave();
    player.leavePage();
  });
  window.addEventListener('pageshow', outputClock.comeBack);
};
