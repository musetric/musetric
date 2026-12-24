import { type ReadonlyStore } from '../common/store.js';
import { type EngineProject } from '../project/index.js';
import { type EngineOpened } from '../protocol.cross.js';
import { type EngineState, isTakeArming } from '../state.js';
import { type EnginePlayer } from './index.js';

export type EndTakeWhenLeftOptions = {
  opened: Pick<EngineOpened, 'engine'>;
  store: ReadonlyStore<EngineState>;
  project: Pick<EngineProject, 'leavePage'>;
  player: Pick<EnginePlayer, 'stop'>;
};

export const endTakeWhenLeft = (options: EndTakeWhenLeftOptions): void => {
  const { opened, store, project, player } = options;
  if (opened.engine !== 'browser') {
    return;
  }
  window.addEventListener('pagehide', () => {
    project.leavePage();
    const state = store.get();
    if (isTakeArming(state) || state.take === 'recording') {
      void player.stop();
    }
  });
};
