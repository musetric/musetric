import { assertDefined, defaultSampleRate } from '@musetric/utils';
import { createOutputHalt } from './audioOutput/outputHalt.js';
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
import { nativeEngineChosen } from './native/bridge.js';
import { createNativeEngineParts } from './native/nativeEngine.js';
import { type EngineStoreState, initialEngineState } from './ownState.js';
import { stopWhenHalted } from './player/haltedStop.js';
import { createEnginePlayer, type EnginePlayer } from './player/index.js';
import {
  createEnginePosition,
  type EnginePosition,
} from './player/position.js';
import { createEngineSeeks, type EngineSeeks } from './player/seeks.js';
import { createStretchCompiler } from './player/stretchModule.js';
import { createEngineProject, type EngineProject } from './project/index.js';
import { keepMicrophoneWhileMounted } from './project/keepMicrophone.js';
import {
  type EngineFeature,
  type EngineOpened,
  type EngineTapListener,
} from './protocol.cross.js';
import {
  createEngineSpectrogram,
  type EngineSpectrogram,
} from './spectrogram/index.js';
import {
  type EngineState,
  getActiveRecording,
  getOutputDeviceId,
  isRecording,
  type MonitoringUnavailable,
} from './state.js';
import { createEngineView, type EngineView } from './view.js';
import {
  createEngineVoiceLevel,
  type EngineVoiceLevel,
} from './voiceLevel/index.js';
import { createEngineWaveform, type EngineWaveform } from './waveform/index.js';

const androidOutputBufferSeconds = 0.02;

const whenRecording = <T>(recording: boolean, create: () => T) =>
  recording ? create() : undefined;

const measure = import.meta.env.frontendMeasure === 'true';

const createAudioContext = () =>
  new AudioContext({
    sampleRate: defaultSampleRate,
    latencyHint: navigator.userAgent.includes('Android')
      ? androidOutputBufferSeconds
      : 'interactive',
  });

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
  calibration: EngineCalibration;
  microphoneAccess: EngineMicrophoneAccess;
  monitoring: EngineMonitoring;
  voiceLevel: EngineVoiceLevel;
  project: EngineProject;
  spectrogram: EngineSpectrogram;
  waveform: EngineWaveform;
  player: EnginePlayer;
  position: EnginePosition;
  seeks: EngineSeeks;
  view: EngineView;
  boot: () => Promise<void>;
};

export const createEngine = (): Engine => {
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
  const store = createStore(initialEngineState);
  const position = createEnginePosition();
  const seeks = createEngineSeeks();
  const spectrogramChannel = new MessageChannel();
  const spectrogram = createEngineSpectrogram({
    store,
    sampleRate,
    projectPort: spectrogramChannel.port2,
    position,
    seeks,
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
    monitoring: typeof parts.monitoring !== 'string',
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
  const isClockNeeded = (state: EngineStoreState) =>
    state.session !== 'idle' || state.take !== 'none' || state.calibrating;
  outputClock.setActive(isClockNeeded(store.get()));
  store.subscribe(isClockNeeded, outputClock.setActive);
  store.subscribe(getOutputDeviceId, () => {
    outputClock.changeOutput();
  });
  store.subscribe(isRecording, (recording) => {
    audioSession.previewTake?.(recording);
  });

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
              return () => {
                store.update((state) => {
                  state.calibrationSkippedPairKeys = calibrationSkippedPairKeys;
                });
              };
            },
          }
        : undefined,
    store,
    microphoneAccess: createEngineMicrophoneAccess({ store, audioSession }),
    monitoring: createEngineMonitoring({
      store,
      audioSession,
      monitoring: parts.monitoring,
    }),
    voiceLevel: createEngineVoiceLevel({
      store,
      audioSession,
      audio: whenRecording(features.recording, () =>
        parts.createVoiceLevel(audioOutput),
      ),
    }),
    calibration: createEngineCalibration({
      engine: parts.kind,
      outputClockBasis: parts.outputClockBasis,
      sampleRate,
      audio: whenRecording(features.recording, () =>
        parts.createCalibration(audioOutput),
      ),
      audioOutput,
      outputClock,
      audioSession,
      store,
      getPlayer: () => ref.player,
    }),
    spectrogram,
    waveform: createEngineWaveform(store),
    view: createEngineView(store),
    project: keepMicrophoneWhileMounted(
      createEngineProject({
        compileStretch,
        store,
        sampleRate,
        spectrogramPort: spectrogramChannel.port1,
        onRecordingPeaksChanged: (message) => {
          ref.waveform.applyRecordingPeakPatch(message);
        },
        onTryWaveChanged: (wave) => {
          ref.waveform.drawTry(wave);
        },
        onTryWaveHidden: (message) => {
          ref.waveform.hideTry(message);
        },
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
        onTakeRefused: (reason, streaming) => {
          store.update((state) => {
            state.takeRefusal = reason;
          });
          if (!streaming) {
            return;
          }
          if (reason === 'microphone') {
            void ref.player.stop();
          } else {
            void ref.player.stopRecording();
          }
        },
        onRunMoved: (run, shift) => {
          ref.player.moveRun(run, shift);
        },
        onRealtimeLost: () => {
          void ref.player.stop();
        },
        onUnmounted: () => {
          ref.player.setRange(undefined);
          void ref.player.recover();
        },
      }),
      audioSession,
    ),
    player: createEnginePlayer({
      openAudioThread: parts.createAudioThread(audioOutput, compileStretch),
      audioOutput,
      outputClock,
      audioSession,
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
          void ref.player.answerBreak(sinceMs, ref.calibration.stopsAtBreak);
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
  captured.previewInto(ref.project.previewLiveTake);

  stopWhenHalted({
    store,
    followOutputState,
    stop: () => {
      void ref.player.stop();
    },
  });

  outputClock.subscribe((reading) => {
    const frameCount = Math.round(reading.renderAhead * sampleRate);
    const reportedFrameCount =
      reading.reportedLatency === undefined
        ? undefined
        : Math.round(reading.reportedLatency * sampleRate);
    const processed = reading.processed ?? false;
    const current = store.get();
    if (
      frameCount !== current.outputLatencyFrameCount ||
      reportedFrameCount !== current.reportedOutputLatencyFrameCount ||
      processed !== current.outputProcessed
    ) {
      store.update((state) => {
        state.outputLatencyFrameCount = frameCount;
        state.reportedOutputLatencyFrameCount = reportedFrameCount;
        state.outputProcessed = processed;
      });
      ref.player.sendLatency();
    }
  });

  if (measure) {
    // eslint-disable-next-line musetric/no-global-state -- the measure build gives the external driver one entry point
    Object.assign(globalThis, { musetricEngine: ref });
  }

  return ref;
};
