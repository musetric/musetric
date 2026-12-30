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
  stoppedItself: boolean;
  stopped: PromiseWithResolvers<void>;
  started: boolean;
  startFrame?: number;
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
    (session.onRoute.isStopped() || frameIndex >= session.pass.sungFrame);
};

export const isTakeSung = (
  session: RecordingSession,
  frameIndex: number,
): boolean =>
  session.pass === undefined &&
  session.startFrame !== undefined &&
  session.startFrame !== frameIndex;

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

  const recorded = request.pass ? 'try' : 'take';

  const session: RecordingSession = {
    ...request,
    onRoute: songAside
      ? options.begin('volume', {
          hasStoppedItself: () => session.stoppedItself,
        })
      : options.begin(recorded, {
          hasStoppedItself: () => session.stoppedItself,
          readSung: () =>
            session.pass
              ? session.passKept || store.get().loopTryPhase === 'writing'
              : (session.stoppedItself || isSounding()) &&
                isTakeSung(session, readClock()),
        }),
    isDropped: () => songAside !== undefined && session.onRoute.isStopped(),
    passKept: false,
    tempoRatio,
    initializePromise: Promise.resolve(),
    stopRequested: false,
    stoppedItself: false,
    stopped: Promise.withResolvers<void>(),
    started: false,
  };
  return session;
};
