import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import {
  type EngineAudioSession,
  type EngineMicrophone,
} from '../audioSession/engineAudioSession.js';
import { applyInputLatencyEstimate } from '../calibration/estimate.js';
import { whenOutputChosen } from '../calibration/outputChosen.js';
import { type Store } from '../common/store.js';
import { type EngineProject } from '../project/index.js';
import {
  type EngineState,
  getActiveRecording,
  getInputShareFrameCount,
  getRecordingLatencyFrameCount,
  isPlaying,
} from '../state.js';
import { takeHeadroomDb, writtenGainOf } from '../voiceLevel/level.js';
import { type AudioThreadInput, type ConnectedMicrophone } from './input.js';
import { settleLoopTry } from './loopTry.js';
import { wakeOutput } from './outputWake.js';
import { type EnginePlayback } from './playback.js';
import { type EnginePosition } from './position.js';
import { watchTakePreparation } from './preparation.js';
import { playPressed, type Press } from './pressPlay.js';
import { type EngineSeeks } from './seeks.js';
import { openTakeMicrophone } from './takeMicrophone.js';
import { getCountedPass, type TakePass } from './takePass.js';
import { tellUnrecordedTake } from './unrecordedTake.js';

export type TakeRequest = {
  projectId: number;
  takeId: string;
  startPlayback: Press | false;
  pass?: TakePass;
};

type RecordingSession = TakeRequest & {
  passKept: boolean;
  tempoRatio: number;
  initializePromise: Promise<void>;
  stopPromise?: Promise<void>;
  stopRequested: boolean;
  stopped: PromiseWithResolvers<void>;
  started: boolean;
  finishTake?: () => Promise<void>;
  microphone?: EngineMicrophone;
  connected?: ConnectedMicrophone;
  unsubscribeRecordingGain?: () => void;
  unsubscribePlayback?: () => void;
};

export type EngineRecorder = {
  isCurrentTake: (takeId: string) => boolean;
  isCounting: () => boolean;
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
  store: Store<EngineState>;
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
  const { getEnginePlayback, seeks } = options;
  let currentSession: RecordingSession | undefined = undefined;

  const isStopRequested = (session: RecordingSession) => session.stopRequested;

  const requestStop = (session: RecordingSession) => {
    session.stopRequested = true;
    session.stopped.resolve();
  };

  const settleTry = async (session: RecordingSession) => {
    if (!session.pass) {
      return;
    }
    await settleLoopTry({
      store,
      project: getProject(),
      settled: session.started,
      keep: session.passKept,
      tempoRatio: session.tempoRatio,
    });
  };

  const cleanupSession = (session: RecordingSession) => {
    session.connected?.disconnect();
    session.connected = undefined;
    session.unsubscribeRecordingGain?.();
    session.unsubscribeRecordingGain = undefined;
    session.unsubscribePlayback?.();
    session.unsubscribePlayback = undefined;
    if (session.microphone) {
      audioSession.closeMicrophone(session.microphone);
      session.microphone = undefined;
    }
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
    const { revision } = seeks.read();
    session.passKept ||=
      store.get().loopTryPhase === 'writing' &&
      session.pass !== undefined &&
      frameIndex >= session.pass.sungFrame;

    if (!session.started) {
      return;
    }

    await finishTake(session);
    if (seeks.read().revision !== revision) {
      return;
    }
    const counted = getCountedPass(session, frameIndex);
    if (counted) {
      options.moveTo(counted.fromFrame);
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
    const preparation = watchTakePreparation(store, () => {
      if (!session.started && !isStopRequested(session)) {
        requestStop(session);
        tellUnrecordedTake(store, 'unstarted');
      }
    });
    try {
      if (!(await wakeOutput(store, outputClock)) || isStopRequested(session)) {
        return;
      }

      const opened = await openTakeMicrophone(store, audioSession, session);
      if (!opened || isStopRequested(session)) {
        return;
      }
      const { microphone, devices } = opened;

      await Promise.race([microphone.whenSettled?.(), session.stopped.promise]);
      await outputClock.whenSettled();
      await microphone.whenInputLatencyMeasured();
      if (isStopRequested(session)) {
        return;
      }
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

      preparation.watchLevel();
      const state = store.get();
      const connected = input.connect(
        microphone,
        writtenGainOf(state.voiceLevel.gainDb),
      );
      session.connected = connected;
      await Promise.race([connected.ready, session.stopped.promise]);
      if (isStopRequested(session)) {
        return;
      }
      session.finishTake = await input.startTake(
        {
          takeId: session.takeId,
          projectId: session.projectId,
          recordingId: getActiveRecording(state)?.id,
          sampleRate: options.sampleRate,
          frameCount: state.frameCount ?? 0,
          frameIndex: options.position.readClock(),
          revision: seeks.read().revision,
          latencyFrameCount: getRecordingLatencyFrameCount(state),
          inputLatencyFrameCount: getInputShareFrameCount(state),
          tempo: state.tempoRatio,
          transpose: state.transposeSemitones,
          octave: state.voiceOctave,
          gainDb: takeHeadroomDb,
          pass: session.pass !== undefined,
        },
        { project: getProject(), playback: getEnginePlayback(), microphone },
      );
      session.started = true;
      if (isStopRequested(session)) {
        await finishTake(session);
        session.started = false;
        return;
      }

      session.unsubscribePlayback = store.subscribe(isPlaying, (playing) => {
        if (!playing && currentSession === session) {
          void requestSessionStop(session, false);
        }
      });
      session.unsubscribeRecordingGain = store.subscribe(
        (current) => writtenGainOf(current.voiceLevel.gainDb),
        connected.setGain,
      );

      if (session.startPlayback) {
        await playPressed(session.startPlayback, getEnginePlayback());
      }
      await finishIfUnplayed(session);
    } catch (error) {
      failSession(session);
      if (!isStopRequested(session)) {
        tellUnrecordedTake(store, 'unstarted');
      }
      throw error;
    } finally {
      preparation.unwatch();
    }
  };

  const beginSession = async (session: RecordingSession) => {
    await whenOutputChosen(store, session.stopped.promise);
    if (!isStopRequested(session)) {
      await initializeSession(session);
    }
  };

  const createSession = (request: TakeRequest): RecordingSession => ({
    ...request,
    passKept: false,
    tempoRatio: store.get().tempoRatio,
    initializePromise: Promise.resolve(),
    stopRequested: false,
    stopped: Promise.withResolvers<void>(),
    started: false,
  });

  const ref: EngineRecorder = {
    isCurrentTake: (takeId) => currentSession?.takeId === takeId,
    isCounting: () =>
      currentSession !== undefined &&
      getCountedPass(currentSession, options.position.readClock()) !==
        undefined,
    record: async (request) => {
      if (currentSession) {
        const running = currentSession;
        await running.initializePromise;
        return running.started;
      }
      const session = createSession(request);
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
    stop: async () => {
      const session = currentSession;
      if (!session) {
        options.endTake();
        return;
      }

      await requestSessionStop(session, false);
    },
    finish: async () => {
      const session = currentSession;
      if (!session) {
        options.endTake();
        return;
      }

      await requestSessionStop(session, true);
    },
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
