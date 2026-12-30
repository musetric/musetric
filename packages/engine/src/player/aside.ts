import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type EngineProject } from '../project/index.js';
import { type EngineRange } from '../protocol.cross.js';
import { forgetBrokenCalibration } from '../route/runs.js';
import { type SongAside } from '../state.js';
import { type EnginePlayerSettings } from './settings.js';
import { hideBrokenTake } from './unrecordedTake.js';

type SongSound = {
  volumes: EngineStoreState['trackVolumes'];
  metronomeEnabled: boolean;
  tempoRatio: number;
};

const plainSound: SongSound = {
  volumes: { lead: 1, backing: 1, instrumental: 1, recording: 1 },
  metronomeEnabled: false,
  tempoRatio: 1,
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

  const setSound = (sound: SongSound) => {
    const { volumes, metronomeEnabled, tempoRatio } = sound;
    settings.setTrackVolume('lead', volumes.lead);
    settings.setTrackVolume('backing', volumes.backing);
    settings.setTrackVolume('instrumental', volumes.instrumental);
    settings.setTrackVolume('recording', volumes.recording);
    settings.setMetronomeEnabled(metronomeEnabled);
    settings.setTempoRatio(tempoRatio);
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
      state.loopTryLoudness = undefined;
      state.songAside = undefined;
      hideBrokenTake(state);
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
      const { trackVolumes, metronomeEnabled, tempoRatio } = store.get();
      const frameIndex = options.readPosition();
      store.update((state) => {
        state.songAside = {
          range,
          rangeRepeat,
          loopTries,
          loopSelectedTryId,
          frameIndex,
        };
        state.soundAside = true;
        state.loopTries = [];
        state.loopSelectedTryId = undefined;
        hideBrokenTake(state);
        forgetBrokenCalibration(state);
      });
      getProject().selectLoopTry(undefined);
      setRange(undefined);
      setSound(plainSound);

      const putBack = () => {
        const { songAside } = store.get();
        if (songAside) {
          putSongBack(songAside);
        }
        setSound({
          volumes: trackVolumes,
          metronomeEnabled,
          tempoRatio: songAside ? tempoRatio : store.get().tempoRatio,
        });
        store.update((state) => {
          state.soundAside = false;
        });
        resolve();
      };
      return async () => stop().finally(putBack);
    },
  };
};
