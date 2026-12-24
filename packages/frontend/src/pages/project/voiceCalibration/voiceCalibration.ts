import { type api } from '@musetric/api';
import {
  createSongPieces,
  type EngineState,
  gainOfDb,
  hearLeadUnder,
  type HeardRun,
  judgeTakeLoudness,
  type SongPiece,
  type SongPieceSide,
} from '@musetric/engine';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { engine } from '../../../engine/engine.js';
import { getLoopTryPlan } from '../loop/loopTryPlan.js';
import { loopView } from '../loop/loopView.js';
import { getSongWords } from './songWords.js';

export type VoiceCalibrationStep = 'ask' | 'singing' | 'done' | 'silent';

export type VoiceListening = 'both' | 'you' | 'singer';

export type HeardPiece = {
  runs: HeardRun[];
  offsetDb: number;
  addedDb: number;
};

export type VoiceCalibrationState = {
  piece?: SongPiece;
  step: VoiceCalibrationStep;
  dragged: boolean;
  heard?: HeardPiece;
  listening: VoiceListening;
};

export type VoiceCalibrationSong = {
  projectId: number;
  subtitle: readonly api.subtitle.Segment[];
  lead: api.leadLoudness.get.Response;
  songGainDb: number;
};

export type VoiceCalibration = {
  store: StoreApi<VoiceCalibrationState>;
  open: () => () => void;
  goTo: (seconds: number) => void;
  goBeside: (side: SongPieceSide) => void;
  hasBeside: (side: SongPieceSide) => boolean;
  dragStart: (seconds: number) => void;
  dragEnd: (seconds: number) => void;
  dragOver: (fromSeconds: number, toSeconds: number) => void;
  drop: () => void;
  sing: () => Promise<void>;
  stop: () => void;
  again: () => void;
  listen: (listening: VoiceListening) => void;
};

const initialState: VoiceCalibrationState = {
  step: 'ask',
  dragged: false,
  listening: 'both',
};

let settled: Promise<void> = Promise.resolve();

const setMix = (stems: number, lead: number, recording: number) => {
  engine.player.setTrackVolume('instrumental', stems);
  engine.player.setTrackVolume('backing', stems);
  engine.player.setTrackVolume('lead', lead);
  engine.player.setTrackVolume('recording', recording);
};

const getLastTry = (state: EngineState) => state.loopTries.at(-1);

export const createVoiceCalibration = (
  song: VoiceCalibrationSong,
): VoiceCalibration | undefined => {
  const { projectId, subtitle, lead, songGainDb } = song;
  const pieces = createSongPieces(getSongWords(subtitle), lead);
  if (!pieces) {
    return undefined;
  }
  const { sampleRate } = engine.opened;
  const store = createStore<VoiceCalibrationState>()(() => initialState);

  const dropTry = () => {
    const loopTry = getLastTry(engine.store.get());
    if (loopTry) {
      engine.player.deleteTry(loopTry.id);
    }
  };

  const stopSong = () => {
    void engine.player.stop();
  };

  const isSinging = () =>
    store.getState().step === 'singing' ||
    engine.store.get().loopTryPhase !== undefined;

  const choose = (piece: SongPiece | undefined, dragged: boolean) => {
    if (!piece || isSinging()) {
      return;
    }
    if (store.getState().step !== 'ask') {
      stopSong();
    }
    dropTry();
    store.setState({ piece, dragged, step: 'ask', heard: undefined });
    const range = {
      fromFrame: Math.round(piece.fromSeconds * sampleRate),
      toFrame: Math.round(piece.toSeconds * sampleRate),
    };
    engine.player.setRange(range);
    if (!dragged) {
      loopView.follow(range);
      engine.player.seek(range.fromFrame, 'player');
    }
  };

  const mix = (listening: VoiceListening) => {
    const { heard } = store.getState();
    const voice = gainOfDb(heard?.addedDb ?? 0);
    const volumes: Record<VoiceListening, [number, number, number]> = {
      both: [1, 1, voice],
      you: [0, 0, voice],
      singer: [0, 1, 0],
    };
    setMix(...volumes[listening]);
  };

  const endSinging = () => {
    if (store.getState().step !== 'singing') {
      return;
    }
    stopSong();
    if (!getLastTry(engine.store.get())) {
      store.setState({ step: 'ask' });
    }
  };

  const hear = (state: EngineState) => {
    const { heardTake, voiceLevel } = state;
    if (
      store.getState().step !== 'singing' ||
      !heardTake ||
      heardTake.takeId !== getLastTry(state)?.id
    ) {
      return;
    }
    const { runs } = heardTake;
    const { offset } = judgeTakeLoudness(hearLeadUnder(runs, lead, songGainDb));
    if (!offset) {
      dropTry();
      store.setState({ step: 'silent' });
      return;
    }
    const { offsetDb } = offset;
    engine.voiceLevel.bringToSinger(offsetDb);
    const addedDb = engine.store.get().voiceLevel.gainDb - voiceLevel.gainDb;
    store.setState({
      step: 'done',
      heard: { runs, offsetDb, addedDb },
      listening: 'both',
    });
    mix('both');
  };

  return {
    store,
    open: () => {
      let closed = false;
      let putBack: (() => Promise<void>) | undefined = undefined;
      store.setState(initialState, true);
      const opened = settled.then(async () => {
        const seconds = engine.position.read() / sampleRate;
        putBack = await engine.player.setAside();
        if (!closed) {
          choose(pieces.startingWithLineAt(seconds), false);
        }
      });
      const unsubscribes = [
        engine.store.subscribe(
          (state) => state.loopTryPhase,
          (phase) => {
            if (phase === undefined) {
              endSinging();
            }
          },
        ),
        engine.store.subscribe(
          (state) => state.heardTake,
          () => {
            hear(engine.store.get());
          },
        ),
      ];
      return () => {
        closed = true;
        for (const unsubscribe of unsubscribes) {
          unsubscribe();
        }
        dropTry();
        settled = opened
          .then(async () => putBack?.())
          .then(() => {
            const { range } = engine.store.get();
            if (range) {
              loopView.follow(range);
            } else {
              loopView.leave();
            }
          })
          .catch((error: unknown) => {
            console.error('The song did not come back as it was', error);
          });
      };
    },
    goTo: (seconds) => {
      choose(pieces.startingWithLineAt(seconds), false);
    },
    goBeside: (side) => {
      const { piece } = store.getState();
      choose(piece && pieces.beside(piece, side), false);
    },
    hasBeside: (side) => {
      const { piece } = store.getState();
      return piece !== undefined && pieces.beside(piece, side) !== undefined;
    },
    dragStart: (seconds) => {
      const { piece } = store.getState();
      choose(piece && pieces.withStartAt(piece, seconds), true);
    },
    dragEnd: (seconds) => {
      const { piece } = store.getState();
      choose(piece && pieces.withEndAt(piece, seconds), true);
    },
    dragOver: (fromSeconds, toSeconds) => {
      choose(pieces.withEndAt(pieces.startingAt(fromSeconds), toSeconds), true);
    },
    drop: () => {
      choose(store.getState().piece, false);
    },
    sing: async () => {
      if (!(await engine.microphoneAccess.use()) || isSinging()) {
        return;
      }
      const plan = getLoopTryPlan({
        ...engine.store.get(),
        subtitle,
        sampleRate,
      });
      if (!plan) {
        return;
      }
      dropTry();
      store.setState({ step: 'singing', heard: undefined });
      setMix(1, 1, 1);
      try {
        await engine.player.recordTry(projectId, plan);
      } catch (error) {
        console.error('The piece was not recorded', error);
      }
      const { loopTryPhase } = engine.store.get();
      if (loopTryPhase === undefined) {
        endSinging();
      }
    },
    stop: () => {
      store.setState({ step: 'ask' });
      stopSong();
    },
    again: () => {
      choose(store.getState().piece, false);
    },
    listen: (listening) => {
      mix(listening);
      store.setState({ listening });
      void engine.player.playRange('cycle');
    },
  };
};
