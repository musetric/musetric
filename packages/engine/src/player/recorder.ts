import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import {
  clearMicrophoneDenial,
  reportMicrophoneFailure,
} from '../audioSession/access.js';
import {
  type EngineAudioSession,
  type EngineMicrophone,
} from '../audioSession/engineAudioSession.js';
import { applyInputLatencyEstimate } from '../calibration/estimate.js';
import { type Store } from '../common/store.js';
import { type EngineProject } from '../project/index.js';
import {
  type EngineState,
  getActiveRecording,
  getInputShareFrameCount,
  getRecordingLatencyFrameCount,
  isPlaying,
} from '../state.js';
import { type AudioThreadInput, type ConnectedMicrophone } from './input.js';
import { settleLoopTry } from './loopTry.js';
import {
  openKnownMicrophone,
  resolvePreferredMicrophone,
} from './microphone.js';
import { wakeOutput } from './outputWake.js';
import { type EnginePlayback } from './playback.js';
import { type EnginePosition } from './position.js';
import { playPressed, type Press } from './pressPlay.js';
import { type EngineSeeks } from './seeks.js';
import { tellUnrecordedTake } from './unrecordedTake.js';

type TakeRequest = {
  projectId: number;
  takeId: string;
  startPlayback: Press | false;
  pass?: boolean;
};

type RecordingSession = Required<TakeRequest> & {
  passComplete: boolean;
  tempoRatio: number;
  initializePromise: Promise<void>;
  stopPromise?: Promise<void>;
  stopRequested: boolean;
  started: boolean;
  finishTake?: () => Promise<void>;
  microphone?: EngineMicrophone;
  connected?: ConnectedMicrophone;
  unsubscribeRecordingGain?: () => void;
  unsubscribePlayback?: () => void;
};

export type EngineRecorder = {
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

  const settleTry = async (session: RecordingSession) => {
    if (!session.pass) {
      return;
    }
    await settleLoopTry({
      store,
      project: getProject(),
      settled: session.started,
      keep: session.passComplete,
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

    if (!session.started) {
      return;
    }

    await finishTake(session);
    if (seeks.read().revision === revision) {
      getEnginePlayback().seek(frameIndex);
    }
  };

  const stopSession = async (
    session: RecordingSession,
    keepPlaying: boolean,
  ) => {
    session.stopRequested = true;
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

  const openSessionMicrophone = async (session: RecordingSession) => {
    const { microphoneDeviceId } = store.get();
    try {
      const microphone = await openKnownMicrophone(
        audioSession,
        microphoneDeviceId,
      );
      session.microphone = microphone;
      clearMicrophoneDenial(store);
      if (isStopRequested(session)) {
        return undefined;
      }

      const devices = await audioSession.enumerateDevices();
      if (microphoneDeviceId !== undefined) {
        return { microphone, devices };
      }
      const preferred = await resolvePreferredMicrophone({
        audioSession,
        microphone,
        devices,
      });
      session.microphone = preferred;
      return {
        microphone: preferred,
        devices:
          preferred === microphone
            ? devices
            : await audioSession.enumerateDevices(),
      };
    } catch (error) {
      if (reportMicrophoneFailure(store, audioSession, error)) {
        return undefined;
      }
      throw error;
    }
  };

  const initializeSession = async (session: RecordingSession) => {
    try {
      if (!(await wakeOutput(store, outputClock)) || isStopRequested(session)) {
        return;
      }

      const opened = await openSessionMicrophone(session);
      if (!opened || isStopRequested(session)) {
        return;
      }
      const { microphone, devices } = opened;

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

      const state = store.get();
      const connected = input.connect(microphone, state.recordingGain);
      session.connected = connected;
      session.finishTake = await input.startTake(
        {
          takeId: session.takeId,
          projectId: session.projectId,
          recordingId: getActiveRecording(state)?.id,
          sampleRate: options.sampleRate,
          frameCount: state.frameCount ?? 0,
          frameIndex: options.position.read(),
          revision: seeks.read().revision,
          latencyFrameCount: getRecordingLatencyFrameCount(state),
          inputLatencyFrameCount: getInputShareFrameCount(state),
          tempo: state.tempoRatio,
          transpose: state.transposeSemitones,
          octave: state.voiceOctave,
          pass: session.pass,
        },
        { project: getProject(), playback: getEnginePlayback() },
      );
      session.started = true;

      session.unsubscribePlayback = store.subscribe(isPlaying, (playing) => {
        if (!playing && currentSession === session) {
          void requestSessionStop(session, false);
        }
      });
      session.unsubscribeRecordingGain = store.subscribe(
        (current) => current.recordingGain,
        connected.setGain,
      );

      if (isStopRequested(session)) {
        return;
      }

      if (session.startPlayback) {
        await playPressed(session.startPlayback, getEnginePlayback());
      }
      if (!getEnginePlayback().readPlaying()) {
        await finishTake(session);
        tellUnrecordedTake(store, 'stopped');
        await settleTry(session);
        session.started = false;
      }
    } catch (error) {
      failSession(session);
      if (!isStopRequested(session)) {
        tellUnrecordedTake(store, 'unstarted');
      }
      throw error;
    }
  };

  const createSession = (request: TakeRequest): RecordingSession => ({
    ...request,
    pass: request.pass === true,
    passComplete: false,
    tempoRatio: store.get().tempoRatio,
    initializePromise: Promise.resolve(),
    stopRequested: false,
    started: false,
  });

  const ref: EngineRecorder = {
    record: async (request) => {
      if (currentSession) {
        const running = currentSession;
        await running.initializePromise;
        return running.started;
      }
      const session = createSession(request);
      currentSession = session;
      session.initializePromise = initializeSession(session);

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
      if (currentSession && !currentSession.started) {
        currentSession.stopRequested = true;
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
        session.passComplete = complete;
        void requestSessionStop(session, true);
      }
    },
  };

  return ref;
};
