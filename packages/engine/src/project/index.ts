import { type api } from '@musetric/api';
import {
  type ControlledPromise,
  createControlledPromise,
} from '@musetric/utils';
import { createLazyMount } from '@musetric/utils/cross/lazyMount';
import { compileCapture } from '../audioSession/captureModule.js';
import { type CapturedChunk } from '../audioSession/timedChunkPusher.cross.js';
import { toEpochMs } from '../common/epochTime.cross.js';
import { type Store } from '../common/store.js';
import { isWebKit } from '../common/webKit.js';
import { type EngineStoreState } from '../ownState.js';
import { type PlayerWindow } from '../player/protocol.cross.js';
import { type CompileStretch } from '../player/stretchModule.js';
import { getInputCorrectionFrameCount, isRecording } from '../state.js';
import { createHeardTakes } from '../takeLoudness/heardTakes.js';
import { writtenGainOf } from '../voiceLevel/level.js';
import { type EngineWaveform } from '../waveform/index.js';
import { forgetSong } from './forgetSong.js';
import { createLeadLevel, type LeadLevel } from './leadLevel.js';
import { createLoopTries, type LoopTries } from './loopTries.js';
import projectWorkerUrl from './project.worker.ts?worker&url';
import {
  engineProjectChannel,
  type HostedLoopTryEnd,
  type HostedLoopTryStart,
  type HostedTakeEnd,
  type HostedTakeStart,
  type TakeRefusal,
} from './protocol.cross.js';
import { createRealtimeLoss } from './realtimeLoss.js';
import { createRecordingWaves, type RecordingWaves } from './recordingWaves.js';
import { type ChangeTake, createAskedTakeChanges } from './takeChanges.js';
import { createVoiceWave, type EngineVoiceWave } from './voiceWave.js';

type Unmount = () => void;

export type EngineProject = LeadLevel &
  LoopTries & {
    port: ReturnType<typeof engineProjectChannel.outbound<Worker>>;
    subscribeRecordingWave: RecordingWaves['subscribe'];
    voiceWave: EngineVoiceWave;
    boot: () => Promise<void>;
    connectPlayer: (playerPort: MessagePort) => Promise<boolean>;
    connectPlayhead: (playheadPort: MessagePort) => void;
    previewLiveTake: (chunk: CapturedChunk) => void;
    mount: (projectId: number) => Unmount;
    leavePage: () => void;
    saveLeftTakes: () => void;
    requestTarget: (window: PlayerWindow) => void;
    startRecordingStream: (options: {
      takeId: string;
      projectId: number;
      sampleRate: number;
      frameCount: number;
      latencyFrameCount: number;
      tempo: number;
      transpose: number;
      octave: number;
      gainDb: number;
      draft: boolean;
      port: MessagePort;
    }) => void;
    finishRecordingStream: (takeId: string, sequence: number) => Promise<void>;
    refuseRecordingStream: (reason: TakeRefusal) => void;
    followHostedTake: (start: HostedTakeStart) => void;
    endHostedTake: (end: HostedTakeEnd) => void;
    followHostedLoopTry: (start: HostedLoopTryStart) => void;
    endHostedLoopTry: (end: HostedLoopTryEnd) => void;
    applyRecordings: (recordings: api.recording.Item[]) => void;
    changeTake: ChangeTake;
  };

export type CreateEngineProjectOptions = {
  compileStretch: CompileStretch;
  store: Store<EngineStoreState>;
  sampleRate: number;
  spectrogramPort: MessagePort;
  getWaveform: () => Pick<
    EngineWaveform,
    'applyRecordingPeakPatch' | 'drawTry' | 'hideTry'
  >;
  onRecordingsChanged: (recordings: api.recording.Item[]) => void;
  onRecordingContentChanged: (recordingId: number) => void;
  onTakeRefused: (reason: TakeRefusal, streaming: boolean) => void;
  onRunMoved: (run: number, shift: number) => void;
  onRealtimeLost: () => void;
  onUnmounted: () => void;
};

export const createEngineProject = (
  options: CreateEngineProjectOptions,
): EngineProject => {
  const {
    store,
    spectrogramPort,
    getWaveform,
    onRecordingsChanged,
    onRecordingContentChanged,
    onTakeRefused,
    onRunMoved,
    onRealtimeLost,
    onUnmounted,
  } = options;
  const worker = new Worker(projectWorkerUrl, { type: 'module' });
  const recordingWaves = createRecordingWaves();
  const port = engineProjectChannel.outbound(worker);
  const bootPromise = createControlledPromise<void>();
  let playerPromise: ControlledPromise<boolean> | undefined = undefined;
  let mountPromise: ControlledPromise<void> | undefined = undefined;
  const takeFinishes = new Map<string, ControlledPromise<void>>();
  let streamingTakeId: string | undefined = undefined;
  const takeChanges = createAskedTakeChanges(port);
  const leadLevel = createLeadLevel(port);
  const runtimeSampleRate = options.sampleRate;
  const voiceWave = createVoiceWave({
    port,
    store,
    sampleRate: runtimeSampleRate,
  });
  const realtimeLoss = createRealtimeLoss({
    store,
    reconnect: () => {
      port.methods.reconnectRealtime();
    },
    onLost: onRealtimeLost,
  });

  const heardTakes = createHeardTakes(store);
  const loopTries = createLoopTries({
    port,
    store,
    heardTakes,
    sampleRate: runtimeSampleRate,
  });

  port.instance.onerror = () => {
    store.update((state) => {
      state.statuses.project = 'error';
    });
  };

  port.bindHandlers({
    bootFailed: (message) => {
      bootPromise.reject(
        new Error(`The project's worker did not boot: ${message.message}`),
      );
    },
    booted: () => {
      bootPromise.resolve();
    },
    playerConnected: (message) => {
      playerPromise?.resolve(message.mounted);
      playerPromise = undefined;
    },
    setState: (message) => {
      store.update((state) => {
        state.statuses.project = message.status;
      });
      mountPromise?.resolve();
      mountPromise = undefined;
    },
    setRealtimeState: (message) => {
      if (message.status === 'error') {
        realtimeLoss.drop(message.droppedAt);
      } else {
        realtimeLoss.open();
      }
    },
    realtimeRestored: (message) => {
      if (message.cut) {
        store.update((state) => {
          state.takeRefusal ??= 'cut';
        });
      }
      realtimeLoss.restored();
    },
    pagesFailing: (message) => {
      realtimeLoss.followPages(message.failing);
    },
    songGone: () => {
      realtimeLoss.loseSong();
    },
    mounted: (message) => {
      store.update((state) => {
        state.statuses.project = 'success';
        state.frameCount = message.frameCount;
        state.duration = message.frameCount / runtimeSampleRate;
      });
      mountPromise?.resolve();
      mountPromise = undefined;
    },
    unmounted: () => {
      realtimeLoss.forget();
      heardTakes.forget();
      store.update(forgetSong);
      onUnmounted();
    },
    recordingStreamFinished: (message) => {
      takeFinishes.get(message.takeId)?.resolve();
      takeFinishes.delete(message.takeId);
    },
    takeRefused: (message) => {
      console.error('The host refused the take', message.reason);
      onTakeRefused(message.reason, message.takeId === streamingTakeId);
    },
    takeHeld: (message) => {
      store.update((state) => {
        state.takeUndelivered = message.held;
      });
    },
    runMoved: (message) => {
      if (message.takeId === streamingTakeId) {
        onRunMoved(message.run, message.shift);
      }
    },
    recordingPeaksChanged: (message) => {
      getWaveform().applyRecordingPeakPatch(message);
    },
    tryWaveChanged: (wave) => {
      getWaveform().drawTry(wave);
      voiceWave.drawTry(wave);
    },
    tryWaveHidden: (message) => {
      getWaveform().hideTry(message);
      voiceWave.hideTry(message);
    },
    recordingsChanged: (message) => {
      onRecordingsChanged(message.recordings);
    },
    recordingContentChanged: (message) => {
      onRecordingContentChanged(message.recordingId);
    },
    recordingWaveChanged: recordingWaves.tell,
    ...loopTries.handlers,
    takeSung: heardTakes.hearSinging,
    takeHeard: heardTakes.hear,
    takeUnheard: heardTakes.miss,
    takeChanged: takeChanges.answer,
    leadLevelRead: leadLevel.receive,
    voiceWaveRead: voiceWave.setRecording,
  });

  return {
    ...leadLevel.methods,
    ...loopTries.methods,
    port,
    subscribeRecordingWave: recordingWaves.subscribe,
    voiceWave,
    boot: async () => {
      const [stretchModule, captureModule] = await Promise.all([
        options.compileStretch(),
        compileCapture(),
      ]);
      port.methods.boot({
        spectrogramPort,
        stretchModule,
        captureModule,
        sampleRate: runtimeSampleRate,
        keepAwake: isWebKit(),
      });

      return bootPromise.promise;
    },
    connectPlayer: async (playerPort) => {
      await bootPromise.promise;
      playerPromise = createControlledPromise<boolean>();
      const { promise } = playerPromise;
      port.methods.connectPlayer({ playerPort });
      return await promise;
    },
    connectPlayhead: (playheadPort) => {
      void bootPromise.promise.then(() => {
        port.methods.connectPlayhead({ playheadPort });
      });
    },
    previewLiveTake: (chunk) => {
      if (!isRecording(store.get())) {
        return;
      }
      const gain = writtenGainOf(store.get().voiceLevel.gainDb);
      const correctionMs =
        (getInputCorrectionFrameCount(store.get()) / runtimeSampleRate) * 1000;
      port.methods.previewLiveTake({
        capturedAt: toEpochMs(chunk.startMs) - correctionMs,
        sampleRate: chunk.sampleRate,
        samples: chunk.samples.map((sample) => sample * gain),
      });
    },
    mount: createLazyMount((projectId: number) => {
      mountPromise = createControlledPromise<void>();
      port.methods.mount({
        projectId,
        sampleRate: runtimeSampleRate,
      });

      return () => {
        port.methods.unmount();
      };
    }),
    leavePage: () => {
      port.methods.leavePage();
      if (!store.get().realtimeDown) {
        realtimeLoss.drop(Date.now());
      }
    },
    saveLeftTakes: () => {
      port.methods.saveLeftTakes();
    },
    requestTarget: (window) => {
      port.methods.requestTarget(window);
    },
    startRecordingStream: (recording) => {
      streamingTakeId = recording.draft ? undefined : recording.takeId;
      const heardLive = store.get().songAside !== undefined;
      port.methods.startRecordingStream({ ...recording, heardLive });
    },
    finishRecordingStream: async (takeId, sequence) => {
      if (streamingTakeId === takeId) {
        streamingTakeId = undefined;
      }
      heardTakes.expect(takeId);
      const finish = createControlledPromise<void>();
      takeFinishes.set(takeId, finish);
      port.methods.finishRecordingStream({ takeId, sequence });
      await finish.promise;
    },
    refuseRecordingStream: (reason) => {
      onTakeRefused(reason, true);
    },
    followHostedTake: (start) => {
      streamingTakeId = start.takeId;
      store.update((state) => {
        state.takeLostSeconds = 0;
      });
      port.methods.followHostedTake(start);
    },
    endHostedTake: (end) => {
      const { takeId, kept, refusal, lostSeconds } = end;
      const streaming = streamingTakeId === takeId;
      if (streaming) {
        streamingTakeId = undefined;
      }
      heardTakes.expect(takeId);
      if (kept === 'nothing') {
        heardTakes.miss({ takeId });
      }
      port.methods.endHostedTake({ takeId, kept });
      store.update((state) => {
        state.takeLostSeconds = lostSeconds;
      });
      if (refusal) {
        onTakeRefused(refusal, streaming);
      }
    },
    followHostedLoopTry: (start) => {
      store.update((state) => {
        state.takeLostSeconds = 0;
      });
      const heardLive = store.get().songAside !== undefined;
      port.methods.followHostedLoopTry({ ...start, heardLive });
    },
    endHostedLoopTry: (end) => {
      const { takeId, sung, refusal, lostSeconds } = end;
      port.methods.endHostedLoopTry({
        takeId,
        cut: refusal !== undefined,
        sung,
      });
      store.update((state) => {
        state.takeLostSeconds = lostSeconds;
      });
      if (refusal) {
        onTakeRefused(refusal, false);
      }
    },
    applyRecordings: (recordings) => {
      onRecordingsChanged(recordings);
      port.methods.applyRecordings({ recordings });
    },
    changeTake: takeChanges.ask,
  };
};
