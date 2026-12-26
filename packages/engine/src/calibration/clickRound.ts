import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { isPlaying } from '../state.js';
import { type CalibrationAudio, type RunningClickRound } from './audio.js';

export type ClickRoundOptions = {
  store: Store<EngineStoreState>;
  audio: CalibrationAudio;
  outputClock: Pick<EngineOutputClock, 'wake'>;
  sampleRate: number;
  stopSong: () => Promise<void>;
};

export type EngineClickRound = {
  play: (leadSeconds: number) => Promise<void>;
  stop: () => void;
};

type OwnRound = { running?: RunningClickRound };

export const createClickRound = (
  options: ClickRoundOptions,
): EngineClickRound => {
  const { store, audio, outputClock, sampleRate, stopSong } = options;
  let own: OwnRound | undefined = undefined;

  const stop = () => {
    const { running } = own ?? {};
    own = undefined;
    running?.release();
    store.update((state) => {
      state.clickRound = undefined;
    });
  };

  const readGap = (state: EngineStoreState) =>
    state.heardClick?.gapFrameCount ?? 0;

  store.subscribe(readGap, (gapFrameCount) => {
    own?.running?.lay(gapFrameCount);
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
        console.error('The clicks do not go round', error);
        if (isOwn()) {
          stop();
        }
      };
      own = round;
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
        const gapFrameCount = readGap(state);
        const running = await audio.startRound(
          {
            gapFrameCount,
            leadFrameCount: Math.round(leadSeconds * sampleRate),
            heard: state.heardClick?.recorded ?? false,
          },
          {
            beat: (beat) => {
              if (isOwn()) {
                store.update((draft) => {
                  draft.clickRound = {
                    beat: { index: beat.index, atMs: performance.now() },
                  };
                });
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
        if (readGap(store.get()) !== gapFrameCount) {
          running.lay(readGap(store.get()));
        }
      } catch (error) {
        fail(error);
      }
    },
    stop,
  };
};
