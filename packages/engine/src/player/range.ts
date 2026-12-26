import { type Store } from '../common/store.js';
import { isLoopFixed, isTryRunning } from '../loopState.js';
import { type EngineStoreState } from '../ownState.js';
import { pullPlace } from '../places/placeWalk.js';
import { type EngineRange } from '../protocol.cross.js';
import {
  clampToRange,
  type EngineRangePlay,
  type EngineRangeRepeat,
  isPlaying,
} from '../state.js';
import { type PressPlay } from './pressPlay.js';

export type CreateEnginePlayerRangeOptions = {
  store: Store<EngineStoreState>;
  readPosition: () => number;
  seek: (frameIndex: number) => void;
  pressPlay: PressPlay;
  sendRange: () => void;
};

export type EnginePlayerRange = {
  setRange: (range: EngineRange | undefined) => void;
  playRange: (
    repeat: EngineRangeRepeat,
    play?: EngineRangePlay,
  ) => Promise<void>;
  replayRange: (play?: EngineRangePlay) => Promise<void>;
};

export const createEnginePlayerRange = (
  options: CreateEnginePlayerRangeOptions,
): EnginePlayerRange => {
  const { store, seek, pressPlay, sendRange } = options;

  const playRange = async (
    start: () => Promise<void>,
    repeat: EngineRangeRepeat,
    play?: EngineRangePlay,
  ) => {
    const { range, frameCount } = store.get();
    const playing = isPlaying(store.get());
    if (!range || !frameCount) {
      return;
    }
    store.update((draft) => {
      draft.rangeRepeat = repeat;
      draft.rangeStopFrame = play?.stopFrame;
    });
    seek(play?.startFrame ?? range.fromFrame);
    sendRange();
    if (!playing) {
      await start();
    }
  };

  const isFixed = () => {
    const state = store.get();
    return state.songAside ? isTryRunning(state) : isLoopFixed(state);
  };

  return {
    setRange: (range) => {
      if (range && isFixed()) {
        return;
      }
      const { range: before, songAside } = store.get();
      store.update((draft) => {
        draft.range = range;
        if (range && !songAside) {
          draft.placeWalk = pullPlace(draft.placeWalk, { before, range });
        }
        if (!range) {
          draft.rangeRepeat = 'cycle';
          draft.rangeStopFrame = undefined;
        }
      });
      const frameIndex = options.readPosition();
      if (range && clampToRange(frameIndex, range) !== frameIndex) {
        seek(range.fromFrame);
      }
      sendRange();
    },
    playRange: async (repeat, play) =>
      pressPlay(async (start) => playRange(start, repeat, play)),
    replayRange: async (play) =>
      pressPlay(async (start) => {
        const { rangeRepeat } = store.get();
        const playing = isPlaying(store.get());
        await playRange(start, playing ? rangeRepeat : 'once', play);
      }),
  };
};
