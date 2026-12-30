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
import { type EngineRouteRuns } from '../route/index.js';
import { isPlaying } from '../state.js';
import { createEnginePlayerAside, type EnginePlayerAside } from './aside.js';
import { type OpenAudioThread } from './audioThread.js';
import { createEngineCommandQueue } from './commandQueue.js';
import { createHeldLoopTries } from './heldLoopTries.js';
import { createEnginePlayerLoop, type EnginePlayerLoop } from './loop.js';
import { createMeasureRecord, type MeasureRecord } from './measureRecord.js';
import { createEnginePlayerMoves, type EnginePlayerMoves } from './moves.js';
import { tryWakeOutput } from './outputWake.js';
import { createEnginePlayback, type EnginePlayback } from './playback.js';
import { type SentStop, type SoundGap } from './playhead.cross.js';
import { type EnginePositionWriter } from './position.js';
import { createPressPlay, createPressRecord } from './pressPlay.js';
import { type PlayerWindow } from './protocol.cross.js';
import { createEnginePlayerRange, type EnginePlayerRange } from './range.js';
import { createRecord } from './record.js';
import { createEngineRecorder, type EngineRecorder } from './recorder.js';
import { createRecordingEnd } from './recordingEnd.js';
import { type EngineSeeksWriter } from './seeks.js';
import {
  createEnginePlayerSettings,
  type EnginePlayerSettings,
} from './settings.js';
import { createEnginePlayerSolo, type EnginePlayerSolo } from './solo.js';
import { createSoloPass } from './soloPass.js';
import { createEngineStops, type EngineStops } from './stops.js';
import { createEngineStubPlayback } from './stubPlayback.js';
import { type TakeRequest } from './takeSession.js';
import { tellUnrecordedTake } from './unrecordedTake.js';

export type EnginePlayer = EnginePlayerAside &
  EnginePlayerLoop &
  EnginePlayerMoves &
  EnginePlayerRange &
  EnginePlayerSettings &
  EnginePlayerSolo & {
    boot: () => Promise<void>;
    play: () => Promise<void>;
    stop: () => Promise<void>;
    leaveSong: () => Promise<void>;
    readHeardFrame: () => number;
    sendLatency: () => void;
    measure?: (command: EngineMeasure) => Promise<EngineMeasured>;
    measureRecord?: MeasureRecord;
    measureStopVersion?: () => number;
    record: (projectId: number) => Promise<void>;
    stopRecording: () => Promise<void>;
    finishRecording: () => Promise<void>;
    isTakeStoppedByRoute: () => boolean;
    moveRun: (run: number, shift: number) => void;
    wakeOutput: () => Promise<void>;
    leaveRoute: () => Promise<void>;
    holdForAnswer: EngineStops['holdForAnswer'];
    unmute: () => void;
    leavePage: () => void;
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
  route: EngineRouteRuns;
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
  const session = createEngineSessionMachine(store, () => crypto.randomUUID());
  const queue = createEngineCommandQueue(store);
  const heldLoopTries = createHeldLoopTries(store);
  const soloPass = createSoloPass();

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

  const opened = createEnginePlayerMoves({
    store,
    position,
    seeks,
    requestTarget,
    cancelTry: () => {
      engineRecorder?.cancel();
    },
    getEnginePlayback: () => enginePlayback,
  });
  const { moveTo, settleOpening, dropOpening, ...moves } = opened;

  const stops = createEngineStops({
    store,
    session,
    queue,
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
      onPlaybackEnded: soloPass.complete,
      onMounted: settleOpening,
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
        route: options.route,
        store,
        position,
        seeks,
        endTake: session.endTake,
        moveTo: (frameIndex) => {
          moveTo(frameIndex, 'player');
        },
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
    enginePlayback.seek(position.readClock());
    return true;
  };

  const recordTake = async (request: TakeRequest) => {
    const stopsBefore = readStops();
    return (
      (await revive()) &&
      stopsBefore === readStops() &&
      (await getEngineRecorder().record(request))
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
    watchStart: stops.watchStart,
    outputClock,
    getEnginePlayback: () => enginePlayback,
  });

  const settings = createEnginePlayerSettings({
    store,
    getEnginePlayback: () => enginePlayback,
  });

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
    leaveSong: async () => {
      dropOpening();
      void stop();
      ref.setRange(undefined);
      settings.setTempoRatio(1);
      settings.setTransposeSemitones(0);
      await queue.run(async () => {
        await revive();
      });
    },
    readHeardFrame: () => enginePlayback.readHeardFrame(),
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
    isTakeStoppedByRoute: () => engineRecorder?.isStoppedByRoute() ?? false,
    moveRun: (run, shift) => {
      enginePlayback.moveRun(run, shift);
    },
    wakeOutput: async () => {
      if (!isPlaying(store.get())) {
        await tryWakeOutput(outputClock);
      }
    },
    leaveRoute: stops.leaveRoute,
    holdForAnswer: stops.holdForAnswer,
    unmute: () => {
      enginePlayback.unmute();
    },
    leavePage: () => {
      enginePlayback.leavePage();
    },
    ...createRecordingEnd({ store, session, queue, stops, getEngineRecorder }),
    ...moves,
    ...settings,
    ...createEnginePlayerSolo({
      store,
      seeks,
      pass: soloPass,
      seek: moves.seek,
      pressPlay,
      getEnginePlayback: () => enginePlayback,
    }),
    ...createEnginePlayerAside({
      store,
      settings,
      getProject,
      readPosition: () => position.read(),
      stop,
      seek: (frameIndex) => {
        moves.seek(frameIndex, 'player');
      },
      setRange: (range) => {
        ref.setRange(range);
      },
    }),
    ...createEnginePlayerRange({
      store,
      readPosition: () => position.read(),
      seek: (frameIndex) => {
        moves.seek(frameIndex, 'player');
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
      pressPlay,
      stop,
      readClock: position.readClock,
      stopSong: async () => {
        await enginePlayback.stop();
      },
      moveTo: (frameIndex) => {
        moveTo(frameIndex, 'player');
      },
      seek: (frameIndex) => {
        moves.seek(frameIndex, 'player');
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
