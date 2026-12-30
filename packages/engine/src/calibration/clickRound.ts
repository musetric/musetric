import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type BeginRun, type RunOnRoute } from '../route/runs.js';
import { isPlaying } from '../state.js';
import { type CalibrationAudio, type RunningClickRound } from './audio.js';

export type ClickRoundOptions = {
  store: Store<EngineStoreState>;
  audio: CalibrationAudio;
  outputClock: Pick<EngineOutputClock, 'wake'>;
  sampleRate: number;
  begin: BeginRun;
  stopSong: () => Promise<void>;
};

export type EngineClickRound = {
  play: (leadSeconds: number) => Promise<void>;
  stop: () => void;
};

type OwnRound = { running?: RunningClickRound; onRoute?: RunOnRoute };

export const createClickRound = (
  options: ClickRoundOptions,
): EngineClickRound => {
  const { store, audio, outputClock, sampleRate, stopSong } = options;
  let own: OwnRound | undefined = undefined;

  const stop = () => {
    const { running, onRoute } = own ?? {};
    own = undefined;
    onRoute?.end();
    running?.release();
    store.update((state) => {
      state.clickRound = undefined;
    });
  };

  const readGap = (state: EngineStoreState) =>
    state.heardClick?.gapFrameCount ?? 0;

  store.subscribe(readGap, () => {
    if (own) {
      stop();
    }
  });
  store.subscribe(isPlaying, (playing) => {
    if (playing && own) {
      stop();
    }
  });

  return {
    play: async (leadSeconds) => {
      stop();
      const round: OwnRound = {};
      const isOwn = () => own === round;
      const fail = (error: unknown) => {
        console.error('The two clicks do not sound', error);
        if (isOwn()) {
          stop();
        }
      };
      own = round;
      round.onRoute = options.begin('clicks', { stop });
      store.update((state) => {
        state.clickRound = {};
      });
      try {
        await stopSong();
        await outputClock.wake();
        if (!isOwn()) {
          return;
        }
        const state = store.get();
        const running = await audio.startRound(
          {
            gapFrameCount: readGap(state),
            leadFrameCount: Math.round(leadSeconds * sampleRate),
            heard: state.heardClick?.recorded ?? false,
          },
          {
            roundBegan: () => {
              if (isOwn()) {
                store.update((draft) => {
                  draft.clickRound = { beganAtMs: performance.now() };
                });
              }
            },
            roundOver: () => {
              if (isOwn()) {
                stop();
              }
            },
            failed: fail,
          },
        );
        if (!isOwn()) {
          running.release();
          return;
        }
        round.running = running;
      } catch (error) {
        fail(error);
      }
    },
    stop,
  };
};
