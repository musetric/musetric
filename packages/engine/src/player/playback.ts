import { type PlayerMotion } from '@musetric/transport';
import {
  type ControlledPromise,
  createControlledPromise,
} from '@musetric/utils';
import { type EngineAudioOutput } from '../audioOutput/index.js';
import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { readEpochMs } from '../common/epochTime.cross.js';
import { type Store } from '../common/store.js';
import { type ProtocolTap } from '../measure/protocolTap.js';
import { type EngineStoreState } from '../ownState.js';
import { getOutputLatencyFrameCount, isPlaying } from '../state.js';
import { type PlayerAudioThread } from './audioThread.js';
import { type TakePlayback } from './input.js';
import { createOutputDelay } from './outputDelay.js';
import { createOutputGap } from './outputGap.js';
import { prepareOutput, type StartWatch } from './outputWake.js';
import {
  createPlaybackSettings,
  type PlaybackSettings,
} from './playbackSettings.js';
import {
  createPlayhead,
  type SentStop,
  type SoundGap,
} from './playhead.cross.js';
import { type EnginePositionWriter } from './position.js';
import { createPositionPump } from './positionPump.js';
import { playerChannel, type PlayerOutboundMethods } from './protocol.cross.js';
import { type EngineSeeksWriter } from './seeks.js';
import { createSystemOrders, type PlayingReply } from './systemOrders.js';
import { createThreadAnswers } from './threadAnswers.js';
import { hideUnrecordedTake } from './unrecordedTake.js';
import {
  createWorkletMeasure,
  type EngineWorkletMeasured,
} from './workletMeasure.js';

export type EnginePlayback = PlaybackSettings &
  TakePlayback & {
    boot: () => Promise<boolean>;
    readPauses: () => number;
    watchPlay: () => () => boolean;
    readPlaying: () => boolean;
    play: (watch: StartWatch, pauses?: number) => Promise<boolean>;
    stop: () => Promise<number>;
    readHeardFrame: () => number;
    setFrozen: (frozen: boolean) => void;
    seek: (frameIndex: number) => void;
    moveRun: (run: number, shift: number) => void;
    unmute: () => void;
    leavePage: () => void;
    measure: (
      command: Parameters<PlayerOutboundMethods['measure']>[0],
    ) => Promise<EngineWorkletMeasured>;
  };

export type CreateEnginePlaybackOptions = {
  audioThread: PlayerAudioThread;
  audioOutput: EngineAudioOutput;
  outputClock: EngineOutputClock;
  store: Store<EngineStoreState>;
  dataPort: MessagePort;
  playheadPorts: MessagePort[];
  mounted: boolean;
  position: EnginePositionWriter;
  seeks: EngineSeeksWriter;
  onPlaybackEnded?: () => void;
  onMounted?: () => void;
  onSystemSeek: (frameIndex: number) => void;
  applyMotion: (motion: PlayerMotion) => void;
  onStopSent: (stop: SentStop) => void;
  onSoundGap: (gap: SoundGap) => void;
  onRecordingPassStarted?: () => void;
  onRecordingPassEnded?: (complete: boolean) => void;
  onOutputBroke?: (sinceMs: number) => void;
  onFailed: () => void;
  tap?: ProtocolTap;
};

type PlayingAck = { frameIndex: number; playing: boolean };

type PlayingWaiter = {
  command: number;
  resolve: (ack: PlayingAck) => void;
};

export const createEnginePlayback = (
  options: CreateEnginePlaybackOptions,
): EnginePlayback => {
  const { audioThread, audioOutput, outputClock, store, position, seeks } =
    options;
  const { sampleRate } = audioThread;
  const { onPlaybackEnded, onRecordingPassStarted, onRecordingPassEnded } =
    options;
  const playheadChannel = audioThread.createChannel();
  const playhead = createPlayhead(sampleRate, {
    observe: options.tap?.recordPlayhead,
  });
  playhead.connect(playheadChannel.port2);
  let booted = false;
  let failed = false;
  let playing = false;
  const port = playerChannel.outboundSync(
    options.tap ? options.tap.tapPort(audioThread.port) : audioThread.port,
    (handler, payload) => {
      if (!failed) {
        handler(payload);
      }
    },
  );
  const bootPromise: ControlledPromise<void> = createControlledPromise<void>();
  const mountPromise = createControlledPromise<void>();
  const playingWaiters: PlayingWaiter[] = [];
  let sentCommand = 0;
  const nextCommand = () => {
    sentCommand += 1;
    return sentCommand;
  };
  const settings = createPlaybackSettings({
    port,
    store,
    sampleRate,
    nextCommand,
  });
  const systemOrders = createSystemOrders({
    ...options,
    followCycle: settings.followCycle,
  });
  let recordingFlushPromise: ControlledPromise<number> | undefined = undefined;
  const workletMeasure = createWorkletMeasure();
  const unsubscribes: (() => void)[] = [];
  const answers = createThreadAnswers(audioThread, outputClock);

  const isCurrentRevision = (revision: number) =>
    seeks.read().revision === revision;

  const outputDelay = createOutputDelay({ ...options, port, sampleRate });
  const outputGap = createOutputGap({
    ...options,
    outputDelay,
    playhead,
    sampleRate,
    verifyResume:
      audioThread.outputBreakMs === undefined
        ? undefined
        : (sequence) => port.methods.confirmOutput({ sequence }),
    readRevision: () => seeks.read().revision,
  });
  const positionPump = createPositionPump({
    playhead,
    position,
    isCurrentRevision,
    outputGap,
    isPlaying: () => isPlaying(store.get()),
  });

  const fail = (reason: string) => {
    if (failed) {
      return;
    }
    failed = true;
    playing = false;
    console.error('The player failed on the audio thread:', reason);
    audioThread.close();
    for (const unsubscribe of unsubscribes.splice(0)) {
      unsubscribe();
    }
    positionPump.stop();
    if (booted && isCurrentRevision(playhead.read().revision)) {
      position.write(playhead.readFrameIndex());
    }
    const frameIndex = position.readClock();
    for (const waiter of playingWaiters.splice(0)) {
      waiter.resolve({ frameIndex, playing: false });
    }
    recordingFlushPromise?.resolve(0);
    recordingFlushPromise = undefined;
    workletMeasure.fail();
    bootPromise.resolve();
    mountPromise.resolve();
    store.update((state) => {
      state.statuses.player = 'error';
      hideUnrecordedTake(state);
    });
    seeks.push(frameIndex, 'playbackEnd');
    if (booted) {
      options.onFailed();
    }
  };

  const sendSeek = (frameIndex: number) => {
    const { revision } = seeks.read();
    port.methods.seek({ command: nextCommand(), frameIndex, revision });
  };

  const followReply = (message: PlayingReply, currentRevision: boolean) => {
    if (message.playing) {
      systemOrders.followStart();
    }
    if (currentRevision && !message.playing && !message.glide) {
      position.write(message.frameIndex);
    }
    options.applyMotion(message.motion);
    if (currentRevision && message.positionJump) {
      seeks.push(message.frameIndex, 'playbackEnd');
    }
    if (message.playing || message.glide) {
      positionPump.start();
    } else {
      positionPump.stop();
    }
  };

  audioThread.onError(fail);

  port.bindHandlers({
    booted: () => {
      booted = true;
      store.update((state) => {
        state.statuses.player = 'success';
      });
      bootPromise.resolve();
    },
    mounted: () => {
      mountPromise.resolve();
      options.onMounted?.();
    },
    failed: (message) => {
      fail(message.reason);
    },
    outputClosed: () => {
      store.update((state) => {
        state.outputClosed = true;
        hideUnrecordedTake(state);
      });
    },
    outputReady: (message) => {
      outputGap.confirm(message.sequence, message.outputFrame);
    },
    outputBroke: (message) => {
      options.onOutputBroke?.(message.sinceMs);
    },
    recordingFlushed: (message) => {
      recordingFlushPromise?.resolve(message.sequence);
      recordingFlushPromise = undefined;
    },
    recordingPassStarted: () => {
      onRecordingPassStarted?.();
    },
    recordingPassEnded: (message) => {
      onRecordingPassEnded?.(message.complete);
    },
    loopTurned: () => undefined,
    measured: workletMeasure.receive,
    setPlaying: (message) => {
      playing = message.playing;
      systemOrders.followPlace(message);
      const currentRevision = isCurrentRevision(message.revision);
      if (currentRevision && !message.playing && message.positionJump) {
        onPlaybackEnded?.();
      }
      if (message.command === sentCommand) {
        followReply(message, currentRevision);
      }
      for (const waiter of playingWaiters.splice(0)) {
        if (waiter.command <= message.command) {
          waiter.resolve(message);
        } else {
          playingWaiters.push(waiter);
        }
      }
    },
  });

  unsubscribes.push(
    outputClock.subscribe(outputDelay.publish),
    store.subscribe(getOutputLatencyFrameCount, outputDelay.publish),
  );

  const createPlayingPromise = async (command: number) =>
    new Promise<PlayingAck>((resolve) => {
      playingWaiters.push({ command, resolve });
    });

  const ref: EnginePlayback = {
    boot: async () => {
      port.methods.boot({
        dataPort: options.dataPort,
        playheadPorts: [playheadChannel.port1, ...options.playheadPorts],
        stretchModule: audioThread.stretchModule,
        outputBreakMs: audioThread.outputBreakMs,
      });
      await bootPromise.promise;
      if (options.mounted) {
        await answers.unlessLeft(mountPromise.promise);
      }
      outputDelay.publish();
      settings.sendTempoRatio();
      settings.sendTranspose();
      settings.sendVoice();
      settings.sendTrackVolumes();
      settings.sendMetronome();
      settings.publishRange();
      return !failed;
    },
    readPauses: systemOrders.readPauses,
    watchPlay: systemOrders.watchPlay,
    readPlaying: () => playing,
    play: async (watch, pauses) => {
      const wanted = await prepareOutput(audioOutput, outputClock, watch);
      if (failed || !wanted) {
        return false;
      }
      if (store.get().frozen) {
        sendSeek(position.readClock());
      }
      const { revision } = seeks.read();
      const command = nextCommand();
      const playingPromise = createPlayingPromise(command);
      port.methods.play({
        command,
        revision,
        pauses: pauses ?? systemOrders.readPauses(),
        ...settings.readLatency(),
      });
      const reply = await answers.unlessLeft(playingPromise);
      return reply?.playing ?? false;
    },
    stop: async () => {
      if (failed) {
        return position.readClock();
      }
      const { revision } = seeks.read();
      const frameIndex = isCurrentRevision(playhead.read().revision)
        ? playhead.readFrameIndex()
        : position.readClock();
      const stands = outputClock.readStand() !== undefined;
      const command = nextCommand();
      const playingPromise = createPlayingPromise(command);
      const sent = outputDelay.readStop(command);
      playhead.awaitStop(sent);
      options.onStopSent(sent);
      port.methods.stop({ command, revision, frameIndex });
      const reply = await answers.unlessHalted(playingPromise);
      if (reply) {
        if (!stands) outputGap.settle();
        return reply.frameIndex;
      }
      positionPump.stop();
      position.write(frameIndex);
      options.applyMotion('stopped');
      return frameIndex;
    },
    readHeardFrame: () =>
      !failed && isCurrentRevision(playhead.read().revision)
        ? Math.max(0, playhead.readFrameIndexAt(readEpochMs()))
        : position.read(),
    setFrozen: (frozen) => {
      store.update((state) => {
        state.frozen = frozen;
      });
      port.methods.setFrozen({ command: nextCommand(), frozen });
    },
    seek: sendSeek,
    startRecording: (recording) => {
      port.methods.startRecording(recording);
    },
    ...settings,
    flushRecording: async () => {
      if (failed) {
        return 0;
      }
      recordingFlushPromise = createControlledPromise<number>();
      const currentPromise = recordingFlushPromise;
      port.methods.flushRecording();
      return (await answers.unlessHalted(currentPromise.promise)) ?? 0;
    },
    moveRun: (run, shift) => {
      port.methods.moveRun({ run, shift });
    },
    unmute: () => {
      port.methods.unmute();
      if (!playing) outputGap.settle();
    },
    leavePage: answers.leavePage,
    measure: async (command) =>
      workletMeasure.request(failed, () => {
        port.methods.measure(command);
      }),
  };

  return ref;
};
