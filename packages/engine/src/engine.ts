import { assertDefined, defaultSampleRate } from '@musetric/utils';
import { createAudioContext } from './audioOutput/audioContext.js';
import { followClockNeed } from './audioOutput/clockNeed.js';
import { createOutputHalt } from './audioOutput/outputHalt.js';
import { followOutputLatency } from './audioOutput/outputLatency.js';
import { createOutputSwitch } from './audioOutput/outputSwitch.js';
import {
  createEngineMicrophoneAccess,
  type EngineMicrophoneAccess,
} from './audioSession/access.js';
import { createEngineAudioSession } from './audioSession/index.js';
import { type CapturedChunkListener } from './audioSession/timedMicrophone.js';
import {
  createEngineCalibration,
  type EngineCalibration,
} from './calibration/index.js';
import { createStore, type ReadonlyStore } from './common/store.js';
import { createBrowserEngineParts } from './engineKind.js';
import { type CapturedTap, createCapturedTap } from './measure/capturedTap.js';
import { createProtocolTap } from './measure/protocolTap.js';
import {
  createEngineMonitoring,
  type EngineMonitoring,
} from './monitoring/index.js';
import {
  type MonitoringBridge,
  type MonitoringMeasure,
} from './monitoring/protocol.js';
import { type MonitoringUnavailable } from './monitoring/voiceState.js';
import { nativeEngineChosen } from './native/bridge.js';
import { createNativeEngineParts } from './native/nativeEngine.js';
import { type EngineSound, initialEngineState } from './ownState.js';
import { createEnginePlaces, type EnginePlaces } from './places/index.js';
import { stopWhenHalted } from './player/haltedStop.js';
import { createEnginePlayer, type EnginePlayer } from './player/index.js';
import { stopWhenLeft } from './player/leftPage.js';
import {
  createEnginePosition,
  type EnginePosition,
} from './player/position.js';
import { createRefusedTake } from './player/refusedTake.js';
import { createEngineSeeks, type EngineSeeks } from './player/seeks.js';
import { createStretchCompiler } from './player/stretchModule.js';
import { createEngineProject, type EngineProject } from './project/index.js';
import { keepMicrophoneWhileMounted } from './project/keepMicrophone.js';
import {
  type EngineFeature,
  type EngineOpened,
  type EngineTapListener,
} from './protocol.cross.js';
import { createEngineRoute, type EngineRoute } from './route/index.js';
import {
  createEngineSpectrogram,
  type EngineSpectrogram,
} from './spectrogram/index.js';
import {
  type EngineState,
  getActiveRecording,
  getOutputDeviceId,
  isRecording,
} from './state.js';
import { createEngineView, type EngineView } from './view.js';
import {
  createEngineVoiceLevel,
  type EngineVoiceLevel,
} from './voiceLevel/index.js';
import {
  createEngineVoiceOctave,
  type EngineVoiceOctave,
} from './voiceOctave/index.js';
import { createEngineWaveform, type EngineWaveform } from './waveform/index.js';

const whenRecording = <T>(recording: boolean, create: () => T) =>
  recording ? create() : undefined;

const measure = import.meta.env.frontendMeasure === 'true';

const createCapturedListener = (capturedTap: CapturedTap | undefined) => {
  let previewLiveTake: CapturedChunkListener | undefined = undefined;
  const onCaptured: CapturedChunkListener = (chunk) => {
    previewLiveTake?.(chunk);
    capturedTap?.push(chunk);
  };
  return {
    onCaptured,
    previewInto: (listener: CapturedChunkListener) => {
      previewLiveTake = listener;
    },
  };
};

const measureOf = (
  monitoring: MonitoringBridge | MonitoringUnavailable,
): MonitoringMeasure | undefined =>
  typeof monitoring === 'string' ? undefined : monitoring.voiceMeasure;

export type EngineMeasurePoints = {
  freshSnapshot?: () => boolean | undefined;
  monitoring?: MonitoringMeasure;
  listenProtocol: (listener: EngineTapListener) => () => void;
  listenCaptured: (listener: CapturedChunkListener) => () => void;
  openCapture?: (sampleRate: number) => Promise<() => void>;
  skipCalibration: () => () => void;
};

export type Engine = {
  opened: EngineOpened;
  supports: (feature: EngineFeature) => boolean;
  measurePoints?: EngineMeasurePoints;
  store: ReadonlyStore<EngineState>;
  route: EngineRoute;
  calibration: EngineCalibration;
  microphoneAccess: EngineMicrophoneAccess;
  monitoring: EngineMonitoring;
  voiceLevel: EngineVoiceLevel;
  voiceOctave: EngineVoiceOctave;
  project: EngineProject;
  spectrogram: EngineSpectrogram;
  waveform: EngineWaveform;
  places: EnginePlaces;
  player: EnginePlayer;
  position: EnginePosition;
  seeks: EngineSeeks;
  view: EngineView;
  boot: () => Promise<void>;
};

export const createEngine = (sound?: EngineSound): Engine => {
  const native = nativeEngineChosen();
  let context = native ? undefined : createAudioContext();
  const getContext = () =>
    assertDefined(context, 'The native engine plays without an AudioContext');
  const sampleRate = context?.sampleRate ?? defaultSampleRate;
  const parts = native
    ? createNativeEngineParts(sampleRate)
    : createBrowserEngineParts(getContext);
  const compileStretch = createStretchCompiler();
  const { outputClock } = parts;
  const store = createStore({ ...initialEngineState, ...sound });
  const position = createEnginePosition();
  const seeks = createEngineSeeks();
  const view = createEngineView({ store, position, sampleRate });
  const spectrogram = createEngineSpectrogram({
    store,
    sampleRate,
    position,
    seeks,
    view,
  });
  const capturedTap = measure ? createCapturedTap() : undefined;
  const protocolTap = measure ? createProtocolTap() : undefined;
  const captured = createCapturedListener(capturedTap);
  const systemSession = createEngineAudioSession({
    getContext,
    outputClock,
    onCaptured: captured.onCaptured,
    onPreparing: (preparing) => {
      store.update((state) => {
        state.microphonePreparing = preparing;
      });
    },
  });
  const audioSession =
    parts.hearThroughEngine?.(systemSession, captured.onCaptured) ??
    systemSession;
  const outputSwitch = createOutputSwitch();
  const audioOutput = parts.createAudioOutput(audioSession, outputSwitch);
  const features: Record<EngineFeature, boolean> = {
    outputChoice: audioOutput.supportsDeviceSelection,
    duplex: false,
    recording: !native || systemSession.prepareNativeInput !== undefined,
  };
  const followOutputState = () => {
    const running =
      !context ||
      context.state === 'running' ||
      outputClock.rests() ||
      outputSwitch.switches();
    if (running !== store.get().outputRunning) {
      store.update((state) => {
        state.outputRunning = running;
      });
    }
  };
  followOutputState();
  context?.addEventListener('statechange', followOutputState);
  const outputHalt = createOutputHalt(context);
  outputSwitch.onSettled(followOutputState);
  followClockNeed(store, outputClock);
  store.subscribe(getOutputDeviceId, () => {
    outputClock.changeOutput();
  });
  store.subscribe(isRecording, (recording) => {
    audioSession.previewTake?.(recording);
  });

  const route = createEngineRoute({ store, audioOutput, audioSession });

  const ref: Engine = {
    opened: { engine: parts.kind, card: parts.card, sampleRate },
    supports: (feature) => features[feature],
    measurePoints:
      capturedTap && protocolTap
        ? {
            freshSnapshot: parts.freshSnapshot,
            monitoring: measureOf(parts.monitoring),
            listenProtocol: protocolTap.listen,
            listenCaptured: capturedTap.listen,
            openCapture: audioSession.openMeasureCapture,
            skipCalibration: () => {
              const { calibrationSkippedPairKeys } = store.get();
              ref.calibration.skip();
              const askForVoice = ref.voiceLevel.skip();
              return () => {
                askForVoice();
                store.update((state) => {
                  state.calibrationSkippedPairKeys = calibrationSkippedPairKeys;
                });
              };
            },
          }
        : undefined,
    store,
    route,
    microphoneAccess: createEngineMicrophoneAccess({ store, audioSession }),
    monitoring: createEngineMonitoring({
      store,
      audioSession,
      monitoring: parts.monitoring,
    }),
    voiceLevel: createEngineVoiceLevel({
      store,
      route,
      audioSession,
      audio: whenRecording(features.recording, () =>
        parts.createVoiceLevel(audioOutput),
      ),
      sampleRate,
      readPosition: () => ref.position.read(),
    }),
    calibration: createEngineCalibration({
      engine: parts.kind,
      outputClockBasis: parts.outputClockBasis,
      sampleRate,
      audio: whenRecording(features.recording, () =>
        parts.createCalibration(audioOutput),
      ),
      route,
      outputClock,
      audioSession,
      store,
      getPlayer: () => ref.player,
    }),
    voiceOctave: createEngineVoiceOctave({
      store,
      readLeadLine: view.readLeadLine,
      getPlayer: () => ref.player,
      getProject: () => ref.project,
    }),
    spectrogram,
    waveform: createEngineWaveform(store),
    places: createEnginePlaces({
      store,
      spectrogram,
      getProject: () => ref.project,
    }),
    view,
    project: keepMicrophoneWhileMounted(
      createEngineProject({
        compileStretch,
        store,
        sampleRate,
        spectrogramPort: spectrogram.projectPort,
        getWaveform: () => ref.waveform,
        onRecordingsChanged: (recordings) => {
          store.update((state) => {
            state.recordings = recordings;
          });
        },
        onRecordingContentChanged: (recordingId) => {
          if (getActiveRecording(store.get())?.id === recordingId) {
            ref.waveform.refreshRecording();
          }
        },
        onTakeRefused: createRefusedTake({
          store,
          getPlayer: () => ref.player,
        }),
        onRunMoved: (run, shift) => {
          ref.player.moveRun(run, shift);
        },
        onRealtimeLost: () => {
          void ref.player.stop();
        },
        onUnmounted: () => {
          void ref.player.leaveSong();
        },
      }),
      audioSession,
    ),
    player: createEnginePlayer({
      openAudioThread: parts.createAudioThread(audioOutput, compileStretch),
      audioOutput,
      outputClock,
      audioSession,
      route,
      store,
      getProject: () => ref.project,
      position,
      seeks,
      connect: async () => {
        const data = new MessageChannel();
        const spectrogramPlayhead = new MessageChannel();
        const projectPlayhead = new MessageChannel();
        spectrogram.connectPlayhead(spectrogramPlayhead.port2);
        ref.project.connectPlayhead(projectPlayhead.port2);
        return {
          dataPort: data.port2,
          playheadPorts: [spectrogramPlayhead.port1, projectPlayhead.port1],
          mounted: await ref.project.connectPlayer(data.port1),
        };
      },
      requestTarget: parts.requestTarget,
      onStopSent: (stop) => {
        spectrogram.port.methods.awaitStop(stop);
      },
      onSoundGap: (gap) => {
        spectrogram.port.methods.followGap(gap);
        if (parts.kind === 'browser') {
          store.update((state) => {
            state.outputStanding = gap.offsetAfter === undefined;
          });
        }
      },
      rebuildOutput: async () => {
        const previous = context;
        if (!previous) {
          return;
        }
        previous.removeEventListener('statechange', followOutputState);
        context = createAudioContext();
        context.addEventListener('statechange', followOutputState);
        followOutputState();
        outputClock.attach(context);
        outputHalt.attach(context);
        await audioOutput.attach(context);
        await previous.close();
      },
      onOutputBroke: (sinceMs) => {
        if (outputHalt.haltedSince(sinceMs)) {
          ref.player.unmute();
        } else {
          void ref.player.holdForAnswer(async () => route.answerBreak(sinceMs));
        }
      },
      tap: protocolTap,
    }),
    position,
    seeks,
    boot: async () => {
      await Promise.all([
        ref.microphoneAccess.boot(),
        ref.player.boot(),
        ref.project.boot(),
        ref.spectrogram.boot(),
        ref.waveform.boot(),
      ]);
    },
  };
  route.start(ref.player.leaveRoute);
  captured.previewInto(ref.project.previewLiveTake);
  spectrogram.listenToSinger(view.hearSinger);
  spectrogram.listenToSinger(ref.voiceOctave.hear);

  stopWhenHalted({
    store,
    followOutputState,
    stop: () => {
      void ref.player.stop();
    },
  });

  followOutputLatency({
    store,
    outputClock,
    sampleRate,
    onChanged: () => {
      ref.player.sendLatency();
    },
  });

  stopWhenLeft({ ...ref, outputClock });

  if (measure) {
    // eslint-disable-next-line musetric/no-global-state -- the measure build gives the external driver one entry point
    Object.assign(globalThis, { musetricEngine: ref });
  }

  return ref;
};
