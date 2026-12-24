import { type Store } from '../common/store.js';
import { type EngineStoreState, type SongAside } from '../ownState.js';
import { type EngineProject } from '../project/index.js';
import { type EngineRange } from '../protocol.cross.js';
import { type EnginePlayerSettings } from './settings.js';

const fullVolumes: EngineStoreState['trackVolumes'] = {
  lead: 1,
  backing: 1,
  instrumental: 1,
  recording: 1,
};

export type EnginePlayerAside = {
  setAside: () => Promise<() => Promise<void>>;
};

export type CreateEnginePlayerAsideOptions = {
  store: Store<EngineStoreState>;
  settings: EnginePlayerSettings;
  getProject: () => EngineProject;
  readPosition: () => number;
  stop: () => Promise<void>;
  seek: (frameIndex: number) => void;
  setRange: (range: EngineRange | undefined) => void;
};

export const createEnginePlayerAside = (
  options: CreateEnginePlayerAsideOptions,
): EnginePlayerAside => {
  const { store, settings, getProject, stop, seek, setRange } = options;

  const mix = (
    volumes: EngineStoreState['trackVolumes'],
    metronomeEnabled: boolean,
  ) => {
    settings.setTrackVolume('lead', volumes.lead);
    settings.setTrackVolume('backing', volumes.backing);
    settings.setTrackVolume('instrumental', volumes.instrumental);
    settings.setTrackVolume('recording', volumes.recording);
    settings.setMetronomeEnabled(metronomeEnabled);
  };

  const putSongBack = (songAside: SongAside) => {
    for (const loopTry of store.get().loopTries) {
      getProject().deleteLoopTry(loopTry.id);
    }
    store.update((state) => {
      state.loopTries = [];
    });
    setRange(songAside.range);
    store.update((state) => {
      state.rangeRepeat = songAside.rangeRepeat;
      state.loopTries = songAside.loopTries;
      state.loopSelectedTryId = songAside.loopSelectedTryId;
      state.songAside = undefined;
    });
    getProject().selectLoopTry(songAside.loopSelectedTryId);
    seek(songAside.frameIndex);
  };

  let free: Promise<void> = Promise.resolve();

  return {
    setAside: async () => {
      const before = free;
      const { promise, resolve } = Promise.withResolvers<void>();
      free = promise;
      await before;
      await stop();
      const { range, rangeRepeat, loopTries, loopSelectedTryId } = store.get();
      const { trackVolumes, metronomeEnabled } = store.get();
      const frameIndex = options.readPosition();
      store.update((state) => {
        state.songAside = {
          range,
          rangeRepeat,
          loopTries,
          loopSelectedTryId,
          frameIndex,
        };
        state.loopTries = [];
        state.loopSelectedTryId = undefined;
      });
      getProject().selectLoopTry(undefined);
      setRange(undefined);
      mix(fullVolumes, false);

      const putBack = async () => {
        await stop();
        const { songAside } = store.get();
        if (songAside) {
          putSongBack(songAside);
        }
        mix(trackVolumes, metronomeEnabled);
      };
      return async () => putBack().finally(resolve);
    },
  };
};
