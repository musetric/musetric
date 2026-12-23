import { createEngineSessionMachine } from '@musetric/transport';
import { assertDefined } from '@musetric/utils';
import { type EngineAudioOutput } from '../audioOutput/index.js';
import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { type EngineAudioSession } from '../audioSession/engineAudioSession.js';
import { type Store } from '../common/store.js';
import { type ProtocolTap } from '../measure/protocolTap.js';
import { type EngineStoreState } from '../ownState.js';
import { type EngineProject } from '../project/index.js';
import { type EngineMeasure, type EngineMeasured } from '../protocol.cross.js';
import { clampToRange, clampToSong, isPlaying, isRecording } from '../state.js';
import { type OpenAudioThread } from './audioThread.js';
import { createEngineCommandQueue } from './commandQueue.js';
import { createHeldLoopTries } from './heldLoopTries.js';
import { createEnginePlayerLoop, type EnginePlayerLoop } from './loop.js';
import { createMeasureRecord, type MeasureRecord } from './measureRecord.js';
import { createEnginePlayback, type EnginePlayback } from './playback.js';
import { type SentStop, type SoundGap } from './playhead.cross.js';
import { type EnginePositionWriter } from './position.js';
import { createPressPlay, createPressRecord, type Press } from './pressPlay.js';
import { type PlayerWindow } from './protocol.cross.js';
import { createEnginePlayerRange, type EnginePlayerRange } from './range.js';
import { createRecord } from './record.js';
import { createEngineRecorder, type EngineRecorder } from './recorder.js';
import { type EngineSeekOrigin, type EngineSeeksWriter } from './seeks.js';
import {
  createEnginePlayerSettings,
  type EnginePlayerSettings,
} from './settings.js';
import { createEngineStops, type EngineStops } from './stops.js';
import { createEngineStubPlayback } from './stubPlayback.js';
import { tellUnrecordedTake } from './unrecordedTake.js';

const heldRequestMs = 100;

export type EnginePlayer = EnginePlayerLoop &
  EnginePlayerRange &
  EnginePlayerSettings & {
    boot: () => Promise<void>;
    play: () => Promise<void>;
    stop: () => Promise<void>;
    recover: () => Promise<void>;
    readHeardFrame: () => number;
    seek: (frameIndex: number, origin: EngineSeekOrigin) => void;
    hold: () => () => void;
    sendLatency: () => void;
    measure?: (command: EngineMeasure) => Promise<EngineMeasured>;
    measureRecord?: MeasureRecord;
    measureStopVersion?: () => number;
    record: (projectId: number) => Promise<void>;
    stopRecording: () => Promise<void>;
    moveRun: (run: number, shift: number) => void;
    leaveOutput: () => Promise<void>;
    answerBreak: EngineStops['answerBreak'];
    unmute: () => void;
  };

export type EnginePlayerPorts = {
  dataPort: MessagePort;
  playheadPorts: MessagePort[];
  mounted: boolean;
};

export type CreateEnginePlayerOptions = {
  openAudioThread: OpenAudioThread;
  audioOutput: EngineAudioOutput;
  outputClock: EngineOutputClock;
  audioSession: EngineAudioSession;
  store: Store<EngineStoreState>;
  getProject: () => EngineProject;
  position: EnginePositionWriter;
  seeks: EngineSeeksWriter;
  connect: () => Promise<EnginePlayerPorts>;
  requestTarget?: (window: PlayerWindow) => void;
  onStopSent: (stop: SentStop) => void;
  onSoundGap: (gap: SoundGap) => void;
  rebuildOutput: () => Promise<void>;
  onOutputBroke: (sinceMs: number) => void;
  tap?: ProtocolTap;
};

export const createEnginePlayer = (
  options: CreateEnginePlayerOptions,
): EnginePlayer => {
  const { audioOutput, outputClock, store, getProject } = options;
  const { position, seeks } = options;
  const { measureGain } = audioOutput;
  let enginePlayback: EnginePlayback = createEngineStubPlayback(position);
  let engineRecorder: EngineRecorder | undefined = undefined;
  let heldSeek: number | undefined = undefined;
  let heldRequest: ReturnType<typeof setTimeout> | undefined = undefined;
  let holds = 0;
  const session = createEngineSessionMachine(store, () => crypto.randomUUID());
  const queue = createEngineCommandQueue(store);
  const heldLoopTries = createHeldLoopTries(store);

  let takesInput = true;
  const getEngineRecorder = () => {
    if (!takesInput) {
      throw new Error('The audio thread takes no input');
    }
    return assertDefined(engineRecorder, 'Player is not booted');
  };

  const requestTarget = (frameIndex: number) => {
    const { range, rangeRepeat } = store.get();
    const target = {
      frameIndex,
      loop: rangeRepeat === 'cycle' ? range : undefined,
    };
    getProject().requestTarget(target);
    options.requestTarget?.(target);
  };

  const stops = createEngineStops({
    store,
    session,
    queue,
    countsEveryStop:
      import.meta.env.frontendMeasure === 'true' && measureGain !== undefined,
    getEngineRecorder,
    getEnginePlayback: () => enginePlayback,
  });
  const { stop, stopInQueue, readStops } = stops;

  const bootPlayback = async (): Promise<boolean> => {
    store.update((state) => {
      state.outputStanding = false;
    });
    const ports = await options.connect();
    const audioThread = await options.openAudioThread();
    enginePlayback = createEnginePlayback({
      ...ports,
      audioThread,
      audioOutput,
      outputClock,
      store,
      position,
      seeks,
      tap: options.tap,
      applyMotion: session.applyMotion,
      onStopSent: options.onStopSent,
      onSoundGap: options.onSoundGap,
      onSystemSeek: requestTarget,
      onOutputBroke: options.onOutputBroke,
      onRecordingPassStarted: () => {
        engineRecorder?.handlePassStarted();
      },
      onRecordingPassEnded: (complete) => {
        engineRecorder?.handlePassEnded(complete);
      },
      onFailed: () => {
        session.applyMotion('stopped');
        void stop();
      },
    });
    const { input } = audioThread;
    takesInput = input !== undefined;
    heldLoopTries.follow(input);
    engineRecorder =
      input &&
      createEngineRecorder({
        input,
        sampleRate: audioThread.sampleRate,
        outputClock,
        audioSession: options.audioSession,
        store,
        position,
        seeks,
        endTake: session.endTake,
        getProject,
        getEnginePlayback: () => enginePlayback,
      });
    return enginePlayback.boot();
  };

  const restart = async (rebuildOutput: boolean): Promise<boolean> => {
    try {
      if (rebuildOutput) {
        await options.rebuildOutput();
      }
      return await bootPlayback();
    } catch (error) {
      console.error('The player did not start again', error);
      return false;
    }
  };

  const revive = async (): Promise<boolean> => {
    if (store.get().statuses.player !== 'error') {
      return true;
    }
    if (!(await restart(false)) && !(await restart(true))) {
      return false;
    }
    enginePlayback.seek(position.read());
    return true;
  };

  const recordTake = async (
    projectId: number,
    takeId: string,
    startPlayback: Press | false,
    pass: boolean,
  ) => {
    const stopsBefore = readStops();
    return (
      (await revive()) &&
      stopsBefore === readStops() &&
      (await getEngineRecorder().record({
        projectId,
        takeId,
        startPlayback,
        pass,
      }))
    );
  };

  const pressRecord = createPressRecord(
    queue,
    () => enginePlayback,
    () => {
      tellUnrecordedTake(store, 'stopped');
    },
  );

  const record = createRecord({
    store,
    session,
    pressRecord,
    recordTake,
    readStops,
  });

  const pressPlay = createPressPlay({
    store,
    session,
    queue,
    revive,
    outputClock,
    getEnginePlayback: () => enginePlayback,
  });

  const setFrozen = (frozen: boolean) => {
    if (!frozen && heldSeek !== undefined) {
      if (heldRequest !== undefined) {
        clearTimeout(heldRequest);
        heldRequest = undefined;
        requestTarget(heldSeek);
      }
      enginePlayback.seek(heldSeek);
      heldSeek = undefined;
    }
    enginePlayback.setFrozen(frozen);
  };

  const ref: EnginePlayer = {
    boot: async () => {
      await bootPlayback();
    },
    play: async () =>
      pressPlay(async (start) => {
        store.update((draft) => {
          draft.rangeRepeat = 'cycle';
          draft.rangeStopFrame = undefined;
        });
        enginePlayback.sendRange();
        await start();
      }),
    stop,
    recover: async () => queue.run(async () => revive().then(() => undefined)),
    readHeardFrame: () => enginePlayback.readHeardFrame(),
    seek: (requestedFrameIndex, origin) => {
      const { frameCount, range } = store.get();
      const frameIndex = clampToRange(
        clampToSong(requestedFrameIndex, frameCount),
        range,
      );
      position.write(frameIndex);
      seeks.push(frameIndex, origin);
      clearTimeout(heldRequest);
      heldRequest = undefined;
      if (store.get().frozen) {
        heldSeek = frameIndex;
        heldRequest = setTimeout(() => {
          heldRequest = undefined;
          requestTarget(frameIndex);
        }, heldRequestMs);
        return;
      }
      requestTarget(frameIndex);
      enginePlayback.seek(frameIndex);
    },
    hold: () => {
      holds += 1;
      if (holds === 1) {
        setFrozen(true);
        const state = store.get();
        if (isPlaying(state) && !isRecording(state)) {
          ref.seek(position.read(), 'hold');
        }
      }
      let held = true;
      return () => {
        if (!held) {
          return;
        }
        held = false;
        holds -= 1;
        if (holds === 0) {
          setFrozen(false);
        }
      };
    },
    sendLatency: () => {
      enginePlayback.sendLatency();
    },
    measure:
      measureGain &&
      (async (command) => {
        if (command.outputGainDb !== undefined) {
          measureGain.setDb(command.outputGainDb);
        }
        const counts = await enginePlayback.measure({ fault: command.fault });
        return { outputGainDb: measureGain.readDb(), ...counts };
      }),
    record: async (projectId) => {
      await record(projectId);
    },
    measureRecord:
      import.meta.env.frontendMeasure === 'true' && measureGain
        ? createMeasureRecord(record, queue, () => engineRecorder, stopInQueue)
        : undefined,
    measureStopVersion:
      import.meta.env.frontendMeasure === 'true' && measureGain
        ? readStops
        : undefined,
    moveRun: (run, shift) => {
      enginePlayback.moveRun(run, shift);
    },
    leaveOutput: stops.leaveOutput,
    answerBreak: stops.answerBreak,
    unmute: () => {
      enginePlayback.unmute();
    },
    stopRecording: async () =>
      queue.run(async () => {
        if (!isRecording(store.get())) {
          return;
        }

        session.beginDrain();
        try {
          await getEngineRecorder().finish();
        } finally {
          session.settleDrain();
        }
      }),
    ...createEnginePlayerSettings({
      store,
      getEnginePlayback: () => enginePlayback,
    }),
    ...createEnginePlayerRange({
      store,
      readPosition: () => position.read(),
      seek: (frameIndex) => {
        ref.seek(frameIndex, 'player');
      },
      pressPlay,
      sendRange: () => {
        enginePlayback.sendRange();
      },
    }),
    ...createEnginePlayerLoop({
      store,
      session,
      queue,
      getProject,
      getEngineRecorder,
      recordTake,
      pressRecord,
      seek: (frameIndex) => {
        ref.seek(frameIndex, 'player');
      },
      setRange: (range) => {
        ref.setRange(range);
      },
      sendRange: () => {
        enginePlayback.sendRange();
      },
    }),
  };

  return ref;
};
