import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { clampToRange, clampToSong, isPlaying, isRecording } from '../state.js';
import { type EnginePlayback } from './playback.js';
import { type EnginePositionWriter } from './position.js';
import { type EngineSeekOrigin, type EngineSeeksWriter } from './seeks.js';

const heldRequestMs = 100;

export type EngineHold = {
  glide: (end: number | undefined) => void;
  release: () => void;
};

type Glide = {
  origin: EngineSeekOrigin;
  end: number;
  owner: object;
};

export type EngineHolds = {
  hold: (origin: EngineSeekOrigin) => EngineHold;
  meet: () => void;
  seek: (frameIndex: number, origin: EngineSeekOrigin) => void;
};

export type CreateEngineHoldsOptions = {
  store: Store<EngineStoreState>;
  position: EnginePositionWriter;
  seeks: EngineSeeksWriter;
  getEnginePlayback: () => EnginePlayback;
  requestTarget: (frameIndex: number) => void;
};

export const createEngineHolds = (
  options: CreateEngineHoldsOptions,
): EngineHolds => {
  const { store, position, seeks, getEnginePlayback, requestTarget } = options;
  let heldSeek: number | undefined = undefined;
  let heldRequest: ReturnType<typeof setTimeout> | undefined = undefined;
  let holds = 0;
  let glide: Glide | undefined = undefined;
  let meeting: Glide | undefined = undefined;

  const moveTo = (frameIndex: number, origin: EngineSeekOrigin) => {
    position.write(frameIndex);
    seeks.push(frameIndex, origin);
    clearTimeout(heldRequest);
    heldRequest = undefined;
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

  const endMeeting = () => {
    meeting = undefined;
    const playback = getEnginePlayback();
    playback.lead(0);
    const shown = playback.readShownFrame();
    if (shown !== undefined) {
      position.write(shown);
    }
  };

  const holdAgain = () => {
    if (!meeting) {
      return;
    }
    meeting = undefined;
    const playback = getEnginePlayback();
    playback.setFrozen(true);
    moveTo(position.read(), 'hold');
    playback.lead(0);
  };

  const setFrozen = (frozen: boolean) => {
    const playback = getEnginePlayback();
    if (!frozen) {
      glide = undefined;
      if (meeting) {
        endMeeting();
      }
    }
    if (!frozen && heldSeek !== undefined) {
      if (heldRequest !== undefined) {
        clearTimeout(heldRequest);
        heldRequest = undefined;
        requestTarget(heldSeek);
      }
      playback.seek(heldSeek);
      heldSeek = undefined;
    }
    store.update((draft) => {
      draft.frozen = frozen;
    });
    playback.setFrozen(frozen);
  };

  return {
    hold: (origin) => {
      holdAgain();
      holds += 1;
      if (holds === 1) {
        setFrozen(true);
        const state = store.get();
        if (isPlaying(state) && !isRecording(state)) {
          moveTo(position.read(), 'hold');
        }
      }
      const owner = {};
      let held = true;
      return {
        glide: (end) => {
          if (!held) {
            return;
          }
          if (end !== undefined) {
            glide = { origin, end, owner };
            return;
          }
          if (glide?.owner === owner) {
            glide = undefined;
            holdAgain();
          }
        },
        release: () => {
          if (!held) {
            return;
          }
          held = false;
          if (glide?.owner === owner) {
            glide = undefined;
          }
          holds -= 1;
          if (holds === 0) {
            setFrozen(false);
          }
        },
      };
    },
    meet: () => {
      if (!glide || holds !== 1 || meeting) {
        return;
      }
      const { frameCount, range } = store.get();
      const end = clampToRange(clampToSong(glide.end, frameCount), range);
      meeting = { ...glide, end };
      clearTimeout(heldRequest);
      heldRequest = undefined;
      heldSeek = undefined;
      const playback = getEnginePlayback();
      playback.lead(position.read() - end);
      requestTarget(end);
      playback.seek(end);
      playback.setFrozen(false);
    },
    seek: (frameIndex, origin) => {
      if (meeting) {
        if (origin === meeting.origin) {
          const playback = getEnginePlayback();
          playback.lead(frameIndex - meeting.end);
          position.write(playback.readShownFrame() ?? frameIndex);
          return;
        }
        holdAgain();
      }
      moveTo(frameIndex, origin);
    },
  };
};
