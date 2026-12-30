import { type EngineMicrophone } from '../audioSession/engineAudioSession.js';
import { type ReadonlyStore } from '../common/store.js';
import { type BeginRun, type RunOnRoute } from '../route/runs.js';
import { type EngineState } from '../state.js';
import { type ConnectedMicrophone } from './input.js';
import { type Press } from './pressPlay.js';

export type TakeRequest = {
  projectId: number;
  takeId: string;
  startPlayback: Press | false;
  pass?: { fromFrame: number; sungFrame: number; withoutSong?: boolean };
};

export type RecordingSession = TakeRequest & {
  onRoute: RunOnRoute;
  isDropped: () => boolean;
  passKept: boolean;
  tempoRatio: number;
  initializePromise: Promise<void>;
  stopPromise?: Promise<void>;
  playsOn?: boolean;
  stopRequested: boolean;
  stopped: PromiseWithResolvers<void>;
  started: boolean;
  finishTake?: () => Promise<void>;
  microphone?: EngineMicrophone;
  connected?: ConnectedMicrophone;
  unsubscribeRecordingGain?: () => void;
  unsubscribePlayback?: () => void;
};

export const keepSungPass = (
  session: RecordingSession,
  state: EngineState,
  frameIndex: number,
): void => {
  session.passKept ||=
    state.loopTryPhase === 'writing' &&
    session.pass !== undefined &&
    frameIndex >= session.pass.sungFrame;
};

export type OpenTakeSessionOptions = {
  store: ReadonlyStore<EngineState>;
  begin: BeginRun;
  isSounding: () => boolean;
  readClock: () => number;
};

export const openTakeSession = (
  request: TakeRequest,
  options: OpenTakeSessionOptions,
): RecordingSession => {
  const { store, isSounding, readClock } = options;
  const { songAside, tempoRatio } = store.get();

  const sung = request.pass ? 'try' : 'take';

  const session: RecordingSession = {
    ...request,
    onRoute: options.begin(songAside ? 'volume' : sung, {
      keeps: () => {
        if (!session.pass) {
          return session.started && isSounding();
        }
        keepSungPass(session, store.get(), readClock());
        return session.passKept && !songAside;
      },
    }),
    isDropped: () => songAside !== undefined && session.onRoute.isStopped(),
    passKept: false,
    tempoRatio,
    initializePromise: Promise.resolve(),
    stopRequested: false,
    stopped: Promise.withResolvers<void>(),
    started: false,
  };
  return session;
};
