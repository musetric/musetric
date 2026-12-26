import { type Store } from '../common/store.js';
import {
  clampToRange,
  clampToSong,
  type EngineState,
  isPlaying,
  isRecording,
} from '../state.js';
import { type EnginePlayback } from './playback.js';
import { type EnginePositionWriter } from './position.js';
import { type EngineSeekOrigin, type EngineSeeksWriter } from './seeks.js';

const heldRequestMs = 100;

export type EnginePlayerMoves = {
  seek: (frameIndex: number, origin: EngineSeekOrigin) => void;
  moveTo: (clock: number, origin: EngineSeekOrigin) => void;
  hold: () => () => void;
  openAt: (frameIndex: number, duration: number) => void;
};

export type CreateEnginePlayerMovesOptions = {
  store: Store<EngineState>;
  position: EnginePositionWriter;
  seeks: EngineSeeksWriter;
  requestTarget: (frameIndex: number) => void;
  cancelTry: () => void;
  getEnginePlayback: () => EnginePlayback;
};

export const createEnginePlayerMoves = (
  options: CreateEnginePlayerMovesOptions,
) => {
  const { store, position, seeks, requestTarget, getEnginePlayback } = options;
  let heldSeek: number | undefined = undefined;
  let heldRequest: ReturnType<typeof setTimeout> | undefined = undefined;
  let holds = 0;
  let opening = false;

  const setFrozen = (frozen: boolean) => {
    if (!frozen && heldSeek !== undefined) {
      if (heldRequest !== undefined) {
        clearTimeout(heldRequest);
        heldRequest = undefined;
        requestTarget(heldSeek);
      }
      getEnginePlayback().seek(heldSeek);
      heldSeek = undefined;
    }
    getEnginePlayback().setFrozen(frozen);
  };

  const moveTo = (frameIndex: number, origin: EngineSeekOrigin) => {
    position.write(frameIndex);
    seeks.push(position.read(), origin);
    clearTimeout(heldRequest);
    heldRequest = undefined;
    if (opening) {
      return;
    }
    if (store.get().frozen) {
      heldSeek = frameIndex;
      heldRequest = setTimeout(() => {
        heldRequest = undefined;
        requestTarget(frameIndex);
      }, heldRequestMs);
      return;
    }
    requestTarget(frameIndex);
    getEnginePlayback().seek(frameIndex);
  };

  const seek = (requestedFrameIndex: number, origin: EngineSeekOrigin) => {
    const { frameCount, range, loopTryPhase } = store.get();
    moveTo(
      clampToRange(clampToSong(requestedFrameIndex, frameCount), range),
      origin,
    );
    if (loopTryPhase !== undefined) {
      options.cancelTry();
    }
  };

  return {
    moveTo,
    settleOpening: () => {
      if (opening) {
        opening = false;
        moveTo(position.readClock(), 'player');
      }
    },
    dropOpening: () => {
      if (opening) {
        opening = false;
        position.write(0);
        store.update((state) => {
          state.duration = 0;
        });
      }
    },
    seek,
    openAt: (frameIndex: number, duration: number) => {
      opening = true;
      store.update((state) => {
        state.duration = duration;
      });
      moveTo(frameIndex, 'player');
    },
    hold: () => {
      holds += 1;
      if (holds === 1) {
        setFrozen(true);
        const state = store.get();
        if (isPlaying(state) && !isRecording(state)) {
          seek(position.read(), 'hold');
        }
      }
      let held = true;
      return () => {
        if (!held) {
          return;
        }
        held = false;
        holds -= 1;
        if (holds === 0) {
          setFrozen(false);
        }
      };
    },
  };
};
