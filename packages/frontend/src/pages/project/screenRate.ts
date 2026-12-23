import { type EngineState, isPlaying } from '@musetric/engine';
import { engine } from '../../engine/engine.js';

const isFollowingPlayback = (
  state: Pick<EngineState, 'transport' | 'frozen'>,
) => isPlaying(state) && !state.frozen;

type ScreenWindow = Window & {
  MusetricScreen?: { followPlayback: (following: boolean) => void };
};

export const followScreenRate = (): (() => void) => {
  const target: ScreenWindow = window;
  const bridge = target.MusetricScreen;
  if (!bridge) {
    return () => undefined;
  }
  const follow = () => {
    bridge.followPlayback(isFollowingPlayback(engine.store.get()));
  };
  const leave = () => {
    bridge.followPlayback(false);
  };
  follow();
  const unsubscribe = engine.store.subscribe(isFollowingPlayback, follow);
  window.addEventListener('pagehide', leave);
  return () => {
    window.removeEventListener('pagehide', leave);
    unsubscribe();
    leave();
  };
};
