import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { type EngineAudioSession } from '../audioSession/engineAudioSession.js';
import { applyInputLatencyEstimate } from '../calibration/estimate.js';
import { watchSungTake } from '../calibration/sungTake.js';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type EngineProject } from '../project/index.js';
import { type EngineRouteRuns } from '../route/index.js';
import { whenOutputChosen } from '../route/outputChosen.js';
import {
  getActiveRecording,
  getInputShareFrameCount,
  getRecordingLatencyFrameCount,
  isPlaying,
} from '../state.js';
import { takeHeadroomDb, writtenGainOf } from '../voiceLevel/level.js';
import { type AudioThreadInput } from './input.js';
import { settleLoopTry } from './loopTry.js';
import { type EnginePlayback } from './playback.js';
import { type EnginePosition } from './position.js';
import { playPressed } from './pressPlay.js';
import { type EngineSeeks, watchPlace } from './seeks.js';
import {
  closeTakeMicrophone,
  isStopRequested,
  prepareTakeMicrophone,
} from './takeMicrophone.js';
import {
  isTakeSung,
  keepSungPass,
  openTakeSession,
  type RecordingSession,
  type TakeRequest,
} from './takeSession.js';
import { tellUnrecordedTake } from './unrecordedTake.js';

export type EngineRecorder = {
  isCurrentTake: (takeId: string) => boolean;
  isStoppedByRoute: () => boolean;
  record: (request: TakeRequest) => Promise<boolean>;
  cancel: () => void;
  stop: () => Promise<void>;
  finish: () => Promise<void>;
  handlePassStarted: () => void;
  handlePassEnded: (complete: boolean) => void;
};

export type CreateEngineRecorderOptions = {
  input: AudioThreadInput;
  sampleRate: number;
  outputClock: EngineOutputClock;
  audioSession: EngineAudioSession;
  route: EngineRouteRuns;
  store: Store<EngineStoreState>;
  position: EnginePosition;
  seeks: EngineSeeks;
  endTake: () => void;
  moveTo: (frameIndex: number) => void;
  getProject: () => EngineProject;
  getEnginePlayback: () => EnginePlayback;
};

export const createEngineRecorder = (
  options: CreateEngineRecorderOptions,
): EngineRecorder => {
  const { input, outputClock, audioSession, store, getProject } = options;
  const { route, position, getEnginePlayback, seeks } = options;
  let currentSession: RecordingSession | undefined = undefined;

  const requestStop = (session: RecordingSession) => {
    if (!session.stoppedItself) {
      session.onRoute.end();
    }
    session.stopRequested = true;
    session.stopped.resolve();
  };

  const settleTry = async (session: RecordingSession) => {
    if (!session.pass) {
      return;
    }
    const keep = session.passKept && !session.isDropped();
    const kept = await settleLoopTry({
      store,
      project: getProject(),
      settled: session.started,
      keep,
      tempoRatio: session.tempoRatio,
    });
    session.onRoute.settleSung(kept);
  };

  const cleanupSession = (session: RecordingSession) => {
    session.onRoute.end();
    session.connected?.disconnect();
    session.connected = undefined;
    session.unsubscribeRecordingGain?.();
    session.unsubscribeRecordingGain = undefined;
    session.unsubscribePlayback?.();
    session.unsubscribePlayback = undefined;
    closeTakeMicrophone(audioSession, session);
  };

  const finishTake = async (session: RecordingSession) => {
    const finish = session.finishTake;
    session.finishTake = undefined;
    await finish?.();
  };

  const failSession = (session: RecordingSession) => {
    void finishTake(session).then(async () => settleTry(session));
    cleanupSession(session);
    if (currentSession === session) {
      currentSession = undefined;
    }
  };

  const stopInitializedSession = async (
    session: RecordingSession,
    keepPlaying: boolean,
  ) => {
    if (keepPlaying) {
      await finishTake(session);
      return;
    }

    const frameIndex = await getEnginePlayback().stop();
    const isPlaceKept = watchPlace(seeks, getEnginePlayback().watchPlay());
    keepSungPass(session, store.get(), frameIndex);
    if (isTakeSung(session, frameIndex)) {
      session.onRoute.settleSung(true);
    }

    if (!session.started) {
      return;
    }

    await finishTake(session);
    keepSungPass(session, store.get(), frameIndex);
    if (!isPlaceKept()) {
      return;
    }
    if (session.pass && frameIndex < session.pass.fromFrame) {
      options.moveTo(session.pass.fromFrame);
    } else {
      getEnginePlayback().seek(frameIndex);
    }
  };

  const stopSession = async (
    session: RecordingSession,
    keepPlaying: boolean,
  ) => {
    requestStop(session);
    try {
      try {
        await session.initializePromise;
      } catch (error) {
        console.error('Failed to initialize recording', error);
      }

      if (currentSession !== session) {
        return;
      }

      await stopInitializedSession(session, keepPlaying);
    } finally {
      cleanupSession(session);
      if (currentSession === session) {
        currentSession = undefined;
      }
      await settleTry(session);
      options.endTake();
    }
  };

  const requestSessionStop = async (
    session: RecordingSession,
    keepPlaying: boolean,
  ) => {
    session.playsOn ??= keepPlaying;
    session.stopPromise ??= stopSession(session, keepPlaying).finally(() => {
      session.stopPromise = undefined;
    });
    await session.stopPromise;
  };

  const finishIfUnplayed = async (session: RecordingSession) => {
    if (!getEnginePlayback().readPlaying()) {
      await finishTake(session);
      if (!isStopRequested(session)) {
        tellUnrecordedTake(store, 'stopped');
      }
      await settleTry(session);
      session.started = false;
    }
  };

  const initializeSession = async (session: RecordingSession) => {
    let unwatchLevel: (() => void) | undefined = undefined;
    try {
      const opened = await prepareTakeMicrophone({
        store,
        audioSession,
        outputClock,
        holder: session,
      });
      if (!opened) {
        return;
      }
      const { microphone, devices } = opened;
      applyInputLatencyEstimate(store, {
        sampleRate: options.sampleRate,
        microphone,
        devices,
        sendLatency: () => {
          getEnginePlayback().sendLatency();
        },
      });
      if (isStopRequested(session)) {
        return;
      }

      unwatchLevel = store.subscribe(
        (current) => current.voiceLevel.gainDb,
        () => {
          if (!session.started && !isStopRequested(session)) {
            requestStop(session);
            tellUnrecordedTake(store, 'unstarted');
          }
        },
      );
      const state = store.get();
      const keepSung = watchSungTake(store, options.sampleRate, session);
      const connected = input.connect(
        microphone,
        writtenGainOf(state.voiceLevel.gainDb),
      );
      session.connected = connected;
      await Promise.race([connected.ready, session.stopped.promise]);
      if (isStopRequested(session)) {
        return;
      }
      const frameIndex = position.readClock();
      const finish = await input.startTake(
        {
          takeId: session.takeId,
          projectId: session.projectId,
          recordingId: getActiveRecording(state)?.id,
          sampleRate: options.sampleRate,
          frameCount: state.frameCount ?? 0,
          frameIndex,
          revision: seeks.read().revision,
          latencyFrameCount: getRecordingLatencyFrameCount(state),
          inputLatencyFrameCount: getInputShareFrameCount(state),
          tempo: state.tempoRatio,
          transpose: state.transposeSemitones,
          octave: state.voiceOctave,
          gainDb: takeHeadroomDb,
          pass: session.pass !== undefined,
          withoutSong: session.pass?.withoutSong,
        },
        {
          project: getProject(),
          playback: getEnginePlayback(),
          followMicrophone: (failed) => {
            void microphone.whenLost?.().then(async () => {
              if (!(await session.onRoute.askStopped())) {
                failed();
              }
            });
          },
        },
      );
      session.finishTake = keepSung(finish);
      session.started = true;
      session.startFrame = frameIndex;
      if (isStopRequested(session)) {
        await finishTake(session);
        session.started = false;
        return;
      }

      session.unsubscribePlayback = store.subscribe(isPlaying, (playing) => {
        if (!playing && currentSession === session) {
          session.stoppedItself = store.get().session !== 'stopping';
          void requestSessionStop(session, false);
        }
      });
      session.unsubscribeRecordingGain = store.subscribe(
        (current) => writtenGainOf(current.voiceLevel.gainDb),
        connected.setGain,
      );

      if (session.startPlayback) {
        await playPressed(session.startPlayback, getEnginePlayback(), {
          stopped: session.stopped.promise,
          isWanted: () => !isStopRequested(session),
        });
      }
      await finishIfUnplayed(session);
    } catch (error) {
      failSession(session);
      if (!isStopRequested(session)) {
        tellUnrecordedTake(store, 'unstarted');
      }
      throw error;
    } finally {
      unwatchLevel?.();
    }
  };

  const beginSession = async (session: RecordingSession) => {
    await whenOutputChosen(store, session.stopped.promise);
    if (!isStopRequested(session)) {
      await initializeSession(session);
    }
  };

  const openSession = (request: TakeRequest) =>
    openTakeSession(request, {
      store,
      begin: route.begin,
      isSounding: () => getEnginePlayback().readPlaying(),
      readClock: position.readClock,
    });

  const endCurrentTake = async (keepPlaying: boolean) => {
    if (currentSession) {
      await requestSessionStop(currentSession, keepPlaying);
    } else {
      options.endTake();
    }
  };

  const stopTake = async () => {
    if (!currentSession || currentSession.playsOn) {
      await getEnginePlayback().stop();
    }
    await endCurrentTake(false);
  };

  const ref: EngineRecorder = {
    isCurrentTake: (takeId) => currentSession?.takeId === takeId,
    isStoppedByRoute: () => currentSession?.onRoute.isStopped() ?? false,
    record: async (request) => {
      if (currentSession) {
        const running = currentSession;
        await running.initializePromise;
        return running.started;
      }
      const session = openSession(request);
      currentSession = session;
      session.initializePromise = beginSession(session);

      try {
        await session.initializePromise;
      } catch (error) {
        if (currentSession === session) {
          failSession(session);
        }
        throw error;
      }
      if (!session.started) {
        cleanupSession(session);
        currentSession = undefined;
      }
      return session.started;
    },
    cancel: () => {
      if (!currentSession) {
        return;
      }
      requestStop(currentSession);
      if (currentSession.pass && !currentSession.started) {
        store.update((state) => {
          state.loopTryPhase = undefined;
        });
      }
    },
    stop: stopTake,
    finish: async () => endCurrentTake(true),
    handlePassStarted: () => {
      if (currentSession?.pass) {
        store.update((state) => {
          state.loopTryPhase = 'writing';
        });
      }
    },
    handlePassEnded: (complete) => {
      const session = currentSession;
      if (session?.pass) {
        session.passKept ||= complete;
        void requestSessionStop(session, true);
      }
    },
  };

  return ref;
};
